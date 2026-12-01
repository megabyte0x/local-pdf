use std::alloc::{alloc, dealloc, Layout};
use std::collections::{HashMap, HashSet};
use std::ptr;
use std::slice;
use std::str;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
    #[link_name = "math_log"]
    fn imported_math_log(value: f64) -> f64;
}

#[cfg(target_arch = "wasm32")]
fn javascript_log(value: f64) -> f64 {
    unsafe { imported_math_log(value) }
}

#[cfg(not(target_arch = "wasm32"))]
fn javascript_log(value: f64) -> f64 {
    value.ln()
}

pub fn rank_indices(lines: &[Vec<&str>], query_terms: &[&str], query_mode: bool) -> Vec<usize> {
    let mut terms = HashMap::<&str, usize>::new();
    if query_mode {
        for &term in query_terms {
            *terms.entry(term).or_default() += 1;
        }
    } else {
        for line in lines {
            for &term in line {
                *terms.entry(term).or_default() += 1;
            }
        }
    }
    let mut log_frequencies = HashMap::<usize, f64>::new();
    if !query_mode {
        for &frequency in terms.values() {
            log_frequencies
                .entry(frequency)
                .or_insert_with(|| javascript_log(frequency as f64));
        }
    }

    let mut ranked: Vec<_> = lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            let mut unique = HashSet::with_capacity(line.len());
            let mut score = 0.0;
            for &word in line {
                if unique.insert(word) {
                    let frequency = if query_mode {
                        terms.get(word).copied().unwrap_or(0)
                    } else {
                        terms.get(word).copied().unwrap_or(1)
                    };
                    if query_mode {
                        score += frequency as f64;
                    } else {
                        score += log_frequencies[&frequency];
                    }
                }
            }
            let score = if query_mode {
                score
            } else {
                score / (unique.len().max(1) as f64).sqrt()
            };
            (index, score)
        })
        .filter(|(_, score)| !query_mode || *score > 0.0)
        .collect();

    ranked.sort_by(|left, right| right.1.total_cmp(&left.1));
    let mut chosen: Vec<_> = ranked
        .into_iter()
        .take(if query_mode { 5 } else { 7 })
        .map(|(index, _)| index)
        .collect();
    if !query_mode {
        chosen.sort_unstable();
    }
    chosen
}

fn read_u32(bytes: &[u8], offset: &mut usize) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let value = u32::from_le_bytes(bytes.get(*offset..end)?.try_into().ok()?);
    *offset = end;
    Some(value)
}

fn read_tokens<'a>(bytes: &'a [u8], offset: &mut usize, count: usize) -> Option<Vec<&'a str>> {
    if count > bytes.len().saturating_sub(*offset) / 2 {
        return None;
    }
    let mut tokens = Vec::with_capacity(count);
    for _ in 0..count {
        let token_start = *offset;
        let token_length = bytes
            .get(token_start..)?
            .iter()
            .position(|byte| *byte == 0)?;
        if token_length == 0 {
            return None;
        }
        let token_end = token_start.checked_add(token_length)?;
        let token = str::from_utf8(bytes.get(token_start..token_end)?).ok()?;
        *offset = token_end.checked_add(1)?;
        tokens.push(token);
    }
    Some(tokens)
}

fn parse_request(bytes: &[u8]) -> Option<(bool, Vec<Vec<&str>>, Vec<&str>)> {
    let mut offset = 0;
    let query_mode = match read_u32(bytes, &mut offset)? {
        0 => false,
        1 => true,
        _ => return None,
    };
    let line_count = read_u32(bytes, &mut offset)? as usize;
    let counts_length = line_count.checked_add(1)?.checked_mul(4)?;
    if counts_length > bytes.len().saturating_sub(offset) {
        return None;
    }
    let line_token_counts: Vec<_> = (0..line_count)
        .map(|_| read_u32(bytes, &mut offset).map(|count| count as usize))
        .collect::<Option<_>>()?;
    let query_token_count = read_u32(bytes, &mut offset)? as usize;
    let mut lines = Vec::with_capacity(line_count);
    for count in line_token_counts {
        lines.push(read_tokens(bytes, &mut offset, count)?);
    }
    let query_terms = read_tokens(bytes, &mut offset, query_token_count)?;
    (offset == bytes.len()).then_some((query_mode, lines, query_terms))
}

#[no_mangle]
pub extern "C" fn excerpt_ranker_alloc(length: usize) -> *mut u8 {
    let Ok(layout) = Layout::array::<u8>(length) else {
        return ptr::null_mut();
    };
    if length == 0 {
        return ptr::null_mut();
    }
    unsafe { alloc(layout) }
}

