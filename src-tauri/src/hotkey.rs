#[cfg(not(windows))]
use std::path::PathBuf;
#[cfg(not(windows))]
use std::process::Stdio;
#[cfg(not(windows))]
use std::time::Duration;

use serde::Serialize;
#[cfg(not(windows))]
use tokio::process::Command;

use crate::capture::find_program;

#[cfg(not(windows))]
const HYPRLAND_GLOBAL_KEY: &str = "__readingAssistantHotkeyBind";

#[derive(Debug, Clone, PartialEq)]
pub struct ShortcutSpec {
    /// Canonical Hyprland bind spec, e.g. "CTRL+SHIFT+R".
    pub hypr_spec: String,
    /// Human readable label, e.g. "Ctrl+Shift+R".
    pub label: String,
    pub modmask: u32,
    pub hypr_key: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub supported: bool,
    pub active: bool,
    pub shortcut: String,
    pub message: String,
}

fn modifier_info(token: &str) -> Option<(&'static str, &'static str, u32)> {
    match token.trim().to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some(("CTRL", "Ctrl", 4)),
        "shift" => Some(("SHIFT", "Shift", 1)),
        "alt" | "option" => Some(("ALT", "Alt", 8)),
        "super" | "meta" | "win" | "cmd" | "logo" => Some(("SUPER", "Super", 64)),
        _ => None,
    }
}

fn key_info(token: &str) -> Result<(String, String), String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("Shortcut is missing a key.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();

    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u32>() {
            if (1..=24).contains(&n) {
                let name = format!("F{n}");
                return Ok((name.clone(), name));
            }
        }
    }

    if trimmed.chars().count() == 1 {
        let ch = trimmed.chars().next().unwrap();
        if ch.is_ascii_alphabetic() {
            let upper = ch.to_ascii_uppercase();
            return Ok((upper.to_string(), upper.to_string()));
        }
        if ch.is_ascii_digit() {
            return Ok((ch.to_string(), ch.to_string()));
        }
        let punct = match ch {
            ',' => ("comma", "Comma"),
            '.' => ("period", "Period"),
            '/' => ("slash", "Slash"),
            '-' => ("minus", "Minus"),
            '=' => ("equal", "Equal"),
            '[' => ("bracketleft", "["),
            ']' => ("bracketright", "]"),
            '\\' => ("backslash", "\\"),
            ';' => ("semicolon", ";"),
            '\'' => ("apostrophe", "'"),
            '`' => ("grave", "`"),
            _ => {
                return Err(format!(
                    "Key \"{ch}\" is not supported in a shortcut. Use a letter, number, F1–F24 or punctuation key."
                ));
            }
        };
        return Ok((punct.0.to_string(), punct.1.to_string()));
    }

    let named: (&str, &str) = match lower.as_str() {
        "space" => ("space", "Space"),
        "tab" => ("Tab", "Tab"),
        "enter" | "return" => ("Return", "Enter"),
        "backspace" => ("BackSpace", "Backspace"),
        "delete" => ("Delete", "Delete"),
        "home" => ("Home", "Home"),
        "end" => ("End", "End"),
        "up" | "arrowup" => ("Up", "Up"),
        "down" | "arrowdown" => ("Down", "Down"),
        "left" | "arrowleft" => ("Left", "Left"),
        "right" | "arrowright" => ("Right", "Right"),
        "escape" | "esc" => {
            return Err(
                "Escape cannot be used as the capture shortcut because Esc cancels screen selection."
                    .to_string(),
            );
        }
        _ => {
            return Err(format!(
                "Unrecognized key \"{trimmed}\". Try a letter (like R or S), F1–F24, or Space."
            ));
        }
    };
    Ok((named.0.to_string(), named.1.to_string()))
}

