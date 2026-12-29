//! Canvas pixels to a one-page PDF or a WebP file.

use pdfc_core::{Dictionary, Document, Object, Stream};
use pdfc_png::{ColorType, EncodeOptions, FilterStrategy, FilterType};
use pdfc_webp::{LossyOptions, PixelLayout};

use super::{
    RGBA_BYTES_PER_PIXEL, STATUS_INVALID, input_bytes, publish_owned, read_f64_le, read_u32_le,
};

/// 32 megapixels: 128 MB of RGBA input. Larger images keep the browser's own path.
const IMAGE_PIXELS_MAX: usize = 32_000_000;
/// The largest page side that Acrobat accepts without user units.
const PAGE_EDGE_PT_MAX: f64 = 14_400.0;
const FLATE_LEVEL: u8 = 6;
const PNG_SIGNATURE_BYTES: usize = 8;
const PNG_CHECKSUM_BYTES: usize = 4;
const RGB_BYTES_PER_PIXEL: usize = 3;
const WEBP_QUALITY_MAX: u32 = 100;
const OPAQUE_ALPHA: u8 = u8::MAX;

struct Pixels<'a> {
    width_px: u32,
    height_px: u32,
    rgba: &'a [u8],
}

fn check_pixels(width_px: u32, height_px: u32, rgba: &[u8]) -> Option<Pixels<'_>> {
    let count = (width_px as usize).checked_mul(height_px as usize)?;
    if count == 0 || count > IMAGE_PIXELS_MAX || rgba.len() != count * RGBA_BYTES_PER_PIXEL {
        return None;
    }
    Some(Pixels {
        width_px,
        height_px,
        rgba,
    })
}

/// The zlib data of a PNG: its `IDAT` chunks joined. `None` if the chunk list is malformed.
fn png_image_data(png: &[u8]) -> Option<Vec<u8>> {
    let mut rest = png.get(PNG_SIGNATURE_BYTES..)?;
    let mut data = Vec::with_capacity(png.len());
    // Every pass consumes at least one chunk header, so the loop is bounded by the file length.
    while let Some((length, after_length)) = rest.split_first_chunk::<4>() {
        let length = u32::from_be_bytes(*length) as usize;
        let (kind, body) = after_length.split_first_chunk::<4>()?;
        if kind == b"IDAT" {
            data.extend_from_slice(body.get(..length)?);
        }
        rest = body.get(length.checked_add(PNG_CHECKSUM_BYTES)?..)?;
    }
    (!data.is_empty()).then_some(data)
}

/// The smaller of two encodings: filtered rows suit photos and gradients, plain rows suit
/// rendered text, and neither wins everywhere.
fn smallest_png_data(
    pixels: &Pixels<'_>,
    color_type: ColorType,
    samples: &[u8],
) -> Option<Vec<u8>> {
    let encode = |filter| {
        let options = EncodeOptions {
            filter,
            level: FLATE_LEVEL,
            ..EncodeOptions::new(color_type)
        };
        let png = pdfc_png::encode(samples, pixels.width_px, pixels.height_px, &options).ok()?;
        png_image_data(&png)
    };
    let filtered = encode(FilterStrategy::Adaptive)?;
    let plain = encode(FilterStrategy::Fixed(FilterType::None))?;
    Some(if plain.len() < filtered.len() {
        plain
    } else {
        filtered
    })
}

/// An image whose rows carry PNG filter tags, which PDF readers undo with `/Predictor 15`.
fn image_stream(
    pixels: &Pixels<'_>,
    color_type: ColorType,
    samples: &[u8],
) -> Option<Stream<'static>> {
    let (color_space, channels) = match color_type {
        ColorType::Rgb => ("DeviceRGB", RGB_BYTES_PER_PIXEL as u32),
        ColorType::Gray => ("DeviceGray", 1),
        _ => return None,
    };
    let data = smallest_png_data(pixels, color_type, samples)?;
    let parameters = Dictionary::from_iter([
        ("Predictor", Object::Integer(15)),
        ("Colors", channels.into()),
        ("BitsPerComponent", 8.into()),
        ("Columns", pixels.width_px.into()),
    ]);
    Some(Stream::new(
        Dictionary::from_iter([
            ("Type", Object::name("XObject")),
            ("Subtype", Object::name("Image")),
            ("Width", pixels.width_px.into()),
            ("Height", pixels.height_px.into()),
            ("BitsPerComponent", 8.into()),
            ("ColorSpace", Object::name(color_space)),
            ("Filter", Object::name("FlateDecode")),
            ("DecodeParms", parameters.into()),
        ]),
        data,
    ))
}

