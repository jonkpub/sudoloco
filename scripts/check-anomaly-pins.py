#!/usr/bin/env python3
"""Verify Anomaly stack dependency pin invariants.

Checks Cargo.toml and Cargo.lock for:
  1. Every anomalyco/rune crate in Cargo.lock shares the exact same git rev.
  2. anomalyco/psychoscript is pinned to an exact git rev (no floating branch).
  3. wasm-bindgen in Cargo.lock matches the exact `=X.Y.Z` pin in Cargo.toml.

Exits 0 with a summary on success, non-zero with exact drift details on failure.
"""

from __future__ import annotations

import re
import sys
import tomllib
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent.parent
CARGO_TOML = ROOT / "Cargo.toml"
CARGO_LOCK = ROOT / "Cargo.lock"

RUNES = {"https://github.com/anomalyco/rune"}
PSYCHOSCRIPT = {"https://github.com/anomalyco/psychoscript"}
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
EXACT_VERSION_RE = re.compile(r"^=\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")


def normalize_repo(url: str) -> str:
    url = url.strip().lower().rstrip("/")
    if url.endswith(".git"):
        url = url[:-4]
    return url


def parse_git_source(source: str) -> tuple[str, dict[str, list[str]], str]:
    """Parse a Cargo.lock git source into (repo_url, query_params, fragment)."""
    raw = source[len("git+") :] if source.startswith("git+") else source
    parts = urlsplit(raw)
    query = parse_qs(parts.query)
    repo = f"{parts.scheme}://{parts.netloc}{parts.path}"
    return normalize_repo(repo), query, parts.fragment


def walk_dep_specs(table: dict, prefix: str = ""):
    """Yield (dotted_key_path, spec) for dependency specs with a `git` key."""
    for key, value in table.items():
        path = f"{prefix}.{key}" if prefix else key
        if isinstance(value, dict):
            if isinstance(value.get("git"), str):
                yield path, value
            else:
                yield from walk_dep_specs(value, path)


def check_lock_git_deps(lock: dict, errors: list[str], summary: list[str]) -> dict[str, str]:
    """Validate lockfile git pins; return {repo_url: rev} for anomalyco pins."""
    rune_crates: list[tuple[str, str, str]] = []  # (name, source, rev)
    psycho_crates: list[tuple[str, str, str]] = []
    pins: dict[str, str] = {}

    for pkg in lock.get("package", []):
        source = pkg.get("source", "")
        if not isinstance(source, str) or not source.startswith("git+"):
            continue
        repo, query, fragment = parse_git_source(source)
        name = pkg.get("name", "<unknown>")
        is_rune = repo in RUNES
        is_psycho = repo in PSYCHOSCRIPT
        if not (is_rune or is_psycho):
            continue

        revs = query.get("rev", [])
        if len(revs) != 1 or not COMMIT_RE.fullmatch(revs[0]):
            subject = "anomalyco/rune" if is_rune else "anomalyco/psychoscript"
            detail = f"{name}: {subject} must be pinned with ?rev=<40-char commit>, got source {source!r}"
            if query.get("branch"):
                detail += f" (floating branch {query['branch'][0]!r})"
            if query.get("tag"):
                detail += f" (floating tag {query['tag'][0]!r})"
            errors.append(detail)
            continue

        rev = revs[0]
        if fragment and fragment != rev:
            errors.append(
                f"{name}: lockfile fragment rev {fragment!r} does not match ?rev={rev!r}"
            )
        if is_rune:
            rune_crates.append((name, source, rev))
            pins.setdefault(repo, rev)
        else:
            psycho_crates.append((name, source, rev))
            pins.setdefault(repo, rev)

    if not rune_crates:
        errors.append("Cargo.lock has no pinned anomalyco/rune crates")
    else:
        by_rev: dict[str, list[str]] = {}
        for name, _source, rev in rune_crates:
            by_rev.setdefault(rev, []).append(name)
        if len(by_rev) > 1:
            details = "; ".join(
                f"{rev}: {', '.join(sorted(names))}" for rev, names in sorted(by_rev.items())
            )
            errors.append(
                f"anomalyco/rune crates use split revisions in Cargo.lock ({len(by_rev)} distinct revs): {details}"
            )
        else:
            rev = next(iter(by_rev))
            summary.append(f"rune: {len(rune_crates)} crates at rev {rev}")

    if not psycho_crates:
        errors.append("Cargo.lock has no pinned anomalyco/psychoscript crate")
    else:
        revs = {rev for _name, _source, rev in psycho_crates}
        if len(revs) > 1:
            details = ", ".join(
                f"{name}@{rev}" for name, _source, rev in sorted(psycho_crates)
            )
            errors.append(
                f"anomalyco/psychoscript crates use split revisions in Cargo.lock: {details}"
            )
        else:
            rev = next(iter(revs))
            summary.append(f"psychoscript: {len(psycho_crates)} crate(s) at rev {rev}")

    return pins