/// Parse user shortcut strings such as "Ctrl+Shift+R", "SUPER+ALT+R" or "ctrl alt s".
pub fn parse_shortcut(raw: &str) -> Result<ShortcutSpec, String> {
    let normalized = raw.replace('+', " ");
    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    if tokens.is_empty() {
        return Err("Enter a shortcut, for example Ctrl+Shift+R.".to_string());
    }

    let mut mods: Vec<(&str, &str, u32)> = Vec::new();
    let mut key_token: Option<&str> = None;

    for token in tokens {
        if let Some(m) = modifier_info(token) {
            if !mods.iter().any(|existing| existing.0 == m.0) {
                mods.push(m);
            }
        } else if key_token.is_none() {
            key_token = Some(token);
        } else {
            return Err(format!(
                "A shortcut can only have one non-modifier key (found both \"{}\" and \"{token}\").",
                key_token.unwrap()
            ));
        }
    }

    if mods.is_empty() {
        return Err("Include at least one modifier key (Ctrl, Alt, Shift or Super) so normal typing is not hijacked.".to_string());
    }

    let key_token = key_token
        .ok_or_else(|| "Shortcut is missing a non-modifier key (for example R).".to_string())?;
    let (hypr_key, key_label) = key_info(key_token)?;

    // Canonical modifier order: CTRL, ALT, SHIFT, SUPER.
    let order = ["CTRL", "ALT", "SHIFT", "SUPER"];
    mods.sort_by_key(|m| order.iter().position(|name| *name == m.0).unwrap_or(99));

    let mod_names: Vec<&str> = mods.iter().map(|m| m.0).collect();
    let mod_labels: Vec<&str> = mods.iter().map(|m| m.1).collect();
    let modmask: u32 = mods.iter().map(|m| m.2).sum();

    Ok(ShortcutSpec {
        hypr_spec: format!("{}+{}", mod_names.join("+"), hypr_key),
        label: format!("{}+{}", mod_labels.join("+"), key_label),
        modmask,
        hypr_key,
    })
}

pub fn is_hyprland() -> bool {
    let desktop_hint = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_lowercase()
        .contains("hyprland");
    (std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() || desktop_hint)
        && find_program("hyprctl").is_some()
}

#[cfg(not(windows))]
fn lua_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\{:03}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(not(windows))]
fn shell_quote(value: &str) -> String {
    let mut out = String::from("'");
    for ch in value.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

#[cfg(not(windows))]
pub fn current_exe_path() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("/usr/bin/reading-assistant"))
}

/// Command that any desktop environment can bind to trigger region reading.
#[cfg(not(windows))]
pub fn trigger_command() -> String {
    format!(
        "{} --trigger-capture",
        shell_quote(&current_exe_path().to_string_lossy())
    )
}

#[cfg(not(windows))]
fn unbind_lua() -> String {
    format!(
        "if _G.{key} then pcall(function() _G.{key}:unbind() end); _G.{key} = nil end",
        key = HYPRLAND_GLOBAL_KEY
    )
}

