mod images;
mod pages;
mod pptx;
mod text;

use std::alloc::{Layout, alloc_zeroed, dealloc};
use std::ptr::{self, NonNull};
use std::slice;

use pdfc_jpeg::{ChromaSubsampling, EncodeOptions, PixelFormat};
use pdfc_zip::{Compression, FileOptions, ZipWriter};

pub use pdfc_ops::merge::{MergeError, merge_pdfs};
pub use pdfc_ops::rotate::{RotateError, rotate_pdf_right_angle};
pub use pdfc_ops::size::{SizeAnalysis, SizeError, analyze_pdf};
pub use pdfc_wasm::{
    STATUS_INVALID, STATUS_OK, STATUS_UNSUPPORTED, pdf_merge_alloc, pdf_merge_dealloc,
    pdf_merge_run, pdf_rotate_alloc, pdf_rotate_dealloc, pdf_rotate_run, size_analyzer_alloc,
    size_analyzer_dealloc, size_analyzer_run,
};

/// Size of the WASM output descriptor: little-endian `(u32 pointer, u32 length)`.
const DESCRIPTOR_BYTES: usize = 8;
const DESCRIPTOR_POINTER_OFFSET_BYTES: usize = 0;
const DESCRIPTOR_LENGTH_OFFSET_BYTES: usize = 4;
const U32_FIELD_BYTES: usize = 4;
const MD5_DIGEST_BYTES: usize = 16;
const BYTE_ALIGN_BYTES: usize = 1;

const JPEG_QUALITY_MIN: u32 = 1;
const JPEG_QUALITY_MAX: u32 = 100;
const JPEG_DPI_MAX: u32 = u16::MAX as u32;
const JPEG_SOI_MARKER: [u8; 2] = [0xFF, 0xD8];
const JPEG_EOI_MARKER: [u8; 2] = [0xFF, 0xD9];
const RGBA_BYTES_PER_PIXEL: usize = 4;

const ZIP_COMPRESSION_STORED: u8 = 0;
const ZIP_COMPRESSION_LEVEL_MAX: u8 = 9;
/// Minimum encoded size of one packed ZIP entry: 1-byte level + u32 name_len + u32 data_len.
const ZIP_ENTRY_HEADER_MIN_BYTES: usize = 1 + U32_FIELD_BYTES + U32_FIELD_BYTES;
/// Minimum valid ZIP archive size (empty End of Central Directory record).
const ZIP_EOCD_MIN_BYTES: usize = 22;
const ZIP_PK_SIGNATURE: [u8; 2] = [0x50, 0x4B];

const _: () = {
    assert!(DESCRIPTOR_BYTES == 2 * U32_FIELD_BYTES);
    assert!(DESCRIPTOR_POINTER_OFFSET_BYTES + U32_FIELD_BYTES == DESCRIPTOR_LENGTH_OFFSET_BYTES);
    assert!(DESCRIPTOR_LENGTH_OFFSET_BYTES + U32_FIELD_BYTES == DESCRIPTOR_BYTES);
    assert!(MD5_DIGEST_BYTES == 16);
    assert!(BYTE_ALIGN_BYTES.is_power_of_two());
    assert!(BYTE_ALIGN_BYTES <= align_of::<u64>());
    assert!(JPEG_QUALITY_MIN >= 1 && JPEG_QUALITY_MIN <= JPEG_QUALITY_MAX);
    assert!(JPEG_QUALITY_MAX <= u8::MAX as u32);
    assert!(RGBA_BYTES_PER_PIXEL == 4);
    assert!(ZIP_COMPRESSION_LEVEL_MAX >= 1 && ZIP_COMPRESSION_LEVEL_MAX <= 9);
    assert!(ZIP_ENTRY_HEADER_MIN_BYTES == 9);
};

#[cfg(target_arch = "wasm32")]
const _: () = {
    assert!(size_of::<usize>() == U32_FIELD_BYTES);
};

struct PackedZipEntry<'a> {
    compression_level: u8,
    name: &'a str,
    data: &'a [u8],
}