def check_manifest_git_deps(manifest: dict, lock_pins: dict[str, str], errors: list[str]) -> None:
    """Verify Cargo.toml anomalyco git deps use exact revs matching the lockfile."""
    manifest_revs: dict[str, dict[str, str]] = {url: {} for url in RUNES | PSYCHOSCRIPT}
    seen: dict[str, int] = {}

    for path, spec in walk_dep_specs(manifest):
        repo = normalize_repo(spec["git"])
        if repo not in RUNES and repo not in PSYCHOSCRIPT:
            continue
        subject = "anomalyco/rune" if repo in RUNES else "anomalyco/psychoscript"
        seen[repo] = seen.get(repo, 0) + 1
        if "branch" in spec or "tag" in spec:
            errors.append(
                f"Cargo.toml {path}: {subject} uses floating {('branch' if 'branch' in spec else 'tag')} "
                f"instead of an exact rev"
            )
        rev = spec.get("rev")
        if not isinstance(rev, str) or not COMMIT_RE.fullmatch(rev):
            errors.append(
                f"Cargo.toml {path}: {subject} must set rev to a full 40-char commit, got {rev!r}"
            )
            continue
        manifest_revs[repo][path] = rev

    for repo, subject in [(url, "anomalyco/rune") for url in RUNES] + [
        (url, "anomalyco/psychoscript") for url in PSYCHOSCRIPT
    ]:
        if seen.get(repo, 0) == 0:
            errors.append(f"Cargo.toml does not declare any {subject} dependency")
            continue
        revs = set(manifest_revs[repo].values())
        if len(revs) > 1:
            details = "; ".join(f"{path}={rev}" for path, rev in sorted(manifest_revs[repo].items()))
            errors.append(f"Cargo.toml {subject} dependencies use split revs: {details}")
        lock_rev = lock_pins.get(repo)
        if lock_rev and revs and revs != {lock_rev}:
            details = "; ".join(f"{path}={rev}" for path, rev in sorted(manifest_revs[repo].items()))
            errors.append(
                f"Cargo.toml {subject} rev does not match Cargo.lock ({lock_rev}): {details}"
            )


def find_wasm_bindgen_pin(manifest: dict) -> tuple[str | None, str | None]:
    """Return (version, path) for the wasm-bindgen Cargo.toml pin."""
    found: list[tuple[str, str]] = []

    def scan(table: dict, prefix: str = "") -> None:
        for key, value in table.items():
            path = f"{prefix}.{key}" if prefix else key
            if isinstance(value, dict):
                if key == "wasm-bindgen" and isinstance(value.get("version"), str):
                    found.append((path, value["version"]))
                else:
                    scan(value, path)
            elif key == "wasm-bindgen" and isinstance(value, str):
                found.append((path, value))

    scan(manifest)
    workspace_dep = manifest.get("workspace", {}).get("dependencies", {})
    if "wasm-bindgen" in workspace_dep and isinstance(workspace_dep["wasm-bindgen"], str):
        return workspace_dep["wasm-bindgen"], "workspace.dependencies.wasm-bindgen"
    if found:
        return found[0][1], found[0][0]
    return None, None


def check_wasm_bindgen(manifest: dict, lock: dict, errors: list[str], summary: list[str]) -> None:
    pin, pin_path = find_wasm_bindgen_pin(manifest)
    if pin is None:
        errors.append("Cargo.toml has no wasm-bindgen dependency pin")
        return
    if not EXACT_VERSION_RE.fullmatch(pin):
        errors.append(
            f"Cargo.toml {pin_path}: wasm-bindgen must use an exact =X.Y.Z pin, got {pin!r}"
        )
        return
    expected = pin[len("=") :]
    versions = [
        pkg.get("version", "")
        for pkg in lock.get("package", [])
        if pkg.get("name") == "wasm-bindgen"
    ]
    if not versions:
        errors.append("Cargo.lock has no wasm-bindgen package")
        return
    if versions != [expected]:
        errors.append(
            f"wasm-bindgen drift: Cargo.toml {pin_path} pins {pin!r} but Cargo.lock has "
            f"{', '.join(repr(v) for v in sorted(set(versions)))}"
        )
        return
    summary.append(f"wasm-bindgen: {expected} (matches Cargo.toml {pin})")


