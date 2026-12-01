use regex::{Regex, RegexBuilder};
use std::sync::OnceLock;

#[derive(Clone, Copy)]
enum Boundary {
    None,
    Word,
    Digit,
    DigitRange,
}

struct Pattern {
    regex: Regex,
    boundary: Boundary,
}

#[derive(Debug, Default, Eq, PartialEq)]
pub struct RedactionAnalysis {
    pub match_count: u64,
    pub item_indices: Vec<u32>,
}

fn build_regex(pattern: &str, case_insensitive: bool) -> Regex {
    RegexBuilder::new(pattern)
        .case_insensitive(case_insensitive)
        .unicode(false)
        .build()
        .expect("redaction patterns are valid")
}

fn patterns() -> &'static [Pattern; 5] {
    static PATTERNS: OnceLock<[Pattern; 5]> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            Pattern {
                regex: build_regex(
                    r"[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+",
                    true,
                ),
                boundary: Boundary::None,
            },
            Pattern {
                regex: build_regex(r"[A-Z]{5}[0-9]{4}[A-Z]", false),
                boundary: Boundary::Word,
            },
            Pattern {
                regex: build_regex(r"[2-9][0-9]{3}[ -]?[0-9]{4}[ -]?[0-9]{4}", false),
                boundary: Boundary::Word,
            },
            Pattern {
                regex: build_regex(r"(?:\+91[ .-]?)?[6-9][0-9]{4}[ .-]?[0-9]{5}", false),
                boundary: Boundary::Digit,
            },
            Pattern {
                regex: build_regex(r"(?:[0-9][ -]?){12,18}[0-9]", false),
                boundary: Boundary::DigitRange,
            },
        ]
    })
}

fn is_word(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_'
}

fn has_boundary(text: &str, start: usize, end: usize, boundary: Boundary) -> bool {
    let previous = text[..start].chars().next_back();
    let next = text[end..].chars().next();
    match boundary {
        Boundary::None => true,
        Boundary::Word => !previous.is_some_and(is_word) && !next.is_some_and(is_word),
        Boundary::Digit | Boundary::DigitRange => {
            !previous.is_some_and(|character| character.is_ascii_digit())
                && !next.is_some_and(|character| character.is_ascii_digit())
        }
    }
}

fn shorter_digit_match_end(
    pattern: &Pattern,
    text: &str,
    start: usize,
    end: usize,
) -> Option<usize> {
    if !matches!(pattern.boundary, Boundary::DigitRange)
        || text[..start]
            .chars()
            .next_back()
            .is_some_and(|character| character.is_ascii_digit())
    {
        return None;
    }
    for candidate_end in (start + 1..end).rev() {
        if !text.is_char_boundary(candidate_end)
            || !text[..candidate_end]
                .chars()
                .next_back()
                .is_some_and(|character| character.is_ascii_digit())
            || text[candidate_end..]
                .chars()
                .next()
                .is_some_and(|character| character.is_ascii_digit())
        {
            continue;
        }
        let candidate = &text[start..candidate_end];
        if pattern
            .regex
            .find(candidate)
            .is_some_and(|found| found.start() == 0 && found.end() == candidate.len())
        {
            return Some(candidate_end);
        }
    }
    None
}

pub fn analyze_text_items(items: &[String]) -> RedactionAnalysis {
    let mut text = String::new();
    let mut spans = Vec::with_capacity(items.len());
    for item in items {
        let start = text.len();
        text.push_str(item);
        let end = text.len();
        text.push(' ');
        spans.push((start, end));
    }

    let mut analysis = RedactionAnalysis::default();
    let mut selected = vec![false; items.len()];
    for pattern in patterns() {
        let mut search = 0;
        while let Some(found) = pattern.regex.find_at(&text, search) {
            let matched_end = if has_boundary(&text, found.start(), found.end(), pattern.boundary) {
                found.end()
            } else if let Some(end) =
                shorter_digit_match_end(pattern, &text, found.start(), found.end())
            {
                end
            } else {
                search = found.start() + 1;
                continue;
            };
            analysis.match_count += 1;
            for (index, (start, end)) in spans.iter().enumerate() {
                if found.start() < *end && matched_end > *start && !selected[index] {
                    selected[index] = true;
                    analysis.item_indices.push(index as u32);
                }
            }
            search = matched_end;
        }
    }
    analysis
}

fn read_u32(input: &[u8], offset: &mut usize) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let bytes = input.get(*offset..end)?;
    *offset = end;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

pub fn decode_items(input: &[u8]) -> Option<Vec<String>> {
    let mut offset = 0;
    let count = read_u32(input, &mut offset)? as usize;
    if count > input.len().saturating_sub(offset) / 4 {
        return None;
    }
    let mut items = Vec::with_capacity(count);
    for _ in 0..count {
        let length = read_u32(input, &mut offset)? as usize;
        let end = offset.checked_add(length)?;
        let item = std::str::from_utf8(input.get(offset..end)?).ok()?;
        items.push(item.to_owned());
        offset = end;
    }
    (offset == input.len()).then_some(items)
}

#[cfg(test)]
mod tests {
    use super::{RedactionAnalysis, analyze_text_items, decode_items};

    fn items(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn matches_all_candidate_patterns_across_item_boundaries() {
        assert_eq!(
            analyze_text_items(&items(&[
                "Reach ALICE+one@Example.com",
                "PAN ABCDE1234F",
                "Aadhaar 2345 6789 0123",
                "Phone +91 98765",
                "43210; Long 1234",
                "5678 9012 3456",
            ])),
            RedactionAnalysis {
                match_count: 6,
                item_indices: vec![0, 1, 2, 5, 3, 4],
            }
        );
    }

    #[test]
    fn keeps_javascript_word_and_digit_boundaries() {
        assert_eq!(
            analyze_text_items(&items(&[
                "xABCDE1234F",
                "ABCDE1234Fx",
                "x2345 6789 0123",
                "2345 6789 0123x",
                "12345678901234567890",
                "9123456789",
            ])),
            RedactionAnalysis {
                match_count: 3,
                item_indices: vec![2, 3, 5],
            }
        );
    }

    #[test]
    fn maps_unicode_text_to_the_correct_item() {
        assert_eq!(
            analyze_text_items(&items(&["😀", "ABCDE1234F"])),
            RedactionAnalysis {
                match_count: 1,
                item_indices: vec![1],
            }
        );
    }

    #[test]
    fn retries_matches_after_rejected_numeric_boundaries() {
        assert_eq!(
            analyze_text_items(&items(&[
                "198765 98765 98765",
                "12345678901234567890 1234567890123",
            ])),
            RedactionAnalysis {
                match_count: 3,
                item_indices: vec![0, 1],
            }
        );
    }

    #[test]
    fn decodes_length_prefixed_utf8_items() {
        assert_eq!(
            decode_items(&[2, 0, 0, 0, 2, 0, 0, 0, 0xc3, 0xa9, 0, 0, 0, 0]),
            Some(vec!["é".to_owned(), "".to_owned()])
        );
        assert_eq!(decode_items(&[1, 0, 0, 0, 3, 0, 0, 0, 0xff]), None);
    }
}
