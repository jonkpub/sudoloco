# Progress Handbook (`docs/progress/`)

The local progress handbook reads [`status.json`](status.json) and is validated and published by [`scripts/publish-handbook.py`](../../scripts/publish-handbook.py).

## Schema & Rules

- **Allowlisted files:** `scripts/publish-handbook.py` checks that `status.json`, `style.css`, `site.js`, and `index.html` are regular non-symlink files before publishing.
- **Requirements register:** `requirements` must list `FR-001` through `FR-040` in order (`P0` for `FR-001`..`FR-023`, `P1` for `FR-024`..`FR-034`, `P2` for `FR-035`..`FR-040`), with unique IDs across `requirements`, `checks`, and `milestones`.
- **Entry fields & states:** every item in `requirements`, `checks`, and `milestones` must use `state` in `verified | partial | blocked | planned`, include non-empty `title`, `evidence`, and `accept`, and link only to existing `checks/<id>` entries. Only mark an item `verified` when its full stated behavior has been exercised against the real target runtime/device.
- **Append-only history:** `changes` entries must carry timezone-aware ISO timestamps sorted newest-first and valid `refs` (`goals/<id>`, `checks/<id>`, `plan/<id>`). Publishing rejects missing previously published `changes` IDs or silent edits to `requirements`, `milestones`, or `checks` without a new change entry.

## Validate & Publish

Run from the repository root:

```bash
# Schema check only (no writes)
python3 scripts/publish-handbook.py --check

# Append a dated change and publish atomically to ~/.local/share/sudoloco/handbook
python3 scripts/publish-handbook.py \
  --title "$TITLE" \
  --note "$RESULT" \
  --ref checks/<check-id> \
  --ref goals/FR-011
```

If you serve `~/.local/share/sudoloco/handbook` locally or over a private tailnet proxy, confirm the new entry, linked evidence, and `publishedAt` timestamp on the served page.

## Privacy Gate

Never record live pairing invitations, owner endpoints, personal usernames or home paths, private Tailscale hostnames (`host.example.ts.net` only), personal Worker subdomains (`<hub>.workers.dev` only), access tokens, private shell transcripts, or signed URLs in `status.json`.
