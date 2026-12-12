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

const DESCRIPTOR_LENGTH: usize = 8;
const MD5_DIGEST_LENGTH: usize = 16;

fn allocate_bytes(length: usize) -> *mut u8 {
    if length == 0 {
        return NonNull::<u64>::dangling().as_ptr().cast();
    }
    let Ok(layout) = Layout::from_size_align(length, 1) else {
        return ptr::null_mut();
    };
    unsafe { alloc_zeroed(layout) }
}

unsafe fn release_bytes(pointer: *mut u8, length: usize) {
    if pointer.is_null() || length == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(length, 1) {
        unsafe { dealloc(pointer, layout) };
    }
}

unsafe fn publish_owned(output: Vec<u8>, result: *mut u8) -> i32 {
    let boxed = output.into_boxed_slice();
    let length = boxed.len();
    let buffer = Box::into_raw(boxed).cast::<u8>();
    let mut descriptor = [0_u8; DESCRIPTOR_LENGTH];
    descriptor[..4].copy_from_slice(&(buffer as usize as u32).to_le_bytes());
    descriptor[4..].copy_from_slice(&(length as u32).to_le_bytes());
    unsafe { ptr::copy_nonoverlapping(descriptor.as_ptr(), result, DESCRIPTOR_LENGTH) };
    STATUS_OK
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
    let pixels = unsafe { slice::from_raw_parts(pixels_pointer, pixels_length) };
    let options = EncodeOptions {
        quality: quality.clamp(1, 100) as u8,
        subsampling: ChromaSubsampling::Yuv444,
        density_dpi: if dpi > 0 && dpi <= u32::from(u16::MAX) {
            Some(dpi as u16)
        } else {
            None
        },
        optimize_huffman: true,
        restart_interval: 0,
    };
    match pdfc_jpeg::encode(pixels, width, height, PixelFormat::Rgba8, &options) {
        Ok(output) => unsafe { publish_owned(output, result_pointer) },
        Err(_) => STATUS_INVALID,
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

fn build_zip_from_packed(packed: &[u8]) -> Result<Vec<u8>, ()> {
    if packed.len() < 4 {
        return Err(());
    }
    let count = u32::from_le_bytes(packed[0..4].try_into().map_err(|_| ())?) as usize;
    let mut offset = 4usize;
    let mut writer = ZipWriter::new();

    for _ in 0..count {
        if offset + 5 > packed.len() {
            return Err(());
        }
        let compression_level = packed[offset];
        offset += 1;
        let name_len =
            u32::from_le_bytes(packed[offset..offset + 4].try_into().map_err(|_| ())?) as usize;
        offset += 4;
        if offset + name_len + 4 > packed.len() {
            return Err(());
        }
        let name = std::str::from_utf8(&packed[offset..offset + name_len]).map_err(|_| ())?;
        offset += name_len;
        let data_len =
            u32::from_le_bytes(packed[offset..offset + 4].try_into().map_err(|_| ())?) as usize;
        offset += 4;
        if offset + data_len > packed.len() {
            return Err(());
        }
        let data = &packed[offset..offset + data_len];
        offset += data_len;

        let options = FileOptions {
            compression: if compression_level == 0 {
                Compression::Stored
            } else {
                Compression::Deflate {
                    level: compression_level.min(9),
                }
            },
            ..FileOptions::default()
        };
        writer.add_file(name, data, &options).map_err(|_| ())?;
    }
    if offset != packed.len() {
        return Err(());
    }
    writer.finish().map_err(|_| ())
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
    let packed = if input_length == 0 {
        &[]
    } else {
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
    let input = if input_length == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(input_pointer, input_length) }
    };
    let digest = pdfc_crypto::md5::digest(input);
    unsafe { ptr::copy_nonoverlapping(digest.as_ptr(), result_pointer, MD5_DIGEST_LENGTH) };
    STATUS_OK
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_jpeg_and_hashes_md5_and_builds_zip() {
        let pixels = vec![240_u8; 16 * 16 * 4];
        let options = EncodeOptions {
            quality: 90,
            subsampling: ChromaSubsampling::Yuv444,
            density_dpi: Some(300),
            optimize_huffman: true,
            restart_interval: 0,
        };
        let jpeg = pdfc_jpeg::encode(&pixels, 16, 16, PixelFormat::Rgba8, &options).unwrap();
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);

        let digest = pdfc_crypto::md5::digest(b"hello");
        assert_eq!(pdfc_crypto::to_hex(&digest), "5d41402abc4b2a76b9719d911017c592");

        let mut packed = Vec::new();
        packed.extend_from_slice(&1_u32.to_le_bytes());
        packed.push(0);
        packed.extend_from_slice(&(8_u32).to_le_bytes());
        packed.extend_from_slice(b"mimetype");
        packed.extend_from_slice(&(20_u32).to_le_bytes());
        packed.extend_from_slice(b"application/epub+zip");
        let zip = build_zip_from_packed(&packed).unwrap();
        let archive = pdfc_zip::ZipArchive::new(&zip).unwrap();
        let entries: Vec<_> = archive.entries().collect();
        assert_eq!(entries.len(), 1);
        assert_eq!(archive.read(entries[0]).unwrap(), b"application/epub+zip");
    }
}