pub fn unbind_hotkey_blocking() {
    #[cfg(windows)]
    {
        crate::windows_hotkey::stop();
        return;
    }
    #[cfg(not(windows))]
    {
        if !is_hyprland() {
            return;
        }
        if let Some(hyprctl) = find_program("hyprctl") {
            let _ = std::process::Command::new(hyprctl)
                .args(["eval", &unbind_lua()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

#[cfg(not(windows))]
fn summarize_hypr_error(raw: &str) -> String {
    let line = raw
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with("error:") || l.contains("error:"))
        .unwrap_or_else(|| {
            raw.lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim()
        });
    let cleaned = line
        .split_once("]:1: ")
        .map(|(_, tail)| tail)
        .unwrap_or(line)
        .trim_start_matches("error:")
        .trim();
    if cleaned.is_empty() {
        "Hyprland rejected this shortcut combination.".to_string()
    } else {
        format!("Hyprland could not bind this shortcut: {cleaned}")
    }
}

pub async fn apply_shortcut(shortcut: &str) -> Result<HotkeyStatus, String> {
    let spec = parse_shortcut(shortcut)?;
    #[cfg(windows)]
    return crate::windows_hotkey::apply(spec);

    #[cfg(not(windows))]
    {
        if !is_hyprland() {
            return Ok(HotkeyStatus {
                supported: false,
                active: false,
                shortcut: spec.label.clone(),
                message: format!(
                    "Automatic global shortcuts are supported on Hyprland. On this desktop, add a custom keyboard shortcut for {} that runs: {}",
                    spec.label,
                    trigger_command()
                ),
            });
        }

        let hyprctl =
            find_program("hyprctl").ok_or_else(|| "hyprctl was not found on PATH.".to_string())?;
        let script = format!(
            "{}; _G.{key} = hl.bind({spec}, function() hl.exec_cmd({cmd}) end)",
            unbind_lua(),
            key = HYPRLAND_GLOBAL_KEY,
            spec = lua_quote(&spec.hypr_spec),
            cmd = lua_quote(&trigger_command())
        );

        let result = tokio::time::timeout(
            Duration::from_secs(8),
            Command::new(&hyprctl)
                .args(["eval", &script])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .output(),
        )
        .await;

        match result {
            Ok(Ok(output)) if output.status.success() => Ok(HotkeyStatus {
                supported: true,
                active: true,
                shortcut: spec.label.clone(),
                message: format!("Active system-wide ({}) on Hyprland.", spec.label),
            }),
            Ok(Ok(output)) => {
                let combined = format!(
                    "{}{}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                );
                unbind_hotkey_blocking();
                Err(summarize_hypr_error(&combined))
            }
            Ok(Err(e)) => Err(format!("Could not run hyprctl to register shortcut: {e}")),
            Err(_) => {
                Err("Timed out while registering the global shortcut with Hyprland.".to_string())
            }
        }
    }
}

pub async fn query_hotkey_status(shortcut: &str) -> HotkeyStatus {
    let Ok(spec) = parse_shortcut(shortcut) else {
        return HotkeyStatus {
            supported: is_hyprland(),
            active: false,
            shortcut: shortcut.to_string(),
            message: "Invalid shortcut saved in settings.".to_string(),
        };
    };

    #[cfg(windows)]
    {
        let active = crate::windows_hotkey::active(&spec.label);
        return crate::windows_hotkey::status(&spec, active);
    }

    #[cfg(not(windows))]
    {
        if !is_hyprland() {
            return HotkeyStatus {
                supported: false,
                active: false,
                shortcut: spec.label.clone(),
                message: format!(
                    "Automatic global shortcuts are supported on Hyprland. Bind {} to `{}` in your desktop keyboard settings.",
                    spec.label,
                    trigger_command()
                ),
            };
        }

        // Verify the compositor actually has a matching Lua bind right now.
        let hyprctl = find_program("hyprctl");
        if let Some(hyprctl) = hyprctl {
            let check = tokio::time::timeout(
                Duration::from_secs(4),
                Command::new(hyprctl)
                    .arg("binds")
                    .arg("-j")
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .output(),
            )
            .await;

            if let Ok(Ok(output)) = check {
                if let Ok(binds) = serde_json::from_slice::<Vec<serde_json::Value>>(&output.stdout)
                {
                    let active = binds.iter().any(|b| {
                        b.get("modmask").and_then(|v| v.as_u64()) == Some(u64::from(spec.modmask))
                            && b.get("key").and_then(|v| v.as_str()) == Some(spec.hypr_key.as_str())
                            && b.get("dispatcher").and_then(|v| v.as_str()) == Some("__lua")
                    });
                    return HotkeyStatus {
                        supported: true,
                        active,
                        shortcut: spec.label.clone(),
                        message: if active {
                            format!("Active system-wide ({}) on Hyprland.", spec.label)
                        } else {
                            format!(
                                "Shortcut {} is not currently bound in Hyprland. Re-save it in Settings to re-apply.",
                                spec.label
                            )
                        },
                    };
                }
            }
        }

        HotkeyStatus {
            supported: true,
            active: false,
            shortcut: spec.label,
            message: "Could not query Hyprland for global shortcut status.".to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ctrl_shift_r() {
        let s = parse_shortcut("Ctrl+Shift+R").unwrap();
        assert_eq!(s.hypr_spec, "CTRL+SHIFT+R");
        assert_eq!(s.label, "Ctrl+Shift+R");
        assert_eq!(s.modmask, 5);
        assert_eq!(s.hypr_key, "R");
    }

    #[test]
    fn canonicalizes_modifier_order_and_dedup() {
        let s = parse_shortcut("shift + ctrl + SHIFT + super + alt + f9").unwrap();
        assert_eq!(s.hypr_spec, "CTRL+ALT+SHIFT+SUPER+F9");
        assert_eq!(s.modmask, 1 + 4 + 8 + 64);
    }

    #[test]
    fn accepts_named_keys_and_punctuation() {
        assert_eq!(parse_shortcut("super alt space").unwrap().hypr_key, "space");
        assert_eq!(parse_shortcut("ctrl+alt+,").unwrap().hypr_key, "comma");
        assert_eq!(parse_shortcut("alt+enter").unwrap().hypr_key, "Return");
    }

    #[test]
    fn rejects_unsafe_or_invalid_shortcuts() {
        assert!(parse_shortcut("R").is_err());
        assert!(parse_shortcut("Ctrl+Shift").is_err());
        assert!(parse_shortcut("Ctrl+Escape").is_err());
        assert!(parse_shortcut("Ctrl+NoSuchKey").is_err());
        assert!(parse_shortcut("Ctrl+A+B").is_err());
        assert!(parse_shortcut("").is_err());
    }
}
