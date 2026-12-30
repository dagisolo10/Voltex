# Voltex

An offline desktop reader for Linux and Windows. Paste text, read a selection, or capture text from a screen region with OCR. Choose local Piper or Kokoro voices and listen with a compact player.

## Download

Get the latest installers and extension ZIP from [Voltex Releases](https://github.com/dagisolo10/Voltex/releases/latest).

- **Arch Linux** — download the `.pkg.tar.zst` package.
- **Windows** — download the `-setup.exe` or `.msi` installer when the Windows build finishes.
- **Chrome / Chromium** — download and unzip `voltex-extension-<version>.zip`, then follow [Install the extension](#install-the-extension).

Voice models are installed separately. Follow the platform instructions below.

## Getting started

You need the app **and** a speech engine with voice data. Voice models are downloaded separately and are never included in the packages. Once set up, speech synthesis runs locally.

| Platform   | App package                           | Additional downloads                                   |
| ---------- | ------------------------------------- | ------------------------------------------------------ |
| Arch Linux | `.pkg.tar.zst`, installed with Pacman | Piper and a voice, or Kokoro; OCR and Wayland tools    |
| Windows    | NSIS `-setup.exe` or MSI              | Piper and a voice, or Kokoro; Tesseract for screen OCR |

If you received an installer, use the steps below. To create one from source, see [Build and package](#build-and-package). Windows installers can also be downloaded from a successful [Windows installers workflow](#github-actions) run in the repository's Actions tab.

## Install on Arch Linux

Install the desktop and OCR dependencies.

```sh
sudo pacman -S --needed slurp grim tesseract tesseract-data-eng wl-clipboard libnotify
```

Install the package you built or received. Replace the example filename with the actual file.

```sh
sudo pacman -U ./voltex-0.3.0-1-x86_64.pkg.tar.zst
```

Use your actual package filename, including its version and release. Pacman resolves the dependencies declared by the package. Launch **Voltex** from the app menu or run `voltex`.

### Set up Piper on Linux

Install Python and create the engine environment.

```sh
sudo pacman -S --needed python python-pip curl
python3 -m venv ~/.local/share/piper-venv
~/.local/share/piper-venv/bin/python -m pip install 'piper-tts==1.9.2'
```

Download a matching voice and configuration. This example installs the English (US) Lessac medium voice. Browse [Piper voices](https://huggingface.co/rhasspy/piper-voices) and the [Lessac files](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/lessac/medium) for alternatives.

```sh
model_dir="${XDG_DATA_HOME:-$HOME/.local/share}/com.ayakashi.voltex/models"
base="https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium"
mkdir -p "$model_dir"
curl -fL "$base/en_US-lessac-medium.onnx" -o "$model_dir/en_US-lessac-medium.onnx"
curl -fL "$base/en_US-lessac-medium.onnx.json" -o "$model_dir/en_US-lessac-medium.onnx.json"
```

Restart the app and select **Lessac** in the voice menu. For other voices, keep each `.onnx` file beside its matching `.onnx.json` file in the same models directory. Review each voice's model card for its license.

### Linux shortcuts

On Hyprland, the app registers `Ctrl+Shift+R` while running. Highlight text in another app and press the shortcut to read the selection. If nothing is selected, choose a screen region. Press Escape to cancel capture.

On other Wayland compositors, bind `voltex --trigger-capture` in your compositor's shortcut settings. The app uses `wl-clipboard` for primary selection and `slurp`, `grim` and Tesseract for region OCR. For login startup, add `voltex --background` to your desktop's autostart configuration.

## Install on Windows

1. Run the NSIS `-setup.exe` or MSI installer. Follow the Windows prompts and launch **Voltex** from Start.
2. Install [Python 3.12](https://www.python.org/downloads/windows/) for the speech engine. The Windows Python launcher (`py`) should be available.
3. Open PowerShell and install Piper and its voice using the commands below.

```powershell
$venv = "$env:LOCALAPPDATA\Voltex\piper-venv"
py -3.12 -m venv $venv
& "$venv\Scripts\python.exe" -m pip install "piper-tts==1.9.2"

$models = "$env:APPDATA\com.ayakashi.voltex\models"
$base = "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium"
New-Item -ItemType Directory -Force $models | Out-Null
Invoke-WebRequest "$base/en_US-lessac-medium.onnx" -OutFile "$models\en_US-lessac-medium.onnx"
Invoke-WebRequest "$base/en_US-lessac-medium.onnx.json" -OutFile "$models\en_US-lessac-medium.onnx.json"
```

Restart the app and select **Lessac**. Install additional matching model/configuration pairs in the same folder to add voices.

For screen-region OCR, install [Tesseract for Windows](https://github.com/UB-Mannheim/tesseract/wiki) with English language data. The app checks the system PATH and the standard Tesseract-OCR installation folder in Program Files. Windows selection reading uses UI Automation. If an app does not expose selected text, use region capture instead.

The app uses Microsoft Edge WebView2. See the [WebView2 runtime page](https://developer.microsoft.com/microsoft-edge/webview2/) if the runtime is missing.

## Use the reader

1. Choose a voice in the dropdown on the player card.
2. Open the input drawer with the bottom chevron, type or paste text, then select **Read**. Close the drawer to return to the compact player.
3. Use the screen or selection buttons on the card to read content from another application. The default global shortcut is `Ctrl+Shift+R`.
4. Use the playback controls to pause, restart, stop, move between passages, repeat, adjust volume or change the labeled playback speed. The waveform responds to the generated audio.
5. Use the download button to save a WAV file to Downloads. The settings button lets you change the capture shortcut.

The app can remain in the background after its main window closes. Close the mini player to dismiss it.

## Reading features

The desktop reader highlights the active sentence and supports reading history, bookmarks, PDF pages, pronunciation rules, language-based voice suggestions, and WAV or MP3 export. Open Settings to manage pronunciation rules and voice previews.

## Browser extension (Chrome / Chromium)

The Chrome MV3 extension (`extension/`) adds in-browser selection reading: a right-click **Read selection with Voltex** menu item, a `Ctrl+Shift+Y` selection shortcut, an article shortcut, a toolbar popup, and a floating in-page player with sentence navigation, voice favorites, and playback speed.

The extension is standalone: it speaks with the browser's built-in voices (`speechSynthesis`), not the desktop app's Piper/Kokoro engines, and does not require Voltex to be running.

### Install the extension

Option A — from a GitHub release:

1. Download `voltex-extension-<version>.zip` from the release and unzip it to a folder you will keep (do not delete the folder after loading).
2. Open `chrome://extensions` in Chrome, Brave, Edge or another Chromium browser and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder (the one containing `manifest.json`).

Option B — from source:

```sh
bun install
bun run check:extension
bun run build:extension
```

Then load `dist-extension/` with **Load unpacked** as above. After rebuilding or replacing the files, click the **Reload** icon on the extension card at `chrome://extensions`. The extension is not currently listed on the Chrome Web Store, so Chrome may show its standard developer-mode notice at startup.

## Optional Kokoro voices

Kokoro provides additional English voices, including Heart, Bella, Nicole, Emma, George and Lewis. Install the [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx) Python runtime and download the [Kokoro model bundle](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2). The bundle is large and remains on your machine. Listen to [voice samples](https://k2-fsa.github.io/sherpa/onnx/tts/all/Chinese-English/kokoro-multi-lang-v1_0.html) before downloading.

On Linux

```sh
python3 -m venv ~/.local/share/kokoro-venv
~/.local/share/kokoro-venv/bin/python -m pip install sherpa-onnx espeakng-loader
model_dir="${XDG_DATA_HOME:-$HOME/.local/share}/com.ayakashi.voltex/models"
mkdir -p "$model_dir"
curl -fL https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2 -o /tmp/kokoro-multi-lang-v1_0.tar.bz2
tar -xjf /tmp/kokoro-multi-lang-v1_0.tar.bz2 -C "$model_dir"
```

On Windows PowerShell

```powershell
$venv = "$env:LOCALAPPDATA\Voltex\kokoro-venv"
py -3.12 -m venv $venv
& "$venv\Scripts\python.exe" -m pip install sherpa-onnx espeakng-loader
$models = "$env:APPDATA\com.ayakashi.voltex\models"
New-Item -ItemType Directory -Force $models | Out-Null
Invoke-WebRequest "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2" -OutFile "$env:TEMP\kokoro.tar.bz2"
tar -xjf "$env:TEMP\kokoro.tar.bz2" -C $models
```

Kokoro uses eSpeak NG to pronounce words missing from its built-in dictionary. If you already installed Kokoro, run the corresponding pip command above again to add the pronunciation helper.

After extraction, the models folder should contain `kokoro-multi-lang-v1_0` with `model.onnx`, `voices.bin` and the other model data. Restart Voltex and choose a Kokoro voice in the player.

## Build and package

For development, install [Bun](https://bun.sh/), [Rust and rustup](https://rustup.rs/), Python and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). On Linux, install GTK 3 and WebKitGTK 4.1 development dependencies as described by Tauri. On Windows, install the Visual Studio C++ build tools and WebView2.

From the project directory

```sh
bun install
bun run tauri dev
```

### Arch package

Install Arch's `base-devel` tools and Pacman first. Run as your normal user.

```sh
bun run package:arch
```

The package is written to `src-tauri/target/release/bundle/pacman/`. To build without installing on either supported platform, use `bun run package:desktop`. To build and install or update on Arch in one step

```sh
bun run update
```

This invokes `sudo pacman -U` for installation and may ask for your password. Restart the app after updating. The helper increases the package release when rebuilding the same version.

### Windows installers

On Windows, run

```powershell
bun run package:windows
```

The NSIS setup is in `src-tauri/target/release/bundle/nsis/` and the MSI is in `src-tauri/target/release/bundle/msi/`. `bun run update` builds and opens the NSIS installer.

From Linux, `bun run package:windows` can cross-build a 64-bit NSIS setup. Install NSIS, LLVM/LLD and the MSVC Rust target, plus cargo-xwin. See [Tauri's Windows cross-build guide](https://v2.tauri.app/distribute/windows-installer/#build-windows-apps-on-linux-and-macos) for platform prerequisites.

```sh
cargo install --locked cargo-xwin
rustup target add x86_64-pc-windows-msvc
bun run package:windows
```

The cross-built setup goes under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. MSI builds require Windows. The helper reports missing tools before starting.

### GitHub Actions

Pushing a tag starting with `v` (for example `git tag v0.2.0 && git push origin v0.2.0`) runs the **Windows installers** workflow and automatically uploads the NSIS `-setup.exe` and `.msi` installers to the GitHub release for that tag.

For a manual test build, open **Actions → Windows installers → Run workflow**. After a successful run, download the `voltex-windows` artifact from the run's summary. See [GitHub's workflow instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).

### Checks

```sh
bun run build
cd src-tauri
cargo test
```

Some speech tests need a local Piper installation and model. Windows packaging should be tested on Windows before distributing an installer.

## Troubleshooting and local data

- **No voice appears:** put the model and matching configuration in the app's `models` folder, then restart. Linux uses `~/.local/share/com.ayakashi.voltex/models` by default. Windows uses `%APPDATA%\com.ayakashi.voltex\models`.
- **Piper is missing:** install it in the environment shown above. Custom installations can set `PIPER_BIN` and `PIPER_MODEL_PATH` before first launch. Existing settings are retained.
- **Screen capture fails:** check the OCR tools and English data. On Windows, verify Tesseract is installed. On Linux, verify the session uses Wayland and the capture tools are available.
- **Shortcut does nothing:** ensure the background app is running and the shortcut is not already assigned to another application.
- **Audio cache:** synthesized chunks are cached locally in `speech-cache` under the app data directory, capped at approximately 256 MiB. Stop the app before deleting this folder to clear it. Playback speed does not require regenerating speech.

Voice models have their own licenses. Review the model cards before redistribution. Keep ONNX files outside Git and application packages.
