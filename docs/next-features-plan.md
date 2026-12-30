# Voltex Next-Features Implementation Plan (post v0.2.0)

**Status:** Planned — **do not implement until the user returns and gives the go-ahead.**
Written right after `v0.2.0` was released (commit `9c96c19`, tag `v0.2.0`, all Windows + Arch + extension-zip assets published on GitHub).
This file is intentionally left uncommitted for review; commit it when we start (or fold it into the first feature commit).

---

## 1. Priorities (user's order)

User's top five:

1. **Sentence highlighting on both versions** (desktop + Chrome extension).
2. **Article reading in Chrome** (extract main article, skip navigation).
3. **Reading history on desktop** (reopen previous passages and resume listening).
4. **Floating browser player** (controls directly on the webpage — partially exists today, needs upgrades).
5. **Pronunciation editor for local voices**.

All other requested items (to schedule after/around the top five where dependencies make it cheaper):

- Desktop: Bookmarks, Voice previews, PDF reading (page by page), Export MP3 alongside WAV, Automatic language detection (suggest voice), Resume after restart.
- Chrome extension: Auto-scroll, Next/previous sentence, Voice favorites, Remember preferences (speed + voice), Keyboard shortcuts (pause/resume, skip sentences).

**Extra item flagged by the user right after v0.2.0:** the extension has **no "generating / preparing" loading state**. Include fixing this in the very first extension work item (Section 4.1).

### Recommended delivery phases (respecting the Top-5 order)

Each phase is independently shippable and releasable (`0.3.0`, `0.4.0`, …):

| Phase                                                                        | Scope                                                                                                                                                                                                                                                                                                                                                                                                                            | Why grouped                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P1 — Extension playback core + sentence highlighting (both apps)**         | Extension sentence-by-sentence queue, `"preparing"` state, `speechSynthesis` race/stall fixes, voice pref persistence; exact sentence highlighting on desktop and in extension; next/prev sentence + auto-scroll on extension (they fall out of sentence-queue indices); small quick wins: voice favorites + speed/voice persistence in extension                                                                                | Sentence highlighting in Chrome _requires_ tracking which sentence is currently spoken. Switching to a per-sentence utterance queue simultaneously solves highlighting accuracy, next/prev sentence, auto-scroll, Chrome's ~15 s long-utterance stall, and the missing loading state — building them separately would do the player rewrite twice. |
| **P2 — Article reading in Chrome**                                           | Mozilla Readability (`@mozilla/readability`) main-content extraction in background/popup → clean paragraph/sentence list → sent to the Phase-1 floating player + optional page highlight mode                                                                                                                                                                                                                                    | Plugs directly into Phase 1's sentence queue and floating player. Priority #2.                                                                                                                                                                                                                                                                     |
| **P3 — Floating browser player polish**                                      | Draggable card, collapse/expand to a small pill, close/stop, progress indicator, sentence counter (`12 / 84`), keyboard shortcuts (manifest `commands` + optional in-page keys), remember player position/collapsed state                                                                                                                                                                                                        | Completes priority #4 once article playback & sentence jumps exist.                                                                                                                                                                                                                                                                                |
| **P4 — Desktop reading library: History + Resume after restart + Bookmarks** | Persistent passage store (`library/` under `app_data_dir`), history drawer/panel (reopen & resume listening), automatic resume position saved continuously, bookmarks at sentence/position with jump-to-bookmark, cross-window (main ↔ mini) position handoff                                                                                                                                                                    | All three read/write the same `passageId` + `sentenceIndex`/`positionSec` store. Priority #3 (history) ships first inside the phase, then bookmarks and resume-on-startup immediately on the same schema.                                                                                                                                          |
| **P5 — Pronunciation editor (local voices)**                                 | Per-rule phrase→spoken replacement editor in Settings (plus optional test box with live preview), scoped globally or per voice, applied pre-synthesis for Piper and Kokoro, included in cache fingerprint, surfaced Kokoro OOV fixes                                                                                                                                                                                             | Priority #5. Applied in `prepare_text`/synthesis layer so sentence segmenter also knows about replaced text lengths (or map offsets before substitution — see §9.5).                                                                                                                                                                               |
| **P6 — Remaining desktop features (dependency-ordered)**                     | **Voice previews** (reuses pronunciation rules + per-voice `TtsConfig` builder) → **PDF reading page by page** (pages become passages → automatically get history, bookmarks, resume, highlighting) → **MP3 export alongside WAV** (encodes saved WAV on disk) → **Automatic language detection → suggest voice** (uses installed voice inventory; non-English Kokoro needs `kokoro-synthesis.py` espeak voice parameterization) | Each builds on the previous layers without rework.                                                                                                                                                                                                                                                                                                 |

> Note on overlap: next/prev sentence and auto-scroll are tiny once Phase 1's sentence queue exists, so ship them with Phase 1 on the extension even though they are listed under the extension's full list. Desktop does not require prev/next-sentence buttons, but add `Ctrl+←`/`Ctrl+→` (or buttons in expanded text view) only if it doesn't clutter the icon-only transport bar.

---

## 2. Ground rules & repo conventions (apply to every phase)

- **Icons:** Desktop app uses `lucide-react` icons. Extension uses user SVG files in `extension/public/svgs/` loaded via `?raw` and `svgFromFile(raw, size)` (add new SVGs to `extension/public/svgs/`; do not pull `lucide-react` into the extension content script).
- **Extension micro-interactions (strict):** only tiny scale on hover/click (`scale(1.045)` / `scale(0.95)`, existing `.btn` / `.rate` transitions). **No jumping, no fades, no glows, no pulses, no rotations/spinners.**
    - Loading/preparing state in extension = **static** orange status dot (`#eb5f2f`, no pulse ring), status text `"Preparing speech…"`, and a cancel affordance. No animated spinner.
- **Desktop tooltips:** use the restyled `Tooltip` primitives (`src/components/ui/tooltip.tsx`) via `<TooltipTrigger render={<Button …/>} />` (never nest `<Button>` inside default trigger). Top-of-card toolbars use `side="bottom"` so they are not clipped by the transparent window edge; bottom/transport controls default `side="top"`. Remove native `title` on buttons given a Tooltip. Skip Tooltip on the volume button (has hover slider popup). Reuse `Hint` in `audio-player.tsx` and add a shared `Hint` helper in other desktop components if needed.
- **Card window & sizing:**
    - Main window is a transparent, undecorated floating card (`tauri.conf.json`: `decorations:false, transparent:true, shadow:false`); outer page wrapper is `bg-transparent p-5`, card has `CARD_STYLE` + `rounded-[22px]`.
    - Window height sync in `src/app/page.tsx` reads computed vertical padding from `el.parentElement` (`padY`) — keep that working when adding panels (reader text view, history list, PDF page bar). Every collapsible section must drive the same ResizeObserver → `resize_main_card` / `resize_mini_popup` path so there is **no empty dead space** and bottom anchoring holds.
    - Never reintroduce Omarchy titlebars/tags; `HYPR_CARD_RULES_LUA` (`voltex-frameless-card`) + `apply_main_hypr_size` handle Hyprland placement/tags.
- **Audio engine (do not regress):**
    - Keep plain `<audio>` element playback. **Never** reintroduce Web Audio `MediaElementSource` (breaks timing/`ended` on WebKitGTK).
    - Real EQ comes from `decodeWavPcm` + `PcmSpectrumAnalyzer` (`src/lib/pcm-spectrum.ts`) fed by `audio.currentTime`. If highlight updates run on rAF, share or coexist with the existing loop rather than adding a second heavy loop.
    - Playback speed changes use `audio.playbackRate` (`audio.currentTime` already advances at the scaled rate, so segment timestamps computed for 1× audio stay correct — **never** multiply `audio.currentTime` by `playbackRate`).
- **Selection vs clipboard (desktop):** selection reading uses `wl-paste --primary --no-newline` only (never touch `CLIPBOARD`); OCR (`slurp`/`grim`/Tesseract on Linux, PowerShell overlay/Tesseract on Windows, UI Automation for selection on Windows) is fallback or explicit screen capture. Never regress this.
- **Models & privacy:** never commit `.onnx` files. Keep app offline (all new features — segmentation, PDF text extraction, language detection, MP3 encoding — must run locally; Readability runs locally in the extension).
- **Checks to run after every phase (fix all errors/warnings):**
    ```sh
    bun run build
    bun run check:extension
    bun run build:extension
    python3 tests/test-kokoro-pronunciation.py
    (cd src-tauri && cargo check && cargo test --locked)
    ```
    - Add unit tests for sentence segmentation (Rust and TS parity cases), bookmark/history store migration/caps, pronunciation rule matching, language-to-voice mapping, PDF page extraction on fixture PDFs (small text PDFs in `src-tauri/tests/fixtures/` — tiny generated PDFs only, no copyrighted books, no ONNX).
- **Versioning & release (when the user asks to release):**
    - Bump `package.json`, `src-tauri/Cargo.toml` (then `cargo check` to update `Cargo.lock`), `src-tauri/tauri.conf.json`, `extension/manifest.json`.
    - Run `bun run package:arch` locally (no `--install`, avoids sudo prompt) → attach `.pkg.tar.zst`.
    - Zip `dist-extension` contents with `manifest.json` at zip root → attach `voltex-extension-<ver>.zip`.
    - Push tag `v<ver>`: `.github/workflows/windows-build.yml` now triggers on `v*` tags and auto-uploads `Voltex_<ver>_x64-setup.exe` and `Voltex_<ver>_x64_en-US.msi` to release `v<ver>` (or creates the release with `--generate-notes` if missing). Create the release notes file referencing both OS and the extension zip (pattern used for v0.2.0).
    - Do not commit or push without explicit user approval. Use `notify-send` when finishing requested work.

### Testing tools available on this machine

- Linux desktop: Hyprland (`hyprctl`), `grim`, `wl-paste`, `pactl`, `ffmpeg`/`ffprobe`, `lame`, `pdftoppm`/`pdfinfo`, `tesseract`. User is actively using the desktop — check active workspace (`hyprctl monitors -j`, decode with `errors="replace"`), **notify before interactive desktop tests**, restore workspace afterwards (per `AGENT.md`).
- WebKitGTK 4.1 harness: Python `gi` (`Gtk` 3.0 + `WebKit2` 4.1) + local HTTP server serving `dist/` + injected `window.__TAURI_INTERNALS__` mock (`transformCallback`, `invoke`, `runCallback`) works and was used to verify v0.2.0 tooltips/hearts. Note:
    - `WebKit2.WebView.new_with_user_content_manager(mgr)` must be used (no `set_user_content_manager` method).
    - `evaluate_javascript_finish(res)` returns a `JavaScriptCore.Value` directly (`r.to_string()`), not `get_js_value()`.
    - `get_snapshot` returns a Cairo surface — paint onto a `cairo.ImageSurface` to sample pixels.
    - For Base UI hover: dispatch `pointerover`/`mouseover` + `pointerenter`/`mouseenter` with `pointerType: "mouse"` and leave via `pointerleave`/`pointerout` with `relatedTarget`; real hover logic tracks mouse movement/leave.
    - Consider turning the ad-hoc `/tmp/opencode/verify-tooltips.py` script into a maintained `scripts/test-webview.py` helper during Phase 1 (nice-to-have, optional).
- Chrome extension testing: **Google Chrome is installed** (`/usr/bin/google-chrome-stable`). Playwright is not installed, but Bun has `fetch` + `WebSocket`:
    - Launch `google-chrome-stable --user-data-dir=/tmp/opencode/chrome-profile --load-extension=$PWD/dist-extension --remote-debugging-port=9222 --no-first-run about:blank` (use a **separate test profile**, never the user's default profile, and don't touch their open Chrome session).
    - Drive pages/popup/extension targets via CDP (`Target.getTargets`, `Target.attachToTarget` with `flatten:true`, `Runtime.evaluate`).
    - `speechSynthesis` voices in headless/automated Chrome may be absent or silent; verify queue/highlight/UI logic via CDP and test real audible playback with a headful test window after `notify-send` + user OK.

---

## 3. Current architecture map (verified against `v0.2.0` code)

Knowing these exact behaviors avoids common traps:

### Desktop backend (Rust)

- `src-tauri/src/tts.rs`
    - `prepare_text(text)` = `validate_text` + `normalized_text` (private `normalized_text` handles markdown/dashes/quotes/bullets etc.).
    - `synthesize(text, output_dir, config) -> Result<SynthesisResult { audio_path, voice_label }, TtsError>`:
        - Runs Piper (`--model … --config … --output_file …`, text on stdin) or Kokoro (`python -c include_str!("kokoro-synthesis.py") <model_dir> <speaker> <out.wav>`).
        - `kill_on_drop(true)` + `tokio::time::timeout(SYNTHESIS_TIMEOUT, …)`, Windows `CREATE_NO_WINDOW` flag.
        - **Trap:** calls `cleanup_old_wavs(output_dir, &output_path)` at the end — deletes other `.wav` files in `output_dir`! Therefore persistent passages and voice previews must use their own subdirectories (e.g. `app_data_dir/passages/` or `speech-cache/` and `app_data_dir/previews/`), **not** the shared temp `audio_dir` if files must survive later syntheses, or read bytes immediately and delete (`synthesize_cached` already reads then deletes each chunk WAV).
        - Kokoro: parses stderr lines containing `"OOV word skipped:"` and returns `TtsError::KokoroPronunciation` (treated as hard failure) — any pronunciation replacement must prevent OOVs or feed Kokoro's supplementary lexicon.
