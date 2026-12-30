mod capture;
mod hotkey;
mod language;
mod library;
mod mp3;
mod pdf_reader;
mod pronunciations;
mod sentences;
mod settings;
#[path = "speech-cache.rs"]
mod speech_cache;
mod tts;
#[cfg(windows)]
#[path = "windows-hotkey.rs"]
mod windows_hotkey;

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use capture::{CommandError, DependenciesReport};
use hotkey::HotkeyStatus;
use language::LanguageGuess;
use library::{
    Bookmark, BookmarkDetail, HistoryEntryDetail, HistorySummary, LibraryStore, ResumeSession,
};
use pdf_reader::{PdfInfo, PdfPageText};
use pronunciations::PronunciationRule;
use serde::{Deserialize, Serialize};
use settings::{AppSettings, VoiceInfo};
use speech_cache::{SegmentTiming, prune_passages};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tts::TtsConfig;

struct AppState {
    settings: Mutex<AppSettings>,
    config_dir: PathBuf,
    app_data_dir: PathBuf,
    jobs: Mutex<HashMap<String, tokio::task::AbortHandle>>,
    window_mode: Mutex<String>,
    pending_mini: Mutex<Option<MiniPayload>>,
    pending_full: Mutex<Option<FullPayload>>,
    mini_size: Mutex<(f64, f64)>,
}

const MINI_W: f64 = 660.0;
const MINI_H: f64 = 240.0;
const MINI_TITLE: &str = "Voltex Mini";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniPayload {
    pub text: Option<String>,
    pub error: Option<String>,
    pub auto_read: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FullPayload {
    pub text: String,
    pub auto_read: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassageSynthesisInfo {
    pub audio_path: String,
    pub passage_key: String,
    pub voice_key: String,
    pub duration_sec: f64,
    pub sample_rate: u32,
    pub segments: Vec<SegmentTiming>,
    pub history_id: Option<String>,
}

fn tts_config_from_settings(state: &AppState) -> Result<TtsConfig, CommandError> {
    state
        .settings
        .lock()
        .map(|s| TtsConfig {
            piper_bin: PathBuf::from(&s.piper_bin),
            model_path: PathBuf::from(&s.model_path),
            kokoro: (s.speech_engine == "kokoro").then(|| tts::KokoroConfig {
                python: PathBuf::from(&s.kokoro_python),
                model_dir: PathBuf::from(&s.kokoro_dir),
                speaker: s.kokoro_speaker,
            }),
        })
        .map_err(|_| CommandError::new("internal", "Settings lock is poisoned."))
}

fn run_hypr_lua(script: &str) {
    #[cfg(target_os = "linux")]
    {
        if !crate::hotkey::is_hyprland() {
            return;
        }
        let Some(hyprctl) = crate::capture::find_program("hyprctl") else {
            return;
        };
        let _ = std::process::Command::new(hyprctl)
            .args(["eval", script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = script;
    }
}

fn current_mini_size(app: &AppHandle) -> (f64, f64) {
    app.try_state::<AppState>()
        .and_then(|s| s.mini_size.lock().ok().map(|g| *g))
        .unwrap_or((MINI_W, MINI_H))
}

/// Bottom-center logical position for the floating mini popup with given logical size.
fn mini_bottom_center_for(app: &AppHandle, w: f64, h: f64) -> (f64, f64) {
    let window = app
        .get_webview_window("mini")
        .or_else(|| app.get_webview_window("main"));
    let monitor = window
        .as_ref()
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    if let Some(monitor) = monitor {
        let mpos = monitor.position();
        let msize = monitor.size();
        let scale = monitor.scale_factor().max(0.5);
        let mw = msize.width as f64 / scale;
        let mh = msize.height as f64 / scale;
        let mx = mpos.x as f64 / scale;
        let my = mpos.y as f64 / scale;
        let x = mx + ((mw - w) / 2.0).max(0.0);
        let y = (my + mh - h - 18.0).max(my + 8.0);
        return (x, y);
    }
    (310.0, 300.0)
}

fn apply_mini_hypr_position(app: &AppHandle) {
    let (w, h) = current_mini_size(app);
    apply_mini_hypr_position_for(app, w, h);
}

fn apply_mini_hypr_position_for(app: &AppHandle, width: f64, height: f64) {
    let (x, y) = mini_bottom_center_for(app, width, height);
    apply_mini_hypr_geometry(width, height, x, y);
}

/// Render only the floating card in Hyprland: keep the window transparent outside
/// the card (no blur/shadow box, full opacity override) and suppress Omarchy's
/// hyprbars titlebar (close/tile/maximize/minimize). Named rule stays idempotent.
const HYPR_CARD_RULES_LUA: &str = r#"
pcall(function()
  hl.window_rule({
    name = "voltex-frameless-card",
    match = { class = "^voltex$" },
    float = true,
    no_blur = true,
    no_shadow = true,
    rounding = 0,
    border_size = 0,
    opacity = "1.0 override 1.0 override",
    ["hyprbars:no_bar"] = true,
    tag = "-omarchy-titlebar",
  })
end)
"#;

fn apply_mini_hypr_geometry(width: f64, height: f64, x: f64, y: f64) {
    let w = width.round() as i64;
    let h = height.round() as i64;
    let xi = x.round() as i64;
    let yi = y.round() as i64;
    let script = format!(
        r#"
{card_rules}
local wins = hl.get_windows and hl.get_windows() or {{}}
for _, w in ipairs(wins) do
  if tostring(w.class) == "voltex" then
    pcall(function() hl.dispatch(hl.dsp.window.tag({{ tag = "-omarchy-titlebar", window = w }})) end)
    pcall(function() hl.dispatch(hl.dsp.window.float({{ action = "on", window = w }})) end)
    if tostring(w.title) == "{title}" then
      pcall(function() hl.dispatch(hl.dsp.window.resize({{ window = w, x = {w}, y = {h} }})) end)
      pcall(function() hl.dispatch(hl.dsp.window.move({{ window = w, x = {x}, y = {y} }})) end)
    end
  end
end
return "ok"
"#,
        card_rules = HYPR_CARD_RULES_LUA,
        title = MINI_TITLE,
        w = w,
        h = h,
        x = xi,
        y = yi
    );
    run_hypr_lua(&script);
}

fn apply_main_hypr_size(height: f64, reveal: bool) {
    let script = format!(
        r#"
{card_rules}
local reveal = {reveal}
local active = hl.get_active_workspace and hl.get_active_workspace() or nil
local target_ws = nil
if active and tonumber(active.id) and tonumber(active.id) > 0 then
  target_ws = active.id
end
local wins = hl.get_windows and hl.get_windows() or {{}}
for _, w in ipairs(wins) do
  if tostring(w.class) == "voltex" then
    pcall(function() hl.dispatch(hl.dsp.window.tag({{ tag = "-omarchy-titlebar", window = w }})) end)
    if tostring(w.title) == "Voltex" then
      local from_ws = nil
      for _, tag in ipairs(w.tags or {{}}) do
        local n = tostring(tag):match("^omarchy%-minimized%-from%-(%d+)$")
        if n then
          from_ws = tonumber(n)
          pcall(function() hl.dispatch(hl.dsp.window.tag({{ tag = "-" .. tag, window = w }})) end)
        end
      end
      local cur_ws_id = w.workspace and tonumber(w.workspace.id) or nil
      local ws_name = w.workspace and tostring(w.workspace.name) or ""
      local on_special_min = ws_name:find("special:minimized", 1, true) ~= nil
      if target_ws and (reveal and cur_ws_id ~= target_ws or on_special_min) then
        local dest = (reveal and target_ws) or from_ws or target_ws
        pcall(function() hl.dispatch(hl.dsp.window.move({{ workspace = tostring(dest), follow = false, window = w }})) end)
      end
      pcall(function() hl.dispatch(hl.dsp.window.float({{ action = "on", window = w }})) end)
      pcall(function() hl.dispatch(hl.dsp.window.resize({{ window = w, x = {width}, y = {height} }})) end)
      if reveal then
        pcall(function() hl.dispatch(hl.dsp.window.center({{ window = w }})) end)
      end
    end
  end
end
return "ok"
"#,
        card_rules = HYPR_CARD_RULES_LUA,
        reveal = if reveal { "true" } else { "false" },
        width = MINI_W.round() as i64,
        height = height.round() as i64
    );
    run_hypr_lua(&script);
}

fn position_mini_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("mini") else {
        return;
    };
    let (w, h) = current_mini_size(app);
    let (x, y) = mini_bottom_center_for(app, w, h);
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
        width: w,
        height: h,
    }));
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y }));
    apply_mini_hypr_position(app);

    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        // A drawer resize may already have superseded the initial geometry.
        if let Some(state) = app_handle.try_state::<AppState>() {
            if let Ok(size) = state.mini_size.lock() {
                if (size.1 - h).abs() < 0.5 && app_handle.get_webview_window("mini").is_some() {
                    apply_mini_hypr_position_for(&app_handle, size.0, size.1);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(400));
        if let Some(state) = app_handle.try_state::<AppState>() {
            if let Ok(size) = state.mini_size.lock() {
                if (size.1 - h).abs() < 0.5 && app_handle.get_webview_window("mini").is_some() {
                    apply_mini_hypr_position_for(&app_handle, size.0, size.1);
                }
            }
        }
    });
}

