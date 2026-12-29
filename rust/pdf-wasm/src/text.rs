//! Wrapped text on A4 pages with a subset of a supplied font, using `pdfc-build`.
//!
//! Glyphs are placed one per character. Scripts that need shaping, and characters the font
//! lacks, are refused so the caller can fall back to its shaping text engine.

use std::collections::BTreeSet;

use pdfc_build::{Builder, Font};

use super::{
    STATUS_INVALID, STATUS_UNSUPPORTED, input_bytes, publish_owned, read_slice, read_u32_le,
};

const PAGE_WIDTH_PT: f64 = 595.0;
const PAGE_HEIGHT_PT: f64 = 842.0;
const MARGIN_PT: f64 = 53.0;
const TEXT_WIDTH_PT: f64 = PAGE_WIDTH_PT - 2.0 * MARGIN_PT;
const TEXT_BYTES_MAX: usize = 4 << 20;
const FONT_BYTES_MAX: usize = 16 << 20;

const STYLE_BODY: u32 = 0;
const STYLE_HANDWRITING: u32 = 1;
const STYLE_HANDWRITING_BLUE: u32 = 2;

type Color = [f64; 3];
const INK_BODY: Color = [0.09, 0.11, 0.14];
const INK_BLUE: Color = [0.11, 0.24, 0.5];
const RULE_BLUE: Color = [0.82, 0.88, 0.94];
const RULE_RED: Color = [0.94, 0.72, 0.75];

const _: () = {
    assert!(TEXT_WIDTH_PT > 0.0);
    assert!(PAGE_HEIGHT_PT > 2.0 * MARGIN_PT);
};

#[derive(Clone, Copy)]
struct LineStyle {
    size_pt: f64,
    step_pt: f64,
}

const TITLE: LineStyle = LineStyle {
    size_pt: 21.0,
    step_pt: 32.0,
};
const BODY: LineStyle = LineStyle {
    size_pt: 11.0,
    step_pt: 18.0,
};
const HANDWRITING: LineStyle = LineStyle {
    size_pt: 16.0,
    step_pt: 24.0,
};

struct Writer {
    pdf: Builder,
    font: Font,
    body: LineStyle,
    ruled: bool,
    color: Color,
    page: usize,
    cursor_y_pt: f64,
}

/// Latin, Greek and Cyrillic letters, punctuation and symbols are drawn one glyph per
/// character. Combining marks and every other script go to the caller's shaping engine.
fn needs_no_shaping(c: char) -> bool {
    matches!(c,
        ' '..='~' | '\u{a0}'..='\u{2ff}' | '\u{370}'..='\u{482}' | '\u{48a}'..='\u{52f}'
        | '\u{1e00}'..='\u{1fff}' | '\u{2010}'..='\u{2027}' | '\u{2030}'..='\u{205e}'
        | '\u{2070}'..='\u{209c}' | '\u{20a0}'..='\u{20c0}' | '\u{2100}'..='\u{22ff}')
        && c != '\u{ad}'
}

impl Writer {
    fn add_page(&mut self) -> Result<(), i32> {
        self.page = self
            .pdf
            .add_page(PAGE_WIDTH_PT, PAGE_HEIGHT_PT)
            .map_err(|_| STATUS_INVALID)?;
        self.cursor_y_pt = PAGE_HEIGHT_PT - MARGIN_PT - self.body.size_pt;
        if self.ruled {
            self.draw_rules().map_err(|_| STATUS_INVALID)?;
        }
        Ok(())
    }

    fn draw_rules(&mut self) -> pdfc_build::Result<()> {
        assert!(self.cursor_y_pt >= MARGIN_PT);
        let mut y_pt = self.cursor_y_pt - 4.0;
        while y_pt >= MARGIN_PT - 4.0 {
            let (from, to) = ([35.0, y_pt], [PAGE_WIDTH_PT - 32.0, y_pt]);
            self.pdf.line(self.page, from, to, 0.6, RULE_BLUE)?;
            y_pt -= self.body.step_pt;
        }
        let from = [45.0, MARGIN_PT - 5.0];
        let to = [45.0, PAGE_HEIGHT_PT - MARGIN_PT + 6.0];
        self.pdf.line(self.page, from, to, 0.75, RULE_RED)
    }

    fn draw(&mut self, line: &str, style: LineStyle) -> Result<(), i32> {
        if self.cursor_y_pt < MARGIN_PT {
            self.add_page()?;
        }
        if !line.is_empty() {
            let at = [MARGIN_PT, self.cursor_y_pt];
            self.pdf
                .text(self.page, &self.font, style.size_pt, at, self.color, line)
                .map_err(|_| STATUS_UNSUPPORTED)?;
        }
        self.cursor_y_pt -= style.step_pt;
        Ok(())
    }

