pub mod redaction;

use std::collections::{BTreeMap, HashSet};
use std::ptr;

use lopdf::xref::XrefEntry;
use lopdf::{Document, Object, ObjectId};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct SizeAnalysis {
    pub pages: u64,
    pub images: u64,
    pub fonts: u64,
    pub page_content: u64,
    pub metadata: u64,
    pub other_streams: u64,
}

pub fn analyze_pdf(bytes: &[u8]) -> Result<SizeAnalysis, lopdf::Error> {
    let document = Document::load_mem(bytes)?;
    if document.is_encrypted() || document.was_encrypted() {
        return Err(lopdf::Error::Unimplemented(
            "encrypted PDFs are not supported because stored stream lengths may differ from decrypted lengths",
        ));
    }
    if document.xref_section_count > 1 || document.xref_recovery.is_some() {
        return Err(lopdf::Error::Unimplemented(
            "incremental updates and repaired cross-reference data are not supported by the Rust size analyzer",
        ));
    }
    if !object_accounting_is_complete(&document.reference_table, &document.objects) {
        return Err(lopdf::Error::Unimplemented(
            "cross-reference entries do not match the loaded objects",
        ));
    }
    let pages = document.get_pages();
    let mut page_streams = HashSet::new();
    let mut fonts = HashSet::new();

    for page_id in pages.values() {
        let Some(Object::Dictionary(page)) = document.get_object(*page_id).ok() else {
            continue;
        };
        if let Ok(content) = page.get(b"Contents") {
            collect_references(content, &mut page_streams);
        }
    }

    for object in document.objects.values() {
        let Object::Dictionary(dictionary) = object else {
            continue;
        };
        for key in [b"FontFile".as_slice(), b"FontFile2", b"FontFile3"] {
            if let Ok(Object::Reference(reference)) = dictionary.get(key) {
                fonts.insert(*reference);
            }
        }
    }

    let mut analysis = SizeAnalysis {
        pages: pages.len() as u64,
        ..SizeAnalysis::default()
    };
    for (reference, object) in &document.objects {
        let Object::Stream(stream) = object else {
            continue;
        };
        let object_type = name_value(&stream.dict, b"Type");
        let subtype = name_value(&stream.dict, b"Subtype");
        if object_type == Some(b"ObjStm".as_slice()) || object_type == Some(b"XRef".as_slice()) {
            continue;
        }
        let total = if subtype == Some(b"Image".as_slice()) {
            &mut analysis.images
        } else if object_type == Some(b"Metadata".as_slice()) {
            &mut analysis.metadata
        } else if fonts.contains(reference) {
            &mut analysis.fonts
        } else if page_streams.contains(reference) {
            &mut analysis.page_content
        } else {
            &mut analysis.other_streams
        };
        *total += stream.content.len() as u64;
    }

    Ok(analysis)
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

fn name_value<'a>(dictionary: &'a lopdf::Dictionary, key: &[u8]) -> Option<&'a [u8]> {
    match dictionary.get(key).ok()? {
        Object::Name(value) => Some(value),
        _ => None,
    }
}