def check_nested_mesh_blob_pins(
    root_lock_pins: dict[str, str], errors: list[str], summary: list[str]
) -> None:
    """Verify nested scripts/mesh/blob Cargo.toml and Cargo.lock match root psychoscript rev."""
    blob_manifest_path = ROOT / "scripts" / "mesh" / "blob" / "Cargo.toml"
    blob_lock_path = ROOT / "scripts" / "mesh" / "blob" / "Cargo.lock"
    if not blob_manifest_path.exists() and not blob_lock_path.exists():
        return
    expected_rev = next((root_lock_pins.get(url) for url in PSYCHOSCRIPT if url in root_lock_pins), None)
    try:
        blob_manifest = tomllib.loads(blob_manifest_path.read_text(encoding="utf-8"))
        blob_lock = tomllib.loads(blob_lock_path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as exc:
        errors.append(f"scripts/mesh/blob: failed to read manifest/lockfile: {exc}")
        return

    manifest_revs: list[str] = []
    for path, spec in walk_dep_specs(blob_manifest):
        repo = normalize_repo(spec["git"])
        if repo not in PSYCHOSCRIPT:
            continue
        rev = spec.get("rev")
        if not isinstance(rev, str) or not COMMIT_RE.fullmatch(rev):
            errors.append(
                f"scripts/mesh/blob/Cargo.toml {path}: anomalyco/psychoscript must pin a 40-char rev, got {rev!r}"
            )
            continue
        manifest_revs.append(rev)
        if expected_rev and rev != expected_rev:
            errors.append(
                f"scripts/mesh/blob/Cargo.toml {path}: psychoscript rev {rev} drifts from root ({expected_rev})"
            )

    lock_revs: set[str] = set()
    for pkg in blob_lock.get("package", []):
        source = pkg.get("source", "")
        if not isinstance(source, str) or not source.startswith("git+"):
            continue
        repo, query, fragment = parse_git_source(source)
        if repo not in PSYCHOSCRIPT:
            continue
        revs = query.get("rev", [])
        if len(revs) != 1 or not COMMIT_RE.fullmatch(revs[0]):
            errors.append(
                f"scripts/mesh/blob/Cargo.lock {pkg.get('name', '<unknown>')}: invalid psychoscript pin {source!r}"
            )
            continue
        rev = revs[0]
        if fragment and fragment != rev:
            errors.append(
                f"scripts/mesh/blob/Cargo.lock {pkg.get('name', '<unknown>')}: fragment {fragment!r} != rev {rev!r}"
            )
        lock_revs.add(rev)
        if expected_rev and rev != expected_rev:
            errors.append(
                f"scripts/mesh/blob/Cargo.lock: psychoscript rev {rev} drifts from root ({expected_rev})"
            )

    if not manifest_revs or not lock_revs:
        errors.append("scripts/mesh/blob: missing pinned anomalyco/psychoscript entry")
    elif len(lock_revs) == 1:
        summary.append(f"scripts/mesh/blob psychoscript: matches root rev {next(iter(lock_revs))}")


def main() -> int:
    errors: list[str] = []
    summary: list[str] = []

    try:
        manifest = tomllib.loads(CARGO_TOML.read_text(encoding="utf-8"))
    except OSError as exc:
        print(f"ERROR: cannot read {CARGO_TOML}: {exc}", file=sys.stderr)
        return 1
    except tomllib.TOMLDecodeError as exc:
        print(f"ERROR: invalid TOML in {CARGO_TOML}: {exc}", file=sys.stderr)
        return 1

    try:
        lock = tomllib.loads(CARGO_LOCK.read_text(encoding="utf-8"))
    except OSError as exc:
        print(f"ERROR: cannot read {CARGO_LOCK}: {exc}", file=sys.stderr)
        return 1
    except tomllib.TOMLDecodeError as exc:
        print(f"ERROR: invalid TOML in {CARGO_LOCK}: {exc}", file=sys.stderr)
        return 1

    lock_pins = check_lock_git_deps(lock, errors, summary)
    check_manifest_git_deps(manifest, lock_pins, errors)
    check_wasm_bindgen(manifest, lock, errors, summary)
    check_nested_mesh_blob_pins(lock_pins, errors, summary)

    if errors:
        print("Anomaly pin check FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("Anomaly pin check passed:")
    for line in summary:
        print(f"  - {line}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
