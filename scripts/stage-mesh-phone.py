#!/usr/bin/env python3
"""Stage a release built by scripts/build-web.sh for the mesh Worker's /app/ route."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil


def stage(source, assets):
    if not source.is_dir() or not assets.is_dir():
        raise ValueError("Provide the release directory and the mesh Worker assets directory.")
    destination = assets / "app"
    if destination.is_symlink() or destination.resolve().is_relative_to(source.resolve()):
        raise ValueError("Invalid destination")
    manifest = json.loads((source / "manifest.webmanifest").read_text())
    worker = (source / "sw.js").read_text()
    bridge = (source / "bridge.js").read_text()
    if "reviewTasks" not in bridge or "startsWith('/v1/')" not in worker:
        raise ValueError("Build the Tasks PWA before staging.")
    if b"https://guest.invalid/" in (source / "app_bg.wasm").read_bytes():
        raise ValueError("The embedded demo build is not an installable mesh client.")
    # Keep the original paired-host PWA identity and installed storage untouched.
    manifest.update(id="/app/", scope="./", start_url="./")
    payload = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
    fingerprint = hashlib.sha256((worker + payload).encode()).hexdigest()[:16]
    worker, count = re.subn(r"const CACHE = 'sudoloco-[0-9a-f]+';",
                            f"const CACHE = 'mesh-app-{fingerprint}';", worker)
    if count != 1:
        raise ValueError("Expected a versioned release service worker.")
    worker = worker.replace("k.startsWith('sudoloco-')", "k.startsWith('mesh-app-')")
    worker = worker.replace("if (url.pathname.startsWith('/api/')", "if (url.pathname.startsWith('/app/machine/') || url.pathname.startsWith('/api/')")
    destination.mkdir(exist_ok=True)
    for path in source.rglob("*"):
        if path.is_symlink() or not path.is_file():
            continue
        item = path.relative_to(source)
        if (item.parts[0] == "snippets" and path.suffix == ".js") or (
            len(item.parts) == 1 and (path.name in {
                "index.html", "app.js", "app_bg.wasm", "bridge.js", "jsQR.js", "jsQR.LICENSE",
                "favicon.ico",
            } or re.fullmatch(r"(apple-touch-icon|icon|favicon)(-[0-9]+x[0-9]+)?(-maskable)?\.png", path.name))
        ):
            target = destination / path.relative_to(source)
            if not target.resolve().is_relative_to(destination.resolve()):
                raise ValueError("Unexpected link in release destination.")
            target.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(path, target)
    index = destination / "index.html"
    index.write_text(index.read_text().replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="sudoloco-mesh" content="preview">', 1))
    public = Path(__file__).resolve().parents[1] / "worker/mesh/volumes/public"
    machine = destination / "machine"
    if machine.is_symlink():
        raise ValueError("Unexpected link for machine assets.")
    if machine.exists():
        shutil.rmtree(machine)
    shutil.copytree(public / "machine", machine)
    (machine / "manifest.webmanifest").unlink()
    mobile = machine / "index.html"
    mobile.write_text(mobile.read_text().replace('href="./manifest.webmanifest"', 'href="../manifest.webmanifest"')
                      .replace('../?tasks=1','../').replace('Back to Tasks','Back to Activity'))
    (destination / "manifest.webmanifest").write_text(payload)
    (destination / "sw.js").write_text(worker)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument("assets", type=Path)
    args = parser.parse_args()
    stage(args.release, args.assets)
