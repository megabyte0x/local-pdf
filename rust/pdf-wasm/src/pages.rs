//! Page selection, splitting, mirroring, rotation and labelling with `pdfc-ops`.
//!
//! Every operation writes a fresh document that holds only the pages and what they reach, as
//! copying pages into a new `pdf-lib` document does. Title, author, tags and the bookmarks of
//! tagged files go along; form dictionaries, names and other bookmarks are left behind. Encrypted
//! and signed input is refused so the caller can fall back.

use std::collections::HashSet;

use pdfc_core::{Document, Object, ObjectId};
use pdfc_ops::OpsError;
use pdfc_ops::boxes::transform_page;
use pdfc_ops::doc::{self, add_content_stream, add_resource, wrap_contents};
use pdfc_ops::geom::{Matrix, Rect};
use pdfc_ops::labels::write_page_labels;
use pdfc_ops::merge::{MergeError, MergeOptions, merge_pdfs_with, unpack_inputs};
use pdfc_ops::std14::StandardFont;
use pdfc_ops::subset::PageSubsetter;

use pdfc_text::{TextOptions, Unmapped, text_content};

use super::{
    STATUS_INVALID, STATUS_UNSUPPORTED, U32_FIELD_BYTES, input_bytes, publish_owned, read_slice,
    read_u32_le,
};

/// Upper bound on output files per call; each needs at least one page.
const PARTS_MAX: usize = 65_536;
/// Upper bound on page indices per call, repeats included.
const SELECTED_PAGES_MAX: usize = 1 << 20;
/// Catalog entries that page copies carry over or can do without.
const COPYABLE_CATALOG_KEYS: [&[u8]; 10] = [
    b"Type",
    b"Pages",
    b"Version",
    b"Extensions",
    b"Metadata",
    b"PageLayout",
    b"PageMode",
    b"Lang",
    b"ViewerPreferences",
    b"OpenAction",
];
/// Further entries that page copies carry over when the source is tagged.
const TAGGED_CATALOG_KEYS: [&[u8]; 4] = [b"StructTreeRoot", b"MarkInfo", b"Outlines", b"Dests"];
/// Upper bound on one page's decoded drawing commands.
const PAGE_CONTENT_BYTES_MAX: usize = 64 << 20;
const RIGHT_ANGLE_DEGREES: i32 = 90;
const FULL_TURN_DEGREES: i32 = 360;

const LABEL_FONT_PT: f64 = 9.0;
const LABEL_BOX_ORIGIN_PT: f64 = 10.0;
const LABEL_BOX_HEIGHT_PT: f64 = 17.0;
const LABEL_BOX_PADDING_PT: f64 = 10.0;
const LABEL_TEXT_ORIGIN_PT: f64 = 15.0;

const _: () = {
    assert!(PARTS_MAX <= SELECTED_PAGES_MAX);
    assert!(FULL_TURN_DEGREES % RIGHT_ANGLE_DEGREES == 0);
    assert!(LABEL_TEXT_ORIGIN_PT > LABEL_BOX_ORIGIN_PT);
};

fn status_of(error: &OpsError) -> i32 {
    match error {
        OpsError::Unsupported(_) | OpsError::Password => STATUS_UNSUPPORTED,
        _ => STATUS_INVALID,
    }
}

/// Appends `u32 length` and the bytes.
fn push_part(packed: &mut Vec<u8>, part: &[u8]) -> Result<(), i32> {
    let length = u32::try_from(part.len()).map_err(|_| STATUS_INVALID)?;
    packed
        .try_reserve(U32_FIELD_BYTES + part.len())
        .map_err(|_| STATUS_INVALID)?;
    packed.extend_from_slice(&length.to_le_bytes());
    packed.extend_from_slice(part);
    Ok(())
}

/// Reads one selection: `u32 count`, then that many `u32` zero-based page indices.
fn read_selection(
    packed: &[u8],
    offset_bytes: &mut usize,
    selected_left: &mut usize,
) -> Option<Vec<usize>> {
    let count = read_u32_le(packed, offset_bytes)? as usize;
    if count == 0 || count > *selected_left {
        return None;
    }
    *selected_left -= count;
    let bytes = read_slice(packed, offset_bytes, count.checked_mul(U32_FIELD_BYTES)?)?;
    let indices: Vec<usize> = bytes
        .as_chunks::<U32_FIELD_BYTES>()
        .0
        .iter()
        .map(|raw| u32::from_le_bytes(*raw) as usize)
        .collect();
    assert!(indices.len() == count);
    Some(indices)
}

