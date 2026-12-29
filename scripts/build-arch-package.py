"""Build the Voltex Arch package, optionally installing it with Pacman."""

import argparse
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
BUNDLE = ROOT / "src-tauri/target/release/bundle/pacman"
PACKAGE = "voltex"


def run(*args, cwd=ROOT, capture=False):
    return subprocess.run(args, cwd=cwd, check=True, text=True, capture_output=capture)


def prepare_pkgbuild():
    path = BUNDLE / "PKGBUILD"
    content = path.read_text()
    version_match = re.search(r"^pkgver=['\"]?([^'\"]+)['\"]?$", content, re.MULTILINE)
    if not version_match:
        raise RuntimeError("Cannot determine the package version from PKGBUILD.")
    version = version_match.group(1)
    installed = subprocess.run(
        ["pacman", "-Q", PACKAGE], text=True, capture_output=True, check=False
    )
    release = 1
    if installed.returncode == 0:
        installed_version = installed.stdout.strip().split()[-1]
        base, _, pkgrel = installed_version.rpartition("-")
        if base == version and re.fullmatch(r"\d+(?:\.\d+)?", pkgrel):
            release = int(pkgrel.split(".")[0]) + 1

    content, count = re.subn(r"^pkgrel=.*$", f"pkgrel='{release}'", content, flags=re.MULTILINE)
    if count != 1:
        raise RuntimeError("Cannot update pkgrel in PKGBUILD.")

    # Tauri may repeat dependencies already supplied by the bundle configuration.
    def deduplicate(match):
        deps = list(dict.fromkeys(shlex.split(match.group(1))))
        return "depends=(" + " ".join(shlex.quote(dep) for dep in deps) + ")"

    content = re.sub(r"^depends=\((.*)\)$", deduplicate, content, flags=re.MULTILINE)
    # Avoid preserving ownership when building under fakeroot.
    content = content.replace(
        'cp -a "$srcdir/data/." "$pkgdir/"',
        'cp -R --preserve=mode,timestamps,links "$srcdir/data/." "$pkgdir/"',
    )
    path.write_text(content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="install the built package with sudo pacman")
    args = parser.parse_args()
    if not sys.platform.startswith("linux"):
        parser.error("Arch packaging requires Linux.")
    if os.geteuid() == 0:
        parser.error("Run this command as your normal user. It invokes sudo only for installation.")
    for command in ("bun", "makepkg", "pacman"):
        if not shutil.which(command):
            parser.error(f"Required command not found: {command}")
    if args.install and not shutil.which("sudo"):
        parser.error("sudo is required for installation.")

    run("bun", "run", "bundle")
    prepare_pkgbuild()
    # Remove the previous extraction so renamed app files cannot leak into the package.
    run("makepkg", "-f", "--cleanbuild", "--nodeps", cwd=BUNDLE)
    packages = run("makepkg", "--packagelist", cwd=BUNDLE, capture=True).stdout.splitlines()
    candidates = [Path(p) for p in packages if Path(p).name.startswith(PACKAGE + "-")]
    if len(candidates) != 1 or not candidates[0].is_file():
        raise RuntimeError("Could not locate the newly built package.")
    package = candidates[0].resolve()
    print(f"Package ready: {package}", flush=True)
    if args.install:
        run("sudo", "pacman", "-U", "--", str(package))


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