fn show_full_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut mode) = state.window_mode.lock() {
            *mode = "full".to_string();
        }
    }
    let _ = window.set_title("Voltex");
    let _ = window.set_decorations(false);
    let _ = window.set_resizable(true);
    let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
        width: 1.0,
        height: 1.0,
    })));
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    let initial_h = window
        .inner_size()
        .ok()
        .zip(window.scale_factor().ok())
        .map(|(size, scale)| size.height as f64 / scale.max(0.5));
    if let Some(h) = initial_h {
        apply_main_hypr_size(h, true);
    }
    // Re-apply once the window has mapped and any compositor bar state settled.
    let app_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(180));
        if let Some(w) = app_handle.get_webview_window("main") {
            if w.is_visible().unwrap_or(false) {
                if let (Ok(size), Ok(scale)) = (w.inner_size(), w.scale_factor()) {
                    apply_main_hypr_size(size.height as f64 / scale.max(0.5), true);
                }
            }
        }
    });
    let _ = app.emit_to("main", "window-mode", "full");
}

fn hide_window_label(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.hide();
    }
}

fn close_mini_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("mini") {
        let _ = window.close();
    }
}

fn abort_job(state: &AppState, kind: &str) {
    if let Ok(mut jobs) = state.jobs.lock() {
        if let Some(handle) = jobs.remove(kind) {
            handle.abort();
        }
    }
}

fn remove_job(state: &AppState, kind: &str) {
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.remove(kind);
    }
}

#[cfg(unix)]
fn socket_file_path() -> PathBuf {
    let user = std::env::var("USER").unwrap_or_else(|_| "user".to_string());
    match std::env::var_os("XDG_RUNTIME_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => PathBuf::from(dir).join(format!("voltex-{user}.sock")),
        None => std::env::temp_dir().join(format!("voltex-{user}.sock")),
    }
}

#[cfg(unix)]
pub fn forward_to_running(message: &str) -> bool {
    use std::os::unix::net::UnixStream;

    let path = socket_file_path();
    match UnixStream::connect(&path) {
        Ok(mut stream) => {
            let _ = stream.set_write_timeout(Some(Duration::from_millis(800)));
            stream.write_all(message.as_bytes()).is_ok()
        }
        Err(_) => false,
    }
}

#[cfg(windows)]
fn windows_pipe_name() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
    let safe: String = user
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    format!(r"\\.\pipe\voltex-{safe}")
}

#[cfg(windows)]
pub fn forward_to_running(message: &str) -> bool {
    std::fs::OpenOptions::new()
        .write(true)
        .open(windows_pipe_name())
        .and_then(|mut pipe| pipe.write_all(message.as_bytes()))
        .is_ok()
}

#[cfg(not(any(unix, windows)))]
pub fn forward_to_running(_message: &str) -> bool {
    false
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state
        .settings
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| {
            AppSettings::defaults(std::path::Path::new("/"), std::path::Path::new("/tmp"))
        })
}

