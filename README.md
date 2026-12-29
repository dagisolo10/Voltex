# Reading Assistant

An offline Linux desktop reader with Piper and optional Kokoro voices. Type or paste a passage, read the current Wayland primary selection, or select a screen region for OCR. The independent mini player can stay above other windows while the main window is hidden.

## Requirements

- Linux with a Wayland session. Global shortcuts use Hyprland's Lua interface.
- Piper and a matching `.onnx` voice model and `.onnx.json` configuration.
- For screen reading, install `slurp`, `grim`, `tesseract` and the English language data.
- For primary selection, install `wl-clipboard`. Desktop notifications use `notify-send` from `libnotify`.
- Building requires Rust, Bun, Tauri's Linux prerequisites, GTK 3 and WebKitGTK 4.1.

## Run from source

```sh
bun install
bun run tauri dev
```

Voice setup uses local files. Defaults can be supplied through `PIPER_BIN` and `PIPER_MODEL_PATH`. On first launch the app also looks for the default Mike model in the project’s ignored `models` folder and Downloads, and copies it into the app data directory when available. Keep model files out of Git and install them separately.

## Using the reader

- The window contains a single compact player card. Use the bottom chevron to open or close the text input. The window follows the card height.
- Choose a voice from the dropdown at the top of the card. Changes are saved for subsequent speech.
- The default global shortcut is Ctrl+Shift+R. Highlight text in another application and trigger the shortcut to read the primary selection. With no selection, the shortcut opens the region selector. Escape cancels selection.
- The card also provides explicit region capture, selection reading and settings for the capture shortcut.
- Use the player controls for playback, restart, previous/next passages, stop, repeat, volume, the labeled speed selector and WAV export to Downloads. The equalizer follows the generated speech waveform.
- Closing the main window leaves the background reader running. Closing the mini player dismisses that window.

## Speech cache

Generated speech is cached locally by sentence or bounded text chunk in the app data directory’s `speech-cache` folder. Repeated chunks can skip synthesis. Keys include the text and a fingerprint of the Piper executable, model and configuration. Playback speed is a player setting and does not require new synthesis. The cache is capped at approximately 256 MiB and older entries are removed first. Delete the folder while the app is stopped to clear it.

## Build and package

From the project directory, run

```sh
bun run update
```

This builds the app, creates an Arch package and installs it with Pacman. Run it as your normal user. The command asks for your password only when installation begins. Restart Reading Assistant after updating.

To build the package without installing it, run

```sh
bun run package:arch
```

The package is saved in `src-tauri/target/release/bundle/pacman/`. The package helper requires Python, Bun, makepkg and Pacman. It increments the package release when the same app version is installed. Voice models stay outside the package.

For development checks, run

```sh
bun run build
cd src-tauri && cargo test
```

For login startup, add `reading-assistant --background` to your Hyprland autostart configuration. The app registers its shortcut when running.

## Optional Kokoro voices

Kokoro v1.0 offers 28 American and British English speakers. Try Heart, Bella,
Nicole, Emma, George or Lewis in the voice selector on the card. The app uses the local Sherpa-ONNX
Python runtime and the `kokoro-multi-lang-v1_0` model bundle. Piper remains
available without this setup.

Install a compatible Python environment and Sherpa-ONNX, for example with uv.

```sh
uv venv --python 3.12 ~/.local/share/kokoro-venv
uv pip install --python ~/.local/share/kokoro-venv/bin/python sherpa-onnx
```

Download and extract the model separately. It is several hundred megabytes and
must stay outside Git and the application package.

```sh
mkdir -p ~/.local/share/com.ayakashi.readingassistant/models
curl -fL -o /tmp/kokoro-multi-lang-v1_0.tar.bz2 \
  https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2
tar -xjf /tmp/kokoro-multi-lang-v1_0.tar.bz2 \
  -C ~/.local/share/com.ayakashi.readingassistant/models
```

Choose any **Kokoro** voice from the card’s voice selector. The default paths above are used automatically.
The model and runtime are used offline after installation. See the
[Sherpa-ONNX model documentation](https://k2-fsa.github.io/sherpa/onnx/tts/all/Chinese-English/kokoro-multi-lang-v1_0.html)
for samples and speaker IDs.
