# Voltex project notes

## Scope

Offline Linux and Windows Voltex desktop reader using Tauri v2, React, TypeScript, Tailwind and Rust. Piper generates WAV speech. Wayland primary selection is read through wl-paste without changing the clipboard. The global shortcut falls back to slurp, grim and Tesseract region OCR.

## Structure

- `src/app/page.tsx` owns the shared compact card experience for the main and mini windows. Both windows follow the card’s intrinsic height. Voice and speed are selected on the card; settings expose the capture shortcut.
- `src/components/player/audio-player.tsx` contains playback, transport, download and the collapsible input drawer.
- `src/components/player/waveform-artwork.tsx` and `src/lib/pcm-spectrum.ts` render the voice-reactive EQ from decoded PCM at the audio clock. Keep direct audio output for accurate WebKitGTK timing.
- `src-tauri/src/lib.rs` manages windows, commands and the background instance. Mini resizing is serialized and anchored at its bottom edge, with Hyprland geometry updates.
- `src-tauri/src/tts.rs` runs Piper or the optional Kokoro adapter. `src-tauri/src/speech-cache.rs` caches and joins PCM chunks. Cache keys include text and voice/executable fingerprints. Playback rate is applied in the player.
- `src-tauri/src/capture.rs`, `hotkey.rs` and `settings.rs` handle capture, shortcuts and settings.

## Commands

- `bun run tauri dev` runs the desktop app.
- `bun run build` typechecks and builds the frontend.
- `cd src-tauri && cargo test` runs Rust tests. The real Piper test requires the local executable and project model.
- `bun run update` builds and opens the platform installer, using Pacman on Arch and NSIS on Windows.
- `bun run package:desktop` builds without installing. Windows builds produce NSIS and MSI installers.
- Windows capture uses a PowerShell region overlay and Tesseract. Highlighted text uses UI Automation. Global shortcuts use a Windows message thread.
- The Windows installers workflow builds NSIS + MSI installers on `workflow_dispatch` (uploads an artifact) and on `v*` tag pushes (attaches installers directly to the GitHub release for that tag).
- `extension/` is a standalone Chrome MV3 extension using browser `speechSynthesis` voices (not connected to the desktop app). `bun run check:extension` typechecks it; `bun run build:extension` writes the load-unpacked directory `dist-extension/`.

## Local data and testing

Voice models are stored separately in app data. Kokoro uses the documented local Python environment and model folder. Never commit or bundle ONNX files. Preserve existing changes and kebab-case filenames. Do not make a Git commit without an explicit request.

The cache is stored under app data in `speech-cache`, bounded to roughly 256 MiB. Clear it while the app is stopped. Downloads are written by the Rust command to the user's Downloads directory.

Notify the user before interactive desktop tests. Restore the original workspace afterward. Verify mini drawer sizing, Hyprland placement, selection without clipboard changes, OCR, transport controls and playback timing on the actual desktop. Report unverified checks honestly.

## Historical handoff notes

The following records earlier implementation decisions and reference measurements. Current behavior and commands are described above.

# AGENT.md — Linux Voltex Context

## Goal & Scope

Offline Linux Voltex desktop text-to-speech reader:

1. User pastes/types text and clicks **Read**.
2. Rust backend runs **Piper TTS 1.9.2** via CLI (no shell, text passed via stdin).
3. WAV written to Tauri `app_data_dir()/audio` (never source dir).
4. Custom dark/orange audio player plays real audio with play/pause, restart, forward seek, repeat, seek bar, volume slider, playback speed, accurate timestamps, and correct completion state.

Out of scope (do not add): screen capture, OCR, grim/slurp region selection, extra TTS engines/voices marketplace, library/history DB, accounts/cloud/auth.

## Stack (preserve existing)

- Tauri v2 (`tauri` 2.13.x) + React 19 + TypeScript (~6.0) + Vite 8.
- Tailwind CSS v4 (`src/app/index.css`), `@fontsource-variable/inter`, `lucide-react`, `@base-ui/react` + shadcn-style `Button` in `src/components/ui/button.tsx`.
- Package manager: `bun` (1.4.3). `package.json` name is still `voltex` (template leftover); crate/lib names in `Cargo.toml` (`voltex`, `screen_mirror_lib`) left unchanged intentionally to avoid breaking build config.
- Existing Cargo deps used: `tokio` (`process`, `sync`, `time`, `macros`, plus `io-util` unified from Tauri), `thiserror`, `serde`, `serde_json`. `tauri-plugin-opener` kept.

## Key Commands

- Install/run dev app: `bun run tauri dev` (frontend Vite on port 1420).
- Typecheck + frontend build: `bun run build` (`tsc && vite build`).
- Rust check / test: `cd src-tauri && cargo check` / `cargo test`.
- Format: `bun run format` (Prettier, 4-space indent, double quotes, semicolons, width ~120 — match existing files).

## Piper & Model Paths (configurable in `src-tauri/src/tts.rs`)

- Piper binary default: `~/.local/share/piper-venv/bin/piper` (env override: `PIPER_BIN`).
- Default model in project: `models/en_US-mike-medium.onnx` and `models/en_US-mike-medium.onnx.json` (copied from `~/Downloads/`).
    - Model path env override: `PIPER_MODEL_PATH`.
    - Project default resolved from `env!("CARGO_MANIFEST_DIR")/..` so it works regardless of process CWD (verified Piper works from `/` as CWD when given absolute paths).
