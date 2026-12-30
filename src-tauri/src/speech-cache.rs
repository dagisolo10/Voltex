// Persistent sentence-level PCM cache and sentence-timed passage assembly.
// Generated audio stays in the app data directory.
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::pronunciations::{self, PronunciationRule};
use crate::sentences::{self, SentenceSpan};
use crate::tts::{self, TtsConfig};

const MAX_CACHE_BYTES: u64 = 256 * 1024 * 1024;
const CACHE_VERSION: &[u8] = b"voltex-pcm-v3";
const MAX_CHUNK_CHARS: usize = 400;
const INTER_SENTENCE_SILENCE_SEC: f64 = 0.09;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentTiming {
    pub index: usize,
    pub char_start: usize,
    pub char_end: usize,
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Debug, Clone)]
pub struct PassageSynthesis {
    pub wav: Vec<u8>,
    pub duration_sec: f64,
    pub segments: Vec<SegmentTiming>,
    pub sample_rate: u32,
}

fn chunks(text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    let words: Vec<&str> = text.split_whitespace().collect();
    for (i, word) in words.iter().enumerate() {
        if !current.is_empty()
            && current.chars().count() + word.chars().count() + 1 > MAX_CHUNK_CHARS
        {
            result.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(word);
        if word.ends_with(['.', '!', '?']) || i + 1 == words.len() {
            result.push(std::mem::take(&mut current));
        }
    }
    result
}

fn fingerprint(config: &TtsConfig, rules: &[PronunciationRule]) -> Option<Vec<u8>> {
    let mut hash = Sha256::new();
    hash.update(CACHE_VERSION);
    hash.update(pronunciations::ruleset_digest(rules).as_bytes());
    let paths = if let Some(k) = &config.kokoro {
        hash.update(b"kokoro");
        hash.update(k.speaker.to_le_bytes());
        hash.update(include_str!("kokoro-synthesis.py").as_bytes());
        vec![
            k.python.clone(),
            k.model_dir.join("model.onnx"),
            k.model_dir.join("voices.bin"),
            k.model_dir.join("tokens.txt"),
            k.model_dir.join("lexicon-us-en.txt"),
            k.model_dir.join("lexicon-zh.txt"),
            k.model_dir.join("espeak-ng-data"),
        ]
    } else {
        hash.update(b"piper");
        vec![
            config.piper_bin.clone(),
            config.model_path.clone(),
            config.config_path(),
        ]
    };
    for path in &paths {
        let metadata = std::fs::metadata(path).ok()?;
        let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        hash.update(path.as_os_str().as_encoded_bytes());
        hash.update(metadata.len().to_le_bytes());
        hash.update(modified.as_nanos().to_le_bytes());
    }
    if config.kokoro.is_none() {
        hash.update(std::fs::read(config.config_path()).ok()?);
    }
    Some(hash.finalize().to_vec())
}

fn cache_key(fingerprint: &[u8], text: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(fingerprint);
    hash.update(text.as_bytes());
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn passage_key_with_rules(
    text: &str,
    config: &TtsConfig,
    rules: &[PronunciationRule],
) -> String {
    let identity = fingerprint(config, rules).unwrap_or_default();
    cache_key(&identity, text)
}

pub fn voice_key_for(config: &TtsConfig) -> String {
    match &config.kokoro {
        Some(k) => format!("kokoro:{}", k.speaker),
        None => format!("piper:{}", config.model_path.display()),
    }
}

// Piper produces mono 16-bit PCM. Reject incompatible or truncated files before reuse.
fn pcm_parts(wav: &[u8]) -> Option<([u8; 16], &[u8])> {
    if wav.len() < 44 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return None;
    }
    let mut offset = 12usize;
    let mut format = None;
    while offset.checked_add(8)? <= wav.len() {
        let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().ok()?) as usize;
        let start = offset + 8;
        let end = start.checked_add(size)?;
        if end > wav.len() {
            return None;
        }
        match &wav[offset..offset + 4] {
            b"fmt " if size >= 16 => {
                let fmt: [u8; 16] = wav[start..start + 16].try_into().ok()?;
                if fmt[0..2] != [1, 0] || fmt[2..4] != [1, 0] || fmt[14..16] != [16, 0] {
                    return None;
                }
                format = Some(fmt);
            }
            b"data" if size > 0 && size % 2 == 0 => return Some((format?, &wav[start..end])),
            _ => {}
        }
        offset = end.checked_add(size % 2)?;
    }
    None
}

