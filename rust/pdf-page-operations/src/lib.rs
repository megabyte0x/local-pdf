use std::collections::HashSet;
use std::ptr;

use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

const INHERITABLE_PAGE_ATTRIBUTES: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];
const MAX_PAGE_CONTENT_BYTES: usize = 256 * 1024 * 1024;

fn load_document(bytes: &[u8]) -> Result<Document, String> {
    let document = Document::load_mem(bytes).map_err(|error| error.to_string())?;
    if document.is_encrypted() || document.was_encrypted() {
        return Err("Encrypted PDFs are unsupported; provide decrypted input bytes.".to_owned());
    }
    if document.xref_section_count > 1 || document.xref_recovery.is_some() {
        return Err(
            "Incremental updates and repaired cross-reference data are unsupported by the page operations candidate."
                .to_owned(),
        );
    }
    Ok(document)
}

pub fn split_pdf_pages(bytes: &[u8], page_indices: &[u32]) -> Result<Vec<u8>, String> {
    let mut document = load_document(bytes)?;
    let source_pages: Vec<ObjectId> = document.get_pages().into_values().collect();
    if page_indices.is_empty() {
        return Err("At least one page must be selected.".to_owned());
    }

    let mut selected_indices = HashSet::with_capacity(page_indices.len());
    let mut selected_pages = Vec::with_capacity(page_indices.len());
    for index in page_indices {
        let index = *index as usize;
        let Some(page_id) = source_pages.get(index).copied() else {
            return Err("A selected page is outside the document.".to_owned());
        };
        if !selected_indices.insert(index) {
            return Err("A page cannot be selected more than once.".to_owned());
        }
        selected_pages.push(page_id);
    }

    let ordered_selection = page_indices.windows(2).all(|pair| pair[0] < pair[1]);
    let inherited_attributes = if ordered_selection {
        Vec::new()
    } else {
        selected_pages
            .iter()
            .map(|page_id| {
                INHERITABLE_PAGE_ATTRIBUTES
                    .iter()
                    .filter_map(|key| {
                        inherited_page_attribute(&document, *page_id, key)
                            .map(|value| (key.to_vec(), value))
                    })
                    .collect()
            })
            .collect()
    };

    let excluded_pages: Vec<u32> = (0..source_pages.len())
        .filter(|index| !selected_indices.contains(index))
        .map(|index| index as u32 + 1)
        .collect();
    document.delete_pages(&excluded_pages);

    if !ordered_selection {
        reorder_pages(&mut document, &selected_pages, inherited_attributes)?;
    }
    prune_unreferenced_xobjects(&mut document, &selected_pages);
    document.prune_objects();
    save_document(document)
}

pub fn rotate_pdf_pages(bytes: &[u8], rotations: &[i32]) -> Result<Vec<u8>, String> {
    let mut document = load_document(bytes)?;
    let pages: Vec<ObjectId> = document.get_pages().into_values().collect();

    for (index, page_id) in pages.iter().enumerate() {
        let adjustment = i64::from(rotations.get(index).copied().unwrap_or_default());
        let current = inherited_page_attribute(&document, *page_id, b"Rotate")
            .map(|value| rotation_value(&document, &value))
            .transpose()?
            .unwrap_or_default();
        let total = current
            .checked_add(adjustment)
            .ok_or_else(|| "The page rotation is out of range.".to_owned())?;
        if total % 90 == 0 {
            document
                .get_dictionary_mut(*page_id)
                .map_err(|error| error.to_string())?
                .set("Rotate", Object::Integer(total.rem_euclid(360)));
        } else {
            rotate_arbitrary_page(&mut document, *page_id, total, index)?;
        }
    }

    document.prune_objects();
    save_document(document)
}

fn inherited_page_attribute(document: &Document, page_id: ObjectId, key: &[u8]) -> Option<Object> {
    let mut current = Some(page_id);
    let mut seen = HashSet::new();

    while let Some(object_id) = current {
        if !seen.insert(object_id) {
            return None;
        }
        let dictionary = document.get_dictionary(object_id).ok()?;
        if let Ok(value) = dictionary.get(key) {
            return Some(value.clone());
        }
        current = dictionary
            .get(b"Parent")
            .and_then(Object::as_reference)
            .ok();
    }

    None
}

