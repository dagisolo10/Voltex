use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const DEFAULT_VOICE_FILE: &str = "en_US-mike-medium.onnx";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_piper_placeholder")]
    pub piper_bin: String,
    #[serde(default = "default_model_placeholder")]
    pub model_path: String,
    #[serde(default = "default_speed")]
    pub speech_speed: f32,
    #[serde(default = "default_shortcut")]
    pub capture_shortcut: String,
    #[serde(default = "default_engine")]
    pub speech_engine: String,
    #[serde(default)]
    pub kokoro_python: String,
    #[serde(default)]
    pub kokoro_dir: String,
    #[serde(default = "default_kokoro_speaker")]
    pub kokoro_speaker: u32,
    #[serde(default)]
    pub favorite_voices: Vec<String>,
    #[serde(default = "default_true")]
    pub suggest_language_voice: bool,
}

fn default_true() -> bool {
    true
}

fn default_piper_placeholder() -> String {
    String::new()
}
fn default_model_placeholder() -> String {
    String::new()
}
fn default_engine() -> String {
    "piper".to_string()
}
fn default_kokoro_speaker() -> u32 {
    3
}
fn default_speed() -> f32 {
    1.0
}
fn default_shortcut() -> String {
    "Ctrl+Shift+R".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInfo {
    pub path: String,
    pub name: String,
    pub label: String,
    pub has_config: bool,
}

pub fn home_directory() -> PathBuf {
    #[cfg(windows)]
    let key = "USERPROFILE";
    #[cfg(not(windows))]
    let key = "HOME";
    std::env::var_os(key).map(PathBuf::from).unwrap_or_default()
}

fn local_venv(home: &Path, name: &str, executable: &str) -> PathBuf {
    #[cfg(windows)]
    {
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Local"));
        return base
            .join("Voltex")
            .join(name)
            .join("Scripts")
            .join(format!("{executable}.exe"));
    }
    #[cfg(not(windows))]
    home.join(".local/share")
        .join(name)
        .join("bin")
        .join(executable)
}

pub fn default_piper_bin(home: &Path) -> PathBuf {
    if let Some(env_bin) = std::env::var_os("PIPER_BIN").filter(|v| !v.is_empty()) {
        return PathBuf::from(env_bin);
    }
    let venv_bin = local_venv(home, "piper-venv", "piper");
    if venv_bin.is_file() {
        return venv_bin;
    }
    if let Some(found) = crate::capture::find_program("piper") {
        return found;
    }
    venv_bin
}

pub fn models_dir(app_data: &Path) -> PathBuf {
    app_data.join("models")
}

impl AppSettings {
    pub fn defaults(home: &Path, app_data: &Path) -> Self {
        let model_path = std::env::var_os("PIPER_MODEL_PATH")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| models_dir(app_data).join(DEFAULT_VOICE_FILE));
        let kokoro_dir = models_dir(app_data).join("kokoro-multi-lang-v1_0");

        Self {
            piper_bin: default_piper_bin(home).to_string_lossy().into_owned(),
            model_path: model_path.to_string_lossy().into_owned(),
            speech_speed: 1.0,
            capture_shortcut: default_shortcut(),
            speech_engine: default_engine(),
            kokoro_python: local_venv(home, "kokoro-venv", "python")
                .to_string_lossy()
                .into_owned(),
            kokoro_dir: kokoro_dir.to_string_lossy().into_owned(),
            kokoro_speaker: default_kokoro_speaker(),
            favorite_voices: Vec::new(),
            suggest_language_voice: true,
        }
    }

    pub fn load(config_dir: &Path, home: &Path, app_data: &Path) -> Self {
        let defaults = Self::defaults(home, app_data);
        let file_path = config_dir.join("settings.json");
        let mut settings = fs::read_to_string(&file_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<AppSettings>(&raw).ok())
            .unwrap_or_else(|| defaults.clone());

        settings.sanitize(&defaults);
        settings
    }

    pub fn sanitize(&mut self, defaults: &AppSettings) {
        let home = home_directory();
        if self.piper_bin.trim().is_empty() {
            self.piper_bin = defaults.piper_bin.clone();
        } else {
            self.piper_bin = expand_home(&self.piper_bin, &home);
        }
        if self.model_path.trim().is_empty() {
            self.model_path = defaults.model_path.clone();
        } else {
            self.model_path = expand_home(&self.model_path, &home);
        }
        if self.speech_engine != "kokoro" {
            self.speech_engine = default_engine();
        }
        self.kokoro_python = if self.kokoro_python.trim().is_empty() {
            defaults.kokoro_python.clone()
        } else {
            expand_home(&self.kokoro_python, &home)
        };
        self.kokoro_dir = if self.kokoro_dir.trim().is_empty() {
            defaults.kokoro_dir.clone()
        } else {
            expand_home(&self.kokoro_dir, &home)
        };
        self.kokoro_speaker = self.kokoro_speaker.min(27);
        if !self.speech_speed.is_finite() {
            self.speech_speed = 1.0;
        }
        self.speech_speed = self.speech_speed.clamp(0.5, 2.5);
        if self.capture_shortcut.trim().is_empty() {
            self.capture_shortcut = defaults.capture_shortcut.clone();
        }
        let mut seen = std::collections::HashSet::new();
        self.favorite_voices = std::mem::take(&mut self.favorite_voices)
            .into_iter()
            .map(|v| v.trim().to_string())
            .filter(|v| {
                !v.is_empty()
                    && v.len() <= 1024
                    && (v.starts_with("piper:") || v.starts_with("kokoro:"))
                    && seen.insert(v.clone())
            })
            .take(100)
            .collect();
    }

    pub fn save(&self, config_dir: &Path) -> Result<(), String> {
        fs::create_dir_all(config_dir).map_err(|e| {
            format!(
                "Could not create settings folder {}: {e}",
                config_dir.display()
            )
        })?;
        let target = config_dir.join("settings.json");
        let tmp = config_dir.join(format!(".settings-{}.tmp", std::process::id()));
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Could not serialize settings: {e}"))?;
        fs::write(&tmp, json)
            .and_then(|_| fs::rename(&tmp, &target))
            .map_err(|e| format!("Could not save settings to {}: {e}", target.display()))
    }
}

