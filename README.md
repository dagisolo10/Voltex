# Reading Assistant

An offline Linux desktop reader powered by Piper. Type or paste a passage, read the current Wayland primary selection, or select a screen region for OCR. The independent mini player can stay above other windows while the main window is hidden.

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

Set the Piper executable and model in Settings. Defaults can be supplied through `PIPER_BIN` and `PIPER_MODEL_PATH`. On first launch the app also looks for the default Mike model in the project’s ignored `models` folder and Downloads, and copies it into the app data directory when available. Keep model files out of Git and install them separately.

## Using the reader

- Open the main window to edit text. Use the bottom chevron to show or hide the input drawer.
- The default global shortcut is Ctrl+Shift+R. Highlight text in another application and trigger the shortcut to read the primary selection. With no selection, the shortcut opens the region selector. Escape cancels selection.
- The mini toolbar also provides explicit region capture, selection reading, opening the full window and dismissal.
- Use the player controls for playback, restart, previous/next passages, stop, repeat, volume, speed and WAV export to Downloads. Speed and export are icon buttons. The equalizer follows the generated speech waveform.
- Closing the main window leaves the background reader running. Closing the mini player dismisses that window.

## Speech cache

Generated speech is cached locally by sentence or bounded text chunk in the app data directory’s `speech-cache` folder. Repeated chunks can skip synthesis. Keys include the text and a fingerprint of the Piper executable, model and configuration. Playback speed is a player setting and does not require new synthesis. The cache is capped at approximately 256 MiB and older entries are removed first. Delete the folder while the app is stopped to clear it.

## Build and package

```sh
bun run build
cd src-tauri && cargo test
```

From the repository root, build the Arch package with

```sh
bun run tauri build --bundles pacman
```

The Tauri bundler creates a local archive and PKGBUILD in `src-tauri/target/release/bundle/pacman/`. To create the installable package, run `makepkg -f --nodeps` in that directory as your normal user. If the generated PKGBUILD repeats GTK dependencies, remove the duplicates first. On filesystems that reject ownership preservation under fakeroot, change `cp -a` in its package function to `cp -R --preserve=mode,timestamps,links`. Install the resulting file with `sudo pacman -U /absolute/path/to/reading-assistant-0.1.0-1-x86_64.pkg.tar.zst`. The package excludes voice models. Configure Piper and its model before reading.

For login startup, add `reading-assistant --background` to your Hyprland autostart configuration. The app registers its shortcut when running.
