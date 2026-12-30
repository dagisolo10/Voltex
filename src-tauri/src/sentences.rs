// Sentence segmentation shared (by fixture tests) with the extension's TS splitter.
// All emitted offsets are UTF-16 code units so JS `text.slice(start, end)` is exact.
use serde::Serialize;

const MAX_SEGMENT_CHARS: usize = 320;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SentenceSpan {
    pub index: usize,
    pub char_start: usize,
    pub char_end: usize,
    pub text: String,
}

fn is_terminal(c: char) -> bool {
    matches!(c, '.' | '!' | '?' | '…' | '。' | '！' | '？')
}

fn is_cjk_terminal(c: char) -> bool {
    matches!(c, '。' | '！' | '？')
}

fn is_closing(c: char) -> bool {
    matches!(c, '"' | '\'' | '”' | '’' | ')' | ']' | '」' | '』' | '】')
}

fn is_clause_break(c: char) -> bool {
    matches!(c, ',' | ';' | '—' | ':' | '，' | '；' | '：')
}

fn is_quote_or_open(c: char) -> bool {
    matches!(c, '"' | '\'' | '“' | '‘' | '(' | '[' | '「' | '『' | '【')
}

fn is_abbreviation_or_initial(chars: &[char], dot: usize) -> bool {
    let mut start = dot;
    while start > 0 && (chars[start - 1].is_ascii_alphabetic() || chars[start - 1] == '.') {
        start -= 1;
    }
    if start >= dot {
        return false;
    }
    let word: String = chars[start..dot].iter().collect();
    let normalized: String = word
        .chars()
        .filter(|c| *c != '.')
        .flat_map(|c| c.to_lowercase())
        .collect();
    if matches!(
        normalized.as_str(),
        "mr" | "mrs"
            | "ms"
            | "dr"
            | "prof"
            | "st"
            | "vs"
            | "etc"
            | "eg"
            | "ie"
            | "fig"
            | "no"
            | "jr"
            | "sr"
            | "mt"
            | "inc"
            | "ltd"
            | "co"
            | "approx"
            | "est"
            | "us"
            | "uk"
    ) {
        return true;
    }
    if word.len() == 1 && word.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) {
        let before = if start > 0 {
            Some(chars[start - 1])
        } else {
            None
        };
        if before.is_none_or(|c| c.is_whitespace() || is_quote_or_open(c)) {
            let mut next = dot + 1;
            while next < chars.len() && chars[next].is_whitespace() {
                next += 1;
            }
            if next + 1 < chars.len() && chars[next].is_ascii_alphabetic() && chars[next + 1] == '.'
            {
                return true;
            }
            if word.chars().next().is_some_and(|c| c.is_ascii_uppercase())
                && next < chars.len()
                && chars[next].is_ascii_uppercase()
            {
                return true;
            }
        }
    }
    false
}

fn is_boundary(chars: &[char], i: usize) -> bool {
    let terminal = chars[i];
    if !is_terminal(terminal) {
        return false;
    }
    if is_cjk_terminal(terminal) {
        return true;
    }
    if terminal == '.' && is_abbreviation_or_initial(chars, i) {
        return false;
    }
    let mut next = i + 1;
    while next < chars.len() && is_closing(chars[next]) {
        next += 1;
    }
    next >= chars.len() || chars[next].is_whitespace()
}

fn trim_range(chars: &[char], mut start: usize, mut end: usize) -> Option<(usize, usize)> {
    while start < end && chars[start].is_whitespace() {
        start += 1;
    }
    while end > start && chars[end - 1].is_whitespace() {
        end -= 1;
    }
    (start < end).then_some((start, end))
}

fn split_oversize(chars: &[char], start: usize, end: usize, out: &mut Vec<(usize, usize)>) {
    let mut s = start;
    while s + MAX_SEGMENT_CHARS < end {
        let limit = s + MAX_SEGMENT_CHARS;
        let min_cut = s + MAX_SEGMENT_CHARS * 45 / 100;
        let mut cut = None;
        for i in (min_cut..limit).rev() {
            if is_clause_break(chars[i]) {
                cut = Some(i + 1);
                break;
            }
        }
        if cut.is_none() {
            for i in (s..limit).rev() {
                if chars[i].is_whitespace() {
                    cut = Some(i);
                    break;
                }
            }
        }
        let cut = cut.filter(|c| *c > s).unwrap_or(limit);
        if let Some(trimmed) = trim_range(chars, s, cut) {
            out.push(trimmed);
        }
        s = cut;
    }
    if let Some(trimmed) = trim_range(chars, s, end) {
        out.push(trimmed);
    }
}

