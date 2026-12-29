use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use std::process::Output;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

const SLURP_TIMEOUT: Duration = Duration::from_secs(180);
const GRIM_TIMEOUT: Duration = Duration::from_secs(20);
const TESSERACT_TIMEOUT: Duration = Duration::from_secs(30);
const PACMAN_OCR_HINT: &str =
    "Install with: sudo pacman -S slurp grim tesseract tesseract-data-eng";
const PACMAN_SELECTION_HINT: &str = "Install with: sudo pacman -S wl-clipboard";
const SELECTION_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub code: String,
    pub message: String,
}

impl CommandError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    pub fn cancelled(what: &str) -> Self {
        Self::new("cancelled", format!("{what} cancelled."))
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyItem {
    pub key: String,
    pub label: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependenciesReport {
    pub items: Vec<DependencyItem>,
    pub speech_ready: bool,
    pub capture_ready: bool,
    pub all_ready: bool,
}

pub fn is_executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|m| m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Locate a binary on PATH and standard system locations, independent of CWD or launch method.
pub fn find_program(name: &str) -> Option<PathBuf> {
    if name.contains('/') {
        let p = PathBuf::from(name);
        return if is_executable(&p) { Some(p) } else { None };
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_env) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_env));
    }
    for fallback in ["/usr/local/bin", "/usr/bin", "/bin"] {
        dirs.push(PathBuf::from(fallback));
    }
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(PathBuf::from(home).join(".local/bin"));
    }

    let mut seen = HashSet::new();
    for dir in dirs {
        if !seen.insert(dir.clone()) {
            continue;
        }
        let candidate = dir.join(name);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn wayland_available() -> (bool, String) {
    let display = std::env::var("WAYLAND_DISPLAY").unwrap_or_default();
    let has_socket_env = std::env::var_os("WAYLAND_SOCKET").is_some();
    if display.is_empty() && !has_socket_env {
        return (
            false,
            "No Wayland display detected (WAYLAND_DISPLAY is unset). Screen selection requires a Wayland session.".to_string(),
        );
    }
    if !display.is_empty() {
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR") {
            let socket_path = Path::new(&runtime).join(&display);
            if !socket_path.exists() {
                return (
                    false,
                    format!("Wayland socket {} does not exist.", socket_path.display()),
                );
            }
        }
    }
    (
        true,
        format!(
            "Wayland session active ({}).",
            if display.is_empty() {
                "WAYLAND_SOCKET"
            } else {
                &display
            }
        ),
    )
}

async fn run_output(program: &Path, args: &[&str], timeout: Duration) -> io::Result<Output> {
    let fut = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output();
    tokio::time::timeout(timeout, fut).await.map_err(|_| {
        io::Error::new(
            io::ErrorKind::TimedOut,
            format!("{} timed out", program.display()),
        )
    })?
}

