use std::collections::HashSet;
use std::ptr;

use lopdf::{Document, Object, ObjectId};

fn load_document(bytes: &[u8]) -> Result<Document, String> {
    let document = Document::load_mem(bytes).map_err(|error| error.to_string())?;
    if document.is_encrypted() || document.was_encrypted() {
        return Err("Encrypted PDFs are unsupported; provide decrypted input bytes.".to_owned());
    }
    if document.xref_section_count > 1 || document.xref_recovery.is_some() {
        return Err(
            "Incremental updates and repaired cross-reference data are unsupported by the right-angle rotation candidate."
                .to_owned(),
        );
    }
    Ok(document)
}

pub fn rotate_pdf_pages(bytes: &[u8], rotations: &[i32]) -> Result<Vec<u8>, String> {
    if rotations.iter().any(|rotation| rotation % 90 != 0) {
        return Err("Only rotations in multiples of 90 degrees are supported.".to_owned());
    }

    let mut document = load_document(bytes)?;
    let pages: Vec<ObjectId> = document.get_pages().into_values().collect();

    for (index, page_id) in pages.iter().enumerate() {
        let current = inherited_page_attribute(&document, *page_id, b"Rotate")
            .map(|value| rotation_value(&document, &value))
            .transpose()?
            .unwrap_or_default();
        if current % 90 != 0 {
            return Err("The PDF contains a non-right-angle page rotation.".to_owned());
        }
        let adjustment = i64::from(rotations.get(index).copied().unwrap_or_default());
        let total = current
            .checked_add(adjustment)
            .ok_or_else(|| "The page rotation is out of range.".to_owned())?;
        document
            .get_dictionary_mut(*page_id)
            .map_err(|error| error.to_string())?
            .set("Rotate", Object::Integer(total.rem_euclid(360)));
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

fn rotation_value(document: &Document, value: &Object) -> Result<i64, String> {
    let (_, value) = document
        .dereference(value)
        .map_err(|error| error.to_string())?;
    match value {
        Object::Integer(angle) => Ok(*angle),
        _ => Err("The PDF contains an invalid page rotation.".to_owned()),
    }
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

    use super::rotate_pdf_pages;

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
    fn right_angle_rotation_preserves_annotations() {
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
    fn rejects_non_right_angle_rotation() {
        let (source, _) = fixture();
        assert!(
            rotate_pdf_pages(&source, &[45])
                .unwrap_err()
                .contains("multiples of 90")
        );
    }
}