#[tauri::command]
async fn save_settings(
    new_settings: AppSettings,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<AppSettings, CommandError> {
    let mut candidate = new_settings;
    let defaults = AppSettings::defaults(&settings::home_directory(), &state.app_data_dir);
    candidate.sanitize(&defaults);

    if !(0.5..=2.5).contains(&candidate.speech_speed) || !candidate.speech_speed.is_finite() {
        return Err(CommandError::new(
            "invalid_speed",
            "Speech speed must be between 0.5× and 2.5×.",
        ));
    }

    let old_shortcut = state
        .settings
        .lock()
        .map(|s| s.capture_shortcut.clone())
        .unwrap_or_default();

    if candidate.capture_shortcut != old_shortcut {
        hotkey::parse_shortcut(&candidate.capture_shortcut)
            .map_err(|e| CommandError::new("invalid_shortcut", e))?;
        hotkey::apply_shortcut(&candidate.capture_shortcut)
            .await
            .map_err(|e| {
                let prev = old_shortcut.clone();
                tauri::async_runtime::spawn(async move {
                    if !prev.is_empty() {
                        let _ = hotkey::apply_shortcut(&prev).await;
                    }
                });
                CommandError::new("hotkey_failed", e)
            })?;
    }

    candidate
        .save(&state.config_dir)
        .map_err(|e| CommandError::new("settings_io", e))?;

    if let Ok(mut guard) = state.settings.lock() {
        *guard = candidate.clone();
    }
    let _ = app.emit("settings-changed", &candidate);
    Ok(candidate)
}

#[tauri::command]
fn list_voices(state: State<'_, AppState>) -> Vec<VoiceInfo> {
    match state.settings.lock() {
        Ok(s) => settings::list_voices(&s, &state.app_data_dir),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
async fn check_dependencies(
    piper_bin: Option<String>,
    model_path: Option<String>,
    speech_engine: Option<String>,
    kokoro_python: Option<String>,
    kokoro_dir: Option<String>,
    state: State<'_, AppState>,
) -> Result<DependenciesReport, CommandError> {
    let settings = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| CommandError::new("internal", "Settings lock is poisoned."))?;
    let piper = piper_bin
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(settings.piper_bin);
    let model = model_path
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(settings.model_path);
    let mut report = capture::check_dependencies(&piper, &model).await;
    if speech_engine.as_deref().unwrap_or(&settings.speech_engine) == "kokoro" {
        let python = kokoro_python.unwrap_or(settings.kokoro_python);
        let dir = PathBuf::from(kokoro_dir.unwrap_or(settings.kokoro_dir));
        let runtime_ok = if capture::is_executable(std::path::Path::new(&python)) {
            tokio::time::timeout(
                Duration::from_secs(10),
                tokio::process::Command::new(&python)
                    .args(["-c", "import sherpa_onnx"])
                    .stdin(std::process::Stdio::null())
                    .output(),
            )
            .await
            .ok()
            .and_then(Result::ok)
            .map(|o| o.status.success())
            .unwrap_or(false)
        } else {
            false
        };
        let model_ok = [
            "model.onnx",
            "voices.bin",
            "tokens.txt",
            "lexicon-us-en.txt",
            "lexicon-zh.txt",
        ]
        .iter()
        .all(|f| dir.join(f).is_file())
            && dir.join("espeak-ng-data").is_dir();
        report
            .items
            .retain(|i| i.key != "piper" && i.key != "model");
        report.items.insert(
            0,
            capture::DependencyItem {
                key: "kokoro".into(),
                label: "Kokoro runtime".into(),
                ok: runtime_ok,
                detail: if runtime_ok {
                    format!("Sherpa-ONNX ready: {python}")
                } else {
                    format!("Install sherpa-onnx in the selected Python environment: {python}")
                },
            },
        );
        report.items.insert(
            1,
            capture::DependencyItem {
                key: "kokoro-model".into(),
                label: "Kokoro v1.0 model".into(),
                ok: model_ok,
                detail: if model_ok {
                    format!("Model ready: {}", dir.display())
                } else {
                    format!("Extract kokoro-en-v0_19 to {}", dir.display())
                },
            },
        );
        report.speech_ready = runtime_ok && model_ok;
        report.all_ready = report.speech_ready && report.capture_ready;
    }
    Ok(report)
}

#[tauri::command]
async fn get_hotkey_status(state: State<'_, AppState>) -> Result<HotkeyStatus, CommandError> {
    let shortcut = state
        .settings
        .lock()
        .map(|s| s.capture_shortcut.clone())
        .unwrap_or_default();
    Ok(hotkey::query_hotkey_status(&shortcut).await)
}

#[tauri::command]
fn get_window_mode(state: State<'_, AppState>) -> String {
    state
        .window_mode
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "full".to_string())
}

#[tauri::command]
fn set_window_mode(
    mode: String,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<(), CommandError> {
    if mode != "full" {
        return Err(CommandError::new(
            "invalid_argument",
            "Main window only supports full mode; mini mode uses the separate popup window.",
        ));
    }
    if let Ok(mut m) = state.window_mode.lock() {
        *m = "full".to_string();
    }
    show_full_main_window(&app);
    Ok(())
}

#[tauri::command]
fn take_mini_payload(state: State<'_, AppState>) -> Option<MiniPayload> {
    state.pending_mini.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
fn take_full_payload(state: State<'_, AppState>) -> Option<FullPayload> {
    state.pending_full.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
async fn synthesize_speech(
    text: String,
    origin: Option<String>,
    state: State<'_, AppState>,
) -> Result<Response, CommandError> {
    if text.trim().is_empty() {
        return Err(CommandError::new(
            "empty_input",
            "Please enter or capture some text to read first.",
        ));
    }

    let config = tts_config_from_settings(&state)?;
    let rules = pronunciations::load_pronunciations(&state.app_data_dir);
    let audio_dir = state.app_data_dir.join("audio");
    let cache_dir = state.app_data_dir.join("speech-cache");
    let is_screen = matches!(origin.as_deref(), Some("screen" | "selection"));

    abort_job(&state, "tts");
    let handle = tokio::spawn(async move {
        speech_cache::synthesize_cached(&text, &audio_dir, cache_dir, &config, &rules)
            .await
            .map_err(|e| CommandError::new("tts_failed", e.to_string()))
    });

    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.insert("tts".to_string(), handle.abort_handle());
    }

    match handle.await {
        Ok(Ok(bytes)) => {
            remove_job(&state, "tts");
            if is_screen {
                let what = if origin.as_deref() == Some("selection") {
                    "Generated speech for the selected text."
                } else {
                    "Generated speech for the captured text."
                };
                capture::notify("Now reading", what).await;
            }
            Ok(Response::new(bytes))
        }
        Ok(Err(err)) => {
            remove_job(&state, "tts");
            if is_screen {
                capture::notify("Speech generation failed", &err.message).await;
            }
            Err(err)
        }
        Err(join_err) if join_err.is_cancelled() => {
            remove_job(&state, "tts");
            Err(CommandError::cancelled("Speech generation"))
        }
        Err(join_err) => {
            remove_job(&state, "tts");
            Err(CommandError::new(
                "tts_failed",
                format!("Speech synthesis task failed unexpectedly: {join_err}"),
            ))
        }
    }
}

#[tauri::command]
async fn synthesize_passage(
    text: String,
    origin: Option<String>,
    state: State<'_, AppState>,
) -> Result<PassageSynthesisInfo, CommandError> {
    if text.trim().is_empty() {
        return Err(CommandError::new(
            "empty_input",
            "Please enter or capture some text to read first.",
        ));
    }

    let config = tts_config_from_settings(&state)?;
    let rules = pronunciations::load_pronunciations(&state.app_data_dir);
    let passage_key = speech_cache::passage_key_with_rules(&text, &config, &rules);
    let voice_key = speech_cache::voice_key_for(&config);
    let audio_dir = state.app_data_dir.join("audio");
    let cache_dir = state.app_data_dir.join("speech-cache");
    let passages_dir = state.app_data_dir.join("passages");
    let audio_path = passages_dir.join(format!("{passage_key}.wav"));
    let is_screen = matches!(origin.as_deref(), Some("screen" | "selection"));
    let title = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("Untitled")
        .trim()
        .chars()
        .take(80)
        .collect::<String>();

    abort_job(&state, "tts");
    let synth_text = text.clone();
    let handle = tokio::spawn(async move {
        speech_cache::synthesize_passage_with_rules(
            &synth_text,
            &audio_dir,
            cache_dir,
            &config,
            &rules,
        )
        .await
        .map_err(|e| CommandError::new("tts_failed", e.to_string()))
    });

    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.insert("tts".to_string(), handle.abort_handle());
    }

    let result = match handle.await {
        Ok(Ok(result)) => {
            remove_job(&state, "tts");
            result
        }
        Ok(Err(err)) => {
            remove_job(&state, "tts");
            if is_screen {
                capture::notify("Speech generation failed", &err.message).await;
            }
            return Err(err);
        }
        Err(join_err) if join_err.is_cancelled() => {
            remove_job(&state, "tts");
            return Err(CommandError::cancelled("Speech generation"));
        }
        Err(join_err) => {
            remove_job(&state, "tts");
            return Err(CommandError::new(
                "tts_failed",
                format!("Speech synthesis task failed unexpectedly: {join_err}"),
            ));
        }
    };

    if tokio::fs::create_dir_all(&passages_dir).await.is_ok() && !audio_path.exists() {
        let temp = passages_dir.join(format!("{passage_key}.{}.tmp", std::process::id()));
        if tokio::fs::write(&temp, &result.wav).await.is_ok() {
            let _ = tokio::fs::rename(&temp, &audio_path).await;
        }
        let _ = tokio::fs::remove_file(&temp).await;
        prune_passages(&passages_dir);
    }

    let source = origin.clone().unwrap_or_else(|| "typed".to_string());
    let history_id = {
        let mut store = LibraryStore::load(&state.app_data_dir);
        store
            .record(
                &text,
                title,
                source,
                voice_key.clone(),
                Some(audio_path.to_string_lossy().to_string()),
                result.segments.clone(),
                result.duration_sec,
                None,
                None,
            )
            .ok()
            .map(|h| h.id)
    };

    if is_screen {
        let what = if origin.as_deref() == Some("selection") {
            "Generated speech for the selected text."
        } else {
            "Generated speech for the captured text."
        };
        capture::notify("Now reading", what).await;
    }

    Ok(PassageSynthesisInfo {
        audio_path: audio_path.to_string_lossy().to_string(),
        passage_key,
        voice_key,
        duration_sec: result.duration_sec,
        sample_rate: result.sample_rate,
        segments: result.segments,
        history_id,
    })
}

#[tauri::command]
async fn read_passage_wav(
    audio_path: String,
    state: State<'_, AppState>,
) -> Result<Response, CommandError> {
    let passages_root = state.app_data_dir.join("passages");
    let previews_root = state.app_data_dir.join("previews");
    let requested = PathBuf::from(&audio_path);
    let Ok(canonical) = std::fs::canonicalize(&requested) else {
        return Err(CommandError::new(
            "not_found",
            "Passage audio is unavailable.",
        ));
    };
    let inside_allowed = [&passages_root, &previews_root]
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| canonical.starts_with(&root));
    if !inside_allowed || canonical.extension().and_then(|e| e.to_str()) != Some("wav") {
        return Err(CommandError::new(
            "invalid_path",
            "Invalid passage audio path.",
        ));
    }
    let bytes = tokio::fs::read(&canonical)
        .await
        .map_err(|_| CommandError::new("not_found", "Passage audio is unavailable."))?;
    Ok(Response::new(bytes))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewInfo {
    pub audio_path: String,
    pub passage_key: String,
    pub voice_key: String,
    pub duration_sec: f64,
}

fn tts_config_for_voice(
    settings: &AppSettings,
    voice_key: &str,
    app_data: &Path,
) -> Result<TtsConfig, CommandError> {
    let mut copy = settings.clone();
    if let Some(speaker) = voice_key.strip_prefix("kokoro:") {
        let id: u32 = speaker
            .parse()
            .map_err(|_| CommandError::new("invalid_argument", "Invalid Kokoro voice."))?;
        copy.speech_engine = "kokoro".to_string();
        copy.kokoro_speaker = id;
    } else if let Some(model) = voice_key.strip_prefix("piper:") {
        let model_path = PathBuf::from(model);
        if model_path.extension().and_then(|e| e.to_str()) != Some("onnx") || !model_path.is_file()
        {
            return Err(CommandError::new(
                "invalid_argument",
                "Invalid Piper voice model.",
            ));
        }
        let known = settings::list_voices(settings, app_data)
            .iter()
            .any(|v| PathBuf::from(&v.path) == model_path);
        if !known {
            return Err(CommandError::new(
                "invalid_argument",
                "Voice is not installed.",
            ));
        }
        copy.speech_engine = "piper".to_string();
        copy.model_path = model.to_string();
    } else {
        return Err(CommandError::new("invalid_argument", "Invalid voice key."));
    }
    Ok(TtsConfig {
        piper_bin: PathBuf::from(&copy.piper_bin),
        model_path: PathBuf::from(&copy.model_path),
        kokoro: (copy.speech_engine == "kokoro").then(|| tts::KokoroConfig {
            python: PathBuf::from(&copy.kokoro_python),
            model_dir: PathBuf::from(&copy.kokoro_dir),
            speaker: copy.kokoro_speaker,
        }),
    })
}

#[tauri::command]
async fn synthesize_preview(
    voice_key: String,
    sample_text: Option<String>,
    state: State<'_, AppState>,
) -> Result<PreviewInfo, CommandError> {
    let settings = state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| CommandError::new("internal", "Settings lock is poisoned."))?;
    let config = tts_config_for_voice(&settings, &voice_key, &state.app_data_dir)?;
    let text = sample_text
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            "Hi, I'm here to read for you. Let's start with a page of your favorite book."
                .to_string()
        });
    let rules = pronunciations::load_pronunciations(&state.app_data_dir);
    let key = speech_cache::passage_key_with_rules(&text, &config, &rules);
    let previews_dir = state.app_data_dir.join("previews");
    let cache_dir = state.app_data_dir.join("speech-cache");
    let audio_path = previews_dir.join(format!("{key}.wav"));
    if audio_path.exists() {
        return Ok(PreviewInfo {
            audio_path: audio_path.to_string_lossy().to_string(),
            passage_key: key,
            voice_key,
            duration_sec: 0.0,
        });
    }

    abort_job(&state, "preview");
    let synth_text = text.clone();
    let synth_dir = previews_dir.clone();
    let handle = tokio::spawn(async move {
        speech_cache::synthesize_passage_with_rules(
            &synth_text,
            &synth_dir,
            cache_dir,
            &config,
            &rules,
        )
        .await
        .map_err(|e| CommandError::new("tts_failed", e.to_string()))
    });
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.insert("preview".to_string(), handle.abort_handle());
    }
    let result = match handle.await {
        Ok(Ok(result)) => result,
        Ok(Err(err)) => return Err(err),
        Err(join_err) if join_err.is_cancelled() => {
            return Err(CommandError::cancelled("Voice preview"));
        }
        Err(join_err) => {
            return Err(CommandError::new(
                "tts_failed",
                format!("Preview failed: {join_err}"),
            ));
        }
    };
    remove_job(&state, "preview");
    if tokio::fs::create_dir_all(&previews_dir).await.is_ok() {
        let temp = previews_dir.join(format!(".{key}.{}.tmp", std::process::id()));
        if tokio::fs::write(&temp, &result.wav).await.is_ok() {
            let _ = tokio::fs::rename(&temp, &audio_path).await;
        }
        let _ = tokio::fs::remove_file(temp).await;
        let mut files: Vec<_> = std::fs::read_dir(&previews_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let path = e.path();
                let meta = e.metadata().ok()?;
                (path.extension().and_then(|x| x.to_str()) == Some("wav"))
                    .then_some((meta.modified().ok()?, path))
            })
            .collect();
        files.sort_by_key(|(ts, _)| *ts);
        let excess = files.len().saturating_sub(10);
        for (_, path) in files.into_iter().take(excess) {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(PreviewInfo {
        audio_path: audio_path.to_string_lossy().to_string(),
        passage_key: key,
        voice_key,
        duration_sec: result.duration_sec,
    })
}