fn add_image(document: &mut Document<'_>, pixels: &Pixels<'_>) -> Option<Object<'static>> {
    let count = pixels.rgba.len() / RGBA_BYTES_PER_PIXEL;
    let (texels, rest) = pixels.rgba.as_chunks::<RGBA_BYTES_PER_PIXEL>();
    assert!(rest.is_empty() && texels.len() == count);
    let mut colors = Vec::with_capacity(count * RGB_BYTES_PER_PIXEL);
    for &[red, green, blue, _] in texels {
        colors.extend_from_slice(&[red, green, blue]);
    }
    assert!(colors.len() == count * RGB_BYTES_PER_PIXEL);
    let mut stream = image_stream(pixels, ColorType::Rgb, &colors)?;
    if texels.iter().any(|texel| texel[3] != OPAQUE_ALPHA) {
        let alpha: Vec<u8> = texels.iter().map(|texel| texel[3]).collect();
        let mask = document.add_object(image_stream(pixels, ColorType::Gray, &alpha)?);
        stream.dict.set("SMask", mask);
    }
    Some(document.add_object(stream).into())
}

/// Input: `u32` width and height in pixels, `f64` page width and height in points, RGBA rows.
/// Output: a PDF whose only page shows the image edge to edge.
fn image_page(packed: &[u8]) -> Option<Vec<u8>> {
    let mut offset_bytes = 0;
    let width_px = read_u32_le(packed, &mut offset_bytes)?;
    let height_px = read_u32_le(packed, &mut offset_bytes)?;
    let width_pt = read_f64_le(packed, &mut offset_bytes)?;
    let height_pt = read_f64_le(packed, &mut offset_bytes)?;
    let fits = |edge_pt: f64| edge_pt > 0.0 && edge_pt <= PAGE_EDGE_PT_MAX;
    if !fits(width_pt) || !fits(height_pt) {
        return None;
    }
    let pixels = check_pixels(width_px, height_px, &packed[offset_bytes..])?;

    let mut document = Document::with_version("1.7");
    let image = add_image(&mut document, &pixels)?;
    let content = format!("q {width_pt} 0 0 {height_pt} 0 0 cm /Image Do Q\n").into_bytes();
    let content = document.add_object(Stream::new(Dictionary::new(), content));
    let pages = document.new_object_id();
    let images = Dictionary::from_iter([("Image", image)]);
    let page = document.add_object(Dictionary::from_iter([
        ("Type", Object::name("Page")),
        ("Parent", pages.into()),
        (
            "MediaBox",
            Object::Array(vec![0.into(), 0.into(), width_pt.into(), height_pt.into()]),
        ),
        (
            "Resources",
            Dictionary::from_iter([("XObject", Object::Dictionary(images))]).into(),
        ),
        ("Contents", content.into()),
    ]));
    let tree = Dictionary::from_iter([
        ("Type", Object::name("Pages")),
        ("Kids", Object::Array(vec![page.into()])),
        ("Count", 1.into()),
    ]);
    document.objects.insert(pages, tree.into());
    let catalog = document.add_object(Dictionary::from_iter([
        ("Type", Object::name("Catalog")),
        ("Pages", pages.into()),
    ]));
    document.trailer.set("Root", catalog);
    Some(document.save_modern())
}

/// Input: `u32` width, height and quality (0 to 100), then RGBA rows. Output: a lossy WebP file.
fn webp(packed: &[u8]) -> Option<Vec<u8>> {
    let mut offset_bytes = 0;
    let width_px = read_u32_le(packed, &mut offset_bytes)?;
    let height_px = read_u32_le(packed, &mut offset_bytes)?;
    let quality = read_u32_le(packed, &mut offset_bytes)?;
    if quality > WEBP_QUALITY_MAX {
        return None;
    }
    let pixels = check_pixels(width_px, height_px, &packed[offset_bytes..])?;
    let options = LossyOptions {
        quality: quality as u8,
        keep_alpha: true,
    };
    pdfc_webp::encode_lossy(
        pixels.rgba,
        width_px,
        height_px,
        PixelLayout::Rgba8,
        &options,
    )
    .ok()
}

/// # Safety
/// `input` must be valid for `length` bytes and `result` for an eight-byte descriptor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn image_page_run(input: *const u8, length: usize, result: *mut u8) -> i32 {
    // SAFETY: Forwarded from this function's contract.
    match unsafe { input_bytes(input, length, result) }.and_then(image_page) {
        // SAFETY: `input_bytes` rejected a null `result`; the caller vouches for its size.
        Some(output) => unsafe { publish_owned(output, result) },
        None => STATUS_INVALID,
    }
}

/// # Safety
/// `input` must be valid for `length` bytes and `result` for an eight-byte descriptor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn webp_encode_run(input: *const u8, length: usize, result: *mut u8) -> i32 {
    // SAFETY: Forwarded from this function's contract.
    match unsafe { input_bytes(input, length, result) }.and_then(webp) {
        // SAFETY: `input_bytes` rejected a null `result`; the caller vouches for its size.
        Some(output) => unsafe { publish_owned(output, result) },
        None => STATUS_INVALID,
    }
}