/// Opens `pdf` for copying pages. Input whose cross-reference table had to be rebuilt is
/// refused: a repair tool may find pages that this reading missed.
fn open_source(pdf: &[u8]) -> Result<PageSubsetter<'_>, i32> {
    let document = doc::open(pdf).map_err(|e| status_of(&e))?;
    if document.xref_recovery.is_some() {
        return Err(STATUS_UNSUPPORTED);
    }
    let source = PageSubsetter::from_document(document).map_err(|e| status_of(&e))?;
    if source.page_count() > SELECTED_PAGES_MAX {
        return Err(STATUS_UNSUPPORTED);
    }
    Ok(source)
}

/// Whether page copies keep everything that belongs to the whole file. They lose form fields,
/// layers and attachments, and the bookmarks of a file without tags.
fn copies_keep_document(source: &Document<'_>) -> Result<bool, i32> {
    let catalog = source.catalog().map_err(|_| STATUS_INVALID)?;
    let is_tagged = has_tags(source);
    Ok(catalog.iter().all(|(key, _)| {
        COPYABLE_CATALOG_KEYS.contains(&key) || (is_tagged && TAGGED_CATALOG_KEYS.contains(&key))
    }))
}

fn has_tags(document: &Document<'_>) -> bool {
    document
        .catalog()
        .is_ok_and(|catalog| catalog.get_optional(b"StructTreeRoot").is_some())
}

/// Every `/Name` in a content stream. Names inside strings count too, which is harmless here.
fn names_in(content: &[u8]) -> HashSet<&[u8]> {
    let ends_name = |byte: &u8| byte.is_ascii_whitespace() || b"\0()<>[]{}/%".contains(byte);
    content
        .split(|&byte| byte == b'/')
        .skip(1)
        .map(|rest| &rest[..rest.iter().position(ends_name).unwrap_or(rest.len())])
        .collect()
}

/// Whether the page draws with every font and image it lists. Files often list the whole
/// document's fonts on each page, and copying those pages would repeat all of them.
fn uses_all_resources(document: &Document<'_>, page: ObjectId) -> Result<bool, i32> {
    let mut content = Vec::new();
    for id in doc::content_ids(document, page) {
        let object = document.get_object(id).map_err(|_| STATUS_INVALID)?;
        let stream = object.as_stream().map_err(|_| STATUS_INVALID)?;
        let bytes = doc::decode_strict(stream, PAGE_CONTENT_BYTES_MAX);
        content.extend_from_slice(&bytes.map_err(|_| STATUS_UNSUPPORTED)?);
        content.push(b'\n');
        if content.len() > PAGE_CONTENT_BYTES_MAX {
            return Err(STATUS_UNSUPPORTED);
        }
    }
    let used = names_in(&content);
    let dict = document.get_dictionary(page).map_err(|_| STATUS_INVALID)?;
    let Ok(resources) = dict.get_deref(b"Resources", document) else {
        return Ok(true);
    };
    let resources = resources.as_dict().map_err(|_| STATUS_INVALID)?;
    Ok([b"Font".as_slice(), b"XObject"].iter().all(|kind| {
        resources
            .get_deref(kind, document)
            .and_then(Object::as_dict)
            .map_or(true, |entries| {
                entries.iter().all(|(name, _)| used.contains(name))
            })
    }))
}