    fn width_pt(&self, text: &str, style: LineStyle) -> Result<f64, i32> {
        self.font
            .width(text, style.size_pt)
            .map_err(|_| STATUS_UNSUPPORTED)
    }

    /// Breaks at white space, and inside a word only when the word is wider than the page.
    fn draw_paragraph(&mut self, paragraph: &str, style: LineStyle) -> Result<(), i32> {
        let space_pt = self.width_pt(" ", style)?;
        let mut line = String::new();
        let mut line_pt = 0.0;
        for word in paragraph.split_whitespace() {
            let word_pt = self.width_pt(word, style)?;
            let gap_pt = if line.is_empty() { 0.0 } else { space_pt };
            if line_pt + gap_pt + word_pt <= TEXT_WIDTH_PT {
                if !line.is_empty() {
                    line.push(' ');
                }
                line.push_str(word);
                line_pt += gap_pt + word_pt;
                continue;
            }
            if !line.is_empty() {
                self.draw(&line, style)?;
            }
            line.clear();
            line_pt = 0.0;
            for c in word.chars() {
                let char_pt = self.width_pt(c.encode_utf8(&mut [0; 4]), style)?;
                if !line.is_empty() && line_pt + char_pt > TEXT_WIDTH_PT {
                    self.draw(&line, style)?;
                    line.clear();
                    line_pt = 0.0;
                }
                line.push(c);
                line_pt += char_pt;
            }
        }
        self.draw(&line, style)
    }
}

/// Input: `u32` style, `u32` font length, the font, `u32` title length, the title, the text.
fn text_pages(packed: &[u8]) -> Result<Vec<u8>, i32> {
    let mut offset_bytes = 0;
    let mut part = |length_max: usize| -> Option<&[u8]> {
        let length = read_u32_le(packed, &mut offset_bytes)? as usize;
        if length > length_max {
            return None;
        }
        read_slice(packed, &mut offset_bytes, length)
    };
    let style = part(4).ok_or(STATUS_INVALID)?;
    let font_bytes = part(FONT_BYTES_MAX).ok_or(STATUS_INVALID)?;
    let title = part(TEXT_BYTES_MAX).ok_or(STATUS_INVALID)?;
    let text = part(TEXT_BYTES_MAX).ok_or(STATUS_INVALID)?;
    if offset_bytes != packed.len() {
        return Err(STATUS_INVALID);
    }
    let style = u32::from_le_bytes(style.try_into().map_err(|_| STATUS_INVALID)?);
    let title = std::str::from_utf8(title).map_err(|_| STATUS_INVALID)?;
    let text = std::str::from_utf8(text).map_err(|_| STATUS_INVALID)?;
    let ink = match style {
        STYLE_BODY | STYLE_HANDWRITING => INK_BODY,
        STYLE_HANDWRITING_BLUE => INK_BLUE,
        _ => return Err(STATUS_INVALID),
    };

    let mut characters = BTreeSet::from([' ']);
    characters.extend(
        title
            .chars()
            .chain(text.chars())
            .filter(|c| !matches!(c, '\n' | '\t')),
    );
    if !characters.iter().copied().all(needs_no_shaping) {
        return Err(STATUS_UNSUPPORTED);
    }
    let repertoire: String = characters.into_iter().collect();
    let mut pdf = Builder::new();
    let font = pdf
        .embed_font(font_bytes, &repertoire)
        .map_err(|_| STATUS_UNSUPPORTED)?;
    let ruled = style != STYLE_BODY;
    let mut writer = Writer {
        pdf,
        font,
        body: if ruled { HANDWRITING } else { BODY },
        ruled,
        color: ink,
        page: 0,
        cursor_y_pt: 0.0,
    };
    writer.add_page()?;
    if !title.is_empty() {
        writer.draw_paragraph(title, TITLE)?;
    }
    for paragraph in text.split('\n') {
        writer.draw_paragraph(paragraph, writer.body)?;
    }
    writer.pdf.save().map_err(|_| STATUS_INVALID)
}

/// # Safety
/// `input` must be valid for `length` bytes and `result` for an eight-byte descriptor.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn text_pages_run(input: *const u8, length: usize, result: *mut u8) -> i32 {
    // SAFETY: Forwarded from this function's contract.
    let Some(packed) = (unsafe { input_bytes(input, length, result) }) else {
        return STATUS_INVALID;
    };
    match text_pages(packed) {
        // SAFETY: `input_bytes` rejected a null `result`; the caller vouches for its size.
        Ok(output) => unsafe { publish_owned(output, result) },
        Err(status) => status,
    }
}