fn allocate_bytes(length_bytes: usize) -> *mut u8 {
    if length_bytes == 0 {
        let dangling = NonNull::<u64>::dangling().as_ptr().cast::<u8>();
        assert!(!dangling.is_null());
        assert!((dangling as usize).is_multiple_of(BYTE_ALIGN_BYTES));
        return dangling;
    }
    let Ok(layout) = Layout::from_size_align(length_bytes, BYTE_ALIGN_BYTES) else {
        return ptr::null_mut();
    };
    assert!(layout.size() == length_bytes);
    assert!(layout.size() > 0);
    // SAFETY: `layout` has non-zero size and valid power-of-two alignment.
    unsafe { alloc_zeroed(layout) }
}

unsafe fn release_bytes(pointer: *mut u8, length_bytes: usize) {
    if pointer.is_null() || length_bytes == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(length_bytes, BYTE_ALIGN_BYTES) {
        assert!(!pointer.is_null());
        assert!(layout.size() == length_bytes && layout.size() > 0);
        // SAFETY: Caller guarantees `pointer` was allocated with `allocate_bytes(length_bytes)`
        // or transferred via `publish_owned` with the same byte length and alignment.
        unsafe { dealloc(pointer, layout) };
    }
}

fn decode_descriptor(descriptor: &[u8; DESCRIPTOR_BYTES]) -> (u32, u32) {
    let pointer_bytes: [u8; U32_FIELD_BYTES] = descriptor
        [DESCRIPTOR_POINTER_OFFSET_BYTES..DESCRIPTOR_LENGTH_OFFSET_BYTES]
        .try_into()
        .expect("descriptor pointer slice is 4 bytes");
    let length_bytes: [u8; U32_FIELD_BYTES] = descriptor
        [DESCRIPTOR_LENGTH_OFFSET_BYTES..DESCRIPTOR_BYTES]
        .try_into()
        .expect("descriptor length slice is 4 bytes");
    (
        u32::from_le_bytes(pointer_bytes),
        u32::from_le_bytes(length_bytes),
    )
}

fn encode_descriptor(pointer_address: u32, length_bytes: u32) -> [u8; DESCRIPTOR_BYTES] {
    let mut descriptor = [0_u8; DESCRIPTOR_BYTES];
    descriptor[DESCRIPTOR_POINTER_OFFSET_BYTES..DESCRIPTOR_LENGTH_OFFSET_BYTES]
        .copy_from_slice(&pointer_address.to_le_bytes());
    descriptor[DESCRIPTOR_LENGTH_OFFSET_BYTES..DESCRIPTOR_BYTES]
        .copy_from_slice(&length_bytes.to_le_bytes());

    let (decoded_pointer, decoded_length) = decode_descriptor(&descriptor);
    assert!(decoded_pointer == pointer_address);
    assert!(decoded_length == length_bytes);
    descriptor
}

unsafe fn publish_owned(output: Vec<u8>, result_pointer: *mut u8) -> i32 {
    assert!(!result_pointer.is_null());
    let Ok(length_u32) = u32::try_from(output.len()) else {
        return STATUS_INVALID;
    };

    let boxed = output.into_boxed_slice();
    let length_bytes = boxed.len();
    assert!(length_bytes == length_u32 as usize);

    let buffer = Box::into_raw(boxed).cast::<u8>();
    let Ok(buffer_u32) = u32::try_from(buffer as usize) else {
        // Reclaim ownership so a 64-bit host address never leaks if called outside wasm32.
        let slice_ptr = ptr::slice_from_raw_parts_mut(buffer, length_bytes);
        // SAFETY: `buffer` and `length_bytes` were just produced by `Box::into_raw`.
        drop(unsafe { Box::from_raw(slice_ptr) });
        return STATUS_INVALID;
    };
    assert!(buffer_u32 != 0);

    let descriptor = encode_descriptor(buffer_u32, length_u32);
    // SAFETY: Caller validated `result_pointer` is non-null and points to `DESCRIPTOR_BYTES`.
    unsafe { ptr::copy_nonoverlapping(descriptor.as_ptr(), result_pointer, DESCRIPTOR_BYTES) };
    STATUS_OK
}

