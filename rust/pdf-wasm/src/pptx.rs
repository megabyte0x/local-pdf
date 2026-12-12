use super::{STATUS_INVALID, publish_owned, read_slice, read_u32_le};
use pdfc_pptx::{Anchor, Image, ImageData, Presentation, Rect, Slide, SlideSize, Styled, TextBody};

const PACKED_BYTES_MAX: usize = 64 << 20;
const OUTPUT_BYTES_MAX: usize = 96 << 20;
const SLIDES_MAX: u32 = 512;
const OBJECTS_MAX: u32 = 32_768;
const TEXT_BYTES_MAX: usize = 2 << 20;

struct Reader<'a> {
    data: &'a [u8],
    offset: usize,
}

impl<'a> Reader<'a> {
    fn count(&mut self) -> Option<u32> {
        read_u32_le(self.data, &mut self.offset)
    }

    fn bytes(&mut self, length: usize) -> Option<&'a [u8]> {
        read_slice(self.data, &mut self.offset, length)
    }

    fn number(&mut self) -> Option<f64> {
        let value = f64::from_le_bytes(self.bytes(8)?.try_into().ok()?);
        value.is_finite().then_some(value)
    }

    fn rect(&mut self) -> Option<Rect> {
        let (x, y, w, h) = (
            self.number()?,
            self.number()?,
            self.number()?,
            self.number()?,
        );
        if x.abs() > 100.0
            || y.abs() > 100.0
            || !(0.00001..=100.0).contains(&w)
            || !(0.00001..=100.0).contains(&h)
        {
            return None;
        }
        Some(Rect::inches(x, y, w, h))
    }

    fn object(&mut self, slide: &mut Slide, text_left: &mut usize) -> Option<()> {
        let rect = self.rect()?;
        let font = self.number()?;
        let length = self.count()? as usize;
        if length == 0 {
            return None;
        }
        if font == 0.0 {
            if length > 12 << 20 {
                return None;
            }
            let jpeg = self.bytes(length)?;
            if !jpeg.starts_with(&[0xff, 0xd8]) || !jpeg.ends_with(&[0xff, 0xd9]) {
                return None;
            }
            let image = ImageData::new(jpeg).ok()?;
            let (width, height) = image.size_px()?;
            // Canvas dimensions are rounded up after scaling to a 1600-pixel edge.
            if width.max(height) > 1601 {
                return None;
            }
            slide.add_image(Image::new(image, rect));
        } else {
            if !(4.0..=4000.0).contains(&font) || length > 32_767 {
                return None;
            }
            *text_left = text_left.checked_sub(length)?;
            let text = std::str::from_utf8(self.bytes(length)?).ok()?;
            if text
                .chars()
                .any(|c| c < ' ' && c != '\t' || matches!(c, '\u{fffe}' | '\u{ffff}'))
            {
                return None;
            }
            let body = TextBody::plain(text)
                .font_face("Arial")
                .font_size(font)
                .anchor(Anchor::Top)
                .margins([0.0; 4])
                .wrap(false);
            slide.add_text(rect, body);
        }
        Some(())
    }
}

fn presentation(data: &[u8]) -> Option<Vec<u8>> {
    let mut input = Reader { data, offset: 0 };
    let slides = input.count()?;
    if !(1..=SLIDES_MAX).contains(&slides) {
        return None;
    }
    let mut deck = Presentation::with_size(SlideSize::WIDESCREEN);
    deck.limits.max_slides = SLIDES_MAX as usize;
    deck.limits.max_objects_per_slide = OBJECTS_MAX as usize;
    deck.limits.max_image_bytes = 12 << 20;
    deck.limits.max_media_bytes = PACKED_BYTES_MAX;
    let mut objects_left = OBJECTS_MAX;
    let mut text_left = TEXT_BYTES_MAX;
    for _ in 0..slides {
        let count = input.count()?;
        objects_left = objects_left.checked_sub(count)?;
        let mut slide = Slide::new();
        for _ in 0..count {
            input.object(&mut slide, &mut text_left)?;
        }
        deck.add_slide(slide).ok()?;
    }
    if input.offset != data.len() {
        return None;
    }
    assert_eq!(deck.slides().len(), slides as usize);
    deck.write().ok()
}

/// # Safety
/// Input and descriptor must be separate live allocations of the stated length and eight bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pptx_build_run(input: *const u8, length: usize, result: *mut u8) -> i32 {
    if input.is_null() || result.is_null() || !(1..=PACKED_BYTES_MAX).contains(&length) {
        return STATUS_INVALID;
    }
    // SAFETY: The caller owns this input for the duration of the call.
    let bytes = unsafe { std::slice::from_raw_parts(input, length) };
    match presentation(bytes) {
        // SAFETY: The host supplied a separate writable eight-byte descriptor.
        Some(data) if (1..=OUTPUT_BYTES_MAX).contains(&data.len()) => unsafe {
            publish_owned(data, result)
        },
        _ => STATUS_INVALID,
    }
}
