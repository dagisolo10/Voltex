use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationRule {
    #[serde(default)]
    pub id: String,
    pub pattern: String,
    pub replacement: String,
    #[serde(default = "default_global_scope")]
    pub scope: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_global_scope() -> String {
    "global".to_string()
}

fn default_true() -> bool {
    true
}

impl PronunciationRule {
    pub fn sanitize(&mut self) -> bool {
        self.pattern = self.pattern.trim().to_string();
        self.replacement = self.replacement.trim().to_string();
        self.scope = self.scope.trim().to_string();
        if self.id.trim().is_empty() {
            let mut hasher = Sha256::new();
            hasher.update(self.pattern.as_bytes());
            hasher.update(self.scope.as_bytes());
            hasher.update([self.case_sensitive as u8]);
            self.id = hasher
                .finalize()
                .iter()
                .take(6)
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
        }
        if self.scope.is_empty() {
            self.scope = default_global_scope();
        }
        if self.scope != "global" && !self.scope.starts_with("voice:") {
            self.scope = default_global_scope();
        }
        !self.pattern.is_empty()
            && !self.replacement.is_empty()
            && self.pattern.chars().count() <= 120
            && self.replacement.chars().count() <= 240
    }

    fn specificity(&self, voice_key: &str) -> u8 {
        let voice_match = self.scope == format!("voice:{voice_key}");
        match (voice_match, self.case_sensitive) {
            (true, true) => 4,
            (true, false) => 3,
            (false, true) => 2,
            (false, false) => 1,
        }
    }
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn is_compound_link(c: char) -> bool {
    matches!(c, '.' | '-' | '\'' | '’')
}

fn continues_word_before(chars: &[char], start: usize) -> bool {
    if start == 0 {
        return false;
    }
    let prev = chars[start - 1];
    if is_word_char(prev) {
        return true;
    }
    is_compound_link(prev) && start >= 2 && is_word_char(chars[start - 2])
}

fn continues_word_after(chars: &[char], end: usize) -> bool {
    if end >= chars.len() {
        return false;
    }
    let next = chars[end];
    if is_word_char(next) {
        return true;
    }
    is_compound_link(next) && end + 1 < chars.len() && is_word_char(chars[end + 1])
}

#[derive(Debug, Clone, Copy)]
enum PatToken {
    Char(char),
    Spaces,
}

fn collapsed_pattern(pattern: &str) -> Vec<PatToken> {
    let mut out: Vec<PatToken> = Vec::new();
    let mut pending_space = false;
    for ch in pattern.chars() {
        if ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            out.push(PatToken::Spaces);
            pending_space = false;
        }
        out.push(PatToken::Char(ch));
    }
    out
}

fn match_from(
    chars: &[char],
    pos: usize,
    token: &[PatToken],
    case_sensitive: bool,
) -> Option<usize> {
    let Some((first, rest)) = token.split_first() else {
        return Some(pos);
    };
    match first {
        PatToken::Char(expected) => {
            let actual = *chars.get(pos)?;
            let equal = if case_sensitive {
                actual == *expected
            } else {
                actual.to_lowercase().eq(expected.to_lowercase())
            };
            if !equal {
                return None;
            }
            match_from(chars, pos + 1, rest, case_sensitive)
        }
        PatToken::Spaces => {
            let mut cursor = pos;
            while cursor < chars.len() && chars[cursor].is_whitespace() {
                cursor += 1;
            }
            if cursor == pos {
                return None;
            }
            match_from(chars, cursor, rest, case_sensitive)
        }
    }
}

fn match_at(
    chars: &[char],
    start: usize,
    token: &[PatToken],
    case_sensitive: bool,
) -> Option<usize> {
    let start_word = matches!(token.first(), Some(PatToken::Char(c)) if is_word_char(*c));
    let end_word = matches!(token.last(), Some(PatToken::Char(c)) if is_word_char(*c));
    if start_word && continues_word_before(chars, start) {
        return None;
    }
    let end = match_from(chars, start, token, case_sensitive)?;
    if end_word && continues_word_after(chars, end) {
        return None;
    }
    Some(end)
}

pub fn apply_pronunciation(text: &str, rules: &[PronunciationRule], voice_key: &str) -> String {
    let active: Vec<(&PronunciationRule, Vec<PatToken>)> = rules
        .iter()
        .filter(|r| r.enabled && r.specificity(voice_key) > 0)
        .map(|r| (r, collapsed_pattern(&r.pattern)))
        .filter(|(_, token)| !token.is_empty())
        .collect();
    if active.is_empty() {
        return text.to_string();
    }

    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let mut best: Option<(u8, usize, usize, &str)> = None;
        for (rule, token) in &active {
            if let Some(end) = match_at(&chars, i, token, rule.case_sensitive) {
                let specificity = rule.specificity(voice_key);
                let length = end - i;
                let replace_better = match best {
                    None => true,
                    Some((bs, bl, _, _)) => specificity > bs || (specificity == bs && length > bl),
                };
                if replace_better {
                    best = Some((specificity, length, end, &rule.replacement));
                }
            }
        }
        if let Some((_, _, end, replacement)) = best {
            out.push_str(replacement);
            i = end;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

pub fn ruleset_digest(rules: &[PronunciationRule]) -> String {
    let enabled: Vec<&PronunciationRule> = rules.iter().filter(|r| r.enabled).collect();
    let json = serde_json::to_string(&enabled).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(json.as_bytes());
    hasher
        .finalize()
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

pub fn load_pronunciations(app_data: &Path) -> Vec<PronunciationRule> {
    let file = app_data.join("pronunciations.json");
    let Ok(raw) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let mut rules: Vec<PronunciationRule> = serde_json::from_str(&raw).unwrap_or_default();
    rules.retain(|r| !r.pattern.trim().is_empty() && !r.replacement.trim().is_empty());
    for r in &mut rules {
        r.sanitize();
    }
    rules.truncate(500);
    rules
}

pub fn save_pronunciations(app_data: &Path, rules: &[PronunciationRule]) -> Result<(), String> {
    fs::create_dir_all(app_data).map_err(|e| format!("Could not create app data folder: {e}"))?;
    let mut cleaned: Vec<PronunciationRule> = rules.to_vec();
    cleaned.retain_mut(|r| r.sanitize());
    cleaned.truncate(500);
    let json = serde_json::to_string_pretty(&cleaned)
        .map_err(|e| format!("Could not serialize rules: {e}"))?;
    crate::library::atomic_write(&app_data.join("pronunciations.json"), json.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(
        pattern: &str,
        replacement: &str,
        scope: &str,
        case_sensitive: bool,
    ) -> PronunciationRule {
        PronunciationRule {
            id: String::new(),
            pattern: pattern.to_string(),
            replacement: replacement.to_string(),
            scope: scope.to_string(),
            case_sensitive,
            enabled: true,
        }
    }

    #[test]
    fn replaces_whole_words_and_phrases_only() {
        let rules = vec![
            rule("nginx", "engine ex", "global", false),
            rule("Node.js", "node js", "global", false),
            rule("SQL", "S Q L", "global", true),
        ];
        let input = "nginx and nginx.conf and mynginx use SQL, not sql, with Node.js";
        assert_eq!(
            apply_pronunciation(input, &rules, "piper:voice"),
            "engine ex and nginx.conf and mynginx use S Q L, not sql, with node js"
        );
    }

    #[test]
    fn matches_flexible_internal_whitespace_and_symbols() {
        let rules = vec![
            rule("C++", "C plus plus", "global", false),
            rule("New  York", "New York", "global", false),
        ];
        assert_eq!(
            apply_pronunciation("C++ in New   York", &rules, "kokoro:3"),
            "C plus plus in New York"
        );
    }

    #[test]
    fn per_voice_rules_win_over_global() {
        let rules = vec![
            rule("Tauri", "taw ree", "global", false),
            rule("Tauri", "tor ee", "voice:kokoro:3", false),
        ];
        assert_eq!(apply_pronunciation("Tauri", &rules, "kokoro:3"), "tor ee");
        assert_eq!(apply_pronunciation("Tauri", &rules, "kokoro:0"), "taw ree");
    }

    #[test]
    fn disabled_rules_do_not_apply_and_digest_changes() {
        let mut rules = vec![rule("nginx", "engine ex", "global", false)];
        let a = ruleset_digest(&rules);
        assert_eq!(apply_pronunciation("nginx", &rules, "piper:v"), "engine ex");
        rules[0].enabled = false;
        assert_eq!(apply_pronunciation("nginx", &rules, "piper:v"), "nginx");
        assert_ne!(a, ruleset_digest(&rules));
    }
}