- `.gitignore` ignores `/models/*.onnx` and `/models/*.onnx.json` (verified via `git check-ignore`).
- Piper CLI invocation (direct `Command::new`, never `sh -c`):
  `piper --model <abs .onnx> --config <abs .onnx.json> --output_file <abs .wav>` with text written to child stdin followed by EOF.
    - Verified Piper 1.9.2 with `-f out.wav` concatenates all lines from stdin into one WAV (multi-line paragraphs are not truncated to first line).
    - Typical synthesis speed: ~1.1s wall time for a sentence.
    - WAV output: PCM 16-bit mono 22050 Hz; GStreamer `wavparse` plugin present for WebKitGTK playback.

## Tauri Local Audio Playback

- `tauri` Cargo feature `protocol-asset` is **not** enabled by default — must be in `src-tauri/Cargo.toml` `features = ["protocol-asset"]`.
- `tauri.conf.json` needs `app.security.assetProtocol: { enable: true, scope: ["$APPDATA/**"] }` (plus dynamic `allow_directory` on the audio dir in `setup` for safety).
- Frontend converts backend `audio_path` via `convertFileSrc` from `@tauri-apps/api/core` to feed `<audio src>`.

## Reference Screenshot Analysis (`public/reference.PNG`)

`reference.PNG` is 1170x2532 (iPhone @3x Framer preview). Do not copy Framer header, phone status bar, or ChatGPT prompt bar at bottom. Only copy the player around `x=217..980, y=1165..1376`. Colors/geometry measured pixel-by-pixel (agent model cannot directly view images, so values were extracted with ImageMagick + numpy):

- Outer background: `#000000` (app uses `#050505` nearly-black). Card bg: `#1c1c1c`.
- Main card: `x=217..887` (w=671), `y=1165..1376` (h=212), border-radius ~40px.
- Artwork: `180x180`, `15px` from card left/top/bottom (`x=232..412, y=1180..1360`), radius ~34px.
    - Artwork look: pure `#000000` square with glowing orange vertical waveform bars/skyline: bright baseline glow around ~78% height (`y≈1318` rel 138), spikes of varying heights shooting upward (tallest around x-rel 141 reaching up to ~136px height from bottom), warm orange glow (`#eb5f2f` / `#ff6a2a` cores with soft bloom) and dimmer glow fading downward.
    - Approx normalized bar heights (relative to 180px, measured peaks at x=3,9,...,177 step 6): heights from bottom `[81,81,80,71,72,51,49,45,47,83,106,85,107,72,78,86,119,64,62,80,65,65,75,136,102,106,67,56,49,41]` (peak glow halo reaches those heights; solid core heights are slightly shorter, baseline at ~y=138 from top).
- Content column: left `x=446` (offset 229 from card left; 34px gap after artwork), right `x=853` (34px from card right → width 407px). Controls row is centered in this content column.
- Title: top offset 20px from card top (`y=1185`), font-size ~38px, weight ~600-700, `#ffffff`, single-line ellipsis.
- Subtitle: top ~59px from card top (`y=1224`), font-size ~20-21px, muted gray (`#8e8e8e` / `#989898`).
- Timeline row: center at offset `105px` from card top (`y=1270`), inline `current` timestamp on left (`m:ss`, ~14px, `#8a8a8a`), then `6px` high progress bar (`#eb5f2f` fill on `#454545` track, rounded-full, ~16px side margins, no thumb at rest), then total timestamp on right. Larger invisible hit area for clicking/dragging.
- Controls row: 5 circular buttons, diameter `60px`, center spacing `78px` (18px gap), center at offset `164px` from card top (`y=1329`, ~18px from card bottom). Circle bg `#373737`, white icons, orange play/pause circle `#eb5f2f` (center button).
    - Reference buttons were: Repeat, SkipBack, Play, SkipForward, Shuffle.
    - Per requirements (no dead controls, omit Shuffle): Repeat toggle, Restart (`SkipBack`, seek to 0 + play), Play/Pause (orange), Forward (`SkipForward`, seek +15s single-track behavior), Speed (cycles `0.5x..2x`, replaces Shuffle slot).
- Separate vertical volume pill to right of card: `x=910..980` (w=71px, h=212px, same height as card), gap `22px` from card, bg `#1c1c1c`, radius full (`rounded-full` / ~36px).
    - Vertical orange bar ~7px wide centered (`x=942..949`), starts ~24px below top (`y=1189`) and fills downward (`#eb5f2f`); clickable/draggable + keyboard + wheel.
    - Speaker icon near bottom (`y=1321..1340`, `#adadad` / white), click toggles mute.

## Testing Strategy (this machine)

- Desktop session: Wayland + X11 (`DISPLAY=:0`, `WAYLAND_DISPLAY=wayland-1`), PipeWire/PulseAudio running (`pactl info` works, real sink available).
- Tools available: `grim` (screenshots), `ffprobe`/`ffmpeg`, `gst-inspect-1.0`, `pactl` (check active sink-input streams to prove real audio playback), `wtype`, `notify-send` (notify user on completion or when input needed).
- WebKitGTK (`libwebkit2gtk-4.1`) supports `WEBKIT_INSPECTOR_SERVER=127.0.0.1:PORT` remote inspector. Bun has built-in `WebSocket` + `fetch` for scripting inspector `Runtime.evaluate` calls against the live app DOM/`<audio>`, and `grim` can capture visual screenshots. Rust unit tests in `src-tauri` test Piper generation and error paths directly.