pub fn split_sentences(text: &str) -> Vec<SentenceSpan> {
    let chars: Vec<char> = text.chars().collect();
    let mut offsets = Vec::with_capacity(chars.len() + 1);
    let mut utf16 = 0usize;
    offsets.push(0);
    for c in &chars {
        utf16 += c.len_utf16();
        offsets.push(utf16);
    }

    let mut raw = Vec::new();
    let mut segment_start = 0;
    for i in 0..chars.len() {
        if !is_boundary(&chars, i) {
            continue;
        }
        let mut end = i + 1;
        while end < chars.len() && is_closing(chars[end]) {
            end += 1;
        }
        if let Some(trimmed) = trim_range(&chars, segment_start, end) {
            raw.push(trimmed);
        }
        segment_start = end;
    }
    if let Some(trimmed) = trim_range(&chars, segment_start, chars.len()) {
        raw.push(trimmed);
    }

    let mut spans = Vec::new();
    for (start, end) in raw {
        split_oversize(&chars, start, end, &mut spans);
    }
    spans
        .into_iter()
        .enumerate()
        .map(|(index, (start, end))| SentenceSpan {
            index,
            char_start: offsets[start],
            char_end: offsets[end],
            text: chars[start..end].iter().collect(),
        })
        .collect()
}

pub fn slice_utf16(text: &str, start: usize, end: usize) -> &str {
    let mut utf16 = 0usize;
    let mut byte_start = None;
    let mut byte_end = None;
    for (idx, ch) in text.char_indices() {
        if byte_start.is_none() && utf16 >= start {
            byte_start = Some(idx);
        }
        utf16 += ch.len_utf16();
        if byte_end.is_none() && utf16 >= end {
            byte_end = Some(idx + ch.len_utf8());
            break;
        }
    }
    let start = byte_start.unwrap_or(text.len());
    let end = byte_end.unwrap_or(text.len());
    &text[start..end.max(start)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn splits_fixture_cases_matching_typescript() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("tests/fixtures/sentences.json");
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(&std::fs::read_to_string(fixture).unwrap()).unwrap();
        for case in cases {
            let text = case["text"].as_str().unwrap();
            let expected = case["sentences"].as_array().unwrap();
            let actual = split_sentences(text);
            assert_eq!(actual.len(), expected.len(), "case: {text:?}");
            for (span, want) in actual.iter().zip(expected) {
                assert_eq!(span.text, want.as_str().unwrap(), "case: {text:?}");
            }
            for span in &actual {
                assert_eq!(
                    slice_utf16(text, span.char_start, span.char_end),
                    span.text,
                    "UTF-16 offsets must slice original text (case: {text:?})"
                );
            }
        }
    }

    #[test]
    fn emits_utf16_offsets_for_emoji_and_accented_text() {
        let text = "😀 Hello! Café time. 🎉 Done.";
        let spans = split_sentences(text);
        assert_eq!(spans.len(), 3);
        assert_eq!(spans[1].char_start, 10);
        assert_eq!(spans[2].char_start, 21);
        for span in &spans {
            assert_eq!(slice_utf16(text, span.char_start, span.char_end), span.text);
        }
    }

    #[test]
    fn caps_long_sentences_and_keeps_contiguous_offsets() {
        let text = format!("{} and more.", "word ".repeat(140));
        let spans = split_sentences(&text);
        assert!(spans.len() >= 3);
        assert!(
            spans
                .iter()
                .all(|s| s.text.encode_utf16().count() <= MAX_SEGMENT_CHARS)
        );
        let mut cursor = 0;
        for span in &spans {
            assert!(span.char_start >= cursor);
            assert!(span.char_end > span.char_start);
            cursor = span.char_end;
        }
    }
}