fn build_jpeg_options(quality: u32, dpi: u32) -> EncodeOptions {
    let clamped_quality = quality.clamp(JPEG_QUALITY_MIN, JPEG_QUALITY_MAX) as u8;
    let density_dpi = if dpi > 0 && dpi <= JPEG_DPI_MAX {
        Some(dpi as u16)
    } else {
        None
    };
    let options = EncodeOptions {
        quality: clamped_quality,
        subsampling: ChromaSubsampling::Yuv444,
        density_dpi,
        optimize_huffman: true,
        restart_interval: 0,
    };
    assert!(options.quality >= JPEG_QUALITY_MIN as u8);
    assert!(options.quality <= JPEG_QUALITY_MAX as u8);
    assert!(options.density_dpi.is_none_or(|value| value > 0));
    options
}

fn encode_jpeg_rgba(
    pixels: &[u8],
    width_px: u32,
    height_px: u32,
    quality: u32,
    dpi: u32,
) -> Result<Vec<u8>, ()> {
    if width_px == 0 || height_px == 0 || pixels.is_empty() {
        return Err(());
    }
    let expected_bytes = usize::try_from(width_px)
        .ok()
        .and_then(|w| {
            usize::try_from(height_px)
                .ok()
                .and_then(|h| w.checked_mul(h))
        })
        .and_then(|pixel_count| pixel_count.checked_mul(RGBA_BYTES_PER_PIXEL));
    let Some(expected_bytes) = expected_bytes else {
        return Err(());
    };
    if pixels.len() != expected_bytes {
        return Err(());
    }

    assert!(pixels.len() == expected_bytes);
    let options = build_jpeg_options(quality, dpi);
    let output = pdfc_jpeg::encode(pixels, width_px, height_px, PixelFormat::Rgba8, &options)
        .map_err(|_| ())?;
    assert!(output.len() >= JPEG_SOI_MARKER.len() + JPEG_EOI_MARKER.len());
    assert!(output.starts_with(&JPEG_SOI_MARKER));
    assert!(output.ends_with(&JPEG_EOI_MARKER));
    Ok(output)
}

