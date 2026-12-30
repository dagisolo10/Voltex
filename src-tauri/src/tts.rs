use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use thiserror::Error;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[cfg(test)]
const DEFAULT_VOICE_FILE: &str = "en_US-mike-medium.onnx";
const MAX_TEXT_CHARS: usize = 50_000;
const SYNTHESIS_TIMEOUT: Duration = Duration::from_secs(120);

static OUTPUT_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
pub struct TtsConfig {
    pub piper_bin: PathBuf,
    pub model_path: PathBuf,
    pub kokoro: Option<KokoroConfig>,
}

#[derive(Debug, Clone)]
pub struct KokoroConfig {
    pub python: PathBuf,
    pub model_dir: PathBuf,
    pub speaker: u32,
}

pub const KOKORO_VOICES: [&str; 28] = [
    "Alloy", "Aoede", "Bella", "Heart", "Jessica", "Kore", "Nicole", "Nova", "River", "Sarah",
    "Sky", "Adam", "Echo", "Eric", "Fenrir", "Liam", "Michael", "Onyx", "Puck", "Santa", "Alice",
    "Emma", "Isabella", "Lily", "Daniel", "Fable", "George", "Lewis",
];

impl TtsConfig {
    #[cfg(test)]
    pub fn new(piper_bin: PathBuf, model_path: PathBuf) -> Self {
        Self {
            piper_bin,
            model_path,
            kokoro: None,
        }
    }

    pub fn config_path(&self) -> PathBuf {
        let mut value = self.model_path.as_os_str().to_os_string();
        value.push(".json");
        PathBuf::from(value)
    }

    pub fn voice_label(&self) -> String {
        if let Some(k) = &self.kokoro {
            return format!(
                "Kokoro · {}",
                KOKORO_VOICES.get(k.speaker as usize).unwrap_or(&"Voice")
            );
        }
        let stem = self
            .model_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("voice");
        format!("Piper · {stem}")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesisResult {
    pub audio_path: String,
    pub voice_label: String,
}

#[derive(Debug, Error)]
pub enum TtsError {
    #[error("Please enter some text to read.")]
    EmptyText,

    #[error(
        "This passage is too long ({0} characters). Please keep each reading under {MAX_TEXT_CHARS} characters."
    )]
    TextTooLong(usize),

    #[error(
        "Piper executable was not found at {0}. Install Piper there or set its path in Settings."
    )]
    PiperNotFound(String),

    #[error(
        "Piper at {0} is not executable. Run `chmod +x` on it or point Settings to a valid Piper binary."
    )]
    #[cfg(unix)]
    PiperNotExecutable(String),

    #[error(
        "Voice model was not found at {0}. Choose another voice model in Settings or place en_US-mike-medium.onnx there."
    )]
    ModelNotFound(String),

    #[error(
        "Voice model config was not found at {0}. Expected the matching .onnx.json file next to the model."
    )]
    ModelConfigNotFound(String),

    #[error(
        "Could not prepare the audio output folder ({0}). Check that your user data directory is writable."
    )]
    OutputDir(String),

    #[error("Kokoro is not ready: {0}")]
    KokoroNotReady(String),

    #[error("Kokoro could not pronounce some words: {0}. Try a Piper voice for this passage, or remove the problematic symbol.")]
    KokoroPronunciation(String),

    #[error("Failed to start speech engine: {0}")]
    Spawn(String),

    #[error("Failed while sending text to the speech engine: {0}")]
    Stdin(String),

    #[error("The speech engine took too long (timed out after {0} seconds).")]
    Timeout(u64),

    #[error("The speech engine could not generate speech: {0}")]
    PiperFailed(String),

    #[error("The speech engine produced no valid audio file at {0}.")]
    MissingOutput(String),
}