fn library_store(state: &State<'_, AppState>) -> LibraryStore {
    LibraryStore::load(&state.app_data_dir)
}

fn command_err<E: std::fmt::Display>(e: E) -> CommandError {
    CommandError::new("library_error", e.to_string())
}

#[tauri::command]
fn get_history(
    limit: Option<usize>,
    query: Option<String>,
    state: State<'_, AppState>,
) -> Vec<HistorySummary> {
    library_store(&state).list(limit.unwrap_or(60), query.as_deref())
}

#[tauri::command]
fn get_history_entry(
    id: String,
    state: State<'_, AppState>,
) -> Result<HistoryEntryDetail, CommandError> {
    library_store(&state)
        .get_entry(&id)
        .ok_or_else(|| CommandError::new("not_found", "History entry not found."))
}

#[tauri::command]
fn update_playback_position(
    entry_id: String,
    position_sec: f64,
    sentence_index: u32,
    is_playing: bool,
    state: State<'_, AppState>,
) -> Result<(), CommandError> {
    let mut store = library_store(&state);
    store
        .update_position(&entry_id, position_sec, sentence_index, is_playing)
        .map_err(command_err)
}

#[tauri::command]
fn set_last_session(
    entry_id: String,
    sentence_index: u32,
    position_sec: f64,
    state: State<'_, AppState>,
) -> Result<(), CommandError> {
    library_store(&state)
        .set_last_session(entry_id, sentence_index, position_sec)
        .map_err(command_err)
}

#[tauri::command]
fn get_resume_session(state: State<'_, AppState>) -> Option<ResumeSession> {
    library_store(&state).resume_session()
}

#[tauri::command]
fn delete_history_entry(id: String, state: State<'_, AppState>) -> Result<(), CommandError> {
    library_store(&state).delete_entry(&id).map_err(command_err)
}

#[tauri::command]
fn clear_history(
    include_favorites: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), CommandError> {
    library_store(&state)
        .clear_history(include_favorites.unwrap_or(false))
        .map_err(command_err)
}