fn collect_references(object: &Object, references: &mut HashSet<ObjectId>) {
    match object {
        Object::Reference(reference) => {
            references.insert(*reference);
        }
        Object::Array(items) => {
            for item in items {
                if let Object::Reference(reference) = item {
                    references.insert(*reference);
                }
            }
        }
        _ => {}
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
struct WasmResult {
    values: [u64; 6],
}

#[unsafe(no_mangle)]
pub extern "C" fn size_analyzer_alloc(length: usize) -> *mut u8 {
    Box::into_raw(vec![0_u8; length].into_boxed_slice()) as *mut u8
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn size_analyzer_dealloc(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        let slice = ptr::slice_from_raw_parts_mut(pointer, length);
        drop(unsafe { Box::from_raw(slice) });
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn size_analyzer_run(
    input_pointer: *const u8,
    input_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() {
        return 1;
    }
    let input = unsafe { std::slice::from_raw_parts(input_pointer, input_length) };
    let analysis = match analyze_pdf(input) {
        Ok(analysis) => analysis,
        Err(lopdf::Error::Unimplemented(_)) => return 2,
        Err(_) => return 1,
    };
    let result = WasmResult {
        values: [
            analysis.pages,
            analysis.images,
            analysis.fonts,
            analysis.page_content,
            analysis.metadata,
            analysis.other_streams,
        ],
    };
    unsafe { ptr::write_unaligned(result_pointer.cast::<WasmResult>(), result) };
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn redaction_analyzer_alloc(length: usize) -> *mut u8 {
    Box::into_raw(vec![0_u8; length].into_boxed_slice()) as *mut u8
}

/// # Safety
/// pointer must be a live allocation returned by redaction_analyzer_alloc
/// for exactly length bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn redaction_analyzer_dealloc(pointer: *mut u8, length: usize) {
    if !pointer.is_null() {
        let slice = ptr::slice_from_raw_parts_mut(pointer, length);
        drop(unsafe { Box::from_raw(slice) });
    }
}

/// # Safety
/// input_pointer must reference input_length readable bytes. result_pointer
/// must be writable for 12 + 4 * item_count bytes, where item_count is the
/// little-endian item count in the input header.
/// The output is a little-endian u64 match count, a u32 item-index count, and
/// that many little-endian u32 item indexes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn redaction_analyzer_run(
    input_pointer: *const u8,
    input_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() {
        return 1;
    }
    let input = unsafe { std::slice::from_raw_parts(input_pointer, input_length) };
    let Some(items) = redaction::decode_items(input) else {
        return 1;
    };
    let analysis = redaction::analyze_text_items(&items);
    let Ok(item_count) = u32::try_from(analysis.item_indices.len()) else {
        return 1;
    };
    unsafe {
        ptr::write_unaligned(result_pointer.cast::<u64>(), analysis.match_count);
        ptr::write_unaligned(result_pointer.add(8).cast::<u32>(), item_count);
        for (index, item_index) in analysis.item_indices.iter().enumerate() {
            ptr::write_unaligned(
                result_pointer.add(12 + index * 4).cast::<u32>(),
                *item_index,
            );
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use lopdf::xref::{Xref, XrefEntry, XrefType};
    use lopdf::{Dictionary, Document, Object, Stream};

    use super::{SizeAnalysis, analyze_pdf, object_accounting_is_complete};

    fn fixture() -> Vec<u8> {
        let mut document = Document::with_version("1.5");
        let catalog_id = document.new_object_id();
        let pages_id = document.new_object_id();
        let page_id = document.new_object_id();
        let content_id = document.new_object_id();
        let image_id = document.new_object_id();
        let font_stream_id = document.new_object_id();
        let font_dictionary_id = document.new_object_id();
        let metadata_id = document.new_object_id();
        let other_id = document.new_object_id();

        let mut content = Dictionary::new();
        content.set("Length", 12);
        document.objects.insert(
            content_id,
            Object::Stream(Stream::new(content, b"q Q /P Do".to_vec())),
        );

        let mut image = Dictionary::new();
        image.set("Type", Object::Name(b"XObject".to_vec()));
        image.set("Subtype", Object::Name(b"Image".to_vec()));
        document.objects.insert(
            image_id,
            Object::Stream(Stream::new(image, vec![0x49; 768])),
        );
        document.objects.insert(
            font_stream_id,
            Object::Stream(Stream::new(Dictionary::new(), vec![0x46; 1536])),
        );
        let mut font_dictionary = Dictionary::new();
        font_dictionary.set("FontFile2", Object::Reference(font_stream_id));
        font_dictionary.set("FontFile3", Object::Reference(image_id));
        font_dictionary.set("FontFile", Object::Reference(metadata_id));
        document
            .objects
            .insert(font_dictionary_id, Object::Dictionary(font_dictionary));
        let mut metadata = Dictionary::new();
        metadata.set("Type", Object::Name(b"Metadata".to_vec()));
        document.objects.insert(
            metadata_id,
            Object::Stream(Stream::new(metadata, vec![0x4d; 1024])),
        );
        document.objects.insert(
            other_id,
            Object::Stream(Stream::new(Dictionary::new(), vec![0x4f; 2048])),
        );

        let mut page = Dictionary::new();
        page.set("Type", Object::Name(b"Page".to_vec()));
        page.set("Parent", pages_id);
        page.set("MediaBox", vec![0.into(), 0.into(), 300.into(), 400.into()]);
        page.set(
            "Contents",
            Object::Array(vec![
                Object::Reference(content_id),
                Object::Reference(image_id),
                Object::Reference(font_stream_id),
                Object::Reference(metadata_id),
            ]),
        );
        document.objects.insert(page_id, Object::Dictionary(page));

        let mut pages = Dictionary::new();
        pages.set("Type", Object::Name(b"Pages".to_vec()));
        pages.set("Kids", vec![page_id.into()]);
        pages.set("Count", 1);
        document.objects.insert(pages_id, Object::Dictionary(pages));

        let mut catalog = Dictionary::new();
        catalog.set("Type", Object::Name(b"Catalog".to_vec()));
        catalog.set("Pages", pages_id);
        catalog.set("Metadata", metadata_id);
        catalog.set("FixtureImage", image_id);
        catalog.set("FixtureFont", font_dictionary_id);
        catalog.set("FixtureOther", other_id);
        document
            .objects
            .insert(catalog_id, Object::Dictionary(catalog));
        document.trailer.set("Root", catalog_id);

        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn classifies_raw_streams_and_pages() {
        assert_eq!(
            analyze_pdf(&fixture()).unwrap(),
            SizeAnalysis {
                pages: 1,
                images: 768,
                fonts: 1536,
                page_content: 9,
                metadata: 1024,
                other_streams: 2048,
            }
        );
    }

    #[test]
    fn rejects_non_pdf_bytes() {
        assert!(analyze_pdf(b"not a PDF").is_err());
    }

    #[test]
    fn object_accounting_accepts_normal_compressed_and_free_entries() {
        let mut xref = Xref::new(5, XrefType::CrossReferenceTable);
        xref.insert(
            1,
            XrefEntry::Normal {
                offset: 15,
                generation: 0,
            },
        );
        xref.insert(
            2,
            XrefEntry::Compressed {
                container: 1,
                index: 0,
            },
        );
        xref.insert(3, XrefEntry::Free);
        xref.insert(4, XrefEntry::UnusableFree);
        let objects = BTreeMap::from([((1, 0), Object::Null), ((2, 0), Object::Null)]);

        assert!(object_accounting_is_complete(&xref, &objects));
    }

    #[test]
    fn object_accounting_rejects_missing_or_mismatched_normal_entries() {
        let mut xref = Xref::new(2, XrefType::CrossReferenceTable);
        xref.insert(
            1,
            XrefEntry::Normal {
                offset: 15,
                generation: 0,
            },
        );

        assert!(!object_accounting_is_complete(&xref, &BTreeMap::new()));
        assert!(!object_accounting_is_complete(
            &xref,
            &BTreeMap::from([((1, 1), Object::Null)]),
        ));
    }

    #[test]
    fn object_accounting_rejects_missing_compressed_entries_and_extra_objects() {
        let mut xref = Xref::new(3, XrefType::CrossReferenceTable);
        xref.insert(
            1,
            XrefEntry::Normal {
                offset: 15,
                generation: 0,
            },
        );
        xref.insert(
            2,
            XrefEntry::Compressed {
                container: 1,
                index: 0,
            },
        );

        assert!(!object_accounting_is_complete(
            &xref,
            &BTreeMap::from([((1, 0), Object::Null)]),
        ));
        assert!(!object_accounting_is_complete(
            &xref,
            &BTreeMap::from([
                ((1, 0), Object::Null),
                ((2, 0), Object::Null),
                ((3, 0), Object::Null),
            ]),
        ));
    }
}