pub async fn check_dependencies(piper_bin: &str, model_path: &str) -> DependenciesReport {
    let mut items = Vec::new();

    // Piper
    let piper_path = Path::new(piper_bin);
    let piper_ok = is_executable(piper_path);
    let piper_detail = if !piper_path.is_file() {
        format!(
            "Piper not found at {piper_bin}. Set its path in Settings (default: ~/.local/share/piper-venv/bin/piper)."
        )
    } else if !piper_ok {
        format!("Piper at {piper_bin} is not executable (chmod +x).")
    } else {
        match run_output(piper_path, &["--version"], Duration::from_secs(8)).await {
            Ok(out) if out.status.success() => {
                let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if ver.is_empty() {
                    format!("Found at {piper_bin}")
                } else {
                    format!("{ver} at {piper_bin}")
                }
            }
            _ => format!("Found at {piper_bin} (could not query --version)"),
        }
    };
    items.push(DependencyItem {
        key: "piper".to_string(),
        label: "Piper TTS".to_string(),
        ok: piper_ok,
        detail: piper_detail,
    });

    // Model + json
    let model = Path::new(model_path);
    let model_cfg = PathBuf::from(format!("{model_path}.json"));
    let model_ok = model.is_file() && model_cfg.is_file();
    let model_detail = if !model.is_file() {
        format!("Voice model missing: {model_path}")
    } else if !model_cfg.is_file() {
        format!(
            "Model config missing: {}. Keep the matching .onnx.json next to the model.",
            model_cfg.display()
        )
    } else {
        format!(
            "Voice model ready: {}",
            model.file_name().unwrap_or_default().to_string_lossy()
        )
    };
    items.push(DependencyItem {
        key: "model".to_string(),
        label: "Voice model".to_string(),
        ok: model_ok,
        detail: model_detail,
    });

    // Wayland + OCR tools
    let (wayland_ok, wayland_detail) = wayland_available();
    items.push(DependencyItem {
        key: "wayland".to_string(),
        label: "Wayland session".to_string(),
        ok: wayland_ok,
        detail: wayland_detail,
    });

    for (key, label, bin, hint_extra) in [
        (
            "slurp",
            "slurp (region select)",
            "slurp",
            "Install with: sudo pacman -S slurp",
        ),
        (
            "grim",
            "grim (capture)",
            "grim",
            "Install with: sudo pacman -S grim",
        ),
        ("tesseract", "Tesseract OCR", "tesseract", PACMAN_OCR_HINT),
        (
            "wl-paste",
            "wl-paste (read selected text)",
            "wl-paste",
            PACMAN_SELECTION_HINT,
        ),
    ] {
        let found = find_program(bin);
        let (ok, detail) = if let Some(path) = &found {
            if key == "tesseract" {
                match run_output(path, &["--list-langs"], Duration::from_secs(6)).await {
                    Ok(out) if out.status.success() => {
                        let langs = String::from_utf8_lossy(&out.stdout);
                        let has_eng = langs.lines().any(|l| l.trim() == "eng");
                        if has_eng {
                            (
                                true,
                                format!("{} ({})", path.display(), "English 'eng' data installed"),
                            )
                        } else {
                            (
                                false,
                                format!(
                                    "Tesseract found, but English language data 'eng' is missing. Install tesseract-data-eng: sudo pacman -S tesseract-data-eng"
                                ),
                            )
                        }
                    }
                    _ => (
                        false,
                        format!(
                            "Tesseract at {} failed to list languages. {hint_extra}",
                            path.display()
                        ),
                    ),
                }
            } else {
                (true, format!("Found at {}", path.display()))
            }
        } else {
            (
                false,
                format!("{label} was not found on PATH or /usr/bin. {hint_extra}"),
            )
        };
        items.push(DependencyItem {
            key: key.to_string(),
            label: label.to_string(),
            ok,
            detail,
        });
    }

    let speech_ready = items
        .iter()
        .filter(|i| i.key == "piper" || i.key == "model")
        .all(|i| i.ok);
    let capture_ready = items
        .iter()
        .filter(|i| {
            matches!(
                i.key.as_str(),
                "wayland" | "slurp" | "grim" | "tesseract" | "wl-paste"
            )
        })
        .all(|i| i.ok);

    DependenciesReport {
        all_ready: speech_ready && capture_ready,
        speech_ready,
        capture_ready,
        items,
    }
}

fn clean_ocr_text(raw: &str) -> String {
    let mut out_lines: Vec<&str> = Vec::new();
    let mut blank_run = 0usize;
    for line in raw.lines() {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            blank_run += 1;
            if blank_run <= 1 {
                out_lines.push("");
            }
        } else {
            blank_run = 0;
            out_lines.push(trimmed);
        }
    }
    out_lines.join("\n").trim().to_string()
}

/// Turn raw primary-selection bytes into readable text, ignoring binary selections.
fn parse_selection_text(raw_bytes: &[u8]) -> Option<String> {
    if raw_bytes.is_empty() || raw_bytes.contains(&0) {
        return None;
    }
    let raw = String::from_utf8_lossy(raw_bytes);
    let replacement_count = raw.chars().filter(|c| *c == '\u{FFFD}').count();
    if replacement_count > 0 && replacement_count * 20 > raw.chars().count().max(1) {
        return None;
    }
    let cleaned = clean_ocr_text(&raw);
    if cleaned.trim().is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Read the Wayland primary selection (currently highlighted text) directly.
///
/// Uses `wl-paste --primary`, which reads the selection buffer owned by the source app:
/// it never sends Ctrl+C, never touches the CLIPBOARD buffer, and works even after
/// Reading Assistant takes focus. Returns `Ok(None)` when nothing text-like is selected.
pub async fn read_primary_selection() -> Result<Option<String>, CommandError> {
    let (wayland_ok, wayland_msg) = wayland_available();
    if !wayland_ok {
        return Err(CommandError::new("wayland_unavailable", wayland_msg));
    }

    let wl_paste = find_program("wl-paste").ok_or_else(|| {
        CommandError::new(
            "missing_dependency",
            format!(
                "`wl-paste` was not found, so highlighted text cannot be read without copying. {PACMAN_SELECTION_HINT}"
            ),
        )
    })?;

    let out = run_output(&wl_paste, &["--primary", "--no-newline"], SELECTION_TIMEOUT)
        .await
        .map_err(|e| {
            CommandError::new(
                "selection_failed",
                format!("Could not read the current text selection: {e}"),
            )
        })?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        // wl-clipboard reports an unowned/empty primary selection as exit 1 on some versions.
        if stderr.is_empty() || stderr.to_lowercase().contains("no selection") {
            return Ok(None);
        }
        return Err(CommandError::new(
            "selection_failed",
            format!("wl-paste could not read the selection: {stderr}"),
        ));
    }

    Ok(parse_selection_text(&out.stdout))
}

