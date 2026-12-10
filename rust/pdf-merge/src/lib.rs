use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::ptr;

use lopdf::xref::XrefEntry;
use lopdf::{Dictionary, Document, Object, ObjectId};

const INHERITABLE_PAGE_KEYS: [&[u8]; 4] = [b"MediaBox", b"CropBox", b"Rotate", b"Resources"];

#[derive(Debug)]
pub enum MergeError {
    Unsupported(&'static str),
    Invalid(String),
}

impl std::fmt::Display for MergeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MergeError::Unsupported(message) => f.write_str(message),
            MergeError::Invalid(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for MergeError {}

impl From<lopdf::Error> for MergeError {
    fn from(error: lopdf::Error) -> Self {
        match error {
            lopdf::Error::Unimplemented(_) | lopdf::Error::Decryption(_) => {
                MergeError::Unsupported("this PDF variant is not supported by the Rust PDF merger")
            }
            other => MergeError::Invalid(other.to_string()),
        }
    }
}

pub fn merge_pdfs(inputs: &[&[u8]]) -> Result<Vec<u8>, MergeError> {
    if inputs.is_empty() {
        return Err(MergeError::Invalid(
            "at least one input PDF is required".to_string(),
        ));
    }

    let mut documents = Vec::with_capacity(inputs.len());
    let mut max_version = "1.5".to_string();

    for bytes in inputs {
        let document = load_supported_document(bytes)?;
        if compare_versions(&document.version, &max_version) == std::cmp::Ordering::Greater {
            max_version = document.version.clone();
        }
        documents.push(document);
    }

    let mut merged = Document::with_version(max_version);
    let catalog_id: ObjectId = (1, 0);
    let pages_id: ObjectId = (2, 0);
    let mut next_object_number: u32 = 3;
    let mut merged_page_ids: Vec<ObjectId> = Vec::new();

    for mut document in documents {
        let ordered_page_ids = collect_ordered_pages(&document)?;
        for &page_id in &ordered_page_ids {
            materialize_inherited_attributes(&mut document, page_id)?;
        }

        let excluded_ids = collect_excluded_ids(&document, &ordered_page_ids);
        let page_id_set: HashSet<ObjectId> = ordered_page_ids.iter().copied().collect();

        let mut id_map: HashMap<ObjectId, ObjectId> = HashMap::new();
        let mut queue: VecDeque<ObjectId> = VecDeque::new();

        for &page_id in &ordered_page_ids {
            let new_id = alloc_id(&mut next_object_number)?;
            id_map.insert(page_id, new_id);
            merged_page_ids.push(new_id);
            queue.push_back(page_id);
        }

        while let Some(old_id) = queue.pop_front() {
            let Some(object) = document.objects.get(&old_id) else {
                continue;
            };
            validate_supported_object(&document, object)?;
            let is_page = page_id_set.contains(&old_id);
            let mut referenced = Vec::new();
            collect_object_references(object, is_page, &mut referenced);
            for target_id in referenced {
                if excluded_ids.contains(&target_id) || !document.objects.contains_key(&target_id) {
                    continue;
                }
                if !id_map.contains_key(&target_id) {
                    let new_id = alloc_id(&mut next_object_number)?;
                    id_map.insert(target_id, new_id);
                    queue.push_back(target_id);
                }
            }
        }

        for (old_id, new_id) in &id_map {
            let Some(original) = document.objects.get(old_id) else {
                continue;
            };
            let mut cloned = original.clone();
            remap_object_references(&mut cloned, &id_map);
            if page_id_set.contains(old_id) {
                if let Object::Dictionary(ref mut page_dict) = cloned {
                    page_dict.set("Parent", Object::Reference(pages_id));
                }
            } else if let Object::Stream(ref mut stream) = cloned {
                stream.dict.set("Length", stream.content.len() as i64);
            }
            merged.objects.insert(*new_id, cloned);
        }
    }

    let mut pages_dict = Dictionary::new();
    pages_dict.set("Type", Object::Name(b"Pages".to_vec()));
    pages_dict.set(
        "Kids",
        Object::Array(
            merged_page_ids
                .iter()
                .copied()
                .map(Object::Reference)
                .collect(),
        ),
    );
    pages_dict.set("Count", merged_page_ids.len() as i64);
    merged.objects.insert(pages_id, Object::Dictionary(pages_dict));

    let mut catalog_dict = Dictionary::new();
    catalog_dict.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog_dict.set("Pages", Object::Reference(pages_id));
    merged
        .objects
        .insert(catalog_id, Object::Dictionary(catalog_dict));

    merged.trailer.set("Root", Object::Reference(catalog_id));
    merged.max_id = next_object_number.saturating_sub(1);

    let mut output = Vec::new();
    merged
        .save_modern(&mut output)
        .map_err(|error| MergeError::Invalid(error.to_string()))?;
    Ok(output)
}

fn load_supported_document(bytes: &[u8]) -> Result<Document, MergeError> {
    let document = Document::load_mem(bytes)?;
    if document.is_encrypted() || document.was_encrypted() || document.trailer.has(b"Encrypt") {
        return Err(MergeError::Unsupported(
            "encrypted PDFs are not supported by the Rust PDF merger",
        ));
    }
    if document.xref_section_count != 1 || document.xref_recovery.is_some() {
        return Err(MergeError::Unsupported(
            "incremental updates, multi-xref linearized PDFs, and repaired cross-reference data are not supported by the Rust PDF merger",
        ));
    }
    if !object_accounting_is_complete(&document.reference_table, &document.objects) {
        return Err(MergeError::Unsupported(
            "cross-reference entries do not match the loaded objects",
        ));
    }
    if let Ok(catalog) = document.catalog() {
        if catalog.has(b"OCProperties") {
            return Err(MergeError::Unsupported(
                "optional-content configurations (/OCProperties) are not supported by the Rust PDF merger",
            ));
        }
        let marked = catalog
            .get_deref(b"MarkInfo", &document)
            .and_then(Object::as_dict)
            .and_then(|info| info.get_deref(b"Marked", &document));
        if catalog.has(b"StructTreeRoot") || matches!(marked, Ok(Object::Boolean(true))) {
            return Err(MergeError::Unsupported(
                "tagged PDFs are not supported by the Rust PDF merger",
            ));
        }
        if catalog.has(b"URI") {
            return Err(MergeError::Unsupported(
                "catalog URI settings are not supported by the Rust PDF merger",
            ));
        }
        if [
            b"Outlines".as_slice(),
            b"AcroForm",
            b"Names",
            b"Dests",
            b"AF",
            b"OutputIntents",
        ]
        .iter()
        .any(|key| catalog.has(key))
        {
            return Err(MergeError::Unsupported(
                "document-level bookmarks, forms, named resources, attachments, and output intents are not supported by the Rust PDF merger",
            ));
        }
    }
    Ok(document)
}

fn validate_supported_object(document: &Document, object: &Object) -> Result<(), MergeError> {
    match object {
        Object::Array(items) => {
            for item in items {
                validate_supported_object(document, item)?;
            }
        }
        Object::Dictionary(dict) => {
            if let Ok(dest) = dict.get(b"Dest") {
                let resolved = resolve_object(document, dest);
                if matches!(resolved, Object::Name(_) | Object::String(_, _)) {
                    return Err(MergeError::Unsupported(
                        "named annotation destinations are not supported by the Rust PDF merger",
                    ));
                }
            }
            let is_goto = dict
                .get(b"S")
                .ok()
                .and_then(|o| resolve_object(document, o).as_name().ok())
                == Some(b"GoTo".as_slice());
            if is_goto {
                if let Ok(dest) = dict.get(b"D") {
                    let resolved = resolve_object(document, dest);
                    if matches!(resolved, Object::Name(_) | Object::String(_, _)) {
                        return Err(MergeError::Unsupported(
                            "named GoTo destinations are not supported by the Rust PDF merger",
                        ));
                    }
                }
            }
            for (_, value) in dict.iter() {
                validate_supported_object(document, value)?;
            }
        }
        Object::Stream(stream) => {
            for (_, value) in stream.dict.iter() {
                validate_supported_object(document, value)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn resolve_object<'a>(document: &'a Document, object: &'a Object) -> &'a Object {
    match object {
        Object::Reference(id) => document.objects.get(id).unwrap_or(object),
        _ => object,
    }
}

fn collect_ordered_pages(document: &Document) -> Result<Vec<ObjectId>, MergeError> {
    let catalog = document
        .catalog()
        .map_err(|_| MergeError::Invalid("input PDF is missing a valid catalog".to_string()))?;
    let root_pages_id = catalog
        .get(b"Pages")
        .and_then(|o| o.as_reference())
        .map_err(|_| MergeError::Invalid("input PDF catalog is missing /Pages".to_string()))?;

    let root_pages_dict = document
        .objects
        .get(&root_pages_id)
        .and_then(|o| o.as_dict().ok())
        .ok_or_else(|| MergeError::Invalid("input PDF /Pages root is invalid".to_string()))?;
    let declared_count = root_pages_dict
        .get(b"Count")
        .ok()
        .and_then(|o| resolve_object(document, o).as_i64().ok())
        .filter(|&count| count > 0)
        .ok_or_else(|| {
            MergeError::Invalid("input PDF /Pages root has missing or zero /Count".to_string())
        })? as usize;

    let mut ordered_pages = Vec::with_capacity(declared_count);
    let mut visited = HashSet::new();
    let mut stack = vec![root_pages_id];

    while let Some(node_id) = stack.pop() {
        if !visited.insert(node_id) {
            return Err(MergeError::Invalid(
                "input PDF page tree contains a cycle".to_string(),
            ));
        }
        let dict = document
            .objects
            .get(&node_id)
            .and_then(|o| o.as_dict().ok())
            .ok_or_else(|| {
                MergeError::Invalid("page tree node is missing or not a dictionary".to_string())
            })?;
        let node_type = dict
            .get(b"Type")
            .ok()
            .and_then(|o| resolve_object(document, o).as_name().ok());
        match node_type {
            Some(b"Page") => ordered_pages.push(node_id),
            Some(b"Pages") => {
                let kids = dict
                    .get(b"Kids")
                    .ok()
                    .and_then(|o| resolve_object(document, o).as_array().ok())
                    .ok_or_else(|| {
                        MergeError::Invalid("Pages node is missing /Kids array".to_string())
                    })?;
                for kid in kids.iter().rev() {
                    let kid_id = kid.as_reference().map_err(|_| {
                        MergeError::Invalid("Pages /Kids entry is not a reference".to_string())
                    })?;
                    stack.push(kid_id);
                }
            }
            _ => {
                return Err(MergeError::Invalid(
                    "page tree node has unexpected /Type".to_string(),
                ));
            }
        }
    }

    if ordered_pages.is_empty() || ordered_pages.len() != declared_count {
        return Err(MergeError::Unsupported(
            "input PDF page tree count does not match traversed pages",
        ));
    }
    Ok(ordered_pages)
}

fn object_accounting_is_complete(
    xref: &lopdf::xref::Xref,
    objects: &BTreeMap<ObjectId, Object>,
) -> bool {
    let entries = &xref.entries;
    let live_entry_count = entries
        .values()
        .filter(|entry| {
            matches!(
                entry,
                XrefEntry::Normal { .. } | XrefEntry::Compressed { .. }
            )
        })
        .count();

    live_entry_count == objects.len()
        && entries.iter().all(|(&number, entry)| match entry {
            XrefEntry::Normal { generation, .. } => objects.contains_key(&(number, *generation)),
            XrefEntry::Compressed { .. } => objects.contains_key(&(number, 0)),
            XrefEntry::Free | XrefEntry::UnusableFree => true,
        })
}

fn materialize_inherited_attributes(
    document: &mut Document,
    page_id: ObjectId,
) -> Result<(), MergeError> {
    let mut inherited: Vec<(&[u8], Object)> = Vec::new();
    {
        let page_dict = match document.objects.get(&page_id) {
            Some(Object::Dictionary(dict)) => dict,
            _ => {
                return Err(MergeError::Invalid(
                    "page tree references a non-dictionary page object".to_string(),
                ));
            }
        };

        let missing: Vec<&[u8]> = INHERITABLE_PAGE_KEYS
            .iter()
            .copied()
            .filter(|key| {
                page_dict
                    .get(key)
                    .ok()
                    .map(|value| matches!(resolve_object(document, value), Object::Null))
                    .unwrap_or(true)
            })
            .collect();

        if !missing.is_empty() {
            let mut visited = HashSet::new();
            visited.insert(page_id);
            let mut parent = page_dict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
            let mut remaining = missing;

            while let Some(parent_id) = parent {
                if !visited.insert(parent_id) {
                    break;
                }
                let Some(Object::Dictionary(parent_dict)) = document.objects.get(&parent_id) else {
                    break;
                };
                remaining.retain(|&key| {
                    if let Ok(value) = parent_dict.get(key)
                        && !matches!(resolve_object(document, value), Object::Null)
                    {
                        inherited.push((key, value.clone()));
                        false
                    } else {
                        true
                    }
                });
                if remaining.is_empty() {
                    break;
                }
                parent = parent_dict
                    .get(b"Parent")
                    .ok()
                    .and_then(|o| o.as_reference().ok());
            }
        }
    }

    if !inherited.is_empty() {
        if let Some(Object::Dictionary(page_dict)) = document.objects.get_mut(&page_id) {
            for (key, value) in inherited {
                page_dict.set(key, value);
            }
        }
    }

    Ok(())
}

fn collect_excluded_ids(document: &Document, page_ids: &[ObjectId]) -> HashSet<ObjectId> {
    let mut excluded = HashSet::new();
    if let Ok(root_id) = document.trailer.get(b"Root").and_then(|o| o.as_reference()) {
        excluded.insert(root_id);
    }

    for &page_id in page_ids {
        let mut parent = document
            .objects
            .get(&page_id)
            .and_then(|o| o.as_dict().ok())
            .and_then(|d| d.get(b"Parent").ok())
            .and_then(|o| o.as_reference().ok());
        while let Some(parent_id) = parent {
            if !excluded.insert(parent_id) {
                break;
            }
            parent = document
                .objects
                .get(&parent_id)
                .and_then(|o| o.as_dict().ok())
                .and_then(|d| d.get(b"Parent").ok())
                .and_then(|o| o.as_reference().ok());
        }
    }

    for (&object_id, object) in &document.objects {
        let is_structural = match object {
            Object::Stream(stream) => matches!(
                stream.dict.get(b"Type").ok().and_then(|o| o.as_name().ok()),
                Some(b"ObjStm" | b"XRef")
            ),
            Object::Dictionary(dict) => {
                dict.has(b"Linearized")
                    || matches!(
                        dict.get(b"Type").ok().and_then(|o| o.as_name().ok()),
                        Some(b"Pages" | b"Catalog")
                    )
            }
            _ => false,
        };
        if is_structural {
            excluded.insert(object_id);
        }
    }

    excluded
}

fn collect_object_references(object: &Object, skip_parent: bool, out: &mut Vec<ObjectId>) {
    match object {
        Object::Reference(id) => out.push(*id),
        Object::Array(items) => {
            for item in items {
                collect_object_references(item, false, out);
            }
        }
        Object::Dictionary(dict) => {
            for (key, value) in dict.iter() {
                if skip_parent && key == b"Parent" {
                    continue;
                }
                collect_object_references(value, false, out);
            }
        }
        Object::Stream(stream) => {
            for (key, value) in stream.dict.iter() {
                if key == b"Length" {
                    continue;
                }
                collect_object_references(value, false, out);
            }
        }
        _ => {}
    }
}

fn remap_object_references(object: &mut Object, id_map: &HashMap<ObjectId, ObjectId>) {
    match object {
        Object::Reference(id) => {
            if let Some(&new_id) = id_map.get(id) {
                *id = new_id;
            } else {
                *object = Object::Null;
            }
        }
        Object::Array(items) => {
            for item in items.iter_mut() {
                remap_object_references(item, id_map);
            }
        }
        Object::Dictionary(dict) => {
            for (_, value) in dict.iter_mut() {
                remap_object_references(value, id_map);
            }
        }
        Object::Stream(stream) => {
            for (_, value) in stream.dict.iter_mut() {
                remap_object_references(value, id_map);
            }
        }
        _ => {}
    }
}

fn alloc_id(next_object_number: &mut u32) -> Result<ObjectId, MergeError> {
    let number = *next_object_number;
    *next_object_number = number
        .checked_add(1)
        .ok_or_else(|| MergeError::Invalid("merged PDF object ID overflow".to_string()))?;
    Ok((number, 0))
}

fn compare_versions(left: &str, right: &str) -> std::cmp::Ordering {
    let parse = |version: &str| -> (u32, u32) {
        let mut parts = version.split('.');
        let major = parts.next().and_then(|p| p.parse().ok()).unwrap_or(1);
        let minor = parts.next().and_then(|p| p.parse().ok()).unwrap_or(4);
        (major, minor)
    };
    parse(left).cmp(&parse(right))
}

fn unpack_inputs(packed: &[u8]) -> Result<Vec<&[u8]>, MergeError> {
    if packed.len() < 4 {
        return Err(MergeError::Invalid("truncated merge payload".to_string()));
    }
    let count = u32::from_le_bytes(packed[0..4].try_into().unwrap()) as usize;
    if count == 0 {
        return Err(MergeError::Invalid(
            "at least one input PDF is required".to_string(),
        ));
    }
    let mut offset = 4;
    let mut inputs = Vec::with_capacity(count);
    for _ in 0..count {
        if offset + 4 > packed.len() {
            return Err(MergeError::Invalid(
                "truncated input length in merge payload".to_string(),
            ));
        }
        let length = u32::from_le_bytes(packed[offset..offset + 4].try_into().unwrap()) as usize;
        offset += 4;
        if offset + length > packed.len() {
            return Err(MergeError::Invalid(
                "truncated input bytes in merge payload".to_string(),
            ));
        }
        inputs.push(&packed[offset..offset + length]);
        offset += length;
    }
    if offset != packed.len() {
        return Err(MergeError::Invalid(
            "trailing bytes in merge payload".to_string(),
        ));
    }
    Ok(inputs)
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_merge_alloc(length: usize) -> *mut u8 {
    Box::into_raw(vec![0_u8; length].into_boxed_slice()) as *mut u8
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_merge_dealloc(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        let slice = ptr::slice_from_raw_parts_mut(pointer, length);
        drop(unsafe { Box::from_raw(slice) });
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_merge_run(
    input_pointer: *const u8,
    input_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() {
        return 1;
    }
    let packed = unsafe { std::slice::from_raw_parts(input_pointer, input_length) };
    let inputs = match unpack_inputs(packed) {
        Ok(inputs) => inputs,
        Err(_) => return 1,
    };
    let output = match merge_pdfs(&inputs) {
        Ok(output) => output,
        Err(MergeError::Unsupported(_)) => return 2,
        Err(MergeError::Invalid(_)) => return 1,
    };
    let boxed = output.into_boxed_slice();
    let out_len = boxed.len() as u32;
    let out_ptr = Box::into_raw(boxed) as *mut u8 as u32;
    let descriptor: [u32; 2] = [out_ptr, out_len];
    unsafe {
        ptr::write_unaligned(result_pointer.cast::<[u32; 2]>(), descriptor);
    }
    0
}

#[cfg(test)]
mod tests {
    use lopdf::{Dictionary, Document, Object, Stream};

    use super::{MergeError, merge_pdfs, unpack_inputs};

    fn make_single_page_pdf(width: i64, height: i64, text: &str, with_link: bool) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let catalog_id = doc.new_object_id();
        let pages_id = doc.new_object_id();
        let page_id = doc.new_object_id();
        let content_id = doc.new_object_id();
        let font_id = doc.new_object_id();

        let mut font = Dictionary::new();
        font.set("Type", Object::Name(b"Font".to_vec()));
        font.set("Subtype", Object::Name(b"Type1".to_vec()));
        font.set("BaseFont", Object::Name(b"Helvetica".to_vec()));
        doc.objects.insert(font_id, Object::Dictionary(font));

        let stream_data = format!("BT /F1 14 Tf 36 {} Td ({}) Tj ET", height - 72, text);
        doc.objects.insert(
            content_id,
            Object::Stream(Stream::new(Dictionary::new(), stream_data.into_bytes())),
        );

        let mut fonts_dict = Dictionary::new();
        fonts_dict.set("F1", Object::Reference(font_id));
        let mut resources = Dictionary::new();
        resources.set("Font", Object::Dictionary(fonts_dict));

        let mut page = Dictionary::new();
        page.set("Type", Object::Name(b"Page".to_vec()));
        page.set("Parent", Object::Reference(pages_id));
        page.set("MediaBox", vec![0.into(), 0.into(), width.into(), height.into()]);
        page.set("Resources", Object::Dictionary(resources));
        page.set("Contents", Object::Reference(content_id));

        if with_link {
            let annot_id = doc.new_object_id();
            let mut action = Dictionary::new();
            action.set("S", Object::Name(b"URI".to_vec()));
            action.set("URI", Object::string_literal("https://example.com"));
            let mut annot = Dictionary::new();
            annot.set("Type", Object::Name(b"Annot".to_vec()));
            annot.set("Subtype", Object::Name(b"Link".to_vec()));
            annot.set("Rect", vec![36.into(), 36.into(), 200.into(), 60.into()]);
            annot.set("P", Object::Reference(page_id));
            annot.set("A", Object::Dictionary(action));
            doc.objects.insert(annot_id, Object::Dictionary(annot));
            page.set("Annots", Object::Array(vec![Object::Reference(annot_id)]));
        }

        doc.objects.insert(page_id, Object::Dictionary(page));

        let mut pages = Dictionary::new();
        pages.set("Type", Object::Name(b"Pages".to_vec()));
        pages.set("Kids", vec![Object::Reference(page_id)]);
        pages.set("Count", 1);
        doc.objects.insert(pages_id, Object::Dictionary(pages));

        let mut catalog = Dictionary::new();
        catalog.set("Type", Object::Name(b"Catalog".to_vec()));
        catalog.set("Pages", Object::Reference(pages_id));
        doc.objects.insert(catalog_id, Object::Dictionary(catalog));
        doc.trailer.set("Root", Object::Reference(catalog_id));

        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn merges_pages_dimensions_and_annotations() {
        let first = make_single_page_pdf(300, 400, "Page One", true);
        let second = make_single_page_pdf(612, 792, "Page Two", false);
        let merged_bytes = merge_pdfs(&[&first, &second]).unwrap();
        let merged = Document::load_mem(&merged_bytes).unwrap();
        let pages = merged.get_pages();
        assert_eq!(pages.len(), 2);

        let p1 = merged.get_dictionary(*pages.get(&1).unwrap()).unwrap();
        let p2 = merged.get_dictionary(*pages.get(&2).unwrap()).unwrap();
        assert_eq!(
            p1.get(b"MediaBox").unwrap().as_array().unwrap().len(),
            4
        );
        assert_eq!(
            p1.get(b"MediaBox").unwrap().as_array().unwrap()[2].as_i64().unwrap(),
            300
        );
        assert_eq!(
            p2.get(b"MediaBox").unwrap().as_array().unwrap()[2].as_i64().unwrap(),
            612
        );

        let annots = p1.get(b"Annots").unwrap().as_array().unwrap();
        assert_eq!(annots.len(), 1);
        let annot_id = annots[0].as_reference().unwrap();
        let annot = merged.get_dictionary(annot_id).unwrap();
        assert_eq!(annot.get(b"P").unwrap().as_reference().unwrap(), *pages.get(&1).unwrap());
    }

    #[test]
    fn rejects_empty_and_malformed_inputs() {
        assert!(matches!(merge_pdfs(&[]), Err(MergeError::Invalid(_))));
        assert!(matches!(
            merge_pdfs(&[b"not a pdf"]),
            Err(MergeError::Invalid(_))
        ));
        assert!(unpack_inputs(&[]).is_err());
    }

    #[test]
    fn materializes_inherited_page_tree_attributes_and_internal_destinations() {
        let mut doc = Document::with_version("1.5");
        let catalog_id = doc.new_object_id();
        let root_pages_id = doc.new_object_id();
        let child_pages_id = doc.new_object_id();
        let page1_id = doc.new_object_id();
        let page2_id = doc.new_object_id();
        let content_id = doc.new_object_id();
        let font_id = doc.new_object_id();
        let resources_id = doc.new_object_id();
        let annots_id = doc.new_object_id();
        let annot_id = doc.new_object_id();

        let mut font = Dictionary::new();
        font.set("Type", Object::Name(b"Font".to_vec()));
        font.set("Subtype", Object::Name(b"Type1".to_vec()));
        font.set("BaseFont", Object::Name(b"Helvetica".to_vec()));
        doc.objects.insert(font_id, Object::Dictionary(font));

        let mut fonts_dict = Dictionary::new();
        fonts_dict.set("F1", Object::Reference(font_id));
        let mut resources = Dictionary::new();
        resources.set("Font", Object::Dictionary(fonts_dict));
        doc.objects
            .insert(resources_id, Object::Dictionary(resources));

        doc.objects.insert(
            content_id,
            Object::Stream(Stream::new(
                Dictionary::new(),
                b"BT /F1 12 Tf 36 300 Td (Inherited) Tj ET".to_vec(),
            )),
        );

        let mut goto = Dictionary::new();
        goto.set("S", Object::Name(b"GoTo".to_vec()));
        goto.set(
            "D",
            Object::Array(vec![
                Object::Reference(page2_id),
                Object::Name(b"Fit".to_vec()),
            ]),
        );
        let mut annot = Dictionary::new();
        annot.set("Type", Object::Name(b"Annot".to_vec()));
        annot.set("Subtype", Object::Name(b"Link".to_vec()));
        annot.set("Rect", vec![10.into(), 10.into(), 100.into(), 40.into()]);
        annot.set("P", Object::Reference(page1_id));
        annot.set("A", Object::Dictionary(goto));
        doc.objects.insert(annot_id, Object::Dictionary(annot));
        doc.objects
            .insert(annots_id, Object::Array(vec![Object::Reference(annot_id)]));

        let mut page1 = Dictionary::new();
        page1.set("Type", Object::Name(b"Page".to_vec()));
        page1.set("Parent", Object::Reference(child_pages_id));
        page1.set("Contents", Object::Reference(content_id));
        page1.set("Annots", Object::Reference(annots_id));
        doc.objects.insert(page1_id, Object::Dictionary(page1));

        let mut page2 = Dictionary::new();
        page2.set("Type", Object::Name(b"Page".to_vec()));
        page2.set("Parent", Object::Reference(child_pages_id));
        page2.set("Contents", Object::Reference(content_id));
        doc.objects.insert(page2_id, Object::Dictionary(page2));

        let mut child_pages = Dictionary::new();
        child_pages.set("Type", Object::Name(b"Pages".to_vec()));
        child_pages.set("Parent", Object::Reference(root_pages_id));
        child_pages.set(
            "Kids",
            vec![Object::Reference(page1_id), Object::Reference(page2_id)],
        );
        child_pages.set("Count", 2);
        child_pages.set("Rotate", 90);
        child_pages.set("CropBox", vec![10.into(), 10.into(), 390.into(), 490.into()]);
        doc.objects
            .insert(child_pages_id, Object::Dictionary(child_pages));

        let mut root_pages = Dictionary::new();
        root_pages.set("Type", Object::Name(b"Pages".to_vec()));
        root_pages.set("Kids", vec![Object::Reference(child_pages_id)]);
        root_pages.set("Count", 2);
        root_pages.set("MediaBox", vec![0.into(), 0.into(), 400.into(), 500.into()]);
        root_pages.set("Resources", Object::Reference(resources_id));
        doc.objects
            .insert(root_pages_id, Object::Dictionary(root_pages));

        let mut catalog = Dictionary::new();
        catalog.set("Type", Object::Name(b"Catalog".to_vec()));
        catalog.set("Pages", Object::Reference(root_pages_id));
        doc.objects.insert(catalog_id, Object::Dictionary(catalog));
        doc.trailer.set("Root", Object::Reference(catalog_id));

        let mut first = Vec::new();
        doc.save_to(&mut first).unwrap();
        let second = make_single_page_pdf(500, 600, "Trailing", false);

        let merged_bytes = merge_pdfs(&[&first, &second]).unwrap();
        let merged = Document::load_mem(&merged_bytes).unwrap();
        let pages = merged.get_pages();
        assert_eq!(pages.len(), 3);

        let p1_id = *pages.get(&1).unwrap();
        let p2_id = *pages.get(&2).unwrap();
        let p1 = merged.get_dictionary(p1_id).unwrap();
        assert_eq!(p1.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
        assert_eq!(
            p1.get(b"MediaBox").unwrap().as_array().unwrap()[2].as_i64().unwrap(),
            400
        );
        assert_eq!(
            p1.get(b"CropBox").unwrap().as_array().unwrap()[3].as_i64().unwrap(),
            490
        );
        assert!(p1.get(b"Resources").is_ok());

        let annots_ref = p1.get(b"Annots").unwrap().as_reference().unwrap();
        let annots_arr = merged.get_object(annots_ref).unwrap().as_array().unwrap();
        let annot_dict = merged
            .get_dictionary(annots_arr[0].as_reference().unwrap())
            .unwrap();
        assert_eq!(annot_dict.get(b"P").unwrap().as_reference().unwrap(), p1_id);
        let dest = annot_dict
            .get(b"A")
            .unwrap()
            .as_dict()
            .unwrap()
            .get(b"D")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(dest[0].as_reference().unwrap(), p2_id);
    }

    #[test]
    fn rejects_repaired_xref_and_incremental_pdfs() {
        let valid = make_single_page_pdf(300, 400, "Valid", false);
        let truncated_eof = &valid[..valid.len() - 7];
        assert!(matches!(
            merge_pdfs(&[&valid, truncated_eof]),
            Err(MergeError::Unsupported(_))
        ));

        let text = String::from_utf8_lossy(&valid);
        let prev_offset: usize = text
            .rsplit("startxref")
            .next()
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let mut incremental = valid.clone();
        incremental.push(b'\n');
        let new_xref_offset = incremental.len();
        incremental.extend_from_slice(
            format!(
                "xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 10 /Root 1 0 R /Prev {prev_offset} >>\nstartxref\n{new_xref_offset}\n%%EOF\n"
            )
            .as_bytes(),
        );
        assert!(matches!(
            merge_pdfs(&[&valid, &incremental]),
            Err(MergeError::Unsupported(_))
        ));
    }

    #[test]
    fn rejects_oc_properties_and_named_destinations() {
        // 1. Catalog with /OCProperties
        let mut oc_doc = Document::load_mem(&make_single_page_pdf(300, 400, "Layers", false)).unwrap();
        let catalog_id = oc_doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        oc_doc
            .get_dictionary_mut(catalog_id)
            .unwrap()
            .set("OCProperties", Object::Dictionary(Dictionary::new()));
        let mut oc_bytes = Vec::new();
        oc_doc.save_to(&mut oc_bytes).unwrap();
        assert!(matches!(
            merge_pdfs(&[&oc_bytes]),
            Err(MergeError::Unsupported(_))
        ));

        // 2. Link annotation with named /Dest
        let mut named_dest_doc =
            Document::load_mem(&make_single_page_pdf(300, 400, "NamedDest", false)).unwrap();
        let page_id = *named_dest_doc.get_pages().get(&1).unwrap();
        let annot_id = named_dest_doc.new_object_id();
        let mut annot = Dictionary::new();
        annot.set("Type", Object::Name(b"Annot".to_vec()));
        annot.set("Subtype", Object::Name(b"Link".to_vec()));
        annot.set("Rect", vec![0.into(), 0.into(), 50.into(), 20.into()]);
        annot.set("Dest", Object::Name(b"Chapter1".to_vec()));
        named_dest_doc
            .objects
            .insert(annot_id, Object::Dictionary(annot));
        named_dest_doc
            .get_dictionary_mut(page_id)
            .unwrap()
            .set("Annots", Object::Array(vec![Object::Reference(annot_id)]));
        let mut named_dest_bytes = Vec::new();
        named_dest_doc.save_to(&mut named_dest_bytes).unwrap();
        assert!(matches!(
            merge_pdfs(&[&named_dest_bytes]),
            Err(MergeError::Unsupported(_))
        ));

        // 3. Link annotation with /GoTo action using string /D
        let mut named_goto_doc =
            Document::load_mem(&make_single_page_pdf(300, 400, "NamedGoTo", false)).unwrap();
        let page_id = *named_goto_doc.get_pages().get(&1).unwrap();
        let annot_id = named_goto_doc.new_object_id();
        let mut action = Dictionary::new();
        action.set("S", Object::Name(b"GoTo".to_vec()));
        action.set("D", Object::string_literal("Section2"));
        let mut annot = Dictionary::new();
        annot.set("Type", Object::Name(b"Annot".to_vec()));
        annot.set("Subtype", Object::Name(b"Link".to_vec()));
        annot.set("Rect", vec![0.into(), 0.into(), 50.into(), 20.into()]);
        annot.set("A", Object::Dictionary(action));
        named_goto_doc
            .objects
            .insert(annot_id, Object::Dictionary(annot));
        named_goto_doc
            .get_dictionary_mut(page_id)
            .unwrap()
            .set("Annots", Object::Array(vec![Object::Reference(annot_id)]));
        let mut named_goto_bytes = Vec::new();
        named_goto_doc.save_to(&mut named_goto_bytes).unwrap();
        assert!(matches!(
            merge_pdfs(&[&named_goto_bytes]),
            Err(MergeError::Unsupported(_))
        ));
    }

    fn pdf_with_catalog_dictionary(key: &str, dictionary: Dictionary) -> Vec<u8> {
        let mut doc = Document::load_mem(&make_single_page_pdf(300, 400, "Catalog", true)).unwrap();
        let catalog_id = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        let dictionary_id = doc.add_object(dictionary);
        doc.get_dictionary_mut(catalog_id)
            .unwrap()
            .set(key, Object::Reference(dictionary_id));
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn rejects_structure_tree() {
        let mut structure = Dictionary::new();
        structure.set("Type", Object::Name(b"StructTreeRoot".to_vec()));
        structure.set("K", Object::Array(Vec::new()));
        let bytes = pdf_with_catalog_dictionary("StructTreeRoot", structure);
        assert!(matches!(
            merge_pdfs(&[&bytes]),
            Err(MergeError::Unsupported(_))
        ));
    }

    #[test]
    fn rejects_marked_pdf_without_structure_tree() {
        let mut info = Dictionary::new();
        info.set("Marked", Object::Boolean(true));
        let bytes = pdf_with_catalog_dictionary("MarkInfo", info);
        assert!(matches!(
            merge_pdfs(&[&bytes]),
            Err(MergeError::Unsupported(_))
        ));
    }

    #[test]
    fn rejects_catalog_uri_base() {
        let mut uri = Dictionary::new();
        uri.set("Base", Object::string_literal("https://example.com/docs/"));
        let bytes = pdf_with_catalog_dictionary("URI", uri);
        assert!(matches!(
            merge_pdfs(&[&bytes]),
            Err(MergeError::Unsupported(_))
        ));
    }

    #[test]
    fn null_page_resources_inherits_from_ancestor_pages_node() {
        let mut doc =
            Document::load_mem(&make_single_page_pdf(300, 400, "NullResources", false)).unwrap();
        let page_id = *doc.get_pages().get(&1).unwrap();
        let pages_id = doc
            .get_dictionary(page_id)
            .unwrap()
            .get(b"Parent")
            .unwrap()
            .as_reference()
            .unwrap();
        let resources = doc
            .get_dictionary(page_id)
            .unwrap()
            .get(b"Resources")
            .unwrap()
            .clone();
        doc.get_dictionary_mut(pages_id)
            .unwrap()
            .set("Resources", resources);
        doc.get_dictionary_mut(page_id)
            .unwrap()
            .set("Resources", Object::Null);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();

        let merged_bytes = merge_pdfs(&[&bytes]).unwrap();
        let merged = Document::load_mem(&merged_bytes).unwrap();
        let merged_page_id = *merged.get_pages().get(&1).unwrap();
        let merged_resources = merged
            .get_dictionary(merged_page_id)
            .unwrap()
            .get(b"Resources")
            .unwrap();
        assert!(!matches!(merged_resources, Object::Null));
    }

    #[test]
    fn preserves_all_pages_in_deeply_nested_page_tree() {
        let mut doc = Document::with_version("1.5");
        let catalog_id = doc.new_object_id();
        let root_pages_id = doc.new_object_id();
        let shallow_page_id = doc.new_object_id();
        let deep_page_id = doc.new_object_id();

        let mut shallow_page = Dictionary::new();
        shallow_page.set("Type", Object::Name(b"Page".to_vec()));
        shallow_page.set("Parent", Object::Reference(root_pages_id));
        shallow_page.set("MediaBox", vec![0.into(), 0.into(), 200.into(), 200.into()]);
        doc.objects
            .insert(shallow_page_id, Object::Dictionary(shallow_page));

        // Build a 150-level nested /Pages chain leading to deep_page_id
        let mut current_parent = root_pages_id;
        let mut first_chain_id = None;
        let depth = 150;
        let chain_ids: Vec<_> = (0..depth).map(|_| doc.new_object_id()).collect();
        for (idx, &node_id) in chain_ids.iter().enumerate() {
            if idx == 0 {
                first_chain_id = Some(node_id);
            }
            let kid = if idx + 1 < depth {
                chain_ids[idx + 1]
            } else {
                deep_page_id
            };
            let mut node = Dictionary::new();
            node.set("Type", Object::Name(b"Pages".to_vec()));
            node.set("Parent", Object::Reference(current_parent));
            node.set("Kids", vec![Object::Reference(kid)]);
            node.set("Count", 1);
            doc.objects.insert(node_id, Object::Dictionary(node));
            current_parent = node_id;
        }

        let mut deep_page = Dictionary::new();
        deep_page.set("Type", Object::Name(b"Page".to_vec()));
        deep_page.set("Parent", Object::Reference(current_parent));
        deep_page.set("MediaBox", vec![0.into(), 0.into(), 300.into(), 400.into()]);
        doc.objects
            .insert(deep_page_id, Object::Dictionary(deep_page));

        let mut root_pages = Dictionary::new();
        root_pages.set("Type", Object::Name(b"Pages".to_vec()));
        root_pages.set(
            "Kids",
            vec![
                Object::Reference(shallow_page_id),
                Object::Reference(first_chain_id.unwrap()),
            ],
        );
        root_pages.set("Count", 2);
        doc.objects
            .insert(root_pages_id, Object::Dictionary(root_pages));

        let mut catalog = Dictionary::new();
        catalog.set("Type", Object::Name(b"Catalog".to_vec()));
        catalog.set("Pages", Object::Reference(root_pages_id));
        doc.objects.insert(catalog_id, Object::Dictionary(catalog));
        doc.trailer.set("Root", Object::Reference(catalog_id));

        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();

        let merged_bytes = merge_pdfs(&[&bytes]).unwrap();
        let merged = Document::load_mem(&merged_bytes).unwrap();
        assert_eq!(merged.get_pages().len(), 2);
    }
}
