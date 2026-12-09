use std::alloc::{Layout, alloc, dealloc};
use std::collections::{BTreeMap, HashSet};
use std::slice;

use lopdf::xref::XrefEntry;
use lopdf::{Document, Object, ObjectId};

pub use local_pdf_merge::{
    MergeError, merge_pdfs, pdf_merge_alloc, pdf_merge_dealloc, pdf_merge_run,
};
pub use local_pdf_size_analyzer::{
    size_analyzer_alloc, size_analyzer_dealloc, size_analyzer_run,
};

#[derive(Debug)]
pub enum RotateError {
    Unsupported(&'static str),
    Invalid(String),
}

const STATUS_OK: i32 = 0;
const STATUS_INVALID: i32 = 1;
const STATUS_UNSUPPORTED: i32 = 2;

pub fn rotate_pdf_right_angle(input: &[u8], degrees: i32) -> Result<Vec<u8>, RotateError> {
    if degrees.rem_euclid(90) != 0 {
        return Err(RotateError::Unsupported(
            "only right-angle rotations (multiples of 90 degrees) are supported",
        ));
    }
    let delta = degrees.rem_euclid(360);
    let mut document = load_supported_document(input)?;
    let page_ids = collect_ordered_pages(&document)?;

    for page_id in page_ids {
        let current = effective_page_rotation(&document, page_id);
        let next = (current + delta).rem_euclid(360);
        let page_dict = document
            .get_dictionary_mut(page_id)
            .map_err(|_| RotateError::Invalid("page object is not a dictionary".to_string()))?;
        page_dict.set("Rotate", Object::Integer(next as i64));
    }

    let mut output = Vec::new();
    document
        .save_modern(&mut output)
        .map_err(|error| RotateError::Invalid(error.to_string()))?;
    Ok(output)
}

fn load_supported_document(input: &[u8]) -> Result<Document, RotateError> {
    if input.is_empty() {
        return Err(RotateError::Invalid("input PDF is empty".to_string()));
    }
    let document =
        Document::load_mem(input).map_err(|error| RotateError::Invalid(error.to_string()))?;
    if document.is_encrypted() || document.was_encrypted() || document.trailer.has(b"Encrypt") {
        return Err(RotateError::Unsupported(
            "encrypted PDFs are not supported by the Rust PDF rotator",
        ));
    }
    if document.xref_section_count != 1 || document.xref_recovery.is_some() {
        return Err(RotateError::Unsupported(
            "incremental updates, multi-xref linearized PDFs, and repaired cross-reference data are not supported by the Rust PDF rotator",
        ));
    }
    if !object_accounting_is_complete(&document.reference_table, &document.objects) {
        return Err(RotateError::Unsupported(
            "cross-reference entries do not match the loaded objects",
        ));
    }
    Ok(document)
}

fn resolve_object<'a>(document: &'a Document, object: &'a Object) -> &'a Object {
    match object {
        Object::Reference(id) => document.objects.get(id).unwrap_or(object),
        _ => object,
    }
}

fn effective_page_rotation(document: &Document, page_id: ObjectId) -> i32 {
    let mut visited = HashSet::new();
    let mut current_id = Some(page_id);
    while let Some(id) = current_id {
        if !visited.insert(id) {
            break;
        }
        let Some(Object::Dictionary(dict)) = document.objects.get(&id) else {
            break;
        };
        if let Ok(value) = dict.get(b"Rotate") {
            let resolved = resolve_object(document, value);
            if !matches!(resolved, Object::Null)
                && let Ok(angle) = resolved.as_i64()
            {
                return (angle as i32).rem_euclid(360);
            }
        }
        current_id = dict.get(b"Parent").ok().and_then(|o| o.as_reference().ok());
    }
    0
}

fn collect_ordered_pages(document: &Document) -> Result<Vec<ObjectId>, RotateError> {
    let catalog = document
        .catalog()
        .map_err(|_| RotateError::Invalid("input PDF is missing a valid catalog".to_string()))?;
    let root_pages_id = catalog
        .get(b"Pages")
        .and_then(|o| o.as_reference())
        .map_err(|_| RotateError::Invalid("input PDF catalog is missing /Pages".to_string()))?;
    let root_pages_dict = document
        .objects
        .get(&root_pages_id)
        .and_then(|o| o.as_dict().ok())
        .ok_or_else(|| RotateError::Invalid("input PDF /Pages root is invalid".to_string()))?;
    let declared_count = root_pages_dict
        .get(b"Count")
        .ok()
        .and_then(|o| resolve_object(document, o).as_i64().ok())
        .filter(|&count| count > 0)
        .ok_or_else(|| {
            RotateError::Invalid("input PDF /Pages root has missing or zero /Count".to_string())
        })? as usize;

    let mut ordered_pages = Vec::with_capacity(declared_count);
    let mut visited = HashSet::new();
    let mut stack = vec![root_pages_id];

    while let Some(node_id) = stack.pop() {
        if !visited.insert(node_id) {
            return Err(RotateError::Invalid(
                "input PDF page tree contains a cycle".to_string(),
            ));
        }
        let dict = document
            .objects
            .get(&node_id)
            .and_then(|o| o.as_dict().ok())
            .ok_or_else(|| {
                RotateError::Invalid("page tree node is missing or not a dictionary".to_string())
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
                        RotateError::Invalid("Pages node is missing /Kids array".to_string())
                    })?;
                for kid in kids.iter().rev() {
                    let kid_id = kid.as_reference().map_err(|_| {
                        RotateError::Invalid("Pages /Kids entry is not a reference".to_string())
                    })?;
                    stack.push(kid_id);
                }
            }
            _ => {
                return Err(RotateError::Invalid(
                    "page tree node has unexpected /Type".to_string(),
                ));
            }
        }
    }

    if ordered_pages.is_empty() || ordered_pages.len() != declared_count {
        return Err(RotateError::Unsupported(
            "input PDF page tree count does not match traversed pages",
        ));
    }
    Ok(ordered_pages)
}

