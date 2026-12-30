use serde::Serialize;

use crate::settings::VoiceInfo;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageGuess {
    pub code: String,
    pub name: String,
    pub confidence: f64,
    pub reliable: bool,
    pub suggested_voice: Option<String>,
    pub reason: String,
}

fn iso2(code3: &str) -> &'static str {
    match code3 {
        "eng" => "en",
        "fra" => "fr",
        "deu" => "de",
        "spa" => "es",
        "por" => "pt",
        "ita" => "it",
        "rus" => "ru",
        "zho" => "zh",
        "jpn" => "ja",
        "kor" => "ko",
        "ara" => "ar",
        "hin" => "hi",
        "nld" => "nl",
        "swe" => "sv",
        "nor" => "no",
        "dan" => "da",
        "fin" => "fi",
        "pol" => "pl",
        "ces" => "cs",
        "tur" => "tr",
        "ukr" => "uk",
        "vie" => "vi",
        "tha" => "th",
        "ind" => "id",
        "heb" => "he",
        "ell" => "el",
        "rum" => "ro",
        "hun" => "hu",
        "bul" => "bg",
        "cat" => "ca",
        "srp" => "sr",
        "hrv" => "hr",
        "slk" => "sk",
        "slv" => "sl",
        "lit" => "lt",
        "lav" => "lv",
        "est" => "et",
        "fas" => "fa",
        "ben" => "bn",
        "tam" => "ta",
        "tel" => "te",
        "mar" => "mr",
        "urd" => "ur",
        "swa" => "sw",
        "amh" => "am",
        "fil" => "tl",
        "msa" => "ms",
        _ => "",
    }
}

fn voice_matches_language(voice: &VoiceInfo, iso: &str, code3: &str, name: &str) -> bool {
    let hay = format!("{} {}", voice.label, voice.name).to_lowercase();
    let lang_part = name.to_lowercase();
    hay.contains(&format!("{iso}_"))
        || hay.contains(&format!("{iso}-"))
        || hay.contains(&format!("{iso} "))
        || hay.contains(code3)
        || (!lang_part.is_empty() && hay.contains(&lang_part))
}

pub fn suggest_language(text: &str, voices: &[VoiceInfo]) -> LanguageGuess {
    let sample: String = text.chars().take(2000).collect();
    let Some(info) = whatlang::detect(&sample) else {
        return LanguageGuess {
            code: String::new(),
            name: "Unknown".to_string(),
            confidence: 0.0,
            reliable: false,
            suggested_voice: None,
            reason: "Not enough text to detect a language.".to_string(),
        };
    };
    let code3 = info.lang().code();
    let iso = iso2(code3);
    let name = info.lang().eng_name().to_string();
    let confidence = info.confidence();
    let reliable = sample.trim().chars().count() >= 20 && confidence >= 0.7;
    let suggested_voice = if iso.is_empty() || !reliable {
        None
    } else {
        voices
            .iter()
            .find(|v| voice_matches_language(v, iso, code3, &name))
            .map(|v| v.path.clone())
    };
    let reason = if iso.is_empty() {
        format!("Detected {name}, but no matching installed voice is known.")
    } else if !reliable {
        format!(
            "Detected {name} with low confidence ({:.0}%).",
            confidence * 100.0
        )
    } else if suggested_voice.is_some() {
        format!(
            "Detected {name} ({:.0}%) and found a matching installed voice.",
            confidence * 100.0
        )
    } else {
        format!(
            "Detected {name} ({:.0}%), but no {iso} voice is installed.",
            confidence * 100.0
        )
    };
    LanguageGuess {
        code: iso.to_string(),
        name,
        confidence,
        reliable,
        suggested_voice,
        reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voice(label: &str) -> VoiceInfo {
        VoiceInfo {
            path: format!("/models/{label}.onnx"),
            name: label.to_string(),
            label: label.to_string(),
            has_config: true,
        }
    }

    #[test]
    fn detects_english_and_french() {
        let voices = vec![
            voice("English (US) mike medium"),
            voice("French leslie medium"),
        ];
        let en = suggest_language(
            "The quick brown fox jumps over the lazy dog while reading a book.",
            &voices,
        );
        assert_eq!(en.code, "en");
        assert!(en.suggested_voice.is_some());
        let fr = suggest_language(
            "Le renard brun rapide saute par-dessus le chien paresseux dans le jardin.",
            &voices,
        );
        assert_eq!(fr.code, "fr");
        assert!(fr.suggested_voice.is_some());
    }
}