#[tauri::command]
fn toggle_history_favorite(id: String, state: State<'_, AppState>) -> Result<bool, CommandError> {
    library_store(&state)
        .toggle_favorite(&id)
        .map_err(command_err)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn add_bookmark(
    label: String,
    text: String,
    sentence_index: u32,
    position_sec: f64,
    char_offset: u32,
    voice_key: String,
    source: String,
    audio_path: Option<String>,
    pdf_path: Option<String>,
    pdf_page: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Bookmark, CommandError> {
    let config = tts_config_from_settings(&state)?;
    let rules = pronunciations::load_pronunciations(&state.app_data_dir);
    let key = speech_cache::passage_key_with_rules(&text, &config, &rules);
    let audio_path = audio_path.or_else(|| {
        let candidate = state
            .app_data_dir
            .join("passages")
            .join(format!("{key}.wav"));
        candidate
            .exists()
            .then(|| candidate.to_string_lossy().to_string())
    });
    let segments = sentences::split_sentences(&text)
        .into_iter()
        .enumerate()
        .map(|(i, s)| SegmentTiming {
            index: i,
            char_start: s.char_start,
            char_end: s.char_end,
            start_sec: 0.0,
            end_sec: 0.0,
        })
        .collect();
    library_store(&state)
        .add_bookmark(
            label,
            text,
            sentence_index,
            position_sec,
            char_offset,
            voice_key,
            source,
            audio_path,
            segments,
            pdf_path,
            pdf_page,
        )
        .map_err(command_err)
}

#[tauri::command]
fn get_bookmarks(state: State<'_, AppState>) -> Vec<Bookmark> {
    library_store(&state).list_bookmarks()
}

#[tauri::command]
fn get_bookmark(id: String, state: State<'_, AppState>) -> Result<BookmarkDetail, CommandError> {
    library_store(&state)
        .get_bookmark(&id)
        .ok_or_else(|| CommandError::new("not_found", "Bookmark not found."))
}

#[tauri::command]
fn delete_bookmark(id: String, state: State<'_, AppState>) -> Result<(), CommandError> {
    library_store(&state)
        .delete_bookmark(&id)
        .map_err(command_err)
}

#[tauri::command]
fn get_pronunciations(state: State<'_, AppState>) -> Vec<PronunciationRule> {
    pronunciations::load_pronunciations(&state.app_data_dir)
}

#[tauri::command]
fn save_pronunciations(
    rules: Vec<PronunciationRule>,
    state: State<'_, AppState>,
) -> Result<(), CommandError> {
    pronunciations::save_pronunciations(&state.app_data_dir, &rules).map_err(command_err)
}

#[tauri::command]
fn preview_pronunciation(
    text: String,
    rules: Vec<PronunciationRule>,
    state: State<'_, AppState>,
) -> String {
    let config = tts_config_from_settings(&state).ok();
    let voice_key = config
        .as_ref()
        .map(speech_cache::voice_key_for)
        .unwrap_or_default();
    pronunciations::apply_pronunciation(&text, &rules, &voice_key)
}

#[tauri::command]
async fn pick_pdf_path() -> Result<Option<String>, CommandError> {
    tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .add_filter("PDF", &["pdf"])
            .pick_file()
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| CommandError::new("pdf_failed", e.to_string()))
}

#[tauri::command]
async fn import_pdf(path: String, state: State<'_, AppState>) -> Result<PdfInfo, CommandError> {
    let app_data = state.app_data_dir.clone();
    tokio::task::spawn_blocking(move || {
        pdf_reader::import_pdf(&path, &app_data).map_err(command_err)
    })
    .await
    .map_err(|e| CommandError::new("pdf_failed", e.to_string()))?
}

#[tauri::command]
async fn read_pdf_page(
    path_or_key: String,
    page: u32,
    state: State<'_, AppState>,
) -> Result<PdfPageText, CommandError> {
    let app_data = state.app_data_dir.clone();
    tokio::task::spawn_blocking(move || {
        pdf_reader::read_pdf_page(&path_or_key, page, &app_data).map_err(command_err)
    })
    .await
    .map_err(|e| CommandError::new("pdf_failed", e.to_string()))?
}

#[tauri::command]
fn suggest_language(text: String, state: State<'_, AppState>) -> LanguageGuess {
    let Ok(config) = state.settings.lock() else {
        return language::suggest_language(&text, &[]);
    };
    let voices = settings::list_voices(&config, &state.app_data_dir);
    language::suggest_language(&text, &voices)
}

/// Global trigger flow (hotkey, `--trigger-capture`, socket `"capture"`):
/// 1. If the user has highlighted text in another app, read it straight from the Wayland
///    primary selection (`wl-paste --primary`) — no copying, no clipboard changes, no `slurp`.
/// 2. Otherwise fall back to interactive screen region OCR (`slurp` + `grim` + `tesseract`).
async fn run_mini_capture_flow(app: AppHandle) {
    match capture::read_primary_selection().await {
        Ok(Some(text)) => {
            if let Some(state) = app.try_state::<AppState>() {
                abort_job(&state, "capture");
                abort_job(&state, "tts");
            }
            let _ = app.emit_to("main", "stop-playback", ());
            // Keep hidden state clean if mini was previously dismissed; show_mini_popup
            // updates an existing mini or creates a fresh independent one.
            let count = text.chars().count();
            capture::notify(
                "Reading selected text",
                &format!("Reading {count} highlighted characters without copying."),
            )
            .await;
            let _ = show_mini_popup(
                &app,
                Some(MiniPayload {
                    text: Some(text),
                    error: None,
                    auto_read: true,
                    source: Some("selection".to_string()),
                }),
            );
            return;
        }
        Ok(None) => {
            // Nothing highlighted: open region selection overlay instead.
        }
        Err(err) => {
            eprintln!(
                "voltex: primary selection check failed ({}), falling back to region OCR",
                err.message
            );
        }
    }

    run_region_capture_flow(app).await;
}

/// Explicit screen-region capture flow (`Capture` button in mini): always runs `slurp`
/// over the currently focused app (hiding Voltex first), then reads via OCR.
async fn run_region_capture_flow(app: AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        abort_job(&state, "capture");
        abort_job(&state, "tts");
    }

    // Stop main window audio if it happens to be playing, then hide all our windows.
    let _ = app.emit_to("main", "stop-playback", ());
    hide_window_label(&app, "mini");
    hide_window_label(&app, "main");
    tokio::time::sleep(Duration::from_millis(160)).await;

    let app_for_job = app.clone();
    let handle = tokio::spawn(async move { capture::capture_and_ocr(&app_for_job).await });
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut jobs) = state.jobs.lock() {
            jobs.insert("capture".to_string(), handle.abort_handle());
        }
    }

    match handle.await {
        Ok(Ok(text)) => {
            if let Some(state) = app.try_state::<AppState>() {
                remove_job(&state, "capture");
            }
            let chars = text.chars().count();
            capture::notify(
                "Text extracted",
                &format!("Captured {chars} characters — reading aloud."),
            )
            .await;
            let _ = show_mini_popup(
                &app,
                Some(MiniPayload {
                    text: Some(text),
                    error: None,
                    auto_read: true,
                    source: Some("ocr".to_string()),
                }),
            );
        }
        Ok(Err(err)) => {
            if let Some(state) = app.try_state::<AppState>() {
                remove_job(&state, "capture");
            }
            if err.code == "cancelled" {
                // User pressed Esc in slurp: stay completely hidden in the background.
                return;
            }
            capture::notify("Screen reading could not finish", &err.message).await;
            let _ = show_mini_popup(
                &app,
                Some(MiniPayload {
                    text: None,
                    error: Some(err.message),
                    auto_read: false,
                    source: None,
                }),
            );
        }
        Err(_) => {
            if let Some(state) = app.try_state::<AppState>() {
                remove_job(&state, "capture");
            }
        }
    }
}

