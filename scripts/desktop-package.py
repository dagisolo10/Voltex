"""Build or install the package for the current desktop OS."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent.parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true")
    args = parser.parse_args()

    if sys.platform.startswith("linux"):
        command = [sys.executable, str(ROOT / "scripts/build-arch-package.py")]
        if args.install:
            command.append("--install")
        subprocess.run(command, cwd=ROOT, check=True)
        return

    if sys.platform != "win32":
        parser.error("Packaging is supported on Arch Linux and Windows.")

    started = time.time()
    subprocess.run(["bun", "run", "bundle"], cwd=ROOT, check=True, shell=False)
    version = json.loads((ROOT / "package.json").read_text())["version"]
    folder = ROOT / "src-tauri/target/release/bundle/nsis"
    installers = [
        path for path in folder.glob(f"*_{version}_*-setup.exe")
        if path.stat().st_mtime >= started - 2
    ]
    if not installers:
        raise RuntimeError(f"No newly built NSIS installer found in {folder}.")
    installer = max(installers, key=lambda path: path.stat().st_mtime)
    print(f"Installer ready: {installer}", flush=True)
    if args.install:
        # Windows displays the normal installer UI and any elevation prompt.
        import os
        os.startfile(str(installer))


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