fn validate_environment(config: &TtsConfig) -> Result<(), TtsError> {
    if let Some(k) = &config.kokoro {
        if !crate::capture::is_executable(&k.python) {
            return Err(TtsError::KokoroNotReady(format!(
                "Python not found or not executable: {}",
                k.python.display()
            )));
        }
        for name in [
            "model.onnx",
            "voices.bin",
            "tokens.txt",
            "lexicon-us-en.txt",
            "lexicon-zh.txt",
        ] {
            if !k.model_dir.join(name).is_file() {
                return Err(TtsError::KokoroNotReady(format!(
                    "Missing {}",
                    k.model_dir.join(name).display()
                )));
            }
        }
        if !k.model_dir.join("espeak-ng-data").is_dir() || k.speaker > 27 {
            return Err(TtsError::KokoroNotReady(
                "Expected Kokoro v1.0 model data and a valid speaker.".into(),
            ));
        }
        return Ok(());
    }
    let piper_display = config.piper_bin.display().to_string();
    if !config.piper_bin.is_file() {
        return Err(TtsError::PiperNotFound(piper_display));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let metadata = std::fs::metadata(&config.piper_bin)
            .map_err(|_| TtsError::PiperNotFound(piper_display.clone()))?;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err(TtsError::PiperNotExecutable(piper_display));
        }
    }

    if !config.model_path.is_file() {
        return Err(TtsError::ModelNotFound(
            config.model_path.display().to_string(),
        ));
    }

    let config_path = config.config_path();
    if !config_path.is_file() {
        return Err(TtsError::ModelConfigNotFound(
            config_path.display().to_string(),
        ));
    }

    Ok(())
}

fn normalized_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last_was_space = false;
    for ch in text.chars() {
        // Drop NUL and problematic invisible/control characters that some TTS
        // engines reject, while preserving normal writing (letters, marks,
        // punctuation, symbols, emojis) and meaningful whitespace.
        let bad_control = ch.is_control() && !matches!(ch, '\n' | '\r' | '\t');
        let invisible = matches!(
            ch,
            '\u{00AD}' // soft hyphen
                | '\u{034F}' // combining grapheme joiner
                | '\u{061C}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FE00}'..='\u{FE0F}' // variation selectors
                | '\u{FEFF}'
        );
        if bad_control || invisible || ch == '\u{FFFD}' {
            if !last_was_space {
                out.push(' ');
                last_was_space = true;
            }
            continue;
        }
        let mut ch = ch;
        // Normalize common typographic quotes/apostrophes.
        ch = match ch {
            '\u{2018}' | '\u{2019}' | '\u{2032}' => '\'',
            '\u{201C}' | '\u{201D}' | '\u{2033}' => '"',
            _ => ch,
        };
        // Normalize dash/minus variants that many TTS tokenizers choke on.
        ch = match ch {
            '\u{2010}' | '\u{2011}' | '\u{2012}' | '\u{2212}' | '\u{FE58}'
            | '\u{FE63}' | '\u{FF0D}' => '-',
            _ => ch,
        };
        // Em/en dashes become a pause; hyphens/minus become spaces so Kokoro
        // doesn't trip over raw '-' tokens (e.g. bullets/state-of-the-art).
        if matches!(ch, '\u{2013}' | '\u{2014}' | '\u{2015}') {
            out.push(',');
            out.push(' ');
            last_was_space = true;
            continue;
        }
        if ch == '-' {
            ch = ' ';
        }
        // Drop common markdown markers that are not meaningful to speak.
        if matches!(ch, '*' | '`' | '#' | '|' | '~') {
            ch = ' ';
        }
        let whitespace = ch.is_whitespace();
        if whitespace {
            if matches!(ch, '\n' | '\r') {
                // Keep paragraph breaks, but collapse runs.
                while out.ends_with(' ') || out.ends_with('\t') {
                    out.pop();
                }
                if !out.ends_with('\n') {
                    out.push('\n');
                }
                last_was_space = true;
            } else if !last_was_space {
                out.push(' ');
                last_was_space = true;
            }
        } else {
            out.push(ch);
            last_was_space = false;
        }
    }
    out.trim().to_string()
}

pub fn validate_text(text: &str) -> Result<(), TtsError> {
    let trimmed = normalized_text(text);
    if trimmed.is_empty() {
        return Err(TtsError::EmptyText);
    }
    let char_count = trimmed.chars().count();
    if char_count > MAX_TEXT_CHARS {
        return Err(TtsError::TextTooLong(char_count));
    }

    Ok(())
}