#[tauri::command]
async fn start_capture_flow(app: AppHandle) -> Result<(), CommandError> {
    tauri::async_runtime::spawn(run_region_capture_flow(app));
    Ok(())
}

/// Explicitly read whatever text is currently highlighted (primary selection) without copying.
#[tauri::command]
async fn read_selected_text() -> Result<String, CommandError> {
    match capture::read_primary_selection().await? {
        Some(text) => Ok(text),
        None => Err(CommandError::new(
            "empty_selection",
            "No text is currently selected. Highlight text in an app first — Voltex reads your highlighted text directly without copying to the clipboard.",
        )),
    }
}

/// In-app capture button flow (main window): hides main while selecting, then returns
/// text to the caller so it appears in the main editor for review/edit.
#[tauri::command]
async fn capture_screen_text(
    origin: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, CommandError> {
    abort_job(&state, "capture");
    hide_window_label(&app, "main");
    tokio::time::sleep(Duration::from_millis(160)).await;

    let app_for_job = app.clone();
    let handle = tokio::spawn(async move { capture::capture_and_ocr(&app_for_job).await });
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.insert("capture".to_string(), handle.abort_handle());
    }

    match handle.await {
        Ok(Ok(text)) => {
            remove_job(&state, "capture");
            show_full_main_window(&app);
            if origin.as_deref() == Some("screen") || origin.as_deref() == Some("button") {
                capture::notify(
                    "Text extracted",
                    &format!(
                        "Captured {} characters — generating speech.",
                        text.chars().count()
                    ),
                )
                .await;
            }
            Ok(text)
        }
        Ok(Err(err)) => {
            remove_job(&state, "capture");
            show_full_main_window(&app);
            if err.code != "cancelled" {
                capture::notify("Screen reading could not finish", &err.message).await;
            }
            Err(err)
        }
        Err(join_err) if join_err.is_cancelled() => {
            remove_job(&state, "capture");
            Err(CommandError::cancelled("Screen capture"))
        }
        Err(join_err) => {
            remove_job(&state, "capture");
            Err(CommandError::new(
                "capture_failed",
                format!("Screen capture task failed unexpectedly: {join_err}"),
            ))
        }
    }
}

#[tauri::command]
async fn send_notification(title: String, body: String) -> Result<(), CommandError> {
    capture::notify(&title, &body).await;
    Ok(())
}

#[tauri::command]
fn cancel_job(kind: String, state: State<'_, AppState>) -> Result<(), CommandError> {
    match kind.as_str() {
        "tts" | "capture" | "preview" | "export" | "pdf" | "pdf-prefetch" => {
            abort_job(&state, &kind);
            Ok(())
        }
        _ => Err(CommandError::new(
            "invalid_argument",
            format!("Unknown job kind \"{kind}\"."),
        )),
    }
}

fn start_hotkey_listener(app: AppHandle, shortcut: String) {
    tauri::async_runtime::spawn(async move {
        match hotkey::apply_shortcut(&shortcut).await {
            Ok(status) => {
                let _ = app.emit("hotkey-status", &status);
            }
            Err(err) => {
                eprintln!("voltex: global hotkey could not be bound: {err}");
                let status = HotkeyStatus {
                    supported: cfg!(windows) || hotkey::is_hyprland(),
                    active: false,
                    shortcut,
                    message: err,
                };
                let _ = app.emit("hotkey-status", &status);
            }
        }
    });
}

#[tauri::command]
fn open_full_app(
    text: Option<String>,
    auto_read: Option<bool>,
    app: AppHandle,
) -> Result<(), CommandError> {
    close_mini_window(&app);
    if let Some(t) = text.filter(|s| !s.trim().is_empty()) {
        let payload = FullPayload {
            text: t,
            auto_read: auto_read.unwrap_or(false),
        };
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut slot) = state.pending_full.lock() {
                *slot = Some(payload);
            }
        }
        show_full_main_window(&app);
        let _ = app.emit_to("main", "full-payload", ());
    } else {
        show_full_main_window(&app);
    }
    Ok(())
}

#[tauri::command]
fn close_mini_popup(app: AppHandle) -> Result<(), CommandError> {
    close_mini_window(&app);
    Ok(())
}

// Wayland does not expose reliable global positions through the GTK window API.
// Hyprland reports the floating window's actual logical geometry.
fn mini_hypr_geometry() -> Option<(f64, f64, f64)> {
    if !hotkey::is_hyprland() {
        return None;
    }
    let bin = capture::find_program("hyprctl")?;
    let output = std::process::Command::new(bin)
        .args(["clients", "-j"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let clients: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let client = clients.as_array()?.iter().find(|client| {
        client["pid"].as_u64() == Some(std::process::id() as u64)
            && client["title"].as_str() == Some(MINI_TITLE)
    })?;
    Some((
        client["at"][0].as_f64()?,
        client["at"][1].as_f64()?,
        client["size"][1].as_f64()?,
    ))
}

/// Fit the main card to its intrinsic content height. The frontend serializes
/// requests so a stale measurement cannot overwrite a newer one.
#[tauri::command]
fn resize_main_card(
    app: AppHandle,
    height: f64,
    viewport_height: Option<f64>,
) -> Result<(), CommandError> {
    if !height.is_finite() {
        return Ok(());
    }
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let native_height = window
        .inner_size()
        .ok()
        .map(|size| size.height as f64 / scale);
    let ratio = viewport_height
        .filter(|v| v.is_finite() && *v > 0.0)
        .zip(native_height)
        .map(|(css, native)| native / css)
        .filter(|r| (0.5..=2.0).contains(r))
        .unwrap_or(1.0);
    let target = (height * ratio).round().clamp(140.0, 700.0);
    if native_height.is_some_and(|h| (h - target).abs() < 1.0) {
        return Ok(());
    }
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
        width: MINI_W,
        height: target,
    }));
    apply_main_hypr_size(target, false);
    Ok(())
}

/// Fit the frameless mini popup's height to its content while keeping its bottom edge
/// anchored in place so expanding the text drawer grows upward. The frontend
/// sends serialized intrinsic-height measurements after each layout change.
#[tauri::command]
fn resize_mini_popup(
    app: AppHandle,
    height: f64,
    viewport_height: Option<f64>,
) -> Result<(), CommandError> {
    if !height.is_finite() {
        return Ok(());
    }
    if std::env::var_os("VOLTEX_RESIZE_DEBUG").is_some() {
        eprintln!(
            "mini resize requested: {height}, hypr geometry: {:?}",
            mini_hypr_geometry()
        );
    }
    let hypr_geometry = mini_hypr_geometry();
    let Some(window) = app.get_webview_window("mini") else {
        return Ok(());
    };
    // WebKit CSS pixels can differ from Hyprland logical pixels on fractional
    // scaling. Calibrate against the current viewport before requesting a size.
    let native_height = hypr_geometry.map(|g| g.2).or_else(|| {
        let size = window.inner_size().ok()?;
        let scale = window.scale_factor().ok()?.max(0.5);
        Some(size.height as f64 / scale)
    });
    let ratio = viewport_height
        .filter(|v| v.is_finite() && *v > 0.0)
        .zip(native_height)
        .map(|(css, native)| native / css)
        .filter(|r| (0.5..=2.0).contains(r))
        .unwrap_or(1.0);
    let clamped = (height * ratio).round().clamp(140.0, 700.0);
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(());
    };
    // Hold the geometry lock until the compositor update has been submitted.
    let Ok(mut size) = state.mini_size.lock() else {
        return Ok(());
    };
    if (size.1 - clamped).abs() < 0.5 {
        return Ok(());
    }
    let old_height = size.1;

    // Anchor the current bottom edge so drawer expansion grows upward from wherever
    // the user placed (or dragged) the popup; clamp horizontally inside its monitor.
    let (default_x, default_y) = mini_bottom_center_for(&app, MINI_W, clamped);
    let geometry = hypr_geometry.or_else(|| {
        let scale = window.scale_factor().ok()?.max(0.5);
        let pos = window.outer_position().ok()?;
        // GTK may report the origin on Wayland even for a positioned window.
        if pos.x == 0 && pos.y == 0 {
            return None;
        }
        Some((pos.x as f64 / scale, pos.y as f64 / scale, old_height))
    });
    let mut x = geometry.map(|g| g.0).unwrap_or(default_x);
    let mut y = geometry.map(|g| g.1 + g.2 - clamped).unwrap_or(default_y);

    if let Ok(Some(monitor)) = window.current_monitor() {
        let mw = monitor.size().width as f64 / monitor.scale_factor().max(0.5);
        let mh = monitor.size().height as f64 / monitor.scale_factor().max(0.5);
        let mx = monitor.position().x as f64 / monitor.scale_factor().max(0.5);
        let my = monitor.position().y as f64 / monitor.scale_factor().max(0.5);
        x = x.clamp(mx + 6.0, (mx + mw - MINI_W - 6.0).max(mx + 6.0));
        y = y.clamp(my + 6.0, (my + mh - clamped - 6.0).max(my + 6.0));
    }

    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
        width: MINI_W,
        height: clamped,
    }));
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y }));
    apply_mini_hypr_geometry(MINI_W, clamped, x, y);
    *size = (MINI_W, clamped);
    Ok(())
}