/// Parse slurp's `%x,%y %wx%h` into a canonical integer-only geometry string safe for `grim -g`.
fn parse_geometry(raw: &str) -> Result<(String, u32, u32), CommandError> {
    let trimmed = raw.trim();
    let mut parts = trimmed.split_whitespace();
    let pos_part = parts.next().unwrap_or("");
    let size_part = parts.next().unwrap_or("");
    if parts.next().is_some() {
        return Err(CommandError::new(
            "capture_failed",
            format!("Unexpected selection output: {trimmed}"),
        ));
    }
    let (x_str, y_str) = pos_part.split_once(',').ok_or_else(|| {
        CommandError::new(
            "capture_failed",
            format!("Unexpected selection coordinates: {trimmed}"),
        )
    })?;
    let (w_str, h_str) = size_part.split_once('x').ok_or_else(|| {
        CommandError::new(
            "capture_failed",
            format!("Unexpected selection size: {trimmed}"),
        )
    })?;

    let x: i64 = x_str.parse().map_err(|_| {
        CommandError::new(
            "capture_failed",
            format!("Invalid x coordinate in selection: {x_str}"),
        )
    })?;
    let y: i64 = y_str.parse().map_err(|_| {
        CommandError::new(
            "capture_failed",
            format!("Invalid y coordinate in selection: {y_str}"),
        )
    })?;
    let w: u32 = w_str.parse().map_err(|_| {
        CommandError::new(
            "capture_failed",
            format!("Invalid width in selection: {w_str}"),
        )
    })?;
    let h: u32 = h_str.parse().map_err(|_| {
        CommandError::new(
            "capture_failed",
            format!("Invalid height in selection: {h_str}"),
        )
    })?;

    Ok((format!("{x},{y} {w}x{h}"), w, h))
}