fn assemble(parts: &[([u8; 16], Vec<u8>)]) -> Option<Vec<u8>> {
    let format = parts.first()?.0;
    if parts.iter().any(|(fmt, _)| *fmt != format) {
        return None;
    }
    let size = parts
        .iter()
        .try_fold(0usize, |n, (_, p)| n.checked_add(p.len()))?;
    let size32 = u32::try_from(size).ok()?;
    let riff_size = size32.checked_add(36)?;
    let mut out = Vec::with_capacity(size + 44);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&format);
    out.extend_from_slice(b"data");
    out.extend_from_slice(&size32.to_le_bytes());
    for (_, data) in parts {
        out.extend_from_slice(data);
    }
    Some(out)
}

pub fn prune_passages(dir: &Path) {
    prune(dir, 1024 * 1024 * 1024);
}

fn prune(dir: &Path, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("wav") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            Some((meta.modified().unwrap_or(UNIX_EPOCH), meta.len(), path))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort_by_key(|f| f.0);
    for (_, size, path) in files {
        if total <= max_bytes {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn sample_rate_of(fmt: &[u8; 16]) -> u32 {
    u32::from_le_bytes(fmt[4..8].try_into().unwrap_or([0, 0, 0, 0]))
}

fn bytes_per_frame_of(fmt: &[u8; 16]) -> usize {
    let channels = u16::from_le_bytes(fmt[2..4].try_into().unwrap_or([1, 0])) as usize;
    2 * channels.max(1)
}

fn pcm_duration_sec(byte_len: usize, fmt: &[u8; 16]) -> f64 {
    let rate = sample_rate_of(fmt) as f64;
    if rate <= 0.0 {
        return 0.0;
    }
    byte_len as f64 / bytes_per_frame_of(fmt) as f64 / rate
}

fn silence_bytes(fmt: &[u8; 16], duration_sec: f64) -> Vec<u8> {
    let frames = (sample_rate_of(fmt) as f64 * duration_sec).round() as usize;
    vec![0u8; frames * bytes_per_frame_of(fmt)]
}

async fn chunk_pcm(
    chunk: &str,
    audio_dir: &Path,
    cache_dir: &Path,
    identity: Option<&Vec<u8>>,
    cache_ready: bool,
    config: &TtsConfig,
    worker: usize,
) -> Result<([u8; 16], Vec<u8>), tts::TtsError> {
    let path = identity
        .as_ref()
        .filter(|_| cache_ready)
        .map(|id| cache_dir.join(format!("{}.wav", cache_key(id, chunk))));
    let cached = match &path {
        Some(path) => tokio::fs::read(path)
            .await
            .ok()
            .filter(|wav| pcm_parts(wav).is_some()),
        None => None,
    };
    let wav = if let Some(wav) = cached {
        // Modification time is used as the eviction order.
        if let Some(path) = &path {
            let _ = std::fs::File::options()
                .write(true)
                .open(path)
                .and_then(|f| {
                    f.set_times(std::fs::FileTimes::new().set_modified(SystemTime::now()))
                });
        }
        wav
    } else {
        // Each chunk gets an isolated output dir: tts::synthesize deletes other
        // WAV files in its output dir, so siblings must never share one.
        let worker_dir = audio_dir.join(format!("chunk-{worker}"));
        let result = tts::synthesize(chunk, &worker_dir, config).await?;
        let read = tokio::fs::read(&result.audio_path).await;
        let _ = tokio::fs::remove_file(&result.audio_path).await;
        let wav =
            read.map_err(|e| tts::TtsError::Spawn(format!("Could not read generated audio: {e}")))?;
        if pcm_parts(&wav).is_none() {
            return Err(tts::TtsError::MissingOutput(result.audio_path));
        }
        if let Some(path) = &path {
            let temp = path.with_extension(format!("tmp-{}", std::process::id()));
            if tokio::fs::write(&temp, &wav).await.is_ok() {
                let _ = tokio::fs::rename(&temp, path).await;
            }
            let _ = tokio::fs::remove_file(temp).await;
        }
        wav
    };
    pcm_parts(&wav)
        .map(|(fmt, data)| (fmt, data.to_vec()))
        .ok_or_else(|| tts::TtsError::MissingOutput("cache".into()))
}

#[cfg(test)]
pub async fn synthesize_passage(
    text: &str,
    audio_dir: &Path,
    cache_dir: PathBuf,
    config: &TtsConfig,
) -> Result<PassageSynthesis, tts::TtsError> {
    synthesize_passage_with_rules(text, audio_dir, cache_dir, config, &[]).await
}

pub async fn synthesize_passage_with_rules(
    text: &str,
    audio_dir: &Path,
    cache_dir: PathBuf,
    config: &TtsConfig,
    rules: &[PronunciationRule],
) -> Result<PassageSynthesis, tts::TtsError> {
    tts::validate_text(text)?;
    let spans = sentences::split_sentences(text);
    let identity = fingerprint(config, rules);
    let cache_ready = identity.is_some() && tokio::fs::create_dir_all(&cache_dir).await.is_ok();
    let voice_key = voice_key_for(config);
    let mut normalized_spans: Vec<(SentenceSpan, String)> = Vec::new();
    for span in spans {
        let raw = sentences::slice_utf16(text, span.char_start, span.char_end);
        let replaced = pronunciations::apply_pronunciation(raw, rules, &voice_key);
        let normalized = tts::prepare_text(&replaced)?;
        if normalized.is_empty() {
            if let Some((prev, _)) = normalized_spans.last_mut() {
                prev.char_end = span.char_end;
            }
            continue;
        }
        normalized_spans.push((span, normalized));
    }

    let mut parts: Vec<([u8; 16], Vec<u8>)> = Vec::new();
    let mut segments = Vec::new();
    let mut cursor_sec = 0.0;
    let mut sample_rate = 0u32;

    for (idx, (span, normalized)) in normalized_spans.iter().enumerate() {
        let start_sec = cursor_sec;
        let part_start = parts.len();
        let mut fmt: Option<[u8; 16]> = None;
        for (sub_idx, sub) in chunks(normalized).into_iter().enumerate() {
            let (chunk_fmt, pcm) = chunk_pcm(
                &sub,
                audio_dir,
                &cache_dir,
                identity.as_ref(),
                cache_ready,
                config,
                idx * 64 + sub_idx,
            )
            .await?;
            if let Some(existing) = fmt {
                if existing != chunk_fmt {
                    return Err(tts::TtsError::MissingOutput("incompatible PCM".into()));
                }
            } else {
                fmt = Some(chunk_fmt);
            }
            parts.push((chunk_fmt, pcm));
        }
        let Some(fmt) = fmt else { continue };
        parts.push((fmt, silence_bytes(&fmt, INTER_SENTENCE_SILENCE_SEC)));
        let pcm_len: usize = parts[part_start..].iter().map(|(_, p)| p.len()).sum();
        let end_sec = start_sec + pcm_duration_sec(pcm_len, &fmt);
        sample_rate = sample_rate_of(&fmt);
        segments.push(SegmentTiming {
            index: segments.len(),
            char_start: span.char_start,
            char_end: span.char_end,
            start_sec,
            end_sec,
        });
        cursor_sec = end_sec;
    }

    let wav =
        assemble(&parts).ok_or_else(|| tts::TtsError::MissingOutput("incompatible PCM".into()))?;
    if cache_ready {
        prune(&cache_dir, MAX_CACHE_BYTES);
    }
    Ok(PassageSynthesis {
        duration_sec: cursor_sec,
        segments,
        sample_rate,
        wav,
    })
}

pub async fn synthesize_cached(
    text: &str,
    audio_dir: &Path,
    cache_dir: PathBuf,
    config: &TtsConfig,
    rules: &[PronunciationRule],
) -> Result<Vec<u8>, tts::TtsError> {
    Ok(
        synthesize_passage_with_rules(text, audio_dir, cache_dir, config, rules)
            .await?
            .wav,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_and_keys_repeated_sentences() {
        assert_eq!(
            chunks("Hello there.  How are you?"),
            vec!["Hello there.", "How are you?"]
        );
        assert_ne!(
            cache_key(b"voice-a", "Hello."),
            cache_key(b"voice-b", "Hello.")
        );
        assert_ne!(
            cache_key(b"voice-a", "Hello."),
            cache_key(b"voice-a", "Hi.")
        );
    }

    #[test]
    fn joins_valid_pcm_and_rejects_truncation() {
        let fmt = [1, 0, 1, 0, 0x22, 0x56, 0, 0, 0x44, 0xac, 0, 0, 2, 0, 16, 0];
        let wav = assemble(&[(fmt, vec![1, 2]), (fmt, vec![3, 4])]).unwrap();
        assert_eq!(pcm_parts(&wav).unwrap().1, &[1, 2, 3, 4]);
        assert!(pcm_parts(&wav[..wav.len() - 1]).is_none());
    }

    #[test]
    fn segment_timings_are_contiguous_and_match_pcm_duration() {
        let fmt = [1, 0, 1, 0, 0x22, 0x56, 0, 0, 0x44, 0xac, 0, 0, 2, 0, 16, 0];
        let rate = sample_rate_of(&fmt) as f64;
        let bytes_per_frame = bytes_per_frame_of(&fmt) as f64;
        let mut cursor = 0.0;
        let mut bounds = Vec::new();
        for len in [22050usize, 44100, 11025] {
            let start = cursor;
            let silence = silence_bytes(&fmt, INTER_SENTENCE_SILENCE_SEC).len();
            let end = start + pcm_duration_sec(len + silence, &fmt);
            assert!(
                (end - start - (len as f64 / bytes_per_frame / rate + INTER_SENTENCE_SILENCE_SEC))
                    .abs()
                    < 0.001
            );
            bounds.push((start, end));
            cursor = end;
        }
        assert_eq!(bounds[0].1, bounds[1].0);
        assert_eq!(bounds[1].1, bounds[2].0);
        assert_eq!(cursor, bounds[2].1);
    }

    #[tokio::test]
    async fn reuses_persistent_piper_audio_when_available() {
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("models/en_US-mike-medium.onnx");
        let piper = home.join(".local/share/piper-venv/bin/piper");
        if !piper.is_file() || !model.is_file() {
            eprintln!("Skipping live cache test: Piper or project model missing");
            return;
        }
        let dir = std::env::temp_dir().join(format!("reading-cache-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let cache = dir.join("cache");
        let config = TtsConfig::new(piper, model);
        let first = synthesize_cached(
            "Hello from the cache. Second sentence here.",
            &dir.join("audio"),
            cache.clone(),
            &config,
            &[],
        )
        .await
        .unwrap();
        let entry = std::fs::read_dir(&cache)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        std::fs::File::options()
            .write(true)
            .open(&entry)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(UNIX_EPOCH))
            .unwrap();
        let second = synthesize_cached(
            "Hello from the cache. Second sentence here.",
            &dir.join("audio"),
            cache,
            &config,
            &[],
        )
        .await
        .unwrap();
        assert_eq!(first, second);
        assert!(std::fs::metadata(entry).unwrap().modified().unwrap() > UNIX_EPOCH);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn real_piper_passage_has_sample_accurate_contiguous_segments() {
        let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
        let model = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("models/en_US-mike-medium.onnx");
        let piper = home.join(".local/share/piper-venv/bin/piper");
        if !piper.is_file() || !model.is_file() {
            eprintln!("Skipping live segment test: Piper or project model missing");
            return;
        }
        let dir =
            std::env::temp_dir().join(format!("reading-segments-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let config = TtsConfig::new(piper, model);
        let text = "Hello there. This is the second sentence! And a third one?";
        let result = synthesize_passage(text, &dir.join("audio"), dir.join("cache"), &config)
            .await
            .unwrap();
        assert_eq!(result.segments.len(), 3);
        assert_eq!(result.sample_rate, 22050);
        assert_eq!(result.segments[0].start_sec, 0.0);
        for pair in result.segments.windows(2) {
            assert_eq!(pair[0].end_sec, pair[1].start_sec);
            assert!(pair[1].end_sec > pair[1].start_sec);
        }
        assert!((result.segments[2].end_sec - result.duration_sec).abs() < 0.001);
        assert!(result.wav.len() > 44);
        let _ = std::fs::remove_dir_all(dir);
    }
}