/// Turn a passage title into a short, filesystem-safe base filename (no extension).
fn audio_file_slug(title: Option<&str>) -> String {
    let raw = title.unwrap_or("").to_lowercase();
    let mut slug = String::with_capacity(raw.len());
    let mut last_dash = true; // trims leading dashes
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            last_dash = false;
        } else if !last_dash {
            slug.push('-');
            last_dash = true;
        }
        if slug.len() >= 42 {
            break;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        "audio".to_string()
    } else {
        slug
    }
}

async fn download_destination(title: Option<&str>, ext: &str) -> Result<PathBuf, CommandError> {
    let default_downloads = settings::home_directory().join("Downloads");
    let download_dir = std::env::var("XDG_DOWNLOAD_DIR")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| {
            if default_downloads.exists() {
                default_downloads.clone()
            } else {
                let candidate = crate::capture::find_program("xdg-user-dir")
                    .and_then(|bin| {
                        std::process::Command::new(bin)
                            .arg("DOWNLOAD")
                            .stdin(std::process::Stdio::null())
                            .stderr(std::process::Stdio::null())
                            .output()
                            .ok()
                    })
                    .and_then(|out| String::from_utf8(out.stdout).ok())
                    .map(|s| PathBuf::from(s.trim()))
                    .filter(|p| p.is_absolute());
                candidate.unwrap_or(default_downloads)
            }
        });

    tokio::fs::create_dir_all(&download_dir)
        .await
        .map_err(|e| {
            CommandError::new(
                "save_failed",
                format!(
                    "Could not create Downloads folder {}: {e}",
                    download_dir.display()
                ),
            )
        })?;

    let slug = audio_file_slug(title);
    let mut candidate = download_dir.join(format!("{slug}.{ext}"));
    let mut counter = 2u32;
    while candidate.exists() && counter < 1000 {
        candidate = download_dir.join(format!("{slug}-{counter}.{ext}"));
        counter += 1;
    }
    Ok(candidate)
}

/// Save a generated WAV file to the user's Downloads folder (offline, local disk only)
/// and send a desktop notification confirming where it was saved.
#[tauri::command]
async fn save_audio_wav(bytes: Vec<u8>, title: Option<String>) -> Result<String, CommandError> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(CommandError::new(
            "invalid_audio",
            "Generated audio is not a valid WAV file.",
        ));
    }
    let candidate = download_destination(title.as_deref(), "wav").await?;
    tokio::fs::write(&candidate, &bytes).await.map_err(|e| {
        CommandError::new(
            "save_failed",
            format!("Could not save audio to {}: {e}", candidate.display()),
        )
    })?;

    capture::notify("Audio saved", &format!("Saved {}", candidate.display())).await;
    Ok(candidate.to_string_lossy().to_string())
}

#[tauri::command]
async fn save_audio_mp3(
    audio_path: String,
    title: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, CommandError> {
    let passages_root = state.app_data_dir.join("passages");
    let Ok(root_canonical) = std::fs::canonicalize(&passages_root) else {
        return Err(CommandError::new(
            "not_found",
            "Passage audio is unavailable.",
        ));
    };
    let Ok(canonical) = std::fs::canonicalize(&audio_path) else {
        return Err(CommandError::new(
            "not_found",
            "Passage audio is unavailable.",
        ));
    };
    if !canonical.starts_with(&root_canonical) {
        return Err(CommandError::new(
            "invalid_path",
            "Invalid passage audio path.",
        ));
    }
    let bytes = tokio::fs::read(&canonical)
        .await
        .map_err(|_| CommandError::new("not_found", "Passage audio is unavailable."))?;
    abort_job(&state, "export");
    let progress_app = app.clone();
    let handle = tokio::task::spawn_blocking(move || {
        mp3::encode_mp3_with_progress(&bytes, |percent| {
            let _ = progress_app.emit_to(
                "main",
                "export-progress",
                serde_json::json!({ "percent": percent }),
            );
        })
    });
    if let Ok(mut jobs) = state.jobs.lock() {
        jobs.insert("export".to_string(), handle.abort_handle());
    }
    let encoded = match handle.await {
        Ok(Ok(encoded)) => encoded,
        Ok(Err(err)) => {
            remove_job(&state, "export");
            return Err(CommandError::new("invalid_audio", err));
        }
        Err(join_err) if join_err.is_cancelled() => {
            remove_job(&state, "export");
            return Err(CommandError::cancelled("MP3 export"));
        }
        Err(join_err) => {
            remove_job(&state, "export");
            return Err(CommandError::new(
                "save_failed",
                format!("MP3 export failed: {join_err}"),
            ));
        }
    };
    remove_job(&state, "export");
    let candidate = download_destination(title.as_deref(), "mp3").await?;
    tokio::fs::write(&candidate, &encoded).await.map_err(|e| {
        CommandError::new(
            "save_failed",
            format!("Could not save audio to {}: {e}", candidate.display()),
        )
    })?;
    capture::notify("Audio saved", &format!("Saved {}", candidate.display())).await;
    Ok(candidate.to_string_lossy().to_string())
}

/// Show the independent `mini` popup window (separate from `main`) and deliver `payload`.
fn show_mini_popup(app: &AppHandle, payload: Option<MiniPayload>) -> Result<(), CommandError> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(p) = payload {
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut slot) = state.pending_mini.lock() {
                *slot = Some(p);
            }
        }
    }

    if let Some(window) = app.get_webview_window("mini") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        position_mini_window(app);
        if let Some(state) = app.try_state::<AppState>() {
            if state
                .pending_mini
                .lock()
                .map(|g| g.is_some())
                .unwrap_or(false)
            {
                let _ = app.emit_to("mini", "mini-payload", ());
            }
        }
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html".into()))
        .title(MINI_TITLE)
        .inner_size(MINI_W, MINI_H)
        .min_inner_size(1.0, 1.0)
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .visible(false)
        .build()
        .map_err(|e| {
            CommandError::new(
                "window_error",
                format!("Could not open mini player window: {e}"),
            )
        })?;

    // GTK must not retain a fixed minimum when the drawer is collapsed.
    let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize {
        width: 1.0,
        height: 1.0,
    })));
    let _ = window.set_title(MINI_TITLE);
    let _ = window.show();
    let _ = window.set_focus();
    position_mini_window(app);
    Ok(())
}