/// Input: `u32` (1 refuses files whose copies would lose something, 0 copies pages anyway), `u32 group count`, the selections, then the PDF. Output: one part per selection.
fn extract_groups(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let keep_document = match read_u32_le(packed, &mut offset_bytes) {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(STATUS_INVALID),
    };
    let group_count = read_u32_le(packed, &mut offset_bytes).ok_or(STATUS_INVALID)? as usize;
    if group_count == 0 || group_count > PARTS_MAX {
        return Err(STATUS_INVALID);
    }
    let mut selected_left = SELECTED_PAGES_MAX;
    let mut groups = Vec::new();
    for _ in 0..group_count {
        let selection = read_selection(packed, &mut offset_bytes, &mut selected_left);
        groups.push(selection.ok_or(STATUS_INVALID)?);
    }
    assert!(groups.len() == group_count);

    let source = open_source(&packed[offset_bytes..])?;
    if keep_document && !copies_keep_document(source.document())? {
        return Err(STATUS_UNSUPPORTED);
    }
    let mut output = Vec::new();
    for group in &groups {
        let document = source.subset_document(group).map_err(|e| status_of(&e))?;
        if keep_document {
            for page in document.page_ids() {
                if !uses_all_resources(&document, page)? {
                    return Err(STATUS_UNSUPPORTED);
                }
            }
            // A damaged tag tree is left out of the copy.
            if has_tags(source.document()) != has_tags(&document) {
                return Err(STATUS_UNSUPPORTED);
            }
        }
        push_part(&mut output, &doc::save(&document))?;
    }
    Ok(output)
}