pub async fn capture_and_ocr(app: &AppHandle) -> Result<String, CommandError> {
    let (wayland_ok, wayland_msg) = wayland_available();
    if !wayland_ok {
        return Err(CommandError::new("wayland_unavailable", wayland_msg));
    }

    let slurp = find_program("slurp").ok_or_else(|| {
        CommandError::new(
            "missing_dependency",
            format!(
                "`slurp` was not found, so screen regions cannot be selected. {PACMAN_OCR_HINT}"
            ),
        )
    })?;
    let grim = find_program("grim").ok_or_else(|| {
        CommandError::new(
            "missing_dependency",
            format!(
                "`grim` was not found, so the selected screen cannot be captured. {PACMAN_OCR_HINT}"
            ),
        )
    })?;
    let tesseract = find_program("tesseract").ok_or_else(|| {
        CommandError::new(
            "missing_dependency",
            format!("`tesseract` was not found for OCR. {PACMAN_OCR_HINT}"),
        )
    })?;

    // Stage 1: interactive region selection with slurp.
    let _ = app.emit("capture-stage", "capturing");
    notify(
        "Select a region to read",
        "Drag a rectangle around text on screen. Press Esc to cancel.",
    )
    .await;

    let slurp_result = tokio::time::timeout(
        SLURP_TIMEOUT,
        Command::new(&slurp)
            .arg("-f")
            .arg("%x,%y %wx%h")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await;

    let slurp_output = match slurp_result {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            return Err(CommandError::new(
                "capture_failed",
                format!("Could not launch slurp at {}: {e}", slurp.display()),
            ));
        }
        Err(_) => {
            return Err(CommandError::new(
                "timeout",
                "Screen selection timed out after 3 minutes.",
            ));
        }
    };

    if !slurp_output.status.success() || slurp_output.stdout.is_empty() {
        // slurp exits with status 1 when the user presses Escape to cancel.
        return Err(CommandError::cancelled("Screen selection"));
    }

    let geom_raw = String::from_utf8_lossy(&slurp_output.stdout);
    let (geometry, w, h) = parse_geometry(&geom_raw)?;
    if w < 8 || h < 8 {
        return Err(CommandError::new(
            "empty_selection",
            format!(
                "The selected area ({w}×{h}) is too small. Drag a box around a line or paragraph of text."
            ),
        ));
    }

    // Stage 2: capture region with grim (PNG to stdout) and extract text with tesseract.
    let _ = app.emit("capture-stage", "extracting");

    let grim_out = tokio::time::timeout(
        GRIM_TIMEOUT,
        Command::new(&grim)
            .arg("-g")
            .arg(&geometry)
            .arg("-")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| CommandError::new("timeout", "Screen capture (grim) timed out."))?
    .map_err(|e| CommandError::new("capture_failed", format!("Could not launch grim: {e}")))?;

    if !grim_out.status.success() || grim_out.stdout.len() < 64 {
        let stderr = String::from_utf8_lossy(&grim_out.stderr);
        return Err(CommandError::new(
            "capture_failed",
            format!(
                "grim could not capture the region ({}). {}",
                stderr.trim().chars().take(220).collect::<String>(),
                if !wayland_ok {
                    wayland_msg
                } else {
                    "Check that Wayland screen capture is available on this compositor.".to_string()
                }
            ),
        ));
    }

    let mut tesseract_child = Command::new(&tesseract)
        .args(["stdin", "stdout", "-l", "eng", "--psm", "6", "--dpi", "150"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| CommandError::new("ocr_failed", format!("Could not launch tesseract: {e}")))?;

    if let Some(mut stdin) = tesseract_child.stdin.take() {
        let write_res = stdin.write_all(&grim_out.stdout).await;
        drop(stdin);
        if let Err(e) = write_res {
            let _ = tesseract_child.kill().await;
            return Err(CommandError::new(
                "ocr_failed",
                format!("Could not send captured image to Tesseract: {e}"),
            ));
        }
    }

    let tesseract_out = tokio::time::timeout(TESSERACT_TIMEOUT, tesseract_child.wait_with_output())
        .await
        .map_err(|_| CommandError::new("timeout", "Text extraction (Tesseract) timed out."))?
        .map_err(|e| CommandError::new("ocr_failed", format!("Tesseract process failed: {e}")))?;

    if !tesseract_out.status.success() {
        let stderr = String::from_utf8_lossy(&tesseract_out.stderr);
        let hint =
            if stderr.contains("eng.traineddata") || stderr.contains("Failed loading language") {
                format!("English OCR language data is missing. {PACMAN_OCR_HINT}")
            } else {
                stderr.trim().chars().take(260).collect::<String>()
            };
        return Err(CommandError::new(
            "ocr_failed",
            format!("Text extraction failed: {hint}"),
        ));
    }

    let text = clean_ocr_text(&String::from_utf8_lossy(&tesseract_out.stdout));
    if text.is_empty() {
        return Err(CommandError::new(
            "no_text",
            "No readable text was found in that region. Try a tighter selection around clear, uncluttered text.",
        ));
    }

    Ok(text)
}

pub async fn notify(title: &str, body: &str) {
    if let Some(notify_bin) = find_program("notify-send") {
        let body_short: String = body.chars().take(240).collect();
        let _ = Command::new(notify_bin)
            .args(["-a", "Reading Assistant", "-t", "4500", title, &body_short])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_sanitizes_slurp_geometry() {
        let (g, w, h) = parse_geometry("-1920,40 800x240\n").unwrap();
        assert_eq!(g, "-1920,40 800x240");
        assert_eq!((w, h), (800, 240));

        // Injection-looking strings cannot survive integer parsing.
        assert!(parse_geometry("0,0; rm -rf / 100x100").is_err());
        assert!(parse_geometry("0,0 100x100 extra").is_err());
        assert!(parse_geometry("abc,0 100x100").is_err());
    }

    #[test]
    fn cleans_ocr_whitespace() {
        let cleaned = clean_ocr_text("  First line   \n\n\n\nSecond line\n\n");
        assert_eq!(cleaned, "First line\n\nSecond line");
    }

    #[test]
    fn parses_primary_selection_text_safely() {
        assert_eq!(
            parse_selection_text("  Hello selected world \n".as_bytes()),
            Some("Hello selected world".to_string())
        );
        assert_eq!(parse_selection_text(b"   \n\t "), None);
        assert_eq!(parse_selection_text(b""), None);
        assert_eq!(parse_selection_text(b"abc\0def"), None);
        assert_eq!(parse_selection_text(&[0xff, 0xfe, 0x80, 0x81]), None);
    }

    #[test]
    fn finds_system_tools_outside_dev_path() {
        assert!(find_program("tesseract").is_some());
        assert!(find_program("slurp").is_some());
        assert!(find_program("grim").is_some());
        assert!(find_program("definitely-not-a-real-binary-xyz").is_none());
    }
}