#[unsafe(no_mangle)]
pub extern "C" fn jpeg_encode_alloc(length: usize) -> *mut u8 {
    allocate_bytes(length)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn jpeg_encode_dealloc(pointer: *mut u8, length: usize) {
    unsafe { release_bytes(pointer, length) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn jpeg_encode_run(
    pixels_pointer: *const u8,
    pixels_length: usize,
    width: u32,
    height: u32,
    quality: u32,
    dpi: u32,
    result_pointer: *mut u8,
) -> i32 {
    if pixels_pointer.is_null() || result_pointer.is_null() || pixels_length == 0 {
        return STATUS_INVALID;
    }
    assert!(!pixels_pointer.is_null());
    assert!(!result_pointer.is_null());
    // SAFETY: Caller guarantees `pixels_pointer` is valid for `pixels_length` bytes.
    let pixels = unsafe { slice::from_raw_parts(pixels_pointer, pixels_length) };
    match encode_jpeg_rgba(pixels, width, height, quality, dpi) {
        Ok(output) => unsafe { publish_owned(output, result_pointer) },
        Err(()) => STATUS_INVALID,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn zip_build_alloc(length: usize) -> *mut u8 {
    allocate_bytes(length)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zip_build_dealloc(pointer: *mut u8, length: usize) {
    unsafe { release_bytes(pointer, length) };
}

/// The packed input of one exported operation; `None` when a pointer is null or it is empty.
///
/// # Safety
/// A non-null `input` must be valid for `length` bytes for as long as the result is used.
unsafe fn input_bytes<'a>(input: *const u8, length: usize, result: *mut u8) -> Option<&'a [u8]> {
    if input.is_null() || result.is_null() || length == 0 {
        return None;
    }
    // SAFETY: Forwarded from this function's contract.
    Some(unsafe { slice::from_raw_parts(input, length) })
}

fn read_u8(bytes: &[u8], offset_bytes: &mut usize) -> Option<u8> {
    assert!(*offset_bytes <= bytes.len());
    let start_offset = *offset_bytes;
    let end_offset = start_offset.checked_add(1)?;
    if end_offset > bytes.len() {
        return None;
    }
    let value = bytes[start_offset];
    *offset_bytes = end_offset;
    assert!(*offset_bytes == start_offset + 1);
    assert!(*offset_bytes <= bytes.len());
    Some(value)
}

fn read_u32_le(bytes: &[u8], offset_bytes: &mut usize) -> Option<u32> {
    assert!(*offset_bytes <= bytes.len());
    let start_offset = *offset_bytes;
    let end_offset = start_offset.checked_add(U32_FIELD_BYTES)?;
    if end_offset > bytes.len() {
        return None;
    }
    let raw: [u8; U32_FIELD_BYTES] = bytes[start_offset..end_offset].try_into().ok()?;
    *offset_bytes = end_offset;
    assert!(*offset_bytes == start_offset + U32_FIELD_BYTES);
    assert!(*offset_bytes <= bytes.len());
    Some(u32::from_le_bytes(raw))
}

fn read_f64_le(bytes: &[u8], offset_bytes: &mut usize) -> Option<f64> {
    let raw = read_slice(bytes, offset_bytes, size_of::<f64>())?;
    let value = f64::from_le_bytes(raw.try_into().ok()?);
    value.is_finite().then_some(value)
}

fn read_slice<'a>(
    bytes: &'a [u8],
    offset_bytes: &mut usize,
    length_bytes: usize,
) -> Option<&'a [u8]> {
    assert!(*offset_bytes <= bytes.len());
    let start_offset = *offset_bytes;
    let end_offset = start_offset.checked_add(length_bytes)?;
    if end_offset > bytes.len() {
        return None;
    }
    let slice = &bytes[start_offset..end_offset];
    *offset_bytes = end_offset;
    assert!(slice.len() == length_bytes);
    assert!(*offset_bytes <= bytes.len());
    Some(slice)
}

fn zip_file_options(compression_level: u8) -> FileOptions {
    let compression = if compression_level == ZIP_COMPRESSION_STORED {
        Compression::Stored
    } else {
        Compression::Deflate {
            level: compression_level.min(ZIP_COMPRESSION_LEVEL_MAX),
        }
    };
    match compression {
        Compression::Stored => assert!(compression_level == ZIP_COMPRESSION_STORED),
        Compression::Deflate { level } => {
            assert!(level >= 1);
            assert!(level <= ZIP_COMPRESSION_LEVEL_MAX);
        }
    }
    FileOptions {
        compression,
        ..FileOptions::default()
    }
}

fn parse_packed_zip_entry<'a>(
    packed: &'a [u8],
    offset_bytes: &mut usize,
) -> Result<PackedZipEntry<'a>, ()> {
    assert!(*offset_bytes <= packed.len());
    let start_offset = *offset_bytes;

    let compression_level = read_u8(packed, offset_bytes).ok_or(())?;
    let name_len = usize::try_from(read_u32_le(packed, offset_bytes).ok_or(())?).map_err(|_| ())?;
    let name_bytes = read_slice(packed, offset_bytes, name_len).ok_or(())?;
    let name = std::str::from_utf8(name_bytes).map_err(|_| ())?;
    let data_len = usize::try_from(read_u32_le(packed, offset_bytes).ok_or(())?).map_err(|_| ())?;
    let data = read_slice(packed, offset_bytes, data_len).ok_or(())?;

    assert!(*offset_bytes >= start_offset + ZIP_ENTRY_HEADER_MIN_BYTES);
    assert!(*offset_bytes <= packed.len());
    Ok(PackedZipEntry {
        compression_level,
        name,
        data,
    })
}

fn build_zip_from_packed(packed: &[u8]) -> Result<Vec<u8>, ()> {
    let mut offset_bytes = 0usize;
    let entry_count =
        usize::try_from(read_u32_le(packed, &mut offset_bytes).ok_or(())?).map_err(|_| ())?;

    let remaining_bytes = packed.len() - offset_bytes;
    let max_entry_count = remaining_bytes / ZIP_ENTRY_HEADER_MIN_BYTES;
    if entry_count > max_entry_count {
        return Err(());
    }
    assert!(entry_count <= max_entry_count);

    let mut writer = ZipWriter::new();
    for _ in 0..entry_count {
        let entry = parse_packed_zip_entry(packed, &mut offset_bytes)?;
        assert!(offset_bytes <= packed.len());
        let options = zip_file_options(entry.compression_level);
        writer
            .add_file(entry.name, entry.data, &options)
            .map_err(|_| ())?;
    }
    if offset_bytes != packed.len() {
        return Err(());
    }
    assert!(offset_bytes == packed.len());

    let output = writer.finish().map_err(|_| ())?;
    assert!(output.len() >= ZIP_EOCD_MIN_BYTES);
    assert!(output.starts_with(&ZIP_PK_SIGNATURE));
    Ok(output)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn zip_build_run(
    input_pointer: *const u8,
    input_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() {
        return STATUS_INVALID;
    }
    assert!(!input_pointer.is_null());
    assert!(!result_pointer.is_null());
    let packed = if input_length == 0 {
        &[]
    } else {
        // SAFETY: Caller guarantees `input_pointer` is valid for `input_length` bytes.
        unsafe { slice::from_raw_parts(input_pointer, input_length) }
    };
    match build_zip_from_packed(packed) {
        Ok(output) => unsafe { publish_owned(output, result_pointer) },
        Err(()) => STATUS_INVALID,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn md5_alloc(length: usize) -> *mut u8 {
    allocate_bytes(length)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn md5_dealloc(pointer: *mut u8, length: usize) {
    unsafe { release_bytes(pointer, length) };
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn md5_run(
    input_pointer: *const u8,
    input_length: usize,
    result_pointer: *mut u8,
) -> i32 {
    if input_pointer.is_null() || result_pointer.is_null() {
        return STATUS_INVALID;
    }
    assert!(!input_pointer.is_null());
    assert!(!result_pointer.is_null());
    let input = if input_length == 0 {
        &[]
    } else {
        // SAFETY: Caller guarantees `input_pointer` is valid for `input_length` bytes.
        unsafe { slice::from_raw_parts(input_pointer, input_length) }
    };
    let digest = pdfc_crypto::md5::digest(input);
    assert!(digest.len() == MD5_DIGEST_BYTES);
    // SAFETY: Caller guarantees `result_pointer` is valid for `MD5_DIGEST_BYTES` bytes.
    unsafe { ptr::copy_nonoverlapping(digest.as_ptr(), result_pointer, MD5_DIGEST_BYTES) };
    STATUS_OK
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack_zip_entries(entries: &[(u8, &[u8], &[u8])]) -> Vec<u8> {
        let mut packed = Vec::new();
        packed.extend_from_slice(&(entries.len() as u32).to_le_bytes());
        for &(level, name, data) in entries {
            packed.push(level);
            packed.extend_from_slice(&(name.len() as u32).to_le_bytes());
            packed.extend_from_slice(name);
            packed.extend_from_slice(&(data.len() as u32).to_le_bytes());
            packed.extend_from_slice(data);
        }
        packed
    }

    #[test]
    fn encodes_jpeg_and_rejects_invalid_inputs() {
        let pixels = vec![240_u8; 16 * 16 * RGBA_BYTES_PER_PIXEL];
        let jpeg = encode_jpeg_rgba(&pixels, 16, 16, 90, 300).unwrap();
        assert_eq!(&jpeg[..2], &JPEG_SOI_MARKER);

        let clamped = build_jpeg_options(0, u32::MAX);
        assert_eq!(clamped.quality, JPEG_QUALITY_MIN as u8);
        assert_eq!(clamped.density_dpi, None);

        assert!(encode_jpeg_rgba(&[], 16, 16, 90, 0).is_err());
        assert!(encode_jpeg_rgba(&pixels, 0, 16, 90, 0).is_err());
        assert!(encode_jpeg_rgba(&pixels[..16], 16, 16, 90, 0).is_err());
        assert!(encode_jpeg_rgba(&pixels, u32::MAX, u32::MAX, 90, 0).is_err());
    }

    #[test]
    fn hashes_md5_valid_and_invalid_ffi_calls() {
        let input = b"hello";
        let mut digest = [0_u8; MD5_DIGEST_BYTES];
        let status = unsafe { md5_run(input.as_ptr(), input.len(), digest.as_mut_ptr()) };
        assert_eq!(status, STATUS_OK);
        assert_eq!(
            pdfc_crypto::to_hex(&digest),
            "5d41402abc4b2a76b9719d911017c592"
        );

        let empty_status = unsafe { md5_run(input.as_ptr(), 0, digest.as_mut_ptr()) };
        assert_eq!(empty_status, STATUS_OK);
        assert_eq!(
            pdfc_crypto::to_hex(&digest),
            "d41d8cd98f00b204e9800998ecf8427e"
        );

        let null_in = unsafe { md5_run(ptr::null(), 0, digest.as_mut_ptr()) };
        assert_eq!(null_in, STATUS_INVALID);
        let null_out = unsafe { md5_run(input.as_ptr(), input.len(), ptr::null_mut()) };
        assert_eq!(null_out, STATUS_INVALID);
    }

    #[test]
    fn builds_zip_for_stored_deflated_and_empty_archives() {
        let packed = pack_zip_entries(&[
            (0, b"mimetype", b"application/epub+zip"),
            (12, b"note.txt", b"hello tigerstyle"),
        ]);
        let zip = build_zip_from_packed(&packed).unwrap();
        let archive = pdfc_zip::ZipArchive::new(&zip).unwrap();
        let entries: Vec<_> = archive.entries().collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(archive.read(entries[0]).unwrap(), b"application/epub+zip");
        assert_eq!(archive.read(entries[1]).unwrap(), b"hello tigerstyle");

        let empty_packed = pack_zip_entries(&[]);
        let empty_zip = build_zip_from_packed(&empty_packed).unwrap();
        let empty_archive = pdfc_zip::ZipArchive::new(&empty_zip).unwrap();
        assert_eq!(empty_archive.entries().count(), 0);
    }

    #[test]
    fn rejects_malformed_and_overflowing_packed_zip_inputs() {
        // Truncated entry count header.
        assert!(build_zip_from_packed(&[1, 0, 0]).is_err());

        // Entry count exceeding what remaining bytes can hold.
        assert!(build_zip_from_packed(&u32::MAX.to_le_bytes()).is_err());

        // Overflowing name_len (would wrap on 32-bit without checked arithmetic).
        let mut overflow_name = Vec::new();
        overflow_name.extend_from_slice(&1_u32.to_le_bytes());
        overflow_name.push(0);
        overflow_name.extend_from_slice(&u32::MAX.to_le_bytes());
        overflow_name.extend_from_slice(&0_u32.to_le_bytes());
        assert!(build_zip_from_packed(&overflow_name).is_err());

        // Overflowing data_len.
        let mut overflow_data = Vec::new();
        overflow_data.extend_from_slice(&1_u32.to_le_bytes());
        overflow_data.push(0);
        overflow_data.extend_from_slice(&1_u32.to_le_bytes());
        overflow_data.push(b'a');
        overflow_data.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(build_zip_from_packed(&overflow_data).is_err());

        // Invalid UTF-8 entry name.
        let bad_utf8 = pack_zip_entries(&[(0, &[0xFF, 0xFE], b"data")]);
        assert!(build_zip_from_packed(&bad_utf8).is_err());

        // Trailing bytes after valid entries.
        let mut trailing = pack_zip_entries(&[(0, b"a", b"b")]);
        trailing.push(0xAA);
        assert!(build_zip_from_packed(&trailing).is_err());
    }

    #[test]
    fn round_trips_descriptor_and_allocates_zeroed_buffers() {
        let descriptor = encode_descriptor(0x1234_5678, 4096);
        assert_eq!(decode_descriptor(&descriptor), (0x1234_5678, 4096));

        let empty_ptr = allocate_bytes(0);
        assert!(!empty_ptr.is_null());
        unsafe { release_bytes(empty_ptr, 0) };

        let buffer_len = 64;
        let ptr = allocate_bytes(buffer_len);
        assert!(!ptr.is_null());
        let view = unsafe { slice::from_raw_parts(ptr, buffer_len) };
        assert!(view.iter().all(|&byte| byte == 0));
        unsafe { release_bytes(ptr, buffer_len) };
    }
}