#[cfg(unix)]
fn start_command_socket(app: AppHandle) -> std::io::Result<()> {
    use tokio::io::AsyncReadExt;

    let path = socket_file_path();
    let _ = std::fs::remove_file(&path);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let std_listener = std::os::unix::net::UnixListener::bind(&path)?;
    std_listener.set_nonblocking(true)?;

    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::UnixListener::from_std(std_listener) {
            Ok(l) => l,
            Err(e) => {
                eprintln!("voltex: could not register command socket: {e}");
                return;
            }
        };
        loop {
            match listener.accept().await {
                Ok((mut stream, _)) => {
                    let app_handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let mut buf = [0u8; 64];
                        let read =
                            tokio::time::timeout(Duration::from_secs(2), stream.read(&mut buf))
                                .await;
                        if let Ok(Ok(n)) = read {
                            let raw_msg = String::from_utf8_lossy(&buf[..n]);
                            let msg = raw_msg.trim();
                            match msg {
                                "capture" => {
                                    tauri::async_runtime::spawn(run_mini_capture_flow(
                                        app_handle.clone(),
                                    ));
                                }
                                "focus" => {
                                    close_mini_window(&app_handle);
                                    show_full_main_window(&app_handle);
                                }
                                "mini" => {
                                    let _ = show_mini_popup(&app_handle, None);
                                }
                                _ => {}
                            }
                        }
                    });
                }
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
    });

    Ok(())
}

#[cfg(windows)]
fn start_windows_command_pipe(app: AppHandle) -> std::io::Result<()> {
    use tokio::io::AsyncReadExt;
    use tokio::net::windows::named_pipe::ServerOptions;

    let name = windows_pipe_name();
    let first = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)?;
    tauri::async_runtime::spawn(async move {
        let mut server = first;
        loop {
            if server.connect().await.is_err() {
                break;
            }
            let next = match ServerOptions::new().create(&name) {
                Ok(next) => next,
                Err(e) => {
                    eprintln!("Could not create command pipe: {e}");
                    break;
                }
            };
            let mut connected = std::mem::replace(&mut server, next);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut buf = [0u8; 64];
                if let Ok(Ok(n)) =
                    tokio::time::timeout(Duration::from_secs(2), connected.read(&mut buf)).await
                {
                    match String::from_utf8_lossy(&buf[..n]).trim() {
                        "capture" => {
                            tauri::async_runtime::spawn(run_mini_capture_flow(app));
                        }
                        "focus" => {
                            close_mini_window(&app);
                            show_full_main_window(&app);
                        }
                        "mini" => {
                            let _ = show_mini_popup(&app, None);
                        }
                        _ => {}
                    }
                }
            });
        }
    });
    Ok(())
}

fn parse_window_mode(args: &[String]) -> &'static str {
    if args.iter().any(|a| a == "--background") {
        "background"
    } else if args.iter().any(|a| a == "--mini") {
        "mini"
    } else {
        "full"
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let startup_trigger = args.iter().any(|a| a == "--trigger-capture");
    let initial_mode = if startup_trigger {
        "capture-startup"
    } else {
        parse_window_mode(&args)
    };

    let app = tauri::Builder::default()
        .setup(move |app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .map_err(|e| format!("Could not resolve app config directory: {e}"))?;
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Could not resolve app data directory: {e}"))?;
            let home_dir = app
                .path()
                .home_dir()
                .map_err(|e| format!("Could not resolve home directory: {e}"))?;

            std::fs::create_dir_all(&config_dir)?;
            std::fs::create_dir_all(&app_data_dir)?;

            if let Err(e) = settings::seed_default_model(&app_data_dir, &home_dir) {
                eprintln!("voltex: model seed warning: {e}");
            }

            let settings_file = config_dir.join("settings.json");
            let settings = AppSettings::load(&config_dir, &home_dir, &app_data_dir);
            if !settings_file.exists() {
                let _ = settings.save(&config_dir);
            }

            let audio_dir = app_data_dir.join("audio");
            std::fs::create_dir_all(&audio_dir)?;
            tts::cleanup_all_wavs(&audio_dir);

            let handle = app.handle().clone();
            #[cfg(windows)]
            {
                let hotkey_app = handle.clone();
                windows_hotkey::start(move || {
                    let app = hotkey_app.clone();
                    tauri::async_runtime::spawn(run_mini_capture_flow(app));
                });
            }
            start_hotkey_listener(handle.clone(), settings.capture_shortcut.clone());

            #[cfg(unix)]
            if let Err(e) = start_command_socket(handle.clone()) {
                eprintln!("voltex: could not start command socket: {e}");
            }

            app.manage(AppState {
                settings: Mutex::new(settings),
                config_dir,
                app_data_dir,
                jobs: Mutex::new(HashMap::new()),
                window_mode: Mutex::new("full".to_string()),
                pending_mini: Mutex::new(None),
                pending_full: Mutex::new(None),
                mini_size: Mutex::new((MINI_W, MINI_H)),
            });

            #[cfg(windows)]
            if let Err(e) = start_windows_command_pipe(handle.clone()) {
                eprintln!("voltex: could not start command pipe: {e}");
            }

            if initial_mode == "background" || initial_mode == "capture-startup" {
                hide_window_label(&handle, "main");
            } else if initial_mode == "mini" {
                hide_window_label(&handle, "main");
                let _ = show_mini_popup(&handle, None);
            } else {
                show_full_main_window(&handle);
            }

            if initial_mode == "capture-startup" {
                let h2 = handle.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    run_mini_capture_flow(h2).await;
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            list_voices,
            check_dependencies,
            get_hotkey_status,
            get_window_mode,
            set_window_mode,
            take_mini_payload,
            take_full_payload,
            synthesize_speech,
            synthesize_passage,
            read_passage_wav,
            synthesize_preview,
            get_history,
            get_history_entry,
            update_playback_position,
            set_last_session,
            get_resume_session,
            delete_history_entry,
            clear_history,
            toggle_history_favorite,
            add_bookmark,
            get_bookmarks,
            get_bookmark,
            delete_bookmark,
            get_pronunciations,
            save_pronunciations,
            preview_pronunciation,
            pick_pdf_path,
            import_pdf,
            read_pdf_page,
            suggest_language,
            capture_screen_text,
            start_capture_flow,
            cancel_job,
            send_notification,
            open_full_app,
            close_mini_popup,
            read_selected_text,
            resize_mini_popup,
            resize_main_card,
            save_audio_wav,
            save_audio_mp3,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } = &event
        {
            if label == "main" {
                // Main window hides to background so hotkey/socket keep working.
                api.prevent_close();
                hide_window_label(app_handle, "main");
                return;
            }
            // Mini popup closes independently (its webview and audio are destroyed).
        }
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                if let Ok(mut jobs) = state.jobs.lock() {
                    for (_, handle) in jobs.drain() {
                        handle.abort();
                    }
                }
                tts::cleanup_all_wavs(&state.app_data_dir.join("audio"));
            }
            #[cfg(unix)]
            {
                let _ = std::fs::remove_file(socket_file_path());
            }
            hotkey::unbind_hotkey_blocking();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::audio_file_slug;

    #[test]
    fn makes_safe_compact_audio_slugs() {
        assert_eq!(
            audio_file_slug(Some("Hello, World! 123")),
            "hello-world-123"
        );
        assert_eq!(audio_file_slug(Some("  ../../etc/passwd  ")), "etc-passwd");
        assert_eq!(audio_file_slug(Some("")), "audio");
        assert_eq!(audio_file_slug(None), "audio");
        assert_eq!(audio_file_slug(Some("日本語のみ")), "audio");
        assert!(audio_file_slug(Some(&"a".repeat(200))).len() <= 42);
    }
}
