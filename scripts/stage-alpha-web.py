#!/usr/bin/env python3
"""Finalize an isolated, foreground-only PWA in the build's staging directory."""
from pathlib import Path
import json
import re
import sys


def finalize(root):
    index = root / "index.html"
    html = index.read_text()
    if html.count('<html lang="en">') != 1:
        raise ValueError("could not mark the alpha shell")
    summary = "Review sudo requests from macOS or Linux on your phone. Approve with a passkey, reply or decline."
    html = html.replace('<html lang="en">', '<html lang="en" data-profile="alpha">')
    html = html.replace("<title>sudoloco</title>", "<title>SudoLoco Alpha</title>")
    html = html.replace('name="apple-mobile-web-app-title" content="sudoloco"',
                        'name="apple-mobile-web-app-title" content="SudoLoco Alpha"')
    html, count = re.subn(r'<meta name="description" content="[^"]*">', f'<meta name="description" content="{summary}">', html)
    if count != 1:
        raise ValueError("unexpected app metadata")
    index.write_text(html)
    manifest = root / "manifest.webmanifest"
    meta = json.loads(manifest.read_text())
    meta.update(id="/sudoloco-alpha/", name="SudoLoco Alpha", short_name="SudoLoco", description=summary)
    manifest.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
    static_files = {p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()}
    required = {"app.js", "app_bg.wasm", "index.html", "manifest.webmanifest", "sw.js",
                "bridge.js", "jsQR.js", "jsQR.LICENSE", "favicon.ico"}
    extra = {name for name in static_files - required
             if not re.fullmatch(r"(?:favicon|icon|apple-touch-icon)[\w-]*\.png|snippets/[\w./-]+\.js", name)}
    if required - static_files or extra:
        raise ValueError(f"unexpected alpha bundle: missing {required - static_files}, extra {extra}")
    # Precache the exact generated files. Web Push and signaling are absent.
    shell = ["./"] + ["./" + name for name in sorted(static_files - {"sw.js", "jsQR.LICENSE"})]
    worker = root / "sw.js"
    src = worker.read_text()
    if src.count("const SHELL = [];") != 1 or "sudoloco-alpha-v0.2.2" not in src:
        raise ValueError("expected the foreground-only alpha service worker")
    worker.write_text(src.replace("const SHELL = [];", "const SHELL = " + json.dumps(shell) + ";"))


if __name__ == "__main__":
    finalize(Path(sys.argv[1]))