fn prune_unreferenced_xobjects(document: &mut Document, page_ids: &[ObjectId]) {
    for page_id in page_ids {
        let resources_value = {
            let Ok(page) = document.get_dictionary(*page_id) else {
                continue;
            };
            let Ok(Object::Dictionary(resources)) = page.get(b"Resources") else {
                continue;
            };
            Object::Dictionary(resources.clone())
        };
        let Some(used_names) = used_xobjects_for_page(document, *page_id, &resources_value) else {
            continue;
        };
        let Ok(mut resources) = object_dictionary(document, &resources_value) else {
            continue;
        };
        let Ok(xobject_value) = resources.get(b"XObject").cloned() else {
            continue;
        };
        let Ok(mut xobjects) = object_dictionary(document, &xobject_value) else {
            continue;
        };
        let unused_names: Vec<Vec<u8>> = xobjects
            .iter()
            .map(|(name, _)| name.clone())
            .filter(|name| !used_names.contains(name))
            .collect();
        if unused_names.is_empty() {
            continue;
        }
        for name in unused_names {
            xobjects.remove(&name);
        }
        resources.set("XObject", Object::Dictionary(xobjects));
        if let Ok(page) = document.get_dictionary_mut(*page_id) {
            page.set("Resources", Object::Dictionary(resources));
        }
    }
}

fn used_xobjects_for_page(
    document: &Document,
    page_id: ObjectId,
    resources_value: &Object,
) -> Option<HashSet<Vec<u8>>> {
    let content = document
        .get_page_content_with_limit(page_id, MAX_PAGE_CONTENT_BYTES)
        .ok()?;
    let content = Content::decode(&content).ok()?;
    let mut names = HashSet::new();
    for operation in content.operations {
        if operation.operator != "Do" {
            continue;
        }
        let Some(Object::Name(name)) = operation.operands.first() else {
            return None;
        };
        names.insert(name.clone());
    }
    if names.is_empty() {
        return Some(names);
    }

    let resources = object_dictionary(document, resources_value).ok()?;
    let xobjects = object_dictionary(document, resources.get(b"XObject").ok()?).ok()?;
    for name in &names {
        let object = xobjects.get(name).ok()?;
        let (_, object) = document.dereference(object).ok()?;
        if let Ok(stream) = object.as_stream() {
            let is_form = stream
                .dict
                .get(b"Subtype")
                .and_then(Object::as_name)
                .map(|name| name == b"Form")
                .unwrap_or(false);
            if is_form && stream.dict.get(b"Resources").is_err() {
                return None;
            }
        }
    }

    Some(names)
}

fn rotation_value(document: &Document, value: &Object) -> Result<i64, String> {
    let (_, value) = document
        .dereference(value)
        .map_err(|error| error.to_string())?;
    match value {
        Object::Integer(angle) => Ok(*angle),
        _ => Err("The PDF contains an invalid page rotation.".to_owned()),
    }
}

fn page_has_annotations(document: &Document, page_id: ObjectId) -> Result<bool, String> {
    let page = document
        .get_dictionary(page_id)
        .map_err(|error| error.to_string())?;
    let Ok(value) = page.get(b"Annots") else {
        return Ok(false);
    };
    let (_, value) = document
        .dereference(value)
        .map_err(|error| error.to_string())?;
    let annotations = value.as_array().map_err(|error| error.to_string())?;
    Ok(!annotations.is_empty())
}

