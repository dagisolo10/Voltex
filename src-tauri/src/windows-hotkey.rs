//! Windows global shortcuts are registered on a dedicated message thread.
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{OnceLock, mpsc};
use std::time::Duration;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN, RegisterHotKey, UnregisterHotKey,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, MSG, PM_REMOVE, PeekMessageW, WM_HOTKEY,
};

use crate::hotkey::{HotkeyStatus, ShortcutSpec};

enum Request {
    Apply(ShortcutSpec, mpsc::Sender<Result<HotkeyStatus, String>>),
    Status(String, mpsc::Sender<bool>),
    Stop,
}

static REQUESTS: OnceLock<mpsc::Sender<Request>> = OnceLock::new();
static PREVIOUS_WINDOW: AtomicUsize = AtomicUsize::new(0);
static PREVIOUS_PROCESS: AtomicU32 = AtomicU32::new(0);

pub fn previous_window() -> (usize, u32) {
    (
        PREVIOUS_WINDOW.load(Ordering::Relaxed),
        PREVIOUS_PROCESS.load(Ordering::Relaxed),
    )
}
const HOTKEY_ID: i32 = 1;

fn keys(spec: &ShortcutSpec) -> Result<(u32, u32), String> {
    let mut modifiers = MOD_NOREPEAT;
    if spec.hypr_spec.split('+').any(|s| s == "CTRL") {
        modifiers |= MOD_CONTROL;
    }
    if spec.hypr_spec.split('+').any(|s| s == "ALT") {
        modifiers |= MOD_ALT;
    }
    if spec.hypr_spec.split('+').any(|s| s == "SHIFT") {
        modifiers |= MOD_SHIFT;
    }
    if spec.hypr_spec.split('+').any(|s| s == "SUPER") {
        modifiers |= MOD_WIN;
    }
    let key = spec.hypr_key.as_str();
    let vk = if key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric() {
        key.as_bytes()[0] as u32
    } else if let Some(n) = key
        .strip_prefix('F')
        .and_then(|n| n.parse::<u32>().ok())
        .filter(|n| (1..=24).contains(n))
    {
        0x70 + n - 1
    } else {
        match key {
            "space" => 0x20,
            "Tab" => 0x09,
            "Return" => 0x0D,
            "BackSpace" => 0x08,
            "Delete" => 0x2E,
            "Home" => 0x24,
            "End" => 0x23,
            "Left" => 0x25,
            "Up" => 0x26,
            "Right" => 0x27,
            "Down" => 0x28,
            "comma" => 0xBC,
            "period" => 0xBE,
            "slash" => 0xBF,
            "minus" => 0xBD,
            "equal" => 0xBB,
            "bracketleft" => 0xDB,
            "bracketright" => 0xDD,
            "backslash" => 0xDC,
            "semicolon" => 0xBA,
            "apostrophe" => 0xDE,
            "grave" => 0xC0,
            _ => return Err(format!("Unsupported Windows shortcut key: {key}")),
        }
    };
    Ok((modifiers, vk))
}

pub fn start(on_trigger: impl Fn() + Send + 'static) {
    let (tx, rx) = mpsc::channel();
    if REQUESTS.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || {
        let mut current: Option<ShortcutSpec> = None;
        loop {
            let foreground = unsafe { GetForegroundWindow() };
            let mut process = 0;
            if !foreground.is_null() {
                unsafe {
                    GetWindowThreadProcessId(foreground, &mut process);
                }
                if process != 0 && process != std::process::id() {
                    PREVIOUS_PROCESS.store(process, Ordering::Relaxed);
                    PREVIOUS_WINDOW.store(foreground as usize, Ordering::Relaxed);
                }
            }
            let mut message: MSG = unsafe { std::mem::zeroed() };
            while unsafe { PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) } != 0
            {
                if message.message == WM_HOTKEY && message.wParam == HOTKEY_ID as usize {
                    on_trigger();
                }
            }
            match rx.recv_timeout(Duration::from_millis(15)) {
                Ok(Request::Apply(spec, reply)) => {
                    if current.as_ref() == Some(&spec) {
                        let _ = reply.send(Ok(status(&spec, true)));
                        continue;
                    }
                    let result = keys(&spec).and_then(|(mods, vk)| {
                        if current.is_some() {
                            unsafe {
                                UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                            }
                        }
                        if unsafe { RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, mods, vk) } != 0
                        {
                            current = Some(spec.clone());
                            Ok(status(&spec, true))
                        } else {
                            let error = std::io::Error::last_os_error();
                            if let Some(old) = &current {
                                let restored = keys(old).ok().is_some_and(|(m, k)| unsafe {
                                    RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, m, k) != 0
                                });
                                if !restored {
                                    current = None;
                                }
                            }
                            Err(format!("Windows could not register this shortcut: {error}"))
                        }
                    });
                    let _ = reply.send(result);
                }
                Ok(Request::Status(label, reply)) => {
                    let _ = reply.send(current.as_ref().is_some_and(|s| s.label == label));
                }
                Ok(Request::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    unsafe {
                        UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                    }
                    break;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    });
}

pub fn status(spec: &ShortcutSpec, active: bool) -> HotkeyStatus {
    HotkeyStatus {
        supported: true,
        active,
        shortcut: spec.label.clone(),
        message: if active {
            format!("Active system-wide ({}) on Windows.", spec.label)
        } else {
            format!("Shortcut {} is not registered.", spec.label)
        },
    }
}

pub fn apply(spec: ShortcutSpec) -> Result<HotkeyStatus, String> {
    let (tx, rx) = mpsc::channel();
    REQUESTS
        .get()
        .ok_or("Windows shortcut service is unavailable")?
        .send(Request::Apply(spec, tx))
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|e| e.to_string())?
}

pub fn active(label: &str) -> bool {
    let (tx, rx) = mpsc::channel();
    REQUESTS
        .get()
        .is_some_and(|sender| sender.send(Request::Status(label.to_string(), tx)).is_ok())
        && rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false)
}

pub fn stop() {
    if let Some(tx) = REQUESTS.get() {
        let _ = tx.send(Request::Stop);
    }
}