/// Releases a request or result buffer allocated by [`excerpt_ranker_alloc`].
///
/// # Safety
/// `pointer` must be null or a live pointer returned by `excerpt_ranker_alloc`
/// for exactly `length` bytes, and it must not have been deallocated already.
#[no_mangle]
pub unsafe extern "C" fn excerpt_ranker_dealloc(pointer: *mut u8, length: usize) {
    if !pointer.is_null() && length > 0 {
        if let Ok(layout) = Layout::array::<u8>(length) {
            unsafe { dealloc(pointer, layout) };
        }
    }
}

/// Parses and ranks one serialized excerpt-ranking request.
///
/// # Safety
/// If non-null, `input_pointer` must reference `input_length` initialized,
/// readable bytes and `output_pointer` must reference `output_length` writable
/// bytes. The output buffer need not be initialized. Both regions must remain
/// valid for this call and must not overlap. On success, the first `count * 4`
/// output bytes are initialized; an error return leaves the output unchanged.
#[no_mangle]
pub unsafe extern "C" fn excerpt_ranker_run(
    input_pointer: *const u8,
    input_length: usize,
    output_pointer: *mut u8,
    output_length: usize,
) -> i32 {
    if input_pointer.is_null() || output_pointer.is_null() {
        return -1;
    }
    let input = unsafe { slice::from_raw_parts(input_pointer, input_length) };
    let Some((query_mode, lines, query_terms)) = parse_request(input) else {
        return -1;
    };
    let chosen = rank_indices(&lines, &query_terms, query_mode);
    let required_length = chosen.len() * 4;
    if required_length > output_length {
        return -2;
    }
    for (slot, index) in chosen.iter().enumerate() {
        let value = (*index as u32).to_le_bytes();
        unsafe {
            ptr::copy_nonoverlapping(value.as_ptr(), output_pointer.add(slot * 4), value.len());
        }
    }
    chosen.len() as i32
}

#[cfg(test)]
mod tests {
    use super::{excerpt_ranker_run, rank_indices};
    use std::mem::MaybeUninit;

    fn words<'a>(lines: &[&[&'a str]]) -> Vec<Vec<&'a str>> {
        lines.iter().map(|line| line.to_vec()).collect()
    }

    fn terms<'a>(values: &[&'a str]) -> Vec<&'a str> {
        values.to_vec()
    }

    #[test]
    fn query_frequency_weights_unique_line_terms() {
        let lines = words(&[&["rust", "rust", "rust"], &["wasm"], &["unmatched"]]);
        let ranked = rank_indices(
            &lines,
            &terms(&["rust", "rust", "wasm", "wasm", "wasm"]),
            true,
        );
        assert_eq!(ranked, vec![1, 0]);
    }

    #[test]
    fn query_ties_keep_input_order_and_stop_at_five() {
        let lines = words(&[
            &["common"],
            &["common"],
            &["common"],
            &["common"],
            &["common"],
            &["common"],
            &["common"],
        ]);
        assert_eq!(
            rank_indices(&lines, &terms(&["common"]), true),
            vec![0, 1, 2, 3, 4]
        );
    }

    #[test]
    fn summary_ties_keep_document_order_and_stop_at_seven() {
        let lines = words(&[
            &["same"],
            &["same"],
            &["same"],
            &["same"],
            &["same"],
            &["same"],
            &["same"],
            &["same"],
        ]);
        assert_eq!(rank_indices(&lines, &[], false), vec![0, 1, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn summary_uses_unique_term_frequency_and_sqrt_normalization() {
        let lines = words(&[
            &["shared", "shared", "one", "two", "three"],
            &["shared"],
            &["shared"],
            &["shared"],
            &["shared"],
            &["shared"],
            &["shared"],
            &["shared"],
        ]);
        assert_eq!(rank_indices(&lines, &[], false), vec![1, 2, 3, 4, 5, 6, 7]);
    }

    #[test]
    fn abi_writes_results_into_uninitialized_output_storage() {
        let mut request = Vec::new();
        for value in [1u32, 1, 1, 1] {
            request.extend_from_slice(&value.to_le_bytes());
        }
        request.extend_from_slice(b"alpha\0alpha\0");
        let mut output = [MaybeUninit::<u8>::uninit(); 4];
        let count = unsafe {
            excerpt_ranker_run(
                request.as_ptr(),
                request.len(),
                output.as_mut_ptr().cast(),
                output.len(),
            )
        };
        assert_eq!(count, 1);
        assert_eq!(
            output.map(|byte| unsafe { byte.assume_init() }),
            [0, 0, 0, 0]
        );
    }
}