fn rotate_arbitrary_page(
    document: &mut Document,
    page_id: ObjectId,
    angle: i64,
    page_index: usize,
) -> Result<(), String> {
    if page_has_annotations(document, page_id)? {
        return Err(
            "Arbitrary-angle rotation is unsupported for pages with annotations.".to_owned(),
        );
    }
    let [left, bottom, right, top] = page_box(document, page_id)?;
    let width = right - left;
    let height = top - bottom;
    if width <= 0.0 || height <= 0.0 {
        return Err("The PDF contains an invalid page box.".to_owned());
    }

    let resources = inherited_page_attribute(document, page_id, b"Resources")
        .map(|value| object_dictionary(document, &value))
        .transpose()?
        .unwrap_or_else(Dictionary::new);
    let mut resources = resources;
    let mut xobjects = resources
        .get(b"XObject")
        .ok()
        .map(|value| object_dictionary(document, value))
        .transpose()?
        .unwrap_or_else(Dictionary::new);
    let mut suffix = page_index;
    let resource_name = loop {
        let candidate = format!("LocalPdfRotate{suffix}");
        if !xobjects.has(candidate.as_bytes()) {
            break candidate;
        }
        suffix = suffix
            .checked_add(1)
            .ok_or_else(|| "Unable to allocate a page resource name.".to_owned())?;
    };

    let mut form = Dictionary::new();
    form.set("Type", Object::Name(b"XObject".to_vec()));
    form.set("Subtype", Object::Name(b"Form".to_vec()));
    form.set("FormType", Object::Integer(1));
    form.set(
        "BBox",
        vec![left.into(), bottom.into(), right.into(), top.into()],
    );
    form.set(
        "Matrix",
        vec![
            1.into(),
            0.into(),
            0.into(),
            1.into(),
            (-left).into(),
            (-bottom).into(),
        ],
    );
    form.set("Resources", Object::Dictionary(resources.clone()));
    let page_content = document
        .get_page_content_with_limit(page_id, MAX_PAGE_CONTENT_BYTES)
        .map_err(|error| error.to_string())?;
    let form_id = document.new_object_id();
    document
        .objects
        .insert(form_id, Object::Stream(Stream::new(form, page_content)));
    xobjects.set(
        resource_name.as_bytes().to_vec(),
        Object::Reference(form_id),
    );
    resources.set("XObject", Object::Dictionary(xobjects));

    let angle = angle.rem_euclid(360) as f64 * std::f64::consts::PI / 180.0;
    let (sin, cos) = angle.sin_cos();
    let new_width = width * cos.abs() + height * sin.abs();
    let new_height = width * sin.abs() + height * cos.abs();
    if !new_width.is_finite()
        || !new_height.is_finite()
        || new_width > f64::from(f32::MAX)
        || new_height > f64::from(f32::MAX)
    {
        return Err("The rotated page dimensions are out of range.".to_owned());
    }
    let x = new_width / 2.0 - (width / 2.0 * cos - height / 2.0 * sin);
    let y = new_height / 2.0 - (width / 2.0 * sin + height / 2.0 * cos);
    let content = format!(
        "q\n{} {} {} {} {} {} cm\n/{resource_name} Do\nQ\n",
        pdf_number(cos),
        pdf_number(sin),
        pdf_number(-sin),
        pdf_number(cos),
        pdf_number(x),
        pdf_number(y)
    );
    let content_id = document.add_object(Object::Stream(Stream::new(
        Dictionary::new(),
        content.into_bytes(),
    )));
    let page_box = vec![0.0.into(), 0.0.into(), new_width.into(), new_height.into()];
    let page = document
        .get_dictionary_mut(page_id)
        .map_err(|error| error.to_string())?;
    page.set("Resources", Object::Dictionary(resources));
    page.set("Contents", Object::Reference(content_id));
    page.set("MediaBox", page_box.clone());
    page.set("CropBox", page_box);
    page.set("Rotate", Object::Integer(0));
    page.remove(b"BleedBox");
    page.remove(b"TrimBox");
    page.remove(b"ArtBox");
    Ok(())
}

fn object_dictionary(document: &Document, value: &Object) -> Result<Dictionary, String> {
    let (_, value) = document
        .dereference(value)
        .map_err(|error| error.to_string())?;
    value
        .as_dict()
        .map(|dictionary| dictionary.clone())
        .map_err(|error| error.to_string())
}

fn page_box(document: &Document, page_id: ObjectId) -> Result<[f64; 4], String> {
    let box_object = inherited_page_attribute(document, page_id, b"CropBox")
        .or_else(|| inherited_page_attribute(document, page_id, b"MediaBox"))
        .ok_or_else(|| "The PDF page has no box.".to_owned())?;
    let (_, box_object) = document
        .dereference(&box_object)
        .map_err(|error| error.to_string())?;
    let values = box_object.as_array().map_err(|error| error.to_string())?;
    if values.len() != 4 {
        return Err("The PDF contains an invalid page box.".to_owned());
    }
    let mut bounds = [0.0; 4];
    for (index, value) in values.iter().enumerate() {
        bounds[index] = f64::from(value.as_float().map_err(|error| error.to_string())?);
    }
    if bounds.iter().any(|value| !value.is_finite()) {
        return Err("The PDF contains an invalid page box.".to_owned());
    }
    Ok(bounds)
}