- `src-tauri/src/speech-cache.rs`
    - `chunks(text: &str) -> Vec<String>`: word-based; flushes at `> 400` chars or when a word ends in `.` `!` `?`. Splits `3.14`/`Mr.` naively and merges text between punctuation marks in a way that does not map 1:1 to display sentences — **replace or extend with a proper sentence segmenter returning spans** (see §4.2).
    - `fingerprint(config)` hashes engine, voice/model/script files and mtimes/sizes (`CACHE_VERSION = b"voltex-pcm-v2"`, max 256 MiB). Must include user pronunciation dictionary hash and segmentation version once those exist.
    - `synthesize_cached(text, audio_dir, cache_dir, config) -> Result<Vec<u8>, TtsError>` synthesizes missing chunks via `tts::synthesize`, reads/deletes temp WAVs, caches per-chunk WAVs in `speech-cache/`, validates mono 16-bit PCM (`pcm_parts`), concatenates with `assemble`.
    - Because every chunk's PCM byte length is known before `assemble`, we get **exact sample-level start/end offsets per sentence for free** (no Whisper/forced-alignment model needed):
      `duration_sec = pcm_byte_len / bytes_per_sample(2) / sample_rate` where `sample_rate = u32::from_le_bytes(fmt[4..8])` (`bytes_per_frame = 2 * channels`; mono=1 verified by `pcm_parts`, read channels from `fmt[2..4]` to be safe).
- `src-tauri/src/lib.rs`
    - `synthesize_speech(text, origin, state)` aborts previous `"tts"` job (`abort_job(&state, "tts")`), stores `AbortHandle` in `state.jobs` (`"tts"`), awaits `speech_cache::synthesize_cached`, returns `Ok(Response::new(bytes))` (Tauri raw byte response → `invoke<ArrayBuffer>` on frontend), sends OS notification for `origin` `"screen"`/`"selection"`. Also maps cancellation to error string containing `"cancelled"`.
    - `AppState` holds `settings`, `config_dir`, `app_data_dir`, `jobs`, `window_mode`, `pending_mini`, `pending_full`, `mini_size`.
    - Commands registered in `.invoke_handler(tauri::generate_handler![...])` (around line 1417). New commands must be added there.
    - `capabilities/default.json` covers `"main"` and `"mini"` with `core:default` + window hide/show/focus/drag permissions. Custom Rust `#[tauri::command]`s do not need extra capability entries, but if we ever load files directly via `asset://` (`assetProtocol`), that is **currently NOT enabled** (`Cargo.toml` has no `protocol-asset` feature and `tauri.conf.json` has no `assetProtocol` config — ignore the old handoff note claiming it is).
    - `assetProtocol` is not needed if we pass audio bytes via raw `tauri::ipc::Response` (`invoke<ArrayBuffer>`) and create Blob URLs as today (see §4.2 design decision).
    - Windows (`#[cfg(target_os = "windows")]`): `windows-selection.ps1` (UI Automation), `windows-capture.ps1`, `windows-hotkey.rs`. Keep cross-platform cfg clean — PDF/MP3/language crates chosen must compile on both Linux and Windows (`windows-latest` CI will catch issues).

### Desktop frontend (React / TS)

- `src/app/page.tsx`
    - Mounted for both `"main"` and `"mini"` windows (`isMini` from `getCurrentWindow().label === "mini"`).
    - `SessionTrack extends PlayerTrack { text: string }`; `tracks` state is per window (in-memory only, capped at **20** tracks; oldest evicted and `URL.revokeObjectURL` called).
    - `startReading(sourceText, origin: "typed" | "screen" | "selection")`:
        - Bumps `generationTokenRef`, `updatePhase("generating")`, stops player, `invoke("cancel_job", { kind: "tts" })`.
        - `invoke<ArrayBuffer>("synthesize_speech", { text, origin })` → Blob `audio/wav` → `URL.createObjectURL` → appends `SessionTrack` and sets `currentIndex` to last.
        - Stale results discarded via `if (token !== generationTokenRef.current) return;`.
    - Cross-window flow: Rust `AppState.pending_mini`/`pending_full` + events `"mini-payload"`, `"full-payload"`, `"stop-playback"`. Main and mini do not share React `tracks` state — only one window should be producing sound at a time. Enforce single active playback owner when adding resume/position sync.
- `src/components/player/audio-player.tsx`
    - `<audio>` via `audioRef`; state `isPlaying`, `isEnded`, `currentTime` (updated by rAF/timeupdate loop — see lines ~268–295), `duration`, `volume`, `playbackRate`, `repeat`; seek helper `seekTo` sets `audio.currentTime = target`; `AudioPlayerHandle` exposes `play/pause/togglePlay/stop/restart` via `forwardRef`/`useImperativeHandle` (extend handle with `seekTo`, `seekToSentence(index)` if needed).
    - Text drawer: `text` prop + `onTextChange` + `isTextOpen` (`data-part="text-chevron"`), height-driven window resize. Currently a `<Textarea>` — a `<textarea>` **cannot highlight substrings**; sentence highlighting needs a read-only rendering view (see §4.2).
    - Download: `handleDownload` fetches `currentTrack.src` → `Array.from(new Uint8Array(buf))` → `invoke<string>("save_audio_wav", { bytes, title })`. (Large `Array` over JSON IPC is fine for short clips; use raw `Uint8Array` or file paths for long PDF passages — see §10.3.)
- `src/components/settings-dialog.tsx`
    - `AppSettings` TS interface mirrors Rust `settings.rs` (`serde(rename_all = "camelCase")`). `SettingsDialog({ initialSettings, onClose, onSave })` saves via `save_settings`. Adding settings fields requires updating: Rust `AppSettings` + `Default` + `sanitize`, TS `AppSettings`, and `settings.rs` tests. Large structured data (history/bookmarks/dictionaries) should live in their own JSON files/commands rather than bloating `AppSettings` (`settings.json`).
- `src/components/voice-selector.tsx`
    - `VoiceSelector({ settings, voices, onChange })`: value keys are `"piper:<modelPath>"` and `"kokoro:<speakerId>"` (`favoriteVoices` stores these exact keys — reuse these keys everywhere: favorites, previews, pronunciation scope, language suggestion).
    - Heart button inside `SelectItem` uses `e.stopPropagation()`/`e.preventDefault()` on pointer/mouse/click and key handling so clicking heart does not select the item or close the dropdown. Copy this exact pattern for a preview-play button inside `SelectItem` (with `tabIndex={-1}` + `onKeyDown` handling).
- `src/components/ui/select.tsx` + `src/app/index.css`: selected item highlighted via `[data-slot="select-item"][data-selected]` (orange gradient + 3px inset `#eb5f2f` bar), hover via `[data-highlighted]`. Keep new dropdown rows readable over both states (text contrast).

### Chrome extension (`extension/`)

- `manifest.json` (MV3):
    - Permissions: `["activeTab", "contextMenus", "storage", "scripting"]`.
    - `content_scripts`: `content.js` at `document_idle` on `<all_urls>`.
    - `action.default_popup`: `"src/popup/index.html"`.
    - `commands`: `"read-selection"` (`Ctrl+Shift+Y` / Mac `Command+Shift+Y`).
- `src/background/background.ts`:
    - Context menu `"Read selection with Voltex"` → `sendToTab(tabId, text, "context-menu")` (tries `tabs.sendMessage`, falls back to `scripting.executeScript({ files: ["content.js"] })`).
    - Command `"read-selection"` and `"VOLTEX_GET_SELECTION"` message both use `scripting.executeScript` with `func: () => window.getSelection()?.toString() ?? ""`.
    - Background service worker (type `"module"`) — can dynamically `import` or statically import Readability helpers and run `chrome.scripting.executeScript({ target, func: extractArticle })` (note: `func` injected via `executeScript` must be self-contained or passed serializable args — it **cannot close over imported functions**; inject a file or pass a self-contained extractor string/function).
