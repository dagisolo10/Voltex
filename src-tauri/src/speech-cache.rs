// Persistent sentence-level PCM cache. Generated audio stays in the app data directory.
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::tts::{self, TtsConfig};

const MAX_CACHE_BYTES: u64 = 256 * 1024 * 1024;
const CACHE_VERSION: &[u8] = b"voltex-pcm-v2";

fn chunks(text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    let words: Vec<&str> = text.split_whitespace().collect();
    for (i, word) in words.iter().enumerate() {
        if !current.is_empty() && current.chars().count() + word.chars().count() + 1 > 400 {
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

fn fingerprint(config: &TtsConfig) -> Option<Vec<u8>> {
    let mut hash = Sha256::new();
    hash.update(CACHE_VERSION);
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

fn prune(dir: &Path) {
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
        if total <= MAX_CACHE_BYTES {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

pub async fn synthesize_cached(
    text: &str,
    audio_dir: &Path,
    cache_dir: PathBuf,
    config: &TtsConfig,
) -> Result<Vec<u8>, tts::TtsError> {
    // Preserve the original limit before splitting/normalizing the passage.
    let normalized = tts::prepare_text(text)?;
    let identity = fingerprint(config);
    let cache_ready = identity.is_some() && tokio::fs::create_dir_all(&cache_dir).await.is_ok();
    let mut parts = Vec::new();
    for chunk in chunks(&normalized) {
        let path = identity
            .as_ref()
            .filter(|_| cache_ready)
            .map(|id| cache_dir.join(format!("{}.wav", cache_key(id, &chunk))));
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
            let result = tts::synthesize(&chunk, audio_dir, config).await?;
            let read = tokio::fs::read(&result.audio_path).await;
            let _ = tokio::fs::remove_file(&result.audio_path).await;
            let wav = read.map_err(|e| {
                tts::TtsError::Spawn(format!("Could not read generated audio: {e}"))
            })?;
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
        let (fmt, data) =
            pcm_parts(&wav).ok_or_else(|| tts::TtsError::MissingOutput("cache".into()))?;
        parts.push((fmt, data.to_vec()));
    }
    let result =
        assemble(&parts).ok_or_else(|| tts::TtsError::MissingOutput("incompatible PCM".into()))?;
    if cache_ready {
        prune(&cache_dir);
    }
    Ok(result)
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
            "Hello from the cache.",
            &dir.join("audio"),
            cache.clone(),
            &config,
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
        let second = synthesize_cached("Hello from the cache.", &dir.join("audio"), cache, &config)
            .await
            .unwrap();
        assert_eq!(first, second);
        assert!(std::fs::metadata(entry).unwrap().modified().unwrap() > UNIX_EPOCH);
        let _ = std::fs::remove_dir_all(dir);
    }
}