pub fn prepare_text(text: &str) -> Result<String, TtsError> {
    let trimmed = normalized_text(text);
    if trimmed.is_empty() {
        return Err(TtsError::EmptyText);
    }
    let char_count = trimmed.chars().count();
    if char_count > MAX_TEXT_CHARS {
        return Err(TtsError::TextTooLong(char_count));
    }
    Ok(trimmed)
}

pub async fn synthesize(
    text: &str,
    output_dir: &Path,
    config: &TtsConfig,
) -> Result<SynthesisResult, TtsError> {
    let trimmed = prepare_text(text)?;

    validate_environment(config)?;

    std::fs::create_dir_all(output_dir)
        .map_err(|e| TtsError::OutputDir(format!("{}: {e}", output_dir.display())))?;

    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let seq = OUTPUT_COUNTER.fetch_add(1, Ordering::Relaxed);
    let output_path = output_dir.join(format!("utterance-{millis}-{seq}.wav"));

    let mut command = if let Some(k) = &config.kokoro {
        let mut cmd = Command::new(&k.python);
        cmd.arg("-c")
            .arg(include_str!("kokoro-synthesis.py"))
            .arg(&k.model_dir)
            .arg(k.speaker.to_string())
            .arg(&output_path);
        cmd
    } else {
        let mut cmd = Command::new(&config.piper_bin);
        cmd.arg("--model")
            .arg(&config.model_path)
            .arg("--config")
            .arg(config.config_path())
            .arg("--output_file")
            .arg(&output_path);
        cmd
    };
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().map_err(|e| {
        let _ = std::fs::remove_file(&output_path);
        TtsError::Spawn(e.to_string())
    })?;

    let write_result = match child.stdin.take() {
        Some(mut stdin) => {
            let result = async {
                stdin.write_all(trimmed.as_bytes()).await?;
                stdin.write_all(b"\n").await
            }
            .await;
            drop(stdin);
            result
        }
        None => Err(std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "stdin unavailable",
        )),
    };

    if let Err(e) = write_result {
        let _ = child.kill().await;
        let _ = std::fs::remove_file(&output_path);
        return Err(TtsError::Stdin(e.to_string()));
    }

    let output = match tokio::time::timeout(SYNTHESIS_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            let _ = std::fs::remove_file(&output_path);
            return Err(TtsError::Spawn(e.to_string()));
        }
        Err(_) => {
            let _ = std::fs::remove_file(&output_path);
            return Err(TtsError::Timeout(SYNTHESIS_TIMEOUT.as_secs()));
        }
    };

    if !output.status.success() {
        let _ = std::fs::remove_file(&output_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = tail_message(stderr.trim(), 600);
        if detail.is_empty() {
            return Err(TtsError::PiperFailed(format!(
                "exit status {}",
                output.status
            )));
        }
        if config.kokoro.is_some() && is_pronunciation_failure(&detail) {
            return Err(TtsError::KokoroPronunciation(detail));
        }
        return Err(TtsError::PiperFailed(detail));
    }

    // Sherpa can report success even when its lexicon silently drops a word.
    if config.kokoro.is_some() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let skipped: Vec<_> = stderr
            .lines()
            .filter_map(|line| {
                line.split_once("OOV word skipped:")
                    .map(|(_, word)| word.trim())
            })
            .take(8)
            .collect();
        if !skipped.is_empty() {
            let _ = std::fs::remove_file(&output_path);
            return Err(TtsError::KokoroPronunciation(skipped.join(", ")));
        }
    }

    let valid = std::fs::metadata(&output_path)
        .map(|m| m.len() > 44)
        .unwrap_or(false);
    if !valid {
        let _ = std::fs::remove_file(&output_path);
        return Err(TtsError::MissingOutput(output_path.display().to_string()));
    }

    cleanup_old_wavs(output_dir, &output_path);

    Ok(SynthesisResult {
        audio_path: output_path.to_string_lossy().into_owned(),
        voice_label: config.voice_label(),
    })
}

