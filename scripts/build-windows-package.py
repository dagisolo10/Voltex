"""Build Windows installers natively, or an NSIS setup from Linux with cargo-xwin."""

import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = "x86_64-pc-windows-msvc"


def main():
    if sys.platform == "win32":
        command = ["bun", "run", "tauri", "build", "--bundles", "nsis,msi"]
    elif sys.platform.startswith("linux"):
        missing = [tool for tool in ("bun", "rustup", "cargo-xwin", "makensis", "llvm-rc", "lld-link")
                   if not shutil.which(tool)]
        if shutil.which("rustup"):
            installed = subprocess.run(
                ["rustup", "target", "list", "--installed"], capture_output=True, text=True, check=True
            ).stdout.splitlines()
            if TARGET not in installed:
                missing.append(f"Rust target {TARGET}")
        if missing:
            print("Windows cross-build needs the following tools:", ", ".join(missing), file=sys.stderr)
            print("Install cargo-xwin with: cargo install --locked cargo-xwin", file=sys.stderr)
            print(f"Add the Rust target with: rustup target add {TARGET}", file=sys.stderr)
            print("Install NSIS and LLVM/LLD using your Linux distribution's package manager.", file=sys.stderr)
            print("Alternatively, run the Windows installers GitHub Actions workflow.", file=sys.stderr)
            return 1
        # MSI requires WiX on Windows. Override the bundle targets for NSIS.
        config = json.dumps({"bundle": {"targets": ["nsis"]}})
        command = ["bun", "run", "tauri", "build", "--runner", "cargo-xwin", "--target", TARGET, "--config", config]
    else:
        print("Windows packaging is supported on Windows and Linux.", file=sys.stderr)
        return 1

    return subprocess.run(command, cwd=ROOT, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