pub fn expand_home(path: &str, home: &Path) -> String {
    if path == "~" {
        return home.to_string_lossy().into_owned();
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return home.join(rest).to_string_lossy().into_owned();
    }
    path.to_string()
}

/// Copy the default model into app-data on first run so installed builds never rely on CWD.
pub fn seed_default_model(app_data: &Path, home: &Path) -> Result<PathBuf, String> {
    let dir = models_dir(app_data);
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Could not create model folder {}: {e}", dir.display()))?;

    let target = dir.join(DEFAULT_VOICE_FILE);
    let target_cfg = dir.join(format!("{DEFAULT_VOICE_FILE}.json"));

    if target.is_file() && target_cfg.is_file() {
        return Ok(target);
    }

    let mut sources: Vec<PathBuf> = Vec::new();
    if let Some(custom) = std::env::var_os("PIPER_MODEL_SOURCE").filter(|v| !v.is_empty()) {
        sources.push(PathBuf::from(custom));
    }
    sources.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("models")
            .join(DEFAULT_VOICE_FILE),
    );
    sources.push(home.join("Downloads").join(DEFAULT_VOICE_FILE));

    for source in sources {
        if !source.is_file() {
            continue;
        }
        if !target.exists() {
            fs::copy(&source, &target).map_err(|e| {
                format!(
                    "Found model at {} but could not copy it to {}: {e}",
                    source.display(),
                    target.display()
                )
            })?;
        }
        let source_cfg = source.with_file_name(format!(
            "{}.json",
            source.file_name().unwrap_or_default().to_string_lossy()
        ));
        if !target_cfg.exists() && source_cfg.is_file() {
            let _ = fs::copy(&source_cfg, &target_cfg);
        }
        if target.is_file() && target_cfg.is_file() {
            break;
        }
    }

    Ok(target)
}