fn pdf_number(value: f64) -> String {
    if value.abs() < 0.0000000001 {
        return "0".to_owned();
    }
    let mut text = format!("{value:.10}");
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    text
}

fn reorder_pages(
    document: &mut Document,
    selected_pages: &[ObjectId],
    inherited_attributes: Vec<Vec<(Vec<u8>, Object)>>,
) -> Result<(), String> {
    let page_tree_id = document
        .catalog()
        .and_then(|catalog| catalog.get(b"Pages"))
        .and_then(Object::as_reference)
        .map_err(|error| error.to_string())?;

    for (page_id, attributes) in selected_pages.iter().zip(inherited_attributes) {
        let page = document
            .get_dictionary_mut(*page_id)
            .map_err(|error| error.to_string())?;
        for (key, value) in attributes {
            if page.get(&key).is_err() {
                page.set(key, value);
            }
        }
        page.set("Parent", Object::Reference(page_tree_id));
    }

    let page_tree = document
        .get_dictionary_mut(page_tree_id)
        .map_err(|error| error.to_string())?;
    page_tree.set(
        "Kids",
        selected_pages
            .iter()
            .copied()
            .map(Object::Reference)
            .collect::<Vec<_>>(),
    );
    page_tree.set("Count", Object::Integer(selected_pages.len() as i64));
    page_tree.remove(b"Parent");
    Ok(())
}

fn save_document(mut document: Document) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    document.compress();
    document
        .save_to(&mut output)
        .map_err(|error| error.to_string())?;
    Ok(output)
}

#[repr(C)]
struct OperationOutput {
    pointer: *mut u8,
    length: usize,
}