/// The longest run of pages from `first` that fits `limit_bytes`, or that single page.
/// Returns the exclusive end index and the file.
fn largest_fitting_part(
    source: &PageSubsetter<'_>,
    first: usize,
    limit_bytes: usize,
) -> Result<(usize, Vec<u8>), i32> {
    let page_count = source.page_count();
    assert!(first < page_count);
    let extract = |end: usize| {
        let indices: Vec<usize> = (first..end).collect();
        source.extract(&indices).map_err(|e| status_of(&e))
    };
    let mut end = first + 1;
    let mut part = extract(end)?;
    if part.len() > limit_bytes {
        return Ok((end, part));
    }
    let (mut low, mut high) = (first + 2, page_count);
    // Each pass halves `low..=high`, so there are at most log2(page count) + 1 passes.
    while low <= high {
        let middle = low + (high - low) / 2;
        let candidate = extract(middle)?;
        if candidate.len() <= limit_bytes {
            (end, part) = (middle, candidate);
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    assert!(end > first && end <= page_count);
    assert!(part.len() <= limit_bytes);
    Ok((end, part))
}

/// Input: `u32 size limit`, then the PDF. Output: per part the `u32` exclusive end page index,
/// then the part. A page that is over the limit by itself becomes its own part.
fn split_by_size(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let limit_bytes = read_u32_le(packed, &mut offset_bytes).ok_or(STATUS_INVALID)? as usize;
    if limit_bytes == 0 {
        return Err(STATUS_INVALID);
    }
    let source = open_source(&packed[offset_bytes..])?;
    let page_count = source.page_count();
    if page_count > PARTS_MAX {
        return Err(STATUS_UNSUPPORTED);
    }
    let mut output = Vec::new();
    let mut first = 0;
    while first < page_count {
        let (end, part) = largest_fitting_part(&source, first, limit_bytes)?;
        assert!(end > first);
        let end_index = u32::try_from(end).map_err(|_| STATUS_INVALID)?;
        output.extend_from_slice(&end_index.to_le_bytes());
        push_part(&mut output, &part)?;
        first = end;
    }
    assert!(first == page_count);
    Ok(output)
}

/// A new document with every page of `pdf`, and the ids of those pages.
fn copy_all_pages(pdf: &[u8]) -> Result<(Document<'_>, Vec<ObjectId>), i32> {
    let source = open_source(pdf)?;
    let indices: Vec<usize> = (0..source.page_count()).collect();
    let document = source
        .subset_document(&indices)
        .map_err(|e| status_of(&e))?;
    let pages = document.page_ids();
    if pages.len() != indices.len() {
        return Err(STATUS_UNSUPPORTED);
    }
    Ok((document, pages))
}

/// Input: `u32` (0 mirrors left to right, 1 top to bottom), then the PDF. Pages are mirrored
/// about the centre of their media box. Annotations are dropped: their appearances can't be
/// mirrored with the page.
fn flip_pages(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let vertical = match read_u32_le(packed, &mut offset_bytes) {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(STATUS_INVALID),
    };
    let (mut document, pages) = copy_all_pages(&packed[offset_bytes..])?;
    for &page in &pages {
        let media = document
            .get_dictionary(page)
            .and_then(|dict| dict.get(b"MediaBox"))
            .ok()
            .and_then(|value| Rect::from_object(&document, value))
            .filter(Rect::is_usable)
            .ok_or(STATUS_UNSUPPORTED)?;
        let matrix = if vertical {
            Matrix::scale(1.0, -1.0).then(&Matrix::translate(0.0, media.y0 + media.y1))
        } else {
            Matrix::scale(-1.0, 1.0).then(&Matrix::translate(media.x0 + media.x1, 0.0))
        };
        document
            .get_dictionary_mut(page)
            .map_err(|_| STATUS_INVALID)?
            .remove(b"Annots");
        transform_page(&mut document, page, &matrix).map_err(|e| status_of(&e))?;
    }
    doc::remove_unused_objects(&mut document);
    Ok(doc::save(&document))
}

/// Input: `u32 page count`, one `i32` clockwise turn per page, then the PDF.
fn rotate_each_page(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let count = read_u32_le(packed, &mut offset_bytes).ok_or(STATUS_INVALID)? as usize;
    let length_bytes = count.checked_mul(U32_FIELD_BYTES).ok_or(STATUS_INVALID)?;
    let turns = read_slice(packed, &mut offset_bytes, length_bytes).ok_or(STATUS_INVALID)?;
    let (mut document, pages) = copy_all_pages(&packed[offset_bytes..])?;
    if pages.len() != count {
        return Err(STATUS_INVALID);
    }
    for (&page, raw) in pages.iter().zip(turns.as_chunks::<U32_FIELD_BYTES>().0) {
        let turn = i32::from_le_bytes(*raw);
        if turn % RIGHT_ANGLE_DEGREES != 0 {
            return Err(STATUS_UNSUPPORTED);
        }
        let dict = document.get_dictionary(page).map_err(|_| STATUS_INVALID)?;
        // `PageSubsetter` has already copied an inherited `/Rotate` onto the page.
        let current = match dict.get(b"Rotate").map(|value| document.dereference(value)) {
            Ok(value) => value.as_i64().map_err(|_| STATUS_UNSUPPORTED)?,
            Err(_) => 0,
        };
        let full_turn = i64::from(FULL_TURN_DEGREES);
        let next = (current.rem_euclid(full_turn) + i64::from(turn)).rem_euclid(full_turn);
        if next % i64::from(RIGHT_ANGLE_DEGREES) != 0 {
            return Err(STATUS_UNSUPPORTED);
        }
        document
            .get_dictionary_mut(page)
            .map_err(|_| STATUS_INVALID)?
            .set("Rotate", Object::Integer(next));
    }
    Ok(doc::save(&document))
}

/// The white box and text drawn over a page, after its own content.
fn label_content(font_name: &[u8], label: &str) -> Vec<u8> {
    assert!(
        label
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b" -/".contains(&byte))
    );
    let font = StandardFont::Helvetica;
    let width_pt = font.text_width(label.as_bytes(), LABEL_FONT_PT) + LABEL_BOX_PADDING_PT;
    let mut content = format!(
        "\nQ q 1 1 1 rg {LABEL_BOX_ORIGIN_PT} {LABEL_BOX_ORIGIN_PT} {width_pt:.3} \
         {LABEL_BOX_HEIGHT_PT} re f 0.1 0.15 0.2 rg BT "
    )
    .into_bytes();
    content.extend_from_slice(&Object::name(font_name).to_bytes());
    content.extend_from_slice(
        format!(
            " {LABEL_FONT_PT} Tf {LABEL_TEXT_ORIGIN_PT} {LABEL_TEXT_ORIGIN_PT} Td ({label}) Tj ET Q\n"
        )
        .as_bytes(),
    );
    content
}

/// Input: `u32` annexure number, then the PDF. Every page gets the label
/// `Annexure {number} - {page}/{total}` in its lower left corner.
fn label_annexure(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let number = read_u32_le(packed, &mut offset_bytes).ok_or(STATUS_INVALID)?;
    let (mut document, pages) = copy_all_pages(&packed[offset_bytes..])?;
    let font = document.add_object(StandardFont::Helvetica.font_dictionary());
    let before = add_content_stream(&mut document, b"q\n".to_vec());
    for (index, &page) in pages.iter().enumerate() {
        let name = add_resource(&mut document, page, b"Font", "Annexure", font.into())
            .map_err(|e| status_of(&e))?;
        let label = format!("Annexure {number} - {}/{}", index + 1, pages.len());
        let after = add_content_stream(&mut document, label_content(&name, &label));
        wrap_contents(&mut document, page, &[before], &[after]).map_err(|e| status_of(&e))?;
    }
    Ok(doc::save(&document))
}

/// Whether a merged file still shows page labels. A catalog that can't be read alone counts as one
/// that does, so the caller looks at the whole file.
fn shows_page_labels(pdf: &[u8]) -> bool {
    Document::load_catalog(pdf, &[]).is_none_or(|document| {
        document.catalog().map_or(true, |catalog| {
            catalog.get_optional(b"PageLabels").is_some()
        })
    })
}

/// Input: `u32` (1 keeps every file's page labels, 0 numbers the pages from 1), then the files as
/// `unpack_inputs` reads them. Files with a rebuilt cross-reference table are refused, as in
/// `open_source`.
fn merge_files(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let keep_labels = match read_u32_le(packed, &mut offset_bytes) {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(STATUS_INVALID),
    };
    let inputs = unpack_inputs(&packed[offset_bytes..]).map_err(|_| STATUS_INVALID)?;
    let options = MergeOptions {
        allow_recovered: false,
        ..MergeOptions::default()
    };
    let merged = merge_pdfs_with(&inputs, &options).map_err(|error| match error {
        MergeError::Unsupported(_) => STATUS_UNSUPPORTED,
        MergeError::Invalid(_) => STATUS_INVALID,
    })?;
    if keep_labels || !shows_page_labels(&merged.bytes) {
        return Ok(merged.bytes);
    }
    let mut document = doc::open(&merged.bytes).map_err(|e| status_of(&e))?;
    write_page_labels(&mut document, &[]).map_err(|e| status_of(&e))?;
    Ok(doc::save(&document))
}

/// Input: a PDF. Output: its `u32` page count.
fn count_pages(pdf: &[u8]) -> Result<Vec<u8>, i32> {
    let count = u32::try_from(open_source(pdf)?.page_count()).map_err(|_| STATUS_INVALID)?;
    assert!(count > 0);
    Ok(count.to_le_bytes().to_vec())
}

/// Hebrew, Arabic and their neighbours, whose drawing order isn't their reading order.
fn is_right_to_left(c: char) -> bool {
    matches!(c, '\u{590}'..='\u{8ff}' | '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{fefe}')
}

/// Input: a PDF. Output: one UTF-8 part per page, with a line feed after each line.
/// Refuses a font without Unicode values and right-to-left text.
fn read_text(pdf: &[u8]) -> Result<Vec<u8>, i32> {
    let document = doc::open(pdf).map_err(|e| status_of(&e))?;
    if document.xref_recovery.is_some() {
        return Err(STATUS_UNSUPPORTED);
    }
    let page_count = u32::try_from(document.page_ids().len()).map_err(|_| STATUS_INVALID)?;
    let options = TextOptions::new().unmapped(Unmapped::Error);
    let mut output = Vec::new();
    for page_number in 1..=page_count {
        let content =
            text_content(&document, page_number, &options).map_err(|_| STATUS_UNSUPPORTED)?;
        let text = content.text();
        if text.chars().any(is_right_to_left) {
            return Err(STATUS_UNSUPPORTED);
        }
        push_part(&mut output, text.as_bytes())?;
    }
    Ok(output)
}

macro_rules! export_packed_operation {
    ($name:ident, $operation:path) => {
        /// # Safety
        /// `input` must be valid for `length` bytes and `result` for an eight-byte descriptor.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $name(input: *const u8, length: usize, result: *mut u8) -> i32 {
            // SAFETY: Forwarded from this function's contract.
            let Some(packed) = (unsafe { input_bytes(input, length, result) }) else {
                return STATUS_INVALID;
            };
            match $operation(packed) {
                // SAFETY: `input_bytes` rejected a null `result`; the caller vouches for its size.
                Ok(output) => unsafe { publish_owned(output, result) },
                Err(status) => status,
            }
        }
    };
}

export_packed_operation!(pages_merge_run, merge_files);
export_packed_operation!(pages_extract_run, extract_groups);
export_packed_operation!(pages_split_size_run, split_by_size);
export_packed_operation!(pages_flip_run, flip_pages);
export_packed_operation!(pages_rotate_run, rotate_each_page);
export_packed_operation!(pages_annexure_run, label_annexure);
export_packed_operation!(pages_count_run, count_pages);
export_packed_operation!(pages_text_run, read_text);