fn is_pronunciation_failure(detail: &str) -> bool {
    let lower = detail.to_ascii_lowercase();
    [
        "oov",
        "unknown symbol",
        "unknown character",
        "unsupported character",
        "no phoneme",
        "pronunciation",
        "lexicon",
        "token",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn tail_message(message: &str, max_chars: usize) -> String {
    let cleaned: String = message
        .lines()
        .filter(|line| !line.trim().is_empty() && !line.contains("phoneme_id_map"))
        .collect::<Vec<_>>()
        .join("\n");
    let chars: Vec<char> = cleaned.chars().collect();
    if chars.len() <= max_chars {
        cleaned
    } else {
        chars[chars.len() - max_chars..].iter().collect()
    }
}

fn is_utterance_wav(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.starts_with("utterance-") && n.ends_with(".wav"))
        .unwrap_or(false)
}

/// Keep a small tail of recent WAV files on disk; the player holds audio in memory as blobs.
fn cleanup_old_wavs(output_dir: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(output_dir) else {
        return;
    };
    let mut files: Vec<(SystemTime, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if is_utterance_wav(&path) && path != keep {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            files.push((modified, path));
        }
    }
    files.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    for (_, path) in files.into_iter().skip(5) {
        let _ = std::fs::remove_file(path);
    }
}

pub fn cleanup_all_wavs(output_dir: &Path) {
    if let Ok(entries) = std::fs::read_dir(output_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if is_utterance_wav(&path) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project_model() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("models")
            .join(DEFAULT_VOICE_FILE)
    }

    fn default_piper() -> PathBuf {
        crate::settings::default_piper_bin(&crate::settings::home_directory())
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "voltex-test-{label}-{}-{}",
            std::process::id(),
            OUTPUT_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn rejects_empty_text() {
        let cfg = TtsConfig::new(default_piper(), project_model());
        let err = synthesize("  \n ", &temp_dir("empty"), &cfg)
            .await
            .unwrap_err();
        assert!(matches!(err, TtsError::EmptyText));
    }

    #[tokio::test]
    async fn reports_missing_piper() {
        let cfg = TtsConfig::new(PathBuf::from("/nonexistent/piper"), project_model());
        let err = synthesize("Hello", &temp_dir("missing-piper"), &cfg)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("Piper executable was not found"));
        assert!(err.to_string().contains("/nonexistent/piper"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reports_non_executable_piper() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("non-exec");
        let fake = dir.join("piper");
        std::fs::write(&fake, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o644)).unwrap();
        let cfg = TtsConfig::new(fake, project_model());
        let err = synthesize("Hello", &dir, &cfg).await.unwrap_err();
        assert!(err.to_string().contains("is not executable"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn reports_missing_model() {
        let cfg = TtsConfig::new(
            std::env::current_exe().unwrap(),
            PathBuf::from("/nonexistent/voice.onnx"),
        );
        let err = synthesize("Hello", &temp_dir("missing-model"), &cfg)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("Voice model was not found"));
    }

    #[tokio::test]
    async fn reports_missing_model_config() {
        let dir = temp_dir("missing-cfg");
        let model = dir.join("fake.onnx");
        std::fs::write(&model, b"fake").unwrap();
        let cfg = TtsConfig::new(std::env::current_exe().unwrap(), model);
        let err = synthesize("Hello", &dir, &cfg).await.unwrap_err();
        assert!(err.to_string().contains("Voice model config was not found"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn generates_real_speech_and_does_not_execute_shell_syntax() {
        let piper = default_piper();
        let model = project_model();
        if !piper.is_file() || !model.is_file() {
            eprintln!("Skipping live Piper test: binary or model missing");
            return;
        }

        let dir = temp_dir("live");
        let marker = dir.join("pwned");
        let text = format!(
            "Hello from Voltex! Literal shell text: $(touch {}) and `touch {}` must not run.",
            marker.display(),
            marker.display()
        );
        let cfg = TtsConfig::new(piper, model);
        let result = synthesize(&text, &dir, &cfg)
            .await
            .expect("Piper should generate WAV");

        assert!(
            !marker.exists(),
            "User text must never be executed by a shell"
        );
        let bytes = std::fs::read(&result.audio_path).unwrap();
        assert!(bytes.len() > 10_000);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert!(result.voice_label.contains("mike"));

        let _ = std::fs::remove_dir_all(dir);
    }
}