#[unsafe(no_mangle)]
pub extern "C" fn page_ops_alloc(length: usize) -> *mut u8 {
    Box::into_raw(vec![0_u8; length].into_boxed_slice()) as *mut u8
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn page_ops_dealloc(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        let slice = ptr::slice_from_raw_parts_mut(pointer, length);
        drop(unsafe { Box::from_raw(slice) });
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn page_ops_split_run(
    input_pointer: *const u8,
    input_length: usize,
    indices_pointer: *const u8,
    indices_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || indices_pointer.is_null() || result_pointer.is_null() {
        return 1;
    }
    let input = unsafe { std::slice::from_raw_parts(input_pointer, input_length) };
    let Some(indices_byte_length) = indices_length.checked_mul(4) else {
        return 1;
    };
    let indices_bytes = unsafe { std::slice::from_raw_parts(indices_pointer, indices_byte_length) };
    let indices: Vec<u32> = indices_bytes
        .chunks_exact(4)
        .map(|value| u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
        .collect();
    let Ok(output) = split_pdf_pages(input, &indices) else {
        return 2;
    };
    write_output(output, result_pointer);
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn page_ops_rotate_run(
    input_pointer: *const u8,
    input_length: usize,
    rotations_pointer: *const u8,
    rotations_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() {
        return 1;
    }
    if rotations_length > 0 && rotations_pointer.is_null() {
        return 1;
    }
    let input = unsafe { std::slice::from_raw_parts(input_pointer, input_length) };
    let Some(rotations_byte_length) = rotations_length.checked_mul(4) else {
        return 1;
    };
    let rotations_bytes = if rotations_length == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(rotations_pointer, rotations_byte_length) }
    };
    let rotations: Vec<i32> = rotations_bytes
        .chunks_exact(4)
        .map(|value| i32::from_le_bytes([value[0], value[1], value[2], value[3]]))
        .collect();
    let Ok(output) = rotate_pdf_pages(input, &rotations) else {
        return 2;
    };
    write_output(output, result_pointer);
    0
}

fn write_output(output: Vec<u8>, result_pointer: *mut u8) {
    let mut output = output.into_boxed_slice();
    let result = OperationOutput {
        pointer: output.as_mut_ptr(),
        length: output.len(),
    };
    std::mem::forget(output);
    unsafe { ptr::write_unaligned(result_pointer.cast::<OperationOutput>(), result) };
}

#[cfg(test)]
mod tests {
    use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

    use super::{rotate_pdf_pages, split_pdf_pages};

    fn fixture() -> (Vec<u8>, Vec<ObjectId>) {
        let mut document = Document::with_version("1.7");
        let catalog_id = document.new_object_id();
        let pages_id = document.new_object_id();
        let nested_pages_id = document.new_object_id();
        let outlines_id = document.new_object_id();
        let outline_id = document.new_object_id();
        let page_ids: Vec<ObjectId> = (0..4).map(|_| document.new_object_id()).collect();
        let content_ids: Vec<ObjectId> = (0..4).map(|_| document.new_object_id()).collect();

        for (index, content_id) in content_ids.iter().enumerate() {
            let content = format!("q Q\n% Page {}", index + 1);
            document.objects.insert(
                *content_id,
                Object::Stream(Stream::new(Dictionary::new(), content.into_bytes())),
            );
        }

        let resources = Object::Dictionary(Dictionary::new());
        let mut root_pages = Dictionary::new();
        root_pages.set("Type", Object::Name(b"Pages".to_vec()));
        root_pages.set(
            "Kids",
            vec![
                Object::Reference(nested_pages_id),
                Object::Reference(page_ids[2]),
                Object::Reference(page_ids[3]),
            ],
        );
        root_pages.set("Count", 4);
        root_pages.set("MediaBox", vec![0.into(), 0.into(), 200.into(), 300.into()]);
        root_pages.set("Rotate", 0);
        root_pages.set("Resources", resources.clone());
        document
            .objects
            .insert(pages_id, Object::Dictionary(root_pages));

        let mut nested_pages = Dictionary::new();
        nested_pages.set("Type", Object::Name(b"Pages".to_vec()));
        nested_pages.set("Parent", Object::Reference(pages_id));
        nested_pages.set(
            "Kids",
            vec![
                Object::Reference(page_ids[0]),
                Object::Reference(page_ids[1]),
            ],
        );
        nested_pages.set("Count", 2);
        nested_pages.set("MediaBox", vec![0.into(), 0.into(), 100.into(), 200.into()]);
        nested_pages.set("Rotate", 90);
        nested_pages.set("Resources", resources);
        document
            .objects
            .insert(nested_pages_id, Object::Dictionary(nested_pages));

        for index in 0..4 {
            let parent = if index < 2 { nested_pages_id } else { pages_id };
            let mut page = Dictionary::new();
            page.set("Type", Object::Name(b"Page".to_vec()));
            page.set("Parent", Object::Reference(parent));
            page.set("Contents", Object::Reference(content_ids[index]));
            document
                .objects
                .insert(page_ids[index], Object::Dictionary(page));
        }

        let mut outline = Dictionary::new();
        outline.set("Title", Object::string_literal("Chapter One"));
        outline.set("Parent", Object::Reference(outlines_id));
        outline.set(
            "Dest",
            vec![
                Object::Reference(page_ids[0]),
                Object::Name(b"Fit".to_vec()),
            ],
        );
        document
            .objects
            .insert(outline_id, Object::Dictionary(outline));

        let mut outlines = Dictionary::new();
        outlines.set("Type", Object::Name(b"Outlines".to_vec()));
        outlines.set("First", Object::Reference(outline_id));
        outlines.set("Last", Object::Reference(outline_id));
        outlines.set("Count", 1);
        document
            .objects
            .insert(outlines_id, Object::Dictionary(outlines));

        let mut catalog = Dictionary::new();
        catalog.set("Type", Object::Name(b"Catalog".to_vec()));
        catalog.set("Pages", Object::Reference(pages_id));
        catalog.set("Outlines", Object::Reference(outlines_id));
        document
            .objects
            .insert(catalog_id, Object::Dictionary(catalog));
        document.trailer.set("Root", Object::Reference(catalog_id));

        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        (bytes, page_ids)
    }

    fn resource_fixture() -> (Vec<u8>, Vec<ObjectId>) {
        let (source, page_ids) = fixture();
        let mut document = Document::load_mem(&source).unwrap();
        let mut xobjects = Dictionary::new();

        for (index, page_id) in page_ids.iter().enumerate() {
            let mut image = Dictionary::new();
            image.set("Type", Object::Name(b"XObject".to_vec()));
            image.set("Subtype", Object::Name(b"Image".to_vec()));
            image.set("Width", Object::Integer(1));
            image.set("Height", Object::Integer(1));
            image.set("ColorSpace", Object::Name(b"DeviceGray".to_vec()));
            image.set("BitsPerComponent", Object::Integer(8));
            let image_id =
                document.add_object(Object::Stream(Stream::new(image, vec![index as u8])));
            xobjects.set(
                format!("Image{index}").into_bytes(),
                Object::Reference(image_id),
            );

            let content_id = document.add_object(Object::Stream(Stream::new(
                Dictionary::new(),
                format!("q /Image{index} Do Q\n").into_bytes(),
            )));
            document
                .get_dictionary_mut(*page_id)
                .unwrap()
                .set("Contents", Object::Reference(content_id));
        }

        let mut resources = Dictionary::new();
        resources.set("XObject", Object::Dictionary(xobjects));
        for page_id in &page_ids {
            document
                .get_dictionary_mut(*page_id)
                .unwrap()
                .set("Resources", Object::Dictionary(resources.clone()));
        }

        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        (bytes, page_ids)
    }

    fn shared_form_resource_fixture() -> (Vec<u8>, ObjectId, ObjectId, ObjectId) {
        let (source, page_ids) = fixture();
        let mut document = Document::load_mem(&source).unwrap();
        let mut image = Dictionary::new();
        image.set("Type", Object::Name(b"XObject".to_vec()));
        image.set("Subtype", Object::Name(b"Image".to_vec()));
        image.set("Width", Object::Integer(1));
        image.set("Height", Object::Integer(1));
        image.set("ColorSpace", Object::Name(b"DeviceGray".to_vec()));
        image.set("BitsPerComponent", Object::Integer(8));
        let image_id = document.add_object(Object::Stream(Stream::new(image, vec![0])));

        let resources_id = document.new_object_id();
        let form_id = document.new_object_id();
        let mut xobjects = Dictionary::new();
        xobjects.set("Image0", Object::Reference(image_id));
        xobjects.set("Image1", Object::Reference(image_id));
        let mut resources = Dictionary::new();
        resources.set("XObject", Object::Dictionary(xobjects));
        document
            .objects
            .insert(resources_id, Object::Dictionary(resources));

        let mut form = Dictionary::new();
        form.set("Type", Object::Name(b"XObject".to_vec()));
        form.set("Subtype", Object::Name(b"Form".to_vec()));
        form.set("FormType", Object::Integer(1));
        form.set("BBox", vec![0.into(), 0.into(), 100.into(), 200.into()]);
        form.set("Resources", Object::Reference(resources_id));
        document.objects.insert(
            form_id,
            Object::Stream(Stream::new(form, b"q /Image1 Do Q\n".to_vec())),
        );

        let content_id = document.add_object(Object::Stream(Stream::new(
            Dictionary::new(),
            b"q /Image0 Do Q\n".to_vec(),
        )));
        let page = document.get_dictionary_mut(page_ids[0]).unwrap();
        page.set("Resources", Object::Reference(resources_id));
        page.set("Contents", Object::Reference(content_id));
        let catalog_id = document
            .trailer
            .get(b"Root")
            .unwrap()
            .as_reference()
            .unwrap();
        document
            .get_dictionary_mut(catalog_id)
            .unwrap()
            .set("FixtureForm", Object::Reference(form_id));

        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        (bytes, page_ids[0], resources_id, form_id)
    }

    fn page_media_box(document: &Document, page_id: ObjectId) -> Vec<i64> {
        let value = super::inherited_page_attribute(document, page_id, b"MediaBox").unwrap();
        let (_, value) = document.dereference(&value).unwrap();
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_i64().unwrap())
            .collect()
    }

    fn page_media_box_floats(document: &Document, page_id: ObjectId) -> Vec<f64> {
        document
            .get_dictionary(page_id)
            .unwrap()
            .get(b"MediaBox")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|value| f64::from(value.as_float().unwrap()))
            .collect()
    }

    #[test]
    fn split_keeps_requested_order_inherited_attributes_contents_and_outlines() {
        let (source, page_ids) = fixture();
        let output = split_pdf_pages(&source, &[2, 0]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        let output_pages: Vec<ObjectId> = document.get_pages().into_values().collect();

        assert_eq!(output_pages, vec![page_ids[2], page_ids[0]]);
        assert_eq!(
            page_media_box(&document, output_pages[0]),
            vec![0, 0, 200, 300]
        );
        assert_eq!(
            page_media_box(&document, output_pages[1]),
            vec![0, 0, 100, 200]
        );
        assert_eq!(
            document
                .get_dictionary(output_pages[0])
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            0
        );
        assert_eq!(
            document
                .get_dictionary(output_pages[1])
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            90
        );
        assert!(
            String::from_utf8_lossy(&document.get_page_content(output_pages[0])).contains("Page 3")
        );
        assert!(
            String::from_utf8_lossy(&document.get_page_content(output_pages[1])).contains("Page 1")
        );
        assert!(document.catalog().unwrap().get(b"Outlines").is_ok());
    }

    #[test]
    fn split_prunes_unused_page_local_image_resources_without_changing_content() {
        let (source, page_ids) = resource_fixture();
        let output = split_pdf_pages(&source, &[0, 2]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        let output_pages: Vec<ObjectId> = document.get_pages().into_values().collect();

        assert_eq!(output_pages, vec![page_ids[0], page_ids[2]]);
        for (page_id, index) in output_pages.iter().zip([0, 2]) {
            let resources =
                super::inherited_page_attribute(&document, *page_id, b"Resources").unwrap();
            let resources = super::object_dictionary(&document, &resources).unwrap();
            let xobjects =
                super::object_dictionary(&document, resources.get(b"XObject").unwrap()).unwrap();
            assert_eq!(
                xobjects
                    .iter()
                    .map(|(name, _)| name.clone())
                    .collect::<Vec<_>>(),
                vec![format!("Image{index}").into_bytes()]
            );
            assert!(
                String::from_utf8_lossy(&document.get_page_content(*page_id))
                    .contains(&format!("/Image{index} Do"))
            );
        }
    }

    #[test]
    fn split_preserves_indirect_resources_shared_with_a_form() {
        let (source, _, resources_id, form_id) = shared_form_resource_fixture();
        let output = split_pdf_pages(&source, &[0]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        let page_id = document.get_pages().into_values().next().unwrap();
        let resources = super::inherited_page_attribute(&document, page_id, b"Resources").unwrap();
        assert_eq!(resources.as_reference().unwrap(), resources_id);
        let resources = super::object_dictionary(&document, &resources).unwrap();
        let xobjects =
            super::object_dictionary(&document, resources.get(b"XObject").unwrap()).unwrap();
        assert!(xobjects.has(b"Image0"));
        assert!(xobjects.has(b"Image1"));

        let form = document.get_object(form_id).unwrap().as_stream().unwrap();
        assert!(String::from_utf8_lossy(&form.content).contains("/Image1 Do"));
        assert_eq!(
            form.dict.get(b"Resources").unwrap().as_reference().unwrap(),
            resources_id
        );
    }

    #[test]
    fn split_in_order_retains_the_original_page_tree() {
        let (source, page_ids) = fixture();
        let output = split_pdf_pages(&source, &[0, 2]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        let output_pages: Vec<ObjectId> = document.get_pages().into_values().collect();

        assert_eq!(output_pages, vec![page_ids[0], page_ids[2]]);
        assert_eq!(document.get_pages().len(), 2);
        assert_eq!(
            page_media_box(&document, output_pages[0]),
            vec![0, 0, 100, 200]
        );
        assert_eq!(
            page_media_box(&document, output_pages[1]),
            vec![0, 0, 200, 300]
        );
    }

    #[test]
    fn single_page_split_produces_a_valid_one_page_document() {
        let (source, page_ids) = fixture();
        let output = split_pdf_pages(&source, &[3]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        let output_pages: Vec<ObjectId> = document.get_pages().into_values().collect();

        assert_eq!(output_pages, vec![page_ids[3]]);
        assert_eq!(
            page_media_box(&document, output_pages[0]),
            vec![0, 0, 200, 300]
        );
        assert!(
            String::from_utf8_lossy(&document.get_page_content(output_pages[0])).contains("Page 4")
        );
    }

    #[test]
    fn rotation_preserves_pages_and_applies_inherited_rotations() {
        let (source, page_ids) = fixture();
        let output = rotate_pdf_pages(&source, &[90, -90, 180, 0]).unwrap();
        let document = Document::load_mem(&output).unwrap();

        assert_eq!(document.get_pages().len(), 4);
        assert_eq!(
            document
                .get_dictionary(page_ids[0])
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            180
        );
        assert_eq!(
            document
                .get_dictionary(page_ids[1])
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            0
        );
        assert_eq!(
            document
                .get_dictionary(page_ids[2])
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            180
        );
        assert_eq!(
            document
                .get_dictionary(page_ids[3])
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            0
        );
        assert!(
            String::from_utf8_lossy(&document.get_page_content(page_ids[0])).contains("Page 1")
        );
        assert!(document.catalog().unwrap().get(b"Outlines").is_ok());
    }

    #[test]
    fn arbitrary_rotation_rejects_annotations_and_right_angles_preserve_them() {
        let (source, page_ids) = fixture();
        let mut source_document = Document::load_mem(&source).unwrap();
        let mut annotation = Dictionary::new();
        annotation.set("Type", Object::Name(b"Annot".to_vec()));
        annotation.set("Subtype", Object::Name(b"Text".to_vec()));
        annotation.set("Rect", vec![0.into(), 0.into(), 10.into(), 10.into()]);
        let annotation_id = source_document.add_object(Object::Dictionary(annotation));
        source_document
            .get_dictionary_mut(page_ids[2])
            .unwrap()
            .set("Annots", vec![Object::Reference(annotation_id)]);
        let mut source = Vec::new();
        source_document.save_to(&mut source).unwrap();

        assert!(rotate_pdf_pages(&source, &[0, 0, 45]).is_err());

        let output = rotate_pdf_pages(&source, &[0, 0, 90]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        assert_eq!(
            document
                .get_dictionary(page_ids[2])
                .unwrap()
                .get(b"Annots")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn arbitrary_rotation_transforms_page_contents_and_resizes_the_page() {
        let (source, page_ids) = fixture();
        let mut source_document = Document::load_mem(&source).unwrap();
        let parent_id = source_document
            .get_dictionary(page_ids[2])
            .unwrap()
            .get(b"Parent")
            .unwrap()
            .as_reference()
            .unwrap();
        source_document.get_dictionary_mut(parent_id).unwrap().set(
            "MediaBox",
            vec![10.into(), 20.into(), 210.into(), 320.into()],
        );
        let mut source = Vec::new();
        source_document.save_to(&mut source).unwrap();
        let output = rotate_pdf_pages(&source, &[0, 0, 45]).unwrap();
        let document = Document::load_mem(&output).unwrap();
        let page = document.get_dictionary(page_ids[2]).unwrap();
        let media_box = page_media_box_floats(&document, page_ids[2]);
        let expected_size =
            200.0 * std::f64::consts::FRAC_1_SQRT_2 + 300.0 * std::f64::consts::FRAC_1_SQRT_2;

        assert!((media_box[2] - expected_size).abs() < 0.01);
        assert!((media_box[3] - expected_size).abs() < 0.01);
        assert_eq!(page.get(b"Rotate").unwrap().as_i64().unwrap(), 0);
        assert!(String::from_utf8_lossy(&document.get_page_content(page_ids[2])).contains("Do"));

        let resources = page.get(b"Resources").unwrap().as_dict().unwrap();
        let xobjects = resources.get(b"XObject").unwrap().as_dict().unwrap();
        let form_id = xobjects
            .get(b"LocalPdfRotate2")
            .unwrap()
            .as_reference()
            .unwrap();
        let form = document.get_object(form_id).unwrap().as_stream().unwrap();
        assert!(String::from_utf8_lossy(&form.content).contains("Page 3"));
        let form_box: Vec<f64> = form
            .dict
            .get(b"BBox")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|value| f64::from(value.as_float().unwrap()))
            .collect();
        assert_eq!(form_box, vec![10.0, 20.0, 210.0, 320.0]);
        let form_matrix: Vec<f64> = form
            .dict
            .get(b"Matrix")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|value| f64::from(value.as_float().unwrap()))
            .collect();
        assert_eq!(form_matrix, vec![1.0, 0.0, 0.0, 1.0, -10.0, -20.0]);
    }

    #[test]
    fn rejects_invalid_page_selections_and_malformed_inputs() {
        let (source, _) = fixture();
        assert!(split_pdf_pages(&source, &[]).is_err());
        assert!(split_pdf_pages(&source, &[4]).is_err());
        assert!(split_pdf_pages(&source, &[1, 1]).is_err());
        assert!(split_pdf_pages(b"not a PDF", &[0]).is_err());
        assert!(rotate_pdf_pages(b"not a PDF", &[45]).is_err());
    }
}