fn prettify_model_stem(stem: &str) -> String {
    // Example: en_US-mike-medium -> "Mike · en_US medium"
    let parts: Vec<&str> = stem.split('-').collect();
    if parts.len() >= 2 && parts[0].contains('_') {
        let mut name_chars = parts[1].chars();
        let name = match name_chars.next() {
            Some(first) => first.to_uppercase().collect::<String>() + name_chars.as_str(),
            None => parts[1].to_string(),
        };
        let mut label = format!("{name} ({})", parts[0]);
        if parts.len() > 2 {
            label.push_str(&format!(", {}", parts[2..].join(" ")));
        }
        label.push(')');
        return label;
    }
    stem.to_string()
}

pub fn list_voices(settings: &AppSettings, app_data: &Path) -> Vec<VoiceInfo> {
    let mut dirs: Vec<PathBuf> = vec![models_dir(app_data)];
    if let Some(parent) = Path::new(&settings.model_path).parent() {
        dirs.push(parent.to_path_buf());
    }

    let mut found: BTreeMap<String, VoiceInfo> = BTreeMap::new();
    for dir in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("onnx") {
                continue;
            }
            let Some(path_str) = path.to_str().map(str::to_string) else {
                continue;
            };
            if found.contains_key(&path_str) {
                continue;
            }
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("voice")
                .to_string();
            let has_config = PathBuf::from(format!("{path_str}.json")).is_file();
            found.insert(
                path_str.clone(),
                VoiceInfo {
                    path: path_str,
                    name: stem.clone(),
                    label: prettify_model_stem(&stem),
                    has_config,
                },
            );
        }
    }

    // Always include the currently selected model path, even if outside the scanned folders.
    if !found.contains_key(&settings.model_path) {
        let p = Path::new(&settings.model_path);
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("voice");
        found.insert(
            settings.model_path.clone(),
            VoiceInfo {
                path: settings.model_path.clone(),
                name: stem.to_string(),
                label: format!("{} (custom path)", prettify_model_stem(stem)),
                has_config: PathBuf::from(format!("{}.json", settings.model_path)).is_file(),
            },
        );
    }

    found.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn settings_roundtrip_persists_all_fields() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("ra-settings-test-{}-{unique}", std::process::id()));
        let defaults = AppSettings::defaults(Path::new("/home/test"), &dir.join("data"));
        let mut s = defaults.clone();
        s.piper_bin = "/custom/piper".to_string();
        s.model_path = "/custom/voice.onnx".to_string();
        s.speech_speed = 1.35;
        s.capture_shortcut = "Super+Alt+S".to_string();
        s.save(&dir).unwrap();

        let loaded = AppSettings::load(&dir, Path::new("/home/test"), &dir.join("data"));
        assert_eq!(loaded, s);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitizes_invalid_speed_and_expands_home() {
        let mut s = AppSettings {
            piper_bin: "~/bin/piper".to_string(),
            model_path: "".to_string(),
            speech_speed: 99.0,
            capture_shortcut: "".to_string(),
            speech_engine: default_engine(),
            kokoro_python: String::new(),
            kokoro_dir: String::new(),
            kokoro_speaker: 3,
            favorite_voices: vec![
                " kokoro:3 ".into(),
                "kokoro:3".into(),
                "".into(),
                "bogus".into(),
            ],
            suggest_language_voice: true,
        };
        let defaults = AppSettings::defaults(Path::new("/home/alice"), Path::new("/tmp/ra"));
        s.sanitize(&defaults);
        assert_eq!(s.favorite_voices, vec!["kokoro:3".to_string()]);
        assert_eq!(s.speech_speed, 2.5);
        assert_eq!(
            s.piper_bin,
            home_directory().join("bin/piper").to_string_lossy()
        );
        assert!(!s.piper_bin.contains('~'));
        assert_eq!(s.capture_shortcut, "Ctrl+Shift+R");
    }
}