- `src/content/content.ts` (vanilla TS, no React — builds to ~9.5 KB IIFE `content.js`):
    - Shadow DOM card via `ensureHost()` (`host.id = "voltex-reader-root"`, `attachShadow({ mode: "open" })`, inline `<style>` string, fixed bottom-right `right:18px; bottom:18px`, `z-index: 2147483647`, width 340px).
    - State: `state: "idle" | "playing" | "paused"`, `currentText`, `rate`, module-level `voices`.
    - `pickVoice()`: filters English voices, prefers `/natural|neural|google us english|samantha|microsoft/i`, **ignores saved `voiceName` in storage** even though `VoltexSettings` has `voiceName`.
    - `loadRate()`/`saveRate()` read/write `chrome.storage.local["voltex-settings"]` `{ rate, voiceName }` — but `loadRate()` is async and called right before `speak(text)` without awaiting! Race: `speak` starts at old `rate` until storage callback finishes (it sets module `rate` later, affecting subsequent utterances). Fix in Phase 1 (`await loadSettings()` once on init or before first utterance).
    - `speak(text)`: `window.speechSynthesis.cancel()`, creates **one** `SpeechSynthesisUtterance` for the whole text, attaches `onstart/onend/onerror/onpause/onresume` → `state` + `render()`, calls `speechSynthesis.speak(u)`.
        - **Why there is no generating/loading state today (user's `btw` note):** message handler calls `render()` while `state` is still `"idle"`, then `speak(text)` calls `speechSynthesis.speak`. `state` stays `"idle"` (`"Ready"`, gray dot) until Chrome fires `u.onstart`. Chrome's TTS service often takes 0.5–3s to fire `onstart` (cold start, remote/network voices, first utterance in tab), during which the UI looks idle and clicking Play again starts overlapping/re-triggering `speak`.
        - **Bug making this worse:** `cancel()` triggers the previous utterance's `u.onerror` (`error: "interrupted"` / `"canceled"`) asynchronously. Current handlers have no identity guard, so a stale `onerror`/`onend` from the cancelled utterance can run _after_ the new utterance started and overwrite `state` to `"idle"` and re-render the card! Same for `stop()` → `cancel()`. Phase 1 must guard all utterance callbacks with an utterance sequence token.
        - Also known Chromium quirk: `speechSynthesis.cancel()` immediately followed synchronously by `speechSynthesis.speak()` occasionally drops the new utterance — mitigate with a short (~50–120 ms) delay + token check + `speechSynthesis.resume()` before/after speaking on Chromium.

#### Verified live-Chrome findings (2026-12-30, Chrome 159 on this machine via CDP — read before coding P1!)

Tested with a separate test profile (`/tmp/opencode/chrome-ext-debug`, closed afterwards; user's real Chrome untouched) and real `speechSynthesis` calls:

1. **User confirmed extension works** ("its working btw"), but three concrete problems surfaced:
    - **Missing loading state explained by measurement:** `speechSynthesis.getVoices()` returns `[]` initially, populating to 19 voices asynchronously ~1s later (19 voices = Google Network Speech + Chrome WASM TTS engine `WasmTtsEngine` in this profile; `speech-dispatcher` is **not installed/running** on this machine). Cold-start `speak()` took **~5.5 s** before `onstart` fired (`t+6s`); a warm start took **~1.5 s**. During all of that time current code leaves `state = "idle"` (`"Ready"`, gray dot). Hence `"preparing"` state + immediate render before `speak()` is essential.
    - **`error: "not-allowed"` (user activation / autoplay policy):** calling `speechSynthesis.speak()` from script **without user activation** failed immediately with `u.onerror` (`error === "not-allowed"`, at ~0 ms). With `userGesture: true` it spoke. Context-menu / background command / `sendMessage` triggers must be verified in real Chrome for whether they carry user activation into the content script. **Mitigations to test and implement in P1:**
        - Surface `"Click Play to start audio"` (or auto-click-less retry) if `not-allowed` occurs instead of silently resetting to `"Ready"` — never swallow `onerror` (current `u.onerror` resets `state = "idle"` with zero error label, which makes failures look like "nothing happened"!).
        - Also test whether `speechSynthesis.speak()` in the **extension's own offscreen document / popup / page** or a tiny user-gesture bootstrap on context-menu click avoids `not-allowed`. Chrome's `chrome.tts` API (extension page/service worker `chrome.tts.speak`) is another option for the extension only — it is an extension API **not** subject to page autoplay `not-allowed` blocks, but has its own engine/voice list (uses platform TTS voices, NOT page `window.speechSynthesis` network voices!) and `rate` semantics (`rate` in `chrome.tts` options). **Decide in P1 after a 20-minute spike:** stick with page `window.speechSynthesis` + handle `not-allowed` via a one-click Play fallback (and show clear error label on `onerror`), OR evaluate `chrome.tts` trade-off (different voice catalog than `speechSynthesis`). Default recommendation: keep `window.speechSynthesis` (consistent voices with page & preview) + explicit `not-allowed` recovery UI + `onerror` reporting + `not-allowed` detection in tests.
        - In our CDP test with synthetic `userGesture`, `onstart` sometimes delayed ~1.5–3s and `onpause`/`onboundary` did not fire promptly in the backgrounded test tab (Chrome throttles speech/TTS in background/occluded tabs — `Target.createTarget` with `background: true` / unfocused windows). Test `onboundary` frequency, `charIndex` accuracy, and `pause()`/`resume()` latency in a **focused, foreground** Chrome window before relying on them for exact mid-word resume.
    - **User's explicit speed-change requirement (new — MUST fix):** _"it restarts when i change the speed, it shouldnt, it should just change the speed and continue where it is, not restart."_
        - Current cause: `cycleRate()` calls `restart()`, which re-speaks from character 0.
        - Chrome ignores `utterance.rate` on an utterance already queued/speaking. To change speed **without restarting from the top**:
            - Track position continuously via `u.onboundary`: store `lastCharIndex` (and prefer word boundaries; `lastCharIndex = e.charIndex` on every boundary event, updating a ref without re-rendering).
            - On rate change while `playing`/`preparing`/`paused`: `const pos = lastCharIndex` → increment `utteranceSeq`, `speechSynthesis.cancel()`, build a new utterance for `currentText.slice(pos)` with `u.rate = newRate` and re-offset `onboundary` (`lastCharIndex = pos + e.charIndex`). Because it starts at the current word boundary rather than 0, playback continues where it left off at the new speed. Optionally rewind 1 word (`lastWordStartIndex` tracked from previous boundary) if starting mid-word cuts the current word audibly — use word-start offset from last `word` boundary so resume begins cleanly on a whole word without losing the sentence.
            - If `paused` when speed changes: keep `state = "paused"` — either store new rate and apply it on next `resume` (if utterance still alive — note Chrome keeps old rate on already-queued utterance, so to apply new rate while staying paused: cancel, speak remaining slice at new rate, call `speechSynthesis.pause()` inside `onstart` guarded by `seq`, and set `state = "paused"`). Verify in foreground Chrome because `pause()` inside `onstart` had latency in background tab tests.
            - Fallback if `onboundary` does not fire for a given voice (some remote voices omit boundary events): estimate approximate character position from elapsed wall time × base speech rate only as last resort, OR keep current sentence/slice progress (if we also have a sentence queue, resume at current sentence start rather than passage start — strictly better than restarting the whole passage!). Combine sentence queue + `onboundary` slice so worst case restart is only the current sentence, not the whole article.

#### Other concrete bugs to fix in P1 (small, directly from reading code):

- `extension/src/popup/main.tsx` `readSelection()` calls `chrome.tabs.sendMessage(tab.id, ...)` directly **without** the `executeScript({ files: ["content.js"] })` fallback that background `sendToTab` has. On tabs opened before the extension loaded/reloaded, or orphaned after extension reload (`Extension context invalidated`), popup fails with `"Could not read selection on this page."` even though text is selected. Route popup through `chrome.runtime.sendMessage({ type: "VOLTEX_READ_ACTIVE_TAB", ... })` to background `sendToTab` (which injects `content.js` on failure and re-sends), and surface clear errors for restricted pages (`chrome://`, Web Store, PDF viewer).
- Re-injecting `content.js` via `executeScript` after a partial failure (or orphaned script still listening) can register **multiple `chrome.runtime.onMessage` listeners** in the same page → duplicate `speak()` calls on one click. Guard at top of `content.ts`: store a marker on `globalThis`/`document.documentElement.dataset` or window symbol (`if ((window as any).__voltexContentLoaded) ...` — still register message handling once via a singleton guard and clean up/replace handler on re-injection so the newest script instance owns playback). Also avoid double initial `loadRate()` calls.
- `pickVoice()` ignores saved `voiceName` (mentioned above) and `voices` cache is only populated inside the read message handler (also populate on script load + `voiceschanged` so subtitle shows real voice immediately).
- `loadRate()` is async fire-and-forget before `speak(text)` → first utterance uses `rate = 1` instead of saved rate. Load settings once at content-script init into a `settingsReady` promise and `await settingsReady` before starting the first utterance.
- `src/popup/main.tsx` + `popup.css`: 320px React popup with "Read selected text" button sending `VOLTEX_GET_SELECTION` then `chrome.tabs.sendMessage(tab.id, { type: "VOLTEX_READ_SELECTION", text, source: "popup" })`.

---

## 4. Priority 1 — Sentence highlighting on both versions (+ extension loading state)

### 4.1 Chrome extension: robust sentence-queue engine + loading state + highlighting + auto-scroll + prev/next + voice prefs

Build the extension sentence player in clean modules under `extension/src/` (keep files small and testable):

- `extension/src/shared/sentences.ts` (pure TS, unit-testable; desktop UI can also share text-cleaning constants if helpful, though desktop timing comes from Rust):
    - `splitSentences(text: string): Array<{ index: number; text: string; charStart: number; charEnd: number }>`
    - Rules:
        - Split on terminal `.`, `!`, `?`, `…`, CJK `。！？` followed by whitespace/newline/closing quotes/parens (`"`, `'`, `”`, `’`, `)`, `]`) + space/newline.
        - Do **not** split inside decimals/versions (`3.14`, `v2.0`), common abbreviations (`Mr.`, `Mrs.`, `Ms.`, `Dr.`, `Prof.`, `St.`, `vs.`, `etc.`, `e.g.`, `i.e.`, `Fig.`, `No.`), initials (`J. R. R. Tolkien`), or URLs/domains (`example.com`).
        - Preserve original `charStart`/`charEnd` offsets into the **exact source string** passed in (never re-join with single spaces and lose original offsets — slice by offsets!).
        - Skip whitespace-only segments; trim display text but keep `charStart`/`charEnd` pointing at the non-whitespace span in original text.
        - Hard cap segment length (e.g. 280–350 chars): split overly long run-on sentences at clause punctuation (`,`, `;`, `—`, `:`) or last space before limit. Record sub-range `charStart`/`charEnd` accurately. This keeps utterances short for Chrome TTS and gives finer highlights.
    - Test cases: `"Hello world. How are you? Yes! Dr. Smith paid $3.14 at example.com… \"Done,\" she said."`, newlines/bullets, CJK, long 600-char sentence, leading/trailing whitespace, emoji.

- `extension/src/content/player.ts` (or well-separated sections in `content.ts` — module is cleaner; Vite content build supports multiple imports since `extension/vite.config.ts` bundles content target into single `content.js` — verify `vite.config.ts` output format stays IIFE/single-file so `content.js` remains one file as manifest expects):
    - Types:
        ```ts
        type PlayerState = "idle" | "preparing" | "playing" | "paused" | "error";
        interface PlaybackItem {
            text: string; // full plain text of passage/article
            sentences: SentenceSpan[]; // spans in `text`
            title: string; // page/article title or passage snippet
            sourceUrl?: string; // for auto-scroll / display only (no network calls)
        }
        ```
    - Playback state:
        - `items: PlaybackItem | null`, `currentSentence = 0`, `state: PlayerState`, `rate`, `voiceName: string | null`, `favoriteVoices: string[]` (persist `{ rate, voiceName, favoriteVoices, playerPos, collapsed }` under `"voltex-settings"` via `chrome.storage.local`).
        - `utteranceSeq` (monotonic counter): increment whenever starting, stopping, or jumping. Every `SpeechSynthesisUtterance` closure captures `const seq = utteranceSeq` and its `sentenceIdx`. Every callback (`onstart`, `onend`, `onerror`, `onpause`, `onresume`) begins with `if (seq !== utteranceSeq) return;` (and for `onstart`/`onend`, also `if (sentenceIdx !== currentSentence) return;`). This kills stale `cancel()` errors forever.
    - `speakCurrentSentence()` flow:
        1. Guard `player` active, `currentSentence` in range.
        2. Increment `utteranceSeq`, `window.speechSynthesis.cancel()`.
        3. Set `state = "preparing"` and `render()` immediately (shows static orange dot + `"Preparing speech…"` before first start, or `"Speaking…"` when continuing between sentences if desired — use `"Preparing speech…"` only until first `onstart` and between-sentence gaps >200ms if simple; simplest & clearest: show `"Preparing speech…"` whenever an utterance is waiting for `onstart`, and update status text with sentence counter `Preparing · 3 / 42` if article loaded).
        4. `const u = new SpeechSynthesisUtterance(sentence.text)`; resolve voice via `pickVoice(voiceName)` (honor saved favorite/selected `voiceName` by `SpeechSynthesisVoice.name` — fall back to preferred English voice if saved voice isn't installed; persist only valid name). `u.voice = voice; u.lang = voice?.lang ?? "en-US"; u.rate = rate; u.pitch = 1;`
        5. Callbacks:
            - `onstart` (`seq` matches): clear preparing timeout, `state = "playing"`, `render()`, update page highlight to `currentSentence` and auto-scroll.
            - `onend` (`seq` matches): if `currentSentence + 1 < sentences.length` → `currentSentence++`, call `speakCurrentSentence()` (small ~40–80 ms gap natural between sentences, also avoids Chrome cancel/speak race); else `state = "idle"`, clear highlight, `render()`, notify popup/badge if desired.
            - `onerror`: ignore `error === "interrupted" || error === "canceled"` when `seq` changed (already guarded); for current seq real error → `state = "error"` with concise label `"Playback error — click to retry"` (static orange/red dot, play button available to retry).
        6. Schedule `window.speechSynthesis.speak(u)` after ~50 ms (cancel-safe via `seq` check inside `setTimeout`); call `window.speechSynthesis.resume()` just before/after `speak` (Chromium workaround for stuck TTS queue after cancel).
    - Preparing timeout: 12s per utterance without `onstart` → reset `state = "error"` with `"Voice did not start — check Chrome voices"`, increment `utteranceSeq` to ignore late callbacks, `speechSynthesis.cancel()`. Never leave the card stuck on Preparing forever.
    - Watchdog for silent stalls: while `state === "playing"`, every 5s call `speechSynthesis.resume()` (safe resume only, no pause/resume flicker that triggers `onpause`). Because utterances are sentence-length, we avoid the classic >15s single-utterance Chrome cutoff.
    - Pause/resume: `toggle()` while `playing` → `speechSynthesis.pause()` (also handle `state === "preparing"`: increment `utteranceSeq`, cancel utterance → becomes `"paused"` at same `currentSentence` so Play resumes that sentence cleanly!). While `paused` → `speechSynthesis.resume()` and set `state = "playing"` optimistically (or wait for `onresume`, with fallback timeout if browser already ended utterance: if `!speechSynthesis.speaking`, call `speakCurrentSentence()`).
    - Stop: `utteranceSeq++`, `speechSynthesis.cancel()`, `state = "idle"`, `currentSentence = 0` (or keep position? Stop resets to start like desktop Stop; Close button stops, clears highlight, removes host).
    - Next/previous sentence (`skipSentence(delta)`):
        - Clamp target index `0..sentences.length-1`.
        - Set `currentSentence = target`. If currently `playing` or `preparing` → immediately `speakCurrentSentence()`. If `paused` or `idle` → update highlight + scroll to target sentence, re-render, and either stay paused (preview highlight) or start speaking if user pressed skip shortcut while playing — desktop-like behavior: keep current play/pause state.
    - `rate` changes (`cycleRate` or speed select): persist to `chrome.storage.local` (`saveSettings({ rate })`), and if `playing`/`preparing` restart `speakCurrentSentence()` from current sentence start (utterances cannot change rate mid-flight); if `paused`, store rate and apply on resume (for paused utterance Chrome ignores rate change until new utterance — resume cleanly by re-speaking current sentence then pausing on first `onstart`? Simpler UX: if paused, update stored rate and resume speaking current sentence at new rate on Play by calling `speakCurrentSentence()` with a `startPaused` flag that pauses inside `onstart` — or simply resume playing from that sentence. Pick **re-speak current sentence then pause in `onstart`** to stay paused, guarded by `seq`).
    - Message handling (`chrome.runtime.onMessage`): extend `src/shared/messages.ts` types:
        - `"VOLTEX_READ_SELECTION"` (existing) — now split into sentences and play.
        - `"VOLTEX_READ_ARTICLE"` — `{ title, text, url, paragraphs?: string[] }` (or array of paragraph strings so DOM mapping for highlight/auto-scroll is exact — see §5).
        - `"VOLTEX_PLAYER_CONTROL"` — `{ action: "play" | "pause" | "toggle" | "stop" | "close" | "next" | "prev" | "seek-sentence", index?: number, rate?: number }` so popup and keyboard `commands` can control an already-open player.
        - Return status responses (`sendResponse({ ok, state, currentSentence, totalSentences })`) for popup display. Note `chrome.runtime.onMessage` returning `true` for async paths and sending response once.

- Extension highlighting + auto-scroll on the actual page:
    - Goal: highlight the current sentence **where it appears in the webpage text** when reading an article or when selection text came from the DOM, and scroll it into view.
    - **Avoid wrapping spans in `innerHTML`** (breaks React/Angular pages, mutates page DOM, CSP/Tripwire issues). Use the **CSS Custom Highlight API** (`CSS.highlights`, `new Highlight(...ranges)`), supported in Chrome 105+:
        - Inject a small style tag into page `document.head` (or adoptable `adoptedStyleSheets`? Regular `<style id="voltex-highlight-style">` is fine): `::highlight(voltex-current-sentence) { background-color: rgba(235, 95, 47, 0.30); color: inherit; }`. Keep static highlight (no transition/flash to respect micro-interaction rules). Optional secondary highlight `voltex-article-range` for article context is unnecessary — highlight current sentence only for clarity.
        - Build `Range` objects pointing to the exact text nodes covering the current sentence:
            - For **selection** reading: background can also pass selection rects? Simpler and robust: search the page's visible block elements (`p, li, blockquote, h1–h6, article, main, div` leaf blocks) whose `innerText` contains a distinctive snippet of the sentence (normalized whitespace match of first 32 chars + last 24 chars of sentence text); locate exact `Text` node offsets using a `TreeWalker` over text nodes within the matched block and map normalized character positions back to DOM offsets (whitespace-collapsing map). Cap search to visible text nodes inside `document.body` for speed and cache sentence→Range resolutions per sentence so we only compute each Range once when entering that sentence (not on every frame).
            - For **article** reading (P2): `extractArticle` already records DOM element references or CSS/XPath paths for each extracted paragraph — pass a serializable **node path** (`paragraphIndex` or array of child indices from a known root, or store paragraph `data-voltex-para` index map built at extraction time via `WeakMap<Element, number>` kept in a module-level `paragraphElements: Element[]` inside `content.js` — survives across messages on the same page as long as SPA doesn't re-render!). Then sentence `paragraphIndex` + `charStartInParagraph` → exact `Range` via TreeWalker, **no fuzzy text search needed**! This is clean and reliable — use `WeakMap`/array of element references in content script memory for DOM mapping, never serialized over `sendMessage` (only indices cross the wire).
            - Fallback when sentence text is not found on the page (e.g. OCR'd or edited text sent to tab, or SPA replaced DOM): skip page highlight gracefully (still highlight inside a scrollable mini transcript in the player card — optional toggleable transcript pane!), don't throw. Also provide in-player current-sentence text display so highlighting feedback always exists.
        - Auto-scroll: `range.getBoundingClientRect()` → find nearest scrollable ancestor (element with `overflowY` `auto|scroll` and `scrollHeight > clientHeight`) or `window`; scroll smoothly (`behavior: "smooth"` — that's scrolling the page, not a decorative UI animation on buttons; if strict minimal-motion is preferred, `"smooth"` is standard reading UX and can be a toggle) only when the sentence's line box is outside a comfortable band (`top < viewport*0.18 || bottom > viewport*0.78` → scroll to ~30% from top, `block: "center"`). Throttle to at most one scroll per sentence change. Also expose "Auto-scroll" toggle pill in expanded player controls (persisted preference).
    - Player mini-transcript inside card (optional but huge for studying/proofreading, and gives guaranteed visible sentence highlight even on PDF viewer/blocked DOM pages like `chrome://` where content scripts don't run): expandable "Text" area (max-height ~140px, `overflow-y:auto`) rendering sentence `<span>`s from original `item.text` slices (safe `textContent`, no `innerHTML` XSS!) with `.sentence.current { background: rgba(235,95,47,.28); color:#fff; border-radius:3px; }` and click-a-sentence to jump to it. Auto-scrolls the inner container with `container.scrollTo({ top: el.offsetTop - container.clientHeight/2, behavior: "smooth" })` only if out of view.
        - Security: never interpolate raw page text with `innerHTML` in `render()` — current `render()` uses `escapeHtml(nextTitle)` for title; when rendering full sentences build DOM nodes (`document.createElement("span")`, `span.textContent = ...`) or escape every piece. Building DOM nodes once per passage (not per `render()` on every state tick!) avoids re-creating 1000 spans on pause/play: keep `transcriptEl` cached and only toggle `.current` class on previous/next sentence spans. Important performance detail for long articles.

- Extension voice favorites + remember preferences (quick win in P1):
    - Persist `voiceName` (already in `VoltexSettings` type!) and `favoriteVoices: string[]` (voice names) in `chrome.storage.local` `"voltex-settings"`. Update `src/shared/storage.ts` (`loadSettings`/`saveSettings` to parse/validate them) and `src/shared/messages.ts` `DEFAULT_SETTINGS` (`favoriteVoices: []`).
    - Where to choose/favorite voices: add a compact voice row in popup (`<select>` of available `speechSynthesis` voices populated via `chrome.tabs.sendMessage` to content script or popup's own `window.speechSynthesis.getVoices()` — popup has its own `window.speechSynthesis`, voice list should match on same machine, but prefer content script's list to be certain of in-page voices) with a heart toggle for favorites; favorited voices listed first in select. In content player expanded settings row, show current voice name (already shown in `.sub`) + prev/next favorite voice or select.

### 4.2 Desktop: sentence highlighting with sample-accurate segment timings

Key design: **compute sentence timings in Rust at PCM assembly time** so highlight always matches the real audio even when chunks are cache hits, normalized text differs from raw input, or speed changes.

1. Rust sentence segmentation module `src-tauri/src/sentences.rs` (new):
    - `SentenceSpan { pub index: usize, pub char_start: usize, pub char_end: usize }` (`#[derive(Debug, Clone, Serialize)]` camelCase — indices are **char offsets** into original `text`, matching TS `[...text].slice` / code-point indexing? Careful: JS string indices are UTF-16 code units! If `text` contains emoji/CJK, Rust `chars().count()` (Unicode scalar) ≠ JS `.slice` (UTF-16 units) offsets → highlight shifts after emoji! **Decision: use UTF-16 code-unit offsets in IPC `charStart`/`charEnd`** so JS `text.slice(charStart, charEnd)` is exact! Convert Rust char positions to UTF-16 offsets (`s[..byte_idx].encode_utf16().count()`) or do byte offsets in Rust and map byte offsets on TS side via `TextEncoder`. Cleanest: compute Rust byte ranges internally for synthesis, and emit **UTF-16 code unit offsets** for TS consumers with a helper tested on emoji + accented text.)
    - Proper boundary rules (mirror `src/lib/sentences.ts` rules above — ideally share one test fixture JSON of input → expected slices in `tests/fixtures/sentences.json` consumed by both a Rust unit test and a Bun TS unit script so desktop Rust timing segments and extension segmentation never drift in behavior!). Even better: **desktop uses Rust segments for both audio and highlight**, and we only share fixture tests to keep grammar rules aligned.
    - Also expose paragraph boundaries: keep `paragraph_index` or `line_breaks` info so UI can render paragraphs while mapping each sentence span back into original text.

2. Synthesis flow with segment metadata:
    - Extend `speech-cache.rs` (bump `CACHE_VERSION` to `b"voltex-pcm-v3"` and bump `CACHE_VERSION` again only when audio chunking semantics change):
        - Segment **normalized** text into TTS chunks, and also segment original display text into display sentences. Two clean ways to keep them aligned:
            - **Recommended: segment first on raw text (`split_sentences(&text)`), then normalize each sentence's text individually** (`tts::prepare_text(sentence_text)` — note `validate_text` rejects very short strings? Check `validate_text` min length at `tts.rs:275` before calling per-sentence! Read `validate_text` — if it requires e.g. ≥1 non-whitespace char it's fine; verify non-empty after normalization and skip empty normalized chunks while keeping the display segment with zero-duration merge into neighbor). This guarantees **1 display sentence ↔ 1 normalized TTS chunk** (for sentences ≤ 400 chars) — simple 1:1 mapping, offsets stay exact into original `text`, no alignment guessing!
            - For sentences > 400 chars: split into ≤400-char sub-chunks at word boundaries, synthesize each, and **sum their PCM byte lengths into that single sentence's segment** (`SentenceSegment` still one entry covering the whole sentence span; its `start_sec`/`end_sec` span all sub-chunks plus trailing silence).
            - Optional merge of tiny adjacent sentences into one TTS call (e.g. `< 3 words` like `"Yes." "No."`) to save Piper process spawns: if merged for synthesis, allocate sub-durations proportionally by normalized char length inside the merged PCM span OR simpler: **don't merge** for v1 (strict 1 sentence = 1 synthesis call, cached per sentence text!). First synthesis of a 40-sentence page spawns 40 Piper runs (~0.2–1s each uncached → noticeable!). **Mitigate initial latency with bounded parallelism** for Piper (e.g. `futures::stream::iter(...).buffer_unordered(3)` — add `futures` crate or simple `tokio::task::JoinSet` with semaphore of 3 concurrent `tts::synthesize` calls; each writes a unique `utterance-<millis>-<seq>.wav` in temp `audio_dir` and is read+deleted right away; note `cleanup_old_wavs` in `tts::synthesize` runs on `output_dir`! If 3 concurrent syntheses share `audio_dir`, one's `cleanup_old_wavs` could delete another's just-finished WAV before it's read!). **CRITICAL TRAP:** for parallel synthesis give each chunk its own subdir `audio_dir/worker-<i>/` or pass `output_dir = cache_dir.join("tmp").join(chunk_hash)` so `cleanup_old_wavs` never touches sibling chunks. Even simpler v1: keep `synthesize_cached` sequential (no race) and write chunks into `cache_dir` keys directly (`tts::synthesize(&chunk_text, &tmp_chunk_dir, config)`), and measure cold latency on a typical paragraph; Piper single-sentence runs are fast (~0.2–0.4s per short sentence locally) and PCM cache makes every replay/history/bookmark instant. Then optionally parallelize with isolated per-task `output_dir` (also fixes `cleanup_old_wavs` deleting concurrent files even sequentially for interleaved jobs!). Document both, recommend isolated temp dirs per chunk + `JoinSet` concurrency of 3 for Piper, sequential for Kokoro (sherpa-onnx model/session startup is heavier per process — keep sequential for Kokoro initially, and Kokoro cache makes repeats instant).
            - Inter-sentence pause: Piper/Kokoro already end sentences with trailing silence; appending ~80–120 ms of zero PCM bytes between sentence parts (counted in _previous_ sentence's `endSec` or inserted as gap not belonging to either segment — simplest: include trailing pad in preceding segment's span or keep zero pad between segments; choose gap = 90 ms silence appended to preceding sentence so its `endSec` is inclusive and next `startSec` follows immediately — clean non-overlapping contiguous intervals covering `[0, totalDuration]`). Non-overlapping contiguous segments make `findActiveSegment(time)` a trivial binary search!
        - Keep `synthesize_speech` raw-bytes behavior working OR replace with new command `synthesize_passage` and update `page.tsx` in same PR. **Recommended clean contract:**
            - New Rust command `synthesize_passage(text: String, origin: Option<String>, save_to_library: Option<bool>, state) -> Result<PassageSynthesisInfo, CommandError>` returning JSON:
                ```rust
                #[derive(Serialize)] #[serde(rename_all = "camelCase")]
                pub struct SegmentTiming { pub index: usize, pub char_start: u32, pub char_end: u32, pub start_sec: f64, pub end_sec: f64 }
                #[derive(Serialize)] #[serde(rename_all = "camelCase")]
                pub struct PassageSynthesisInfo {
                    pub audio_path: String,       // WAV written to app_data_dir/passages/<content+voice-hash>.wav
                    pub duration_sec: f64,
                    pub segments: Vec<SegmentTiming>,
                    pub sample_rate: u32,
                    pub voice_key: String,        // "piper:<path>" or "kokoro:<id>" used for synthesis
                }
                ```
                - Persist WAV atomically (write `.tmp` then `rename`) to `app_data_dir/passages/<hash>.wav` (content+voice fingerprint hash → stable filename, dedupes re-reads, enables `save_audio_mp3` / export without re-sending WAV bytes over IPC!). Cap or LRU-prune `passages/` files on disk (e.g. max 1 GiB or keep passages referenced by history/bookmarks — simple: prune unreferenced passage WAVs older than 30 days, never delete files referenced by bookmarks/history entries; document simple rule).
                - Add tiny command `read_passage_wav(audio_path: String, state) -> Result<tauri::ipc::Response, CommandError>` that **validates canonicalized path is inside `app_data_dir/passages/`** (security: no arbitrary file read!) and returns `Response::new(bytes)` (`invoke<ArrayBuffer>` → Blob URL as today). This avoids touching `assetProtocol` and keeps `fetch(currentTrack.src)`, EQ decode, and `<audio>` unchanged.
            - Keep job cancellation identical to `synthesize_speech` (`"tts"` job key in `state.jobs`, `abort_job`, `kill_on_drop(true)` on child processes so cancelled Piper/Kokoro processes actually die, `generationTokenRef` guard on frontend).
            - For mini window: `page.tsx` is shared — both windows call the same `synthesize_passage` and render the same highlight model.
    - Update `SessionTrack` in `src/app/page.tsx` (or new `src/lib/passages.ts` types):
        ```ts
        interface SegmentTiming {
            index: number;
            charStart: number;
            charEnd: number;
            startSec: number;
            endSec: number;
        }
        interface SessionTrack extends PlayerTrack {
            text: string;
            passageKey?: string; // stable id (content + voice hash) for history/bookmarks/resume
            audioPath?: string; // on-disk WAV path (for export/resume)
            segments?: SegmentTiming[];
            voiceKey?: string;
            source?: "typed" | "selection" | "screen" | "pdf" | "history";
        }
        ```

3. Desktop UI for highlighted text:
    - `<Textarea>` can't highlight substrings → two synchronized presentations:
        - **Read view (highlighting mode)** shown while playing/paused with segments (or toggled via an icon button `Highlighter` in card toolbar / drawer header, auto-switch to read view when playback starts a generated passage while keeping an "Edit text" toggle to return to `<Textarea>`):
            - Render paragraphs and sentences from `text.slice(prevEnd, charEnd)` as `<span>` elements keyed by sentence index (built once per `track.text`+`segments` with `useMemo`, not re-created on time ticks).
            - Current sentence `<span className="...">`: warm orange tint `bg-[#eb5f2f]/25 text-[#fff3ee] rounded-[4px] box-decoration-clone` (`box-decoration-clone` so multi-line highlights have rounded pads per line and clean left/right padding).
            - **Auto-scroll** inside the read container only when active sentence is outside comfortable visible band (scroll container via `scrollTo({ top: ..., behavior: "smooth" })`, never scroll the whole window/card).
            - Click a sentence in read view → seek to `segment.startSec + 0.01` and play (great for studying/proofreading — cheap to add and makes feature shine). Mention as small delight feature in scope.
            - Height/window resizing: read view has a **fixed max-height** (e.g. `h-44` or `max-h-56`) with internal `overflow-y-auto` when in drawer, or a dedicated expandable "Follow along" panel that participates in the existing ResizeObserver `padY` height sync so the floating card grows/shrinks cleanly with **no dead space**. Default: show compact 1–2 line "current sentence" bar above/below transport (always fits compact card!) and full highlighted passage in expandable drawer. Compact bar showing current sentence (2-line clamp) is super useful on the mini overlay too! Give both:
                - Compact card: slim current-sentence line/bar under title (or replace subtitle during playback? Keep subtitle voice label; show current sentence bar only when playing/paused with segments — fixed height `h-9` with fade? No fade needed, just `line-clamp-2`), toggled via highlight icon button so user can hide it.
                - Expanded drawer: full scrollable highlighted text with auto-scroll + edit toggle.
    - Timing loop in `audio-player.tsx`:
        - Compute `activeSegmentIndex` from `audio.currentTime` via binary search over `segments` (`startSec <= t < endSec`; clamp last segment to end on `ended`).
        - Store `activeSegmentIndex` in React state (only re-renders when the **sentence changes**, ~once every few seconds — not on every rAF tick!). Update from existing rAF/timeupdate loop (`if (nextIdx !== activeIdxRef.current) setActiveSegmentIndex(nextIdx)`), also update immediately on `seekTo`/`seeked`/`pause`/`ended`/`loadedmetadata`.
        - Seeking: `handleSeek` already sets `audio.currentTime` → highlight follows automatically on `seeked`/rAF. Prev/Next track buttons keep passage navigation behavior (<3s restart on prev stays unchanged). Add keyboard shortcut inside text view (and Space play/pause already documented on play tooltip — verify Space shortcut actually exists in code or document it accurately; check `audio-player.tsx` keydown handlers before claiming).

4. Testing sentence highlighting (desktop):
    - Rust unit tests: segmentation on markdown, abbreviations, decimals, quotes, emoji (UTF-16 offsets correct), 500-char sentence split, empty/whitespace input, CJK. Test `segments` intervals are contiguous/non-overlapping and sum to WAV duration within ±50 ms using cached/mock PCM byte lengths (no real Piper required for math test) plus one real Piper test gated like existing `generates_real_speech_and_does_not_execute_shell_syntax`.
    - WebKitGTK harness: mock `synthesize_passage` returning precomputed `segments` + real generated WAV bytes; dispatch `timeupdate`/set `audio.currentTime` and assert highlighted span `data-segment-index` matches expected sentence at t=0.1, mid, seek, speed change (`playbackRate=1.5` keeps `audio.currentTime` mapping exact), and that highlight stays within card viewport.

---

## 5. Priority 2 — Read entire article in Chrome

- Library: add `@mozilla/readability` (pure JS, local, Apache-2.0) to `package.json` `dependencies` (or `devDependencies` — bundled into extension so either works; `dependencies` is conventional).
- Extraction placement (important MV3 detail):
    - Background service worker does **not** have DOM (`DOMParser` unavailable in MV3 service workers on Chrome). So extraction must run in the **page/tab context** via `chrome.scripting.executeScript({ target: { tabId }, files: ["article-extractor.js"] })` or bundled module loaded as content script / injected file returning JSON!
    - Cleanest with Vite multi-entry: build a separate `article-extractor.js` bundle (or include extractor in `content.js` and message it!). **Simplest:** put `extractArticleFromDocument()` in `extension/src/content/article.ts` imported by `content.js`; background sends message `{ type: "VOLTEX_EXTRACT_ARTICLE" }` to tab (with existing `executeScript({ files: ["content.js"] })` fallback injection if content script missing). Because `content.js` is already injected on `<all_urls>`, this avoids serializing Readability functions into `executeScript({ func })` and avoids DOM clone transfer limits. Return `{ ok, title, byline, textContent, paragraphs: string[], excerpt, lang, error? }` (plain JSON strings/numbers only — never send DOM nodes or `Readability` object with circular refs!).
    - Inside `content.ts`, when handling `"VOLTEX_EXTRACT_ARTICLE"`:
        - Clone `document` (`document.cloneNode(true)` as `Document`) and run `new Readability(docClone, { charThreshold: 300 }).parse()`.
        - If `parse()` returns `null` or too little text: fallback heuristic — pick `<article>` / `<main>` / element with highest paragraph text density; if still empty, return error `"Couldn't find readable article on this page."` shown in popup/player status.
        - Map Readability output to highlightable DOM paragraphs:
            - Readability `articleContent` is an HTML string — to keep exact DOM references for CSS Custom Highlight ranges + auto-scroll, do a two-pass approach:
                1. Run Readability on clone to learn **which text blocks** are article content (`parse()` gives `textContent` and HTML; matching back by text is fuzzy).
                2. Cleaner: Readability mutates `docClone` in place via `parse()`? It replaces `document.body` with article content inside clone, losing original element references. Instead: parse on clone → get clean HTML → create `template.innerHTML = articleHtml` in memory → extract clean ordered `<p>/<h1–h4>/<li>` strings (`cleanParagraphs`), and **separately** build highlight ranges by matching each sentence/paragraph against live `document` text nodes using normalized text search (§4.1 range builder handles this — cache per sentence). To make live-DOM matching fast and reliable on long articles: extract candidate live blocks **before** running Readability: assign every candidate block in live `document.querySelectorAll("p, h1, h2, h3, li, blockquote")` an id in an array `trackedBlocks: Element[]` (in content script memory), run Readability on a clone, then match Readability's cleaned paragraphs (`textContent` normalized) to `trackedBlocks` entries by exact normalized `textContent` match (Readability preserves paragraph text content from those exact elements in 95%+ of articles — exact string match works; fall back to substring range lookup for any unmatched sentence). Store `paragraphElementIndices` (indices into `trackedBlocks`) per clean paragraph — lightweight to keep in memory, zero DOM mutation attributes on page! This gives exact live `Range` mapping + `Element.scrollIntoView` auto-scroll.
    - UI entry points:
        - Context menu (when no selection or page context): add `"Read entire article with Voltex"` menu item (`contexts: ["page", "link", "frame"]` or `"page"` so both selection and page menus are clean). Keep existing `"Read selection with Voltex"` only on `"selection"`.
        - Popup: second button `"Read entire article"` next to/below `"Read selected text"` (update `popup.css` stack layout, minimal scale micro-interactions only, show loading text `"Extracting article…"` statically in `#status` while extracting).
        - `background.ts` `sendToTab` currently always sends `{ type: VOLTEX_MESSAGE, text, source }` — generalize `sendToTab(tabId, message)` so context menu/commands/popup can send typed payloads (`VOLTEX_READ_SELECTION` vs `VOLTEX_READ_ARTICLE`) with the same inject-if-missing fallback.
        - Restricted pages: `chrome://`, `chrome.google.com/webstore`, `edge://`, PDF viewer pages — `chrome.scripting.executeScript` throws (`Cannot access contents of url`). Catch and surface friendly message in popup status and/or `chrome.notifications` (would require adding `"notifications"` permission — avoid new permission; just show popup status text and don't fail silently).
        - Chrome PDF viewer / restricted pages fallback: tell user desktop PDF import (P6) handles PDFs.

---

## 6. Priority 4 (user's #4) — Floating browser player + shortcuts (finish remaining items)

Already exists in `content.ts`: fixed bottom-right shadow-DOM card with brand/status, close button, play/pause, restart, stop, speed cycle (`rate`), and tiny scale hover/press.

Upgrades (using existing SVG icons via `svgFromFile` — add SVGs to `extension/public/svgs/` e.g. `skip-prev.svg`, `skip-next.svg`, `bookmark?` no, just prev/next/drag/minimize/chevrons as user SVGs in matching style — check existing `pause.svg`/`stop.svg` viewBox/fill style so new ones match!):

- Controls:
    - Prev sentence, Play/Pause (primary circle), Next sentence, Restart (existing), Stop, Close (existing).
    - Speed control (existing `.rate` pill — cycle steps or small `<select>` menu with 0.75–2× like desktop `PLAYBACK_RATES`), Auto-scroll toggle (small pill button with `aria-pressed`), Voice picker / favorites button (opens small inline dropdown panel inside shadow root — no page CSS interference).
    - Progress bar: slim 4px bar showing overall article progress `(currentSentence + 1) / totalSentences` (click-to-jump on bar: click fraction → `skipSentenceTo(Math.floor(frac * total))`). Static bar fill (`#eb5f2f`), no glow/animation pulse.
    - Collapsible header/body: minimize to compact single-row pill (`Voltex · ▶`) so user can read page unobstructed; expand chevron button restores full card. Persist `collapsed` in `chrome.storage.local`.
- Dragging:
    - Header `.brand` row acts as drag handle (`cursor: grab`, `user-select: none`).
    - Pointer Events (`pointerdown` → `setPointerCapture` on header, `pointermove` updates `left`/`top` inline and sets `right:auto; bottom:auto`, `pointerup` releases).
    - Clamp position to viewport (`0 <= x <= innerWidth - width`, `0 <= y <= innerHeight - height`) and re-clamp on `window.resize` so player never gets lost off-screen.
    - Distinguish click vs drag (`< 4px` movement = click so header buttons still work; drag handle area excludes buttons via `if ((e.target as Element).closest("button")) return;`).
    - Persist `{ x, y }` in `chrome.storage.local` (`playerPos`), restore on next open in same session/pages; convert/clamp to current viewport size.
- Keyboard shortcuts (two layers):
    1. `chrome.commands` in `manifest.json` (work even when focus is on page, no content key conflicts):
        - Existing: `read-selection` (`Ctrl+Shift+Y` / `Command+Shift+Y`).
        - Add:
            - `toggle-playback`: default `Alt+Shift+Space` (or `Alt+P` — avoid Chrome reserved `Ctrl+...` combos; Chrome requires Ctrl/Alt with key for non-Media keys; `Alt+P` may conflict on some sites — choose `Ctrl+Shift+Space`? Chrome reserved combos list — use `Alt+Shift+P` for pause/resume, `Alt+Shift+Right` for next sentence? Chrome `commands` keys must be `Ctrl`/`Alt`/`Command` + key (single `Shift` optional); arrow keys are allowed with Ctrl/Alt: e.g. `Alt+Shift+.`? Use simple letters to avoid keybinding parsing issues: `toggle-playback` `Alt+P`, `next-sentence` `Alt+N`, `prev-sentence` `Alt+B` — Chrome reserves some (`Alt+F` opens menu on Windows etc.). Provide `suggested_key` defaults (`Alt+P`, `Alt+N`, `Alt+B` — check Chrome reserved list during implementation; users can customize at `chrome://extensions/shortcuts` — add hint text in popup!).
        - Add `commands` handlers in `background.ts` → query active tab → `sendToTab` / `chrome.tabs.sendMessage` with `VOLTEX_PLAYER_CONTROL` (`toggle` / `next` / `prev`).
    2. Optional in-page keys when player is focused: shadow root buttons natively handle Space/Enter (ensure keydown events inside shadow root don't bubble to page's Space-to-scroll handlers — `e.stopPropagation()` on button `keydown` inside card, not globally!). Do **not** hijack global single-letter page keys.
    - Show configured shortcut hints in popup tip and tooltips (`chrome.commands.getAll()` gives actual user-customized shortcuts — use that to display real keys instead of hardcoding!).

---

## 7. Priority 3 — Desktop reading history (reopen previous passages & resume listening)

### Data model & storage (Rust)

- New module `src-tauri/src/library.rs` managing a JSON store at `app_data_dir/library/history.json` (plus `bookmarks.json` and `last_session.json`, or one `library.json` with sections — separate small files or single `library.json` with atomic write; recommend single `library.json` protected by a `Mutex<LibraryStore>` in `AppState` with atomic temp-file+rename writes).
- Schema (serde `camelCase`, `#[serde(default)]` on all new fields for forward compatibility, `version: 1`):
    ```rust
    pub struct HistoryEntry {
        pub id: String,                 // uuid-like: timestamp + counter/random hex (no uuid dep needed, or add uuid)
        pub title: String,              // first ~48 chars or PDF page title
        pub text: String,               // full passage text (cap max stored text ~200_000 chars per entry? PDFs could be book-length — store per-entry text in app_data_dir/library/texts/<id>.txt and keep only metadata in index JSON to keep index fast!)
        pub text_path: String,          // path to stored full text file
        pub char_count: u32,
        pub source: String,             // "typed" | "selection" | "screen" | "pdf"
        pub voice_key: String,          // "piper:<path>" or "kokoro:<id>" used originally
        pub audio_path: Option<String>, // cached WAV path if still on disk (revalidate exists + size)
        pub segments: Vec<SegmentTiming>, // or recompute from synth cache — storing compact segments (~60 bytes/sentence) for 200 entries is fine if sentence count capped, or store in sidecar JSON per entry alongside text (better: sidecar `<id>.json` holding { text, segments, audioPath } so index stays tiny even with 1000 sentences/book!)
        pub position_sec: f64,          // last playback position (1x audio seconds)
        pub sentence_index: u32,        // last active sentence index (primary resume anchor)
        pub duration_sec: f64,
        pub created_at_ms: u64,
        pub last_played_at_ms: u64,
        pub play_count: u32,
        pub favorite: bool,             // pin important history entries so cap pruning skips them (optional nice touch)
    }
    ```
    **Recommendation:** index JSON (`history.json`) holds lightweight metadata (`id, title, charCount, source, voiceKey, positionSec, sentenceIndex, durationSec, createdAtMs, lastPlayedAtMs, favorite`), and full text + segments + audioPath live in `app_data_dir/library/entries/<id>.json`. Keeps index read on app startup instant (<5 ms) even with long PDF history.
- Caps & pruning:
    - Keep max **150 history entries** (pinned/favorites exempt). On exceeding cap, remove oldest `last_played_at_ms` non-pinned entries and delete their sidecar text files (never touch `.onnx` or shared `speech-cache`!).
    - Also cap stored text per entry (e.g. 1 MB) to prevent accidental huge blobs.
- Dedup behavior:
    - When reading text from selection/OCR/typed: compute normalized text hash + `voice_key` → if an existing history entry has same content hash & voice and was played in last few minutes, **update its `last_played_at_ms` and reset position to 0** (fresh read) instead of creating 10 identical history rows every time user presses global hotkey repeatedly! Add `content_hash` to index entry for O(1) dedup check (hash via `sha2` already in `Cargo.toml`).
    - Reopening from History UI explicitly should **resume** at saved `sentence_index`/`position_sec` (not reset to 0) — that's the user's requirement ("reopen previous passages and resume listening").
- Atomic writes: write `history.json.tmp` → `std::fs::rename` (on Windows rename over existing fails — use `std::fs::remove_file` only after backup or write-new + `rename` with `windows-sys` `MoveFileExW` `MOVEFILE_REPLACE_EXISTING`, or `fs::write` to temp then copy+remove fallback; simplest cross-platform atomic crate `tempfile` + `persist` or `atomicwrites` — `atomicwrites` crate handles Windows replace cleanly). Mention cross-platform atomic replace detail because Windows CI runs tests.

### Tauri commands (register in `generate_handler!`)

- `list_history(limit: Option<usize>, query: Option<String>, state) -> Result<Vec<HistorySummary>, CommandError>` (filter by search substring in title, sorted `last_played_at_ms` desc).
- `get_history_entry(id: String, state) -> Result<LoadedPassage, CommandError>` → returns `{ id, text, title, voiceKey, positionSec, sentenceIndex, segments?, audioPath? }`.
    - Frontend then plays:
        - If `audioPath` exists on disk → load bytes via `read_passage_wav` (fast, exact same audio + stored `segments` timings match!).
        - Else → `synthesize_passage` with stored `text` + **stored `voiceKey`** (important: history entry remembers which voice it used! Option: replay with entry's original voice OR current selected voice — default to entry's original voice if still installed, with notice `"Playing with saved voice (X)"` if switching? Simpler & predictable UX: play with **current selected voice** and regenerate fresh `segments` from synthesis so timings always match, EXCEPT when using cached `audioPath` recorded with same `voiceKey` as current voice! Rule: reuse `audioPath` only if entry's `voiceKey == currentVoiceKey`; otherwise re-synthesize with current voice — clean invariant, no voice surprise). Then seek to `sentenceIndex` segment `startSec` (or `positionSec` if mid-sentence offset >2s) and call `player.play()`.
- `update_playback_position(entry_id / passage_key, position_sec, sentence_index, is_playing, state)` — lightweight upsert called from frontend:
    - Throttled: on sentence change (at most once per few seconds) or every ~3s timer while playing, and immediately on `pause`, `stop`, `seek`, window hide/close.
    - Must not fight history `last_played_at_ms` ordering on mere pause — updating position shouldn't bump entry to top of history unless actively playing (separate `touched_at` vs `position_updated_at` or only bump `last_played_at_ms` when new playback starts). Good UX detail!
- `delete_history_entry(id)`, `clear_history({ include_favorites: false })`, `toggle_history_favorite(id)` (optional small icons in list with lucide `Trash2`, `Heart`).

### Frontend UI

- Where to put History without cluttering compact card:
    - Add a small icon button (`History` icon from lucide) in the top toolbar next to Settings, with themed `Hint` (`side="bottom"`, label `"Reading history"`).
    - Clicking toggles a **History drawer/panel** inside the card (reusing the drawer height mechanism — mutually exclusive with text-input drawer or stacked; mutually exclusive keeps height predictable). Shows:
        - Search input (`Search` icon) filtering passages by title/text snippet.
        - Scrollable list (`max-h-60 overflow-y-auto`) of recent passages: title (`text-[#f3f3f1]`), subtitle (`<source label> · m:ss position / total duration · voice name`), click row → load & resume from `sentenceIndex` (or `positionSec`), small play icon (`Play`) + delete (`Trash2` ghost icon button with Tooltip). Active entry row highlighted with same selected-item orange accent language as voice dropdown (`border-l-2 border-[#eb5f2f]` / subtle orange gradient).
        - "Clear history" text button at bottom with inline confirm state (click once → `"Confirm clear"` — avoids native `window.confirm` dialogs inside Tauri webview which can look broken).
    - On reopen & resume:
        - `AudioPlayerHandle` needs `seekTo(seconds)` exposed via `useImperativeHandle` (currently internal `seekTo` exists — expose `seekTo` and `play` together, and handle race when `src` just changed: set `pendingSeekRef.current = startSec` and apply on `loadedmetadata` event of new audio element before `.play()`, since setting `currentTime` before metadata is loaded is ignored/clamped on some WebKit builds! Critical detail: store `pendingSeekRef` and seek in `onloadedmetadata` then `play()`).
        - Also if audio must be synthesized first, show existing `"Generating speech…"` phase/status so UI isn't dead; once ready, start at `sentenceIndex` segment start.
    - Cross-window (main ↔ mini):
        - Position store lives in Rust (`library.json`), so mini overlay and main window both read the same persisted position.
        - When main opens (`show_full_main_window`) or receives `"full-payload"`, existing code already handles payload text; emit an event (e.g. `"session-updated"`) from Rust whenever a new passage/position commit occurs and have non-playing window refresh its resume indicator, and ensure starting playback in one window emits `"stop-playback"` to the other (existing `win.emit_to` / `app.emit` pattern — check `emit_to` usage in `lib.rs` line ~701 uses `app.emit_to("main", "stop-playback", ())`; emit to the _other_ label when playback starts).

---

## 8. Resume after restart (desktop) + Bookmarks

Build directly on P4 library store so minimal new architecture:

### Resume after restart

- Save `last_session` section in `library.json`:
    - `{ entryId, sentenceIndex, positionSec, updatedAtMs, shouldResumeAuto: false }` (never auto-play sound on login startup without user intent! User expectation: "Resume after restart — remember playback position").
    - Distinguish **restore position ready to play** (recommended default) vs **auto-play**: on normal app launch (not `--background`), load last session's passage into player paused at `sentenceIndex`/`positionSec` with status `"Paused — ready to resume"` and play button active. If started with `--background` or `--trigger-capture`, keep window hidden; when user later opens main window, restore last session paused at position (do not auto-start audio unprompted — avoids surprise sound on login!).
- Flow:
    - On window mount in `page.tsx` (main window only, or mini if mini was last active): invoke `get_resume_session()` → if present, load entry's WAV from `audioPath` (if file still exists and `voiceKey` matches entry) else load text and synthesize via cache (instant if chunks cached) → set `pendingSeekRef` → seek on `loadedmetadata` **paused**.
    - Debounced position persistence (every 2s while playing + on pause/stop/seek/hide/unload): call `update_playback_position` for both current history entry and `last_session`.
    - Handle missing WAV cache gracefully: `speech-cache` prunes at 256 MiB LRU — persisted passage WAV in `app_data_dir/passages/` should not be silently evicted under active session without fallback; `synthesize_passage` cache hit regenerates identical audio + timings anyway (segment timings from PCM lengths are deterministic for same voice/text).
    - Voice/model changed or missing on restart: fall back to current settings voice (re-synthesize → fresh segment timings) and update stored `voiceKey`.

### Bookmarks

- Store `bookmarks: Vec<Bookmark>` in `library.json` (separate from history entries so bookmarks survive history pruning! Never delete bookmarked passages' text sidecars when pruning history):
    ```rust
    pub struct Bookmark {
        pub id: String,
        pub label: String,          // default: sentence snippet; editable inline rename (optional v2, nice small input)
        pub text: String,           // full passage text (or share entry sidecar by ref + keep own copy/ref count — simplest: store bookmark text in sidecar `library/bookmarks/<id>.json` just like history entries so bookmarks are self-contained and survive clear-history!)
        pub sentence_index: u32,
        pub position_sec: f64,
        pub char_offset: u32,       // UTF-16 offset of sentence start for stable anchor
        pub voice_key: String,
        pub source: String,
        pub created_at_ms: u64,
    }
    ```
- UI:
    - Bookmark toggle button in player controls or read-view toolbar: lucide `Bookmark` icon (filled orange when current passage/sentence already bookmarked, outline otherwise). Place in drawer header (next to passage chips) or next to highlight toggle so main transport stays clean icon-only row — recommend placing in the **read-view / passage bar** alongside highlight toggle, with `Hint` `"Bookmark current position"` / `"Remove bookmark"`.
    - Bookmarks list: tabs at top of drawer (`History` | `Bookmarks`) so both share one clean panel and toolbar button (`Bookmark` icon or `Library` icon opens panel with tabs)! Even cleaner: **one toolbar `Library` / `History` button opens panel with two tabs: "History" and "Bookmarks"** — avoids adding two toolbar buttons and groups related concepts. Show bookmark count badge or just tab labels.
    - Click bookmark → load passage (resume with original or current voice per invariant above) and jump directly to bookmarked sentence/position and play.
    - Delete bookmark (`Trash2` icon button with Tooltip, stopPropagation).

---

## 9. Priority 5 — Pronunciation editor for local voices

### Goal & UX

Let user specify how names/technical terms should sound (e.g. `nginx` → `engine ex`, `SQL` → `sequel` or `S Q L`, `Kubernetes` → `koo ber neh teez`, `Tauri` → `taw ree`), working for **both Piper and Kokoro**.

### Two mechanisms (choose primary, note optional advanced)

1. **Primary (ship this): pre-synthesis text replacement rules** (deterministic, engine-agnostic, easy to test & preview):
    - Rule fields:
        - `id: String`
        - `pattern: String` — word/phrase to match (case-insensitive option `case_sensitive: bool` default `false`; default matching is **whole word/phrase boundaries** so replacing `cat` doesn't corrupt `category`!). For multi-word phrases match flexible internal whitespace (`\s+`) and escape all regex metacharacters!
        - `replacement: String` — how to say it (plain respelling words, or letters spaced `"S Q L"` for acronyms). Validate `replacement` non-empty.
        - `scope`: `"global"` or `"voice:<voiceKey>"` (e.g. `"voice:kokoro:3"` / `"voice:piper:/path.onnx"` — use exact voice key strings from `voice-selector.tsx`!). Per-voice overrides win over global on same pattern (or apply both? Simpler: group rules by normalized pattern, apply highest-specificity matching rule once per position — document rule precedence: per-voice exact-case > per-voice any-case > global exact-case > global any-case; resolve overlaps by earliest start + longest match).
        - `enabled: bool` (default true) so users can toggle rules off without deleting.
    - Regex vs plain string replacement in Rust:
        - Add `regex` crate (`regex = "1"`, pure Rust, safe linear time — no ReDoS) OR hand-written boundary scanner (zero new dependency, linear, handles Unicode word boundaries manually: check neighboring char is not alphanumeric (`c.is_alphanumeric() || c == '_'`) and skip boundary checks for patterns starting/ending with non-alphanumeric symbols like `C++` or `.NET`!). **Hand-written boundary-aware scanner is ~80 lines, dependency-free, handles `C++` and `.NET` cleanly where regex `\b` fails!** Recommend hand-written scanner with unit tests for `C++`, `.NET`, `C#`, `Node.js`, `SQL`, phrases.
    - Application point & offset mapping:
        - Apply replacements **before** synthesis on each sentence's text inside `tts::prepare_text` pipeline (or new `apply_pronunciation(text, &rules) -> String` called right before `normalized_text` in `prepare_text_for_voice(text, config)` so rules apply before eSpeak/Kokoro sees the word).
        - **Offset integrity:** because replacement changes character length (`nginx` 5 chars → `engine ex` 9 chars), `char_start`/`char_end` of display segments must refer to the **original user text**!
            - If we segment **original** text into display sentences first (as recommended in §4.2: segment original → for each sentence slice `text[char_start..char_end]` → apply pronunciation rules + normalization to that slice → synthesize → measure PCM duration of that slice), then **display `charStart`/`charEnd` never shift** because they index the original untouched string! This is a second strong reason to adopt "segment original sentences first, then normalize/replace per sentence" architecture. Highlight explicitly in plan and code comments.
    - Cache correctness:
        - `speech-cache` chunk cache keys hash chunk text — after pronunciation replacement, replaced chunk text differs → new cache key automatically! Cached chunk WAVs for a word before rule change are simply not looked up (different replaced text) and naturally LRU-pruned. Bump `fingerprint` to also hash active pronunciation ruleset revision (cheap defense in case a rule maps `"SQL"`→`"SQL"` no-op or lexicon file changed).
        - For **Kokoro**: replacements avoid OOV crashes (e.g. replacing a foreign name with phonetic English spelling makes espeak/Kokoro pronounce it instead of hitting `OOV word skipped:`). Also Kokoro `kokoro-synthesis.py` builds a supplementary lexicon via espeak for OOV words — after replacement there should be fewer OOVs; test editor replacements against real Kokoro + Piper locally (`tests/` Python and Rust tests).

2. Optional advanced layer (only if user asks for IPA-level precision): custom phoneme overrides for Piper (`--phoneme_silence` doesn't do per-word phonemes; Piper uses `piper-phonemize` internally) or Kokoro lexicon entries. Not needed for v1 of editor — mention as non-goal in first version so scope stays tight and cross-engine consistent.

### Editor UI

- Location: new tab/section in `SettingsDialog` (`src/components/settings-dialog.tsx`) titled **Pronunciation** (or separate modal opened from Settings; Settings dialog is cleanest since `AppSettings` already has global settings — store rules in a **separate JSON file** `pronunciation.json` with dedicated commands `get_pronunciations`/`save_pronunciations` rather than bloating `settings.json`, or store in `AppSettings.pronunciations: Vec<PronunciationRule>`? Rules could be 50–200 items; separate file + commands is cleaner and avoids saving unrelated settings clobbering rules). Recommend `pronunciation.json` via `library`/`pronunciations` store in Rust with atomic write and tests in `settings.rs`-style test module.
- Editor rows:
    - Inputs: `Word or phrase` (e.g. `nginx`), `Say it as` (e.g. `engine ex`), scope `<select>` (`All voices` or current/specific voice from `voices` + `KOKORO_VOICES`), enabled toggle, delete `Trash2` button (`Hint`).
    - "+ Add rule" button (lucide `Plus`).
    - Live preview row: editable test sentence input (pre-filled with the pattern when adding a rule) + **Preview** button → runs pronunciation pipeline → synthesizes short preview via preview command (`synthesize_preview`) → plays `<audio>` in settings dialog (with play/stop state icon `Volume2`/`Square`).
        - SettingsDialog has its own `<audio>` element for test preview (do **not** disturb main player audio; pause preview audio when SettingsDialog closes via `useEffect` cleanup!). Note: main playback + preview simultaneously — either pause main audio via `playerRef.current?.pause()` on preview play or allow independent test audio (better: pass `onPreviewPlay` callback to pause main playback while auditioning so voices don't talk over each other).
- Show hint text: `"Tip: space letters to spell acronyms (SQL → S Q L). Rules match whole words/phrases and apply before speech generation."`

---

## 10. Remaining desktop features (Phase 6)

### 10.1 Voice previews (audition before favoriting/selecting)

- **Trap to avoid (from verified code):**
    - `tts::synthesize(text, output_dir, config)` calls `cleanup_old_wavs(output_dir, &output_path)` — never pass the live `audio_dir` for persistent preview playback, and never write preview WAV into `app_data_dir/audio` where another synthesis will delete it mid-playback. Use dedicated `app_data_dir/previews/` directory and clean files older than last few previews on startup instead (or unique filename per preview, keep last 10, prune on `setup`/command call).
    - `tts::synthesize` does **not** use `speech-cache` and calls `prepare_text` — for previews we want pronunciation rules + cache too! Reuse a shared `synthesize_sentence_pcm` helper from `speech-cache` (returns cached chunk WAV bytes fast on second audition of same voice!) and write preview WAV via a small atomic write into `app_data_dir/previews/<hash>.wav`, returning `audio_path` + duration. Never pass `"tts"` job slot (don't `abort_job(&state, "tts")` on preview!). Use separate job kind `"preview"` (`jobs` map supports any `String` key — `abort_job(&state, "preview")` so clicking a new voice preview cancels previous preview synthesis cleanly, leaving main reading unaffected).
- Backend command `synthesize_preview(voice_key: String, sample_text: Option<String>, state) -> Result<PassageSynthesisInfo, CommandError>`:
    - Parse `voice_key` (`"piper:<path>"` or `"kokoro:<id>"`) → build a `TtsConfig` **without mutating `AppSettings`**! Refactor `TtsConfig` construction out of `synthesize_speech` (`lib.rs:585`) into a helper `fn tts_config_for(settings: &AppSettings, voice_key: Option<&str>) -> Result<TtsConfig, CommandError>` — currently `synthesize_speech` builds `TtsConfig` inline from `s.speech_engine/model_path/kokoro_speaker`. For a Kokoro preview `speaker = id` and `kokoro.python/model_dir` come from current settings (`kokoroPython`, `kokoroDir`); for Piper preview `piper_bin` from current settings and `model_path` from parsed key. Validate paths (Piper model must be inside known voices list or `.onnx` extension check).
    - Default sample text: short, pleasant English sample that exercises numbers/names, e.g. `"Hi, I'm here to read for you. Let's start with a page of your favorite book."` (or localized per voice `language.family` later in language detection section!). Allow custom user sample sentence input (nice: small input above list or in Settings → Voices; v1 fixed default + optional `sampleText` arg from a small input in voice dropdown header).
    - Concurrency: respect user clicking rapidly — abort `"preview"` synthesis job, ignore stale results via preview token.
- UI in `voice-selector.tsx`:
    - Add a small preview `Play`/`Square`/`Loader2` button next to `FavoriteHeartButton` inside `SelectItem` (right side, `pr-5` spacing already reserves room — adjust layout gap so text + heart + preview fit without crowding; increase right padding or place preview on left of heart). Copy `FavoriteHeartButton`'s event isolation (`stopPropagation`/`preventDefault` on pointer/mouse/click/keydown, `tabIndex={-1}`) so clicking preview **does not select voice, change `settings.modelPath`/`kokoroSpeaker`, close dropdown, or overwrite `favoriteVoices`**!
    - Preview audio playback inside `VoiceSelector` (or parent `page.tsx` via callback): local `<audio ref>` in component, `previewState: { key: string; status: "loading" | "playing" }`, pause/stop main player on preview start via optional `onPreviewStart?: () => void` prop (passed from `page.tsx` → `playerRef.current?.pause()`), stop preview when dropdown closes (`onOpenChange` on `Select` — check `Select` wrapper supports `onOpenChange`, Base UI Select does) or when voice selected/Settings closes. Tooltip on preview button: `"Preview voice"` (opens `side="left"` like heart or `side="top"` so it doesn't cover row text — test inside window bounds!). Remember tooltips inside Select portal: `side="left"` was verified to stay in viewport.

### 10.2 PDF reading (import PDFs, read page by page)

- Crates — **must work on both Linux and Windows without poppler dependency**:
    - Text extraction: **`pdf-extract`** (pure Rust, builds on `lopdf`, extracts text per page via `pdf_extract::extract_text_by_pages(path)` or `extract_text_from_mem_by_pages`) — pure Rust, no system libs, compiles on Windows MSVC + Linux! Handle encrypted PDFs: `lopdf` supports empty-password encrypted PDFs (`decrypt`); report friendly error for password-protected PDFs (`"This PDF is password-protected."`).
    - Scanned/image-only PDFs (page text length < threshold, e.g. <20 non-whitespace chars per page): fallback OCR!
        - Linux: `pdftoppm -png -r 200 -f N -l N` (poppler — check availability via `capture::find_program("pdftoppm")`; on Arch optional `poppler` package — add `poppler` to pacman `depends` in `tauri.conf.json` `linux.pacman.depends` so `pdftoppm` is guaranteed on Arch! Check Windows: poppler not present → bundle `pdfium-render`? Adding `pdfium-render` requires shipping pdfium binary per OS — heavier packaging).
        - Pragmatic cross-platform v1: text PDFs via pure-Rust `pdf-extract` (zero extra deps on both OS); scanned PDF pages: if `pdftoppm` + `tesseract` are available (Linux `poppler` added to package deps, Windows user optional poppler) render page → run existing `capture::` Tesseract OCR function (check `capture.rs` for reusable OCR helper that takes an image path — refactor `run_tesseract(image_path)` if OCR logic is coupled to grim capture); if OCR tools unavailable, show clear message `"Page X has little selectable text (it may be scanned). Install Tesseract + poppler for OCR of scanned pages."` Honest capability reporting matches AGENT.md.
- File picking (no native dialog plugin currently installed!):
    - Check: `package.json` has no `@tauri-apps/plugin-dialog`, and `Cargo.toml` has no `tauri-plugin-dialog`.
    - Options:
        - **Drag & drop onto card** (Tauri webview supports native file drag-drop events via `getCurrentWindow().onDragDropEvent(...)` — built into Tauri window API, check `core:default` includes drag-drop event listen — yes `core:default` includes event/window defaults; payload gives file `paths: string[]`!). Very slick UX: drop a `.pdf` onto Voltex card to import, with visual highlight ring while dragging over card.
        - **Button "Import PDF" (`FileText` icon)** needs a file picker: add `tauri-plugin-dialog` (official Tauri v2 plugin: `tauri-plugin-dialog = "2"`, `@tauri-apps/plugin-dialog`, add `"dialog:default"` / `"dialog:allow-open"` to `capabilities/default.json`). Official plugin is tiny, cross-platform native GTK3/Win32 dialog, and reliable. Recommend adding `tauri-plugin-dialog` for **Open PDF** button (filter `["pdf"]`, `multiple: false`) and also support drag-and-drop of `.pdf` paths via `onDragDropEvent` (no extra permission needed for backend `import_pdf(path)` invoked with dropped path; for dialog-picked path also passed to backend — validate `.pdf` extension and canonical path exists; security: only invoked from our frontend, local app).
- PDF session model:
    - New Rust module `src-tauri/src/pdf_reader.rs` + commands:
        - `import_pdf(path: String, state) -> Result<PdfDocumentInfo, CommandError>`: opens PDF, extracts pages lazily or eagerly (eager `extract_text_by_pages` on a 300-page book might take a few seconds — run in `tokio::task::spawn_blocking` with `jobs` `"pdf"` abort support or page-lazy loading: **page-lazy is better!** Import command reads page count (`lopdf` `get_pages().len()`) and stores `Document { path, page_count, title, pages_cache: Mutex<HashMap<usize, String>> }` in memory (or `app_data_dir/pdf-cache/<hash>.json` so re-opening is instant and history can reload text after restart!). Return `{ pdfId, title, pageCount }`.)
        - `get_pdf_page_text(pdf_id: String, page: usize, state) -> Result<PdfPageText, CommandError>` (`page` 1-based): returns cleaned page text (`clean_pdf_text`: de-hyphenate line-end hyphens (`word-\nword` → `wordword` when lowercase continuation and dictionary-ish, careful with real hyphens — rule: join `-\n` without space when preceding char is lowercase alphabetic and next line starts lowercase, e.g. `hyphen-\nation` → `hyphenation`; collapse newlines inside paragraphs to spaces; preserve blank-line paragraph breaks `\n\n`; strip repeated running headers/footers/page numbers via simple heuristic — optional v1.1, note as polish), drop standalone page-number lines matching `^\s*\d+\s*$` or `"Page \d+ of \d+"`).
        - Run blocking `pdf_extract` calls inside `tokio::task::spawn_blocking` so UI IPC doesn't stall async runtime!
    - Frontend:
        - Page bar UI when a PDF is active: `Page <n> of <N>` with prev/next page buttons (lucide `ChevronLeft`/`ChevronRight` or `ChevronsLeft`/`ChevronsRight`), clickable page input (`type="number"`), and "Read page" / "Read all from here" mode:
            - **Read page:** synthesize current page via `synthesize_passage` → `SessionTrack` with `source: "pdf"`, `pdfId`, `pageIndex` metadata, sentence highlighting works automatically per page!
            - **Auto-advance to next page on `ended` (when reading mode is PDF continuous):** when `PlaybackActivity === "ended"` and current track is a PDF page and `repeat` is off and `page < pageCount` → load next page (`get_pdf_page_text` → `startReading(text, ...)` with origin `"pdf"` so no Piper/Kokoro "selection" OS notification spam — check `lib.rs` `is_screen` notification logic only fires for `"screen"`/`"selection"`, keep it that way so continuous reading doesn't notify on every page!). Pre-generate next page in background while current page plays (idle time prefetch `synthesize_passage` for `page+1` without playing — great UX, cache makes page turn instant! Use low priority / don't abort current `"tts"` job — use separate job kind `"pdf-prefetch"` or prefetch chunks directly into `speech-cache` without touching `"tts"` abort slot!). Flag the `"tts"` abort trap: `synthesize_speech` calls `abort_job(&state, "tts")` — a background prefetch using `"tts"` job key would kill the currently generating page! Use separate job key `"pdf-prefetch"`.
            - Bookmarks/history integration: store `source: "pdf"`, `pdfId`, `pageIndex`, PDF title in history entry metadata so reopening from History jumps back to that exact PDF page & position (`pdfPath` saved in sidecar so `get_pdf_page_text` can reopen PDF by path even after app restart — re-open `lopdf::Document::load(path)` by path in `get_pdf_page_text` so no need to keep document handles in memory! **Stateless by path** `get_pdf_page_text(pdf_path: String, page: usize)` with text cache in `pdf-cache/<hash>-<page>.txt` is simpler than `pdfId` handles in `AppState`! Validate file exists & is `.pdf`. History sidecar stores `pdfPath` + `pageIndex` + `text` snapshot so even if PDF moved/deleted later, history entry still has its extracted `text` snapshot to read!). Excellent simplification — document stateless `get_pdf_page_text(pdfPath, page)` + text snapshot in history sidecar.

### 10.3 Export formats — MP3 alongside WAV (desktop)

- Current WAV download: `handleDownload` in `audio-player.tsx` → `save_audio_wav(bytes, title)` (`lib.rs:1081`) resolves Downloads dir (`XDG_DOWNLOAD_DIR` / `xdg-user-dir` / `$HOME/Downloads`) and writes file.
- Don't ship huge PCM `Array` via JSON IPC for MP3: instead pass `audioPath` (WAV already on disk at `app_data_dir/passages/<hash>.wav` from §4.2!) to new command `save_audio_mp3(audio_path: String, title: Option<String>, state) -> Result<String, CommandError>` (validates path inside `app_data_dir` like `read_passage_wav`, returns final saved path string to Downloads as `Voltex Title.mp3` with collision suffix `(1)`, `(2)` matching existing `save_audio_wav` naming — read `lib.rs:1081–1130` to reuse its filename-collision helper by extracting `unique_download_path(dir, title, ext)` shared by both WAV and MP3 savers!).
- MP3 encoder choice (cross-platform offline, no external binary requirement on Windows):
    - **Recommended: Rust crate `mp3lame-encoder`** (`mp3lame-encoder = "0.2"`) — check its `mp3lame-sys` build behavior during implementation (it can build bundled LAME C sources via `cc` on MSVC/Linux so **no system `lame` needed** on Windows CI or user machines; verify on `windows-latest` CI before tagging release!). Alternative fallback: shell out to `lame`/`ffmpeg` if present (both installed on dev machine, not guaranteed on Windows).
    - Blocking encode of long WAV (10+ min PCM) must run in `tokio::task::spawn_blocking` so app UI stays responsive, with `jobs` entry `"export"` supporting `cancel_job` and progress events via `app.emit_to(..., "export-progress", { percent })` (emit every ~5% so progress bar updates smoothly without flooding IPC).
    - Mono WAV input: decode PCM via `hound` crate (`hound = "3.5"` pure Rust WAV reader — also useful for reading `fmt` cleanly in tests, or parse with existing `pcm_parts` since mono 16-bit PCM layout is already known!) and feed interleaved samples (`Vec<i16>`) into `Mp3Encoder` with `Bitrate::Kbps192` (or 128 kbps for speech — 128 kbps mono is great quality/size for TTS; use 160–192 kbps for music-voice clarity, 128 kbps mono standard speech — pick `Bitrate::Kbps128` mono with quality `Quality::Good` and note choice). Collect MP3 bytes in memory (`Vec<u8>` with `encoder.flush()`) and write once to destination.
    - UI: download button currently single icon — options:
        - Split behavior: click downloads WAV (unchanged fast path); small format selector (`WAV` / `MP3` mini pill or `<select>` next to download icon in drawer/read bar, or right-click/long-press menu — discoverability is poor for right-click). Cleanest discoverable UI: a compact format toggle pill `WAV | MP3` next to download icon (visible when track loaded or inside drawer/read bar so compact transport row doesn't overflow 660px card — **measure width!** Transport row already has 5 transport icons + volume + download + speed select inside 660px card: adding another button to transport row risks wrapping/clipping! Put `WAV/MP3` format `<select>` or segmented toggle in the passage/read bar or change Download button to cycle format? Better: put small format dropdown in the expanded drawer action row next to Download, OR make Download button open a tiny 2-item popover menu (`Download WAV`, `Download MP3`) on click with icon+label! Popover menu keeps transport icon-only (`Download` icon with `Hint` `"Download audio (WAV or MP3)"`, click opens 2-row mini menu anchored above button `side="top" align="end"` — Base UI `Popover` or simple absolutely positioned menu in relative wrapper like volume slider does!). Simple absolute popover in `relative group` wrapper modeled after existing volume hover slider (but click-open so touch/click works reliably) is consistent with existing patterns and adds zero width to transport row. Also show saving progress (`Loader2` spinning on desktop is fine — desktop has no extension micro-interaction ban; desktop already uses `Loader2 className="animate-spin"` in player!) and disabled state while exporting.

### 10.4 Automatic language detection — suggest suitable voice (desktop)

- Library: **`whatlang = "0.16"`** (lightweight trigram offline detector, ~70+ ISO 639-3 codes, `Detector::new().discover(text)` → `(Lang, confidence)` or `Lang::from_code`) vs `lingua` (higher accuracy on short sentences, larger binary/model data). `whatlang` is small/fast and adequate for paragraph+ length text; only run detection on text ≥ ~60 alphabetic chars (short selections like `"OK"` or names misdetect constantly — skip suggestion when confidence low or text short!). Recommend `whatlang` with minimum character & confidence gates.
- Map detected language → installed voices:
    - Command `detect_language_and_suggest(text: String, voices: Vec<VoiceInfo>? or read from settings/inventory, state)` or pure command `suggest_voice_for_text(text: String, state) -> Result<Option<VoiceSuggestion>, CommandError>` where Rust gathers installed Piper voices (same discovery logic as `list_voices` — refactor inventory scan into a reusable function rather than duplicating!) + `KOKORO_VOICES` availability (`kokoro` configured: check `kokoro_dir`/`kokoro_python` non-empty and model files exist like `tts::validate_environment`).
    - Piper language per voice: read `<model>.onnx.json` `"language"` field (`{ "code": "en_US", "family": "en", ... }` — verified real `.onnx.json` has `"family": "en"` and `"code": "en_US"`!). Cache `(model_path, mtime) → family` lookup or read JSONs once per `list_voices`/`suggest` call (few dozen files, fast).
    - Map `whatlang` ISO 639-3 (`eng`, `spa`, `deu`/`ger` — `whatlang` uses ISO 639-3 like `"spa"`, `"deu"`, `"fra"`/`"fre"` — verify exact codes of `whatlang` version during implementation!) to ISO 639-1 (`es`, `de`, `fr`) via explicit match table for common languages. Match against Piper `language.family` (or `code` prefix before `_`).
    - Kokoro caveat (verified): `kokoro-synthesis.py` hardcodes `espeak_SetVoiceByName(b"en-us")` and English lexicons (`lexicon-us-en.txt`), and model is `kokoro-multi-lang-v1_0` (multilingual model with Chinese lexicon too, speaker IDs 0–53 include non-English voices like `ef_*`? Actually `KOKORO_VOICES` list has 28 speakers mapped from v1.0 sid — many are English in this mapping). **For v1 language suggestion:**
        - Suggest **installed Piper voices matching detected `family`** (Piper has tons of non-English voices and clean per-language models).
        - For non-English Kokoro suggestions, only enable after parameterizing `kokoro-synthesis.py` espeak voice + lexicon per language (`espeak_SetVoiceByName(lang_code)` — espeak-ng supports `es`, `fr`, `de`, `it`, `pt`, `ru`, `ja` etc. via `espeakng-loader` data!). Parameterize `--espeak-voice` / lang in script + include in cache `fingerprint`! Do this cleanly if we want multilingual Kokoro; otherwise limit v1 suggestions to matching Piper voices and English Kokoro and say so in suggestion label.
    - **Never auto-switch silently:** UI shows a non-intrusive dismissible banner/chip on card when ready-to-read text language differs from current voice language:
      `"Looks like Spanish — use Ana (Piper, es_ES)?"` with buttons `[Switch & read]` (or `[Use voice]`) and `[Keep current]` (X dismiss, `side="bottom"` tooltips where needed, dark banner styling matching existing dark banner in `page.tsx` — remember banner dark styling was already added!). Persist ignored suggestion per `(text_hash, language)` in memory (`sessionStorage`/React ref) so dismissing doesn't nag on every render.
    - Where in flow: run detection on input text change (debounced ~400 ms, only when phase is idle and `text.trim()` length ≥ 60 and not currently generating/playing) and/or before `startReading` (before starting synthesis, quick local check <5 ms — if mismatch strong and installed match exists, show suggestion without blocking reading; or pre-read prompt when auto-detect setting enabled). Add opt-in/opt-out setting `suggest_language_voice: bool` (default `true` for suggestion banner, never forced switching) in `AppSettings`.

---

## 11. Cross-cutting considerations & known traps checklist

1. **Chunk cancellation & jobs:**
    - `AppState.jobs` maps job-name → `AbortHandle`; `abort_job(&state, "tts")` kills previous synthesis. Use distinct keys: `"tts"` (main passage synthesis), `"preview"` (voice previews), `"export"` (MP3), `"pdf"` (PDF import/OCR), `"pdf-prefetch"` (background next-page cache warm). `cancel_job` command already accepts `{ kind }` string — check `cancel_job` in `lib.rs` allows arbitrary job kind strings (verify whitelist if any — check `fn cancel_job` during implementation; if it whitelists `"tts"`/`"capture"`, add new kinds).
    - Frontend cancellation checks `/cancelled/i` on error messages (see `startReading` catch) — return `CommandError` with message containing `"cancelled"` on abort (`tokio::task::JoinError::is_cancelled()` → `"cancelled"` message, mirroring existing `synthesize_speech` error mapping — check lines 630–650 of `lib.rs` to copy exact cancelled mapping so frontend doesn't flash red `"Error"` phase on user cancel!).
2. **Passage timing invariance across speed:**
    - `audio.currentTime` is in media time (1× seconds). Segment `startSec`/`endSec` computed from PCM byte counts are media-time seconds. Changing `playbackRate` from 1.0 to 1.5 does not shift segment boundaries in `audio.currentTime` — highlight stays exact.
    - Bookmarks storing `sentenceIndex` + `positionSec`: restore primarily by `sentenceIndex` segment `startSec` (robust if TTS non-determinism changes duration slightly on re-synthesis) unless saved mid-sentence (`positionSec - seg.startSec > 2.0` → seek to `positionSec`).
3. **Main ↔ mini windows:**
    - Both load same bundle (`src/app/page.tsx`). When adding Library panel, PDF bar, or highlight bar:
        - Check compact mini window width (`MINI_W` in `lib.rs` — currently mini width narrower than 660 main! Check `MINI_W` constant) — any new buttons in toolbar must not overflow mini toolbar! Toolbar already has screen/OCR, selection, settings, close — adding History + Highlight toggle buttons could crowd mini toolbar. Solution: put History/Library & highlight toggle in drawer header row or single expandable row, or hide secondary toolbar buttons in mini (`!isMini`) since main window is where studying/history/bookmarks live. **Recommend: Library (History/Bookmarks) and PDF import buttons only in main window (`!isMini`), keeping mini overlay compact and uncluttered.** Sentence highlighting itself works in both main & mini (readers follow along in mini too!). Pronunciation editor in SettingsDialog (shared or main-only depending on how Settings opens in mini — check Settings usage in mini; settings button exists in main toolbar, check mini toolbar buttons before adding).
4. **Height sync after UI additions:**
    - Any new collapsible panel must animate/change height cleanly and trigger the ResizeObserver on card root (`page.tsx` observes card root `el` — keep new panels inside observed card element, not portals outside card; History/Bookmarks lists render inline inside card so card height syncs!). Dropdowns/tooltips/select popups use portals (already handled by collision/positioner) — don't put History list in a portal or window height won't grow for it.
5. **Blob URL lifecycle:**
    - When switching tracks/reopening from history, revoke old Blob URLs (`URL.revokeObjectURL`) only when track is evicted/replaced, not on re-render. Currently eviction revokes evicted track URLs — keep pattern.
6. **Cross-platform Windows parity & CI:**
    - Every phase must compile on `windows-latest` (Windows workflow runs `bun run build`, `bun run check:extension`, python kokoro tests, `cargo test --locked`, `bun run package:windows`).
    - Crates to avoid platform surprises: `pdf-extract`/`lopdf` (pure Rust), `mp3lame-encoder` (verify `mp3lame-sys` static build on MSVC in CI early in P6 — do a test `workflow_dispatch` run of Windows installers workflow on a branch before tagging if adding C dependency!), `whatlang` (pure Rust), `atomicwrites` (handles Windows file replace), `hound` (pure Rust).
    - `Cargo.lock` must be updated and committed (`cargo test --locked` runs in CI!).
7. **No native `confirm()`/`alert()` or file dialogs without plugin:**
    - WebKitGTK `window.confirm` can block/look unthemed — use inline two-step confirm buttons inside UI.
    - Add `tauri-plugin-dialog` + `capabilities/default.json` `dialog:allow-open` for PDF open dialog (and keep drag-drop via `onDragDropEvent` — verify `onDragDropEvent` needs `core:window:allow-...`? Drag-drop events are core window events included in `core:default` / `core:event:default`; verify against `src-tauri/gen/schemas/desktop-schema.json` if permission error occurs in WebKit console!).

---

## 12. Phase-by-phase acceptance checklist & definition of done

For every phase:

- All checks green (§2 commands), no new compiler warnings (`cargo check` 0 warnings), `tsc` strict passes for app and extension.
- Unit tests added for core logic and passing (`cargo test --locked`, TS tests via `bun test` if using Bun's built-in test runner — `bun test src/lib/...` works with zero new test deps! Recommend `bun test` for TS sentence/rule helpers and add script `"test:unit": "bun test src/ extension/"` to `package.json`).
- Live checks reported honestly (what was verified on real desktop vs mocked):
    - Desktop audio timing & highlight verified with real Piper or Kokoro synthesis on actual desktop (notify user, restore workspace).
    - Extension verified in real Chrome via CDP with test profile (`google-chrome-stable --user-data-dir=/tmp/...`) and user-visible headful test for speech playback.

Feature-specific acceptance criteria:

- **P1 Extension loading state + player:**
    - Clicking Read / context menu / shortcut immediately (<50 ms) shows static `"Preparing speech…"` with orange dot (no spin/pulse/glow), never plain `"Ready"`.
    - Rapidly triggering Read twice or clicking Stop during Preparing never leaves phantom audio playing or resets new utterance to idle (stale `onerror` ignored via `seq`).
    - Voice saved in `voiceName` is actually used after reload (`pickVoice` honors `voiceName`); `rate` applied from first utterance (no `loadRate` race).
- **P1 Sentence highlighting (both):**
    - Desktop: active sentence span matches audible sentence at 1× and 1.5× speed, after manual seek (slider + click sentence), and after pause/resume; highlight visible in expanded read view and compact sentence bar; card height adjusts with zero empty space and stays anchored in Hyprland; auto-scroll never scrolls page/window awkwardly.
    - Extension: CSS Custom Highlight range highlights current sentence on a standard article page (e.g. Wikipedia test page) and in player transcript; falls back cleanly on non-matching DOM; clears highlight on stop/close.
- **P2 Article reading:**
    - On Wikipedia/news pages (long navbars, sidebars, footers), extracted text contains article body and excludes nav/menu/footer boilerplate (`extractArticle` paragraph count and content inspected via CDP).
    - Clicking `"Read entire article"` in popup or context menu plays from sentence 1 with highlighting + auto-scroll through multiple sentences; failure on `chrome://` or PDF viewer shows friendly message (no silent failure).
- **P3 Floating player + shortcuts:**
    - Drag card to different corners (including after window resize) → stays inside viewport, position persists on next read; minimize pill ↔ expand works; `Alt+P` (or configured command) toggles pause/resume, next/prev sentence commands jump while playing and while paused; custom shortcuts set by user in `chrome://extensions/shortcuts` respected (`chrome.commands.getAll()`).
- **P4 History + Resume + Bookmarks:**
    - Reading 3 different passages creates 3 distinct history entries; repeating identical selection quickly dedups instead of spamming rows; reopening older passage resumes at saved sentence/position (verified `audio.currentTime` and highlighted sentence after reopen).
    - Restart Voltex (`pkill -x voltex`, relaunch) → last passage restored paused at saved position; clicking Play continues without regenerating from scratch if cache/files intact.
    - Adding bookmark at sentence N survives `Clear history` and app restart, and clicking it jumps to sentence N playing. Panel resize keeps floating card bottom anchored with no dead space.
- **P5 Pronunciation editor:**
    - Rule `nginx` → `engine ex` makes Piper and Kokoro pronounce `"nginx"` as `"engine ex"` (verify via generated WAV audio audition or Kokoro phoneme test / non-OOV success), whole-word boundary respected (`nginx.conf` vs `mynginx`), `C++`/`SQL` rules work, per-voice scope applies only to target voice, disabling rule restores original audio, cache invalidated on rule edit, Test button in editor plays result without overwriting main voice settings or clobbering main WAV files.
- **P6 Remaining desktop:**
    - Voice preview plays selected voice from dropdown without changing selected voice or closing dropdown or deleting main audio file; rapid previews cancel cleanly.
    - Text PDF imports and reads page by page with page indicator and auto-advance + next-page prefetch (no `"tts"` job collision); password-protected PDF shows clean error; scanned page shows OCR result or clear guidance; works on Windows CI build.
    - MP3 download writes valid MP3 to Downloads (verify `ffprobe` duration matches WAV within ~0.1s, `file` reports MPEG audio), WAV download unchanged, export progress/cancel works on long passage.
    - Spanish text with a Spanish Piper voice installed → banner suggests that voice (never switches silently); English text → no suggestion; dismissing suggestion for that passage doesn't reappear on every keystroke.