fn object_accounting_is_complete(
    xref: &lopdf::xref::Xref,
    objects: &BTreeMap<ObjectId, Object>,
) -> bool {
    let mut expected_active = 0usize;
    for (&object_number, entry) in &xref.entries {
        match entry {
            XrefEntry::Free => {}
            XrefEntry::Normal { generation, .. } => {
                if !objects.contains_key(&(object_number, *generation)) {
                    return false;
                }
                expected_active += 1;
            }
            XrefEntry::Compressed { .. } => {
                if !objects.contains_key(&(object_number, 0)) {
                    return false;
                }
                expected_active += 1;
            }
            XrefEntry::UnusableFree => {}
        }
    }
    expected_active == objects.len()
}

#[unsafe(no_mangle)]
pub extern "C" fn pdf_rotate_alloc(length: usize) -> *mut u8 {
    let Ok(layout) = Layout::from_size_align(length.max(1), 8) else {
        return std::ptr::null_mut();
    };
    unsafe { alloc(layout) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_rotate_dealloc(pointer: *mut u8, length: usize) {
    if pointer.is_null() {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(length.max(1), 8) {
        unsafe { dealloc(pointer, layout) };
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_rotate_run(
    input_pointer: *const u8,
    input_length: usize,
    degrees: i32,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() || input_length == 0 {
        return STATUS_INVALID;
    }
    let input = unsafe { slice::from_raw_parts(input_pointer, input_length) };
    let output = match rotate_pdf_right_angle(input, degrees) {
        Ok(bytes) => bytes,
        Err(RotateError::Unsupported(_)) => return STATUS_UNSUPPORTED,
        Err(RotateError::Invalid(_)) => return STATUS_INVALID,
    };

    let output_len = output.len();
    let output_ptr = pdf_rotate_alloc(output_len);
    if output_ptr.is_null() {
        return STATUS_INVALID;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(output.as_ptr(), output_ptr, output_len);
        let descriptor = slice::from_raw_parts_mut(result_pointer, 8);
        descriptor[0..4].copy_from_slice(&(output_ptr as u32).to_le_bytes());
        descriptor[4..8].copy_from_slice(&(output_len as u32).to_le_bytes());
    }
    STATUS_OK
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::Dictionary;

    fn make_two_page_pdf(inherited_rotate: Option<i64>, page2_rotate: Option<i64>) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let catalog_id = doc.new_object_id();
        let pages_id = doc.new_object_id();
        let p1_id = doc.new_object_id();
        let p2_id = doc.new_object_id();

        let mut p1 = Dictionary::new();
        p1.set("Type", Object::Name(b"Page".to_vec()));
        p1.set("Parent", Object::Reference(pages_id));
        p1.set("MediaBox", vec![0.into(), 0.into(), 300.into(), 400.into()]);
        doc.objects.insert(p1_id, Object::Dictionary(p1));

        let mut p2 = Dictionary::new();
        p2.set("Type", Object::Name(b"Page".to_vec()));
        p2.set("Parent", Object::Reference(pages_id));
        p2.set("MediaBox", vec![0.into(), 0.into(), 300.into(), 400.into()]);
        if let Some(rot) = page2_rotate {
            p2.set("Rotate", Object::Integer(rot));
        }
        doc.objects.insert(p2_id, Object::Dictionary(p2));

        let mut pages = Dictionary::new();
        pages.set("Type", Object::Name(b"Pages".to_vec()));
        pages.set(
            "Kids",
            vec![Object::Reference(p1_id), Object::Reference(p2_id)],
        );
        pages.set("Count", 2);
        if let Some(rot) = inherited_rotate {
            pages.set("Rotate", Object::Integer(rot));
        }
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
    fn rotates_pages_preserving_inherited_and_explicit_angles() {
        let input = make_two_page_pdf(Some(90), Some(180));
        let rotated = rotate_pdf_right_angle(&input, 90).unwrap();
        let doc = Document::load_mem(&rotated).unwrap();
        let pages = doc.get_pages();
        assert_eq!(pages.len(), 2);
        assert_eq!(
            doc.get_dictionary(*pages.get(&1).unwrap())
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            180
        );
        assert_eq!(
            doc.get_dictionary(*pages.get(&2).unwrap())
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            270
        );
    }

    #[test]
    fn rejects_non_right_angle_rotation() {
        let input = make_two_page_pdf(None, None);
        assert!(matches!(
            rotate_pdf_right_angle(&input, 45),
            Err(RotateError::Unsupported(_))
        ));
    }
}
