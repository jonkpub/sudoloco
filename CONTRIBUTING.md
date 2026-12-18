# Contributing to SudoLoco

SudoLoco is a security-critical system spanning privileged host PAM hooks, direct P2P `iroh` channels, a browser/PWA client, a macOS AppKit host, and Cloudflare Workers. Keep pull requests focused, small, and empirically verified.

For pinned toolchains, build commands, targeted test filters, CI parity, diagnostics, and release runbooks, see [HACKING.md](HACKING.md). For what the system enforces today, see [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md), and [docs/BRAND-VOCAB.md](docs/BRAND-VOCAB.md).

## Core Rule: You Must Understand Your Code

You are responsible for every line in your pull request. Before opening a PR, make sure you can clearly explain:

- **Why** the change works and how it behaves on failure or timeout paths.
- **Which trust boundary** it touches (`pam.sock`, 3-lane `iroh` ALPNs, Cloudflare Hub zero-knowledge boundary, or Mesh worker auth).
- **What empirical verification** proved the fix against the real runtime rather than an assumption.

Drive-by refactors outside your PR's scope, unexplained generated diffs, and blind golden/snapshot/ceiling updates to silence failing checks will be rejected.

## AI Assistance & Verification Policy

AI coding assistants are welcome when used with engineering discipline:

1. **Disclose substantive AI usage** in the PR description (tool and scope).
2. **Review and verify every line yourself.** Never open a PR containing code, claims, or test results you have not read and run.
3. **Separate simulated coverage from real-runtime and hardware proof.** State explicitly when a change was verified with virtual authenticators, pure-Node synchronous DO mocks, or headless previews versus real `workerd` or a physical iPhone / macOS / Linux host.
4. **Follow the repository agent contract** in [AGENTS.md](AGENTS.md) and the nearest scoped `<subsystem>/AGENTS.md` guide (`crates/daemon/AGENTS.md`, `crates/app/AGENTS.md`, `macos/AGENTS.md`, `worker/AGENTS.md`).

## Issue-Before-PR Workflow

- **Open or comment on an issue first** for new features, wire/protocol changes, trust-boundary edits, or cross-crate refactors so scope and invariants are agreed before writing code.
- **Direct PRs are welcome** for small bug fixes, regression tests, lint/hygiene cleanups, and documentation corrections that match live code.
- **One change per PR.** Split unrelated cleanups into separate commits or PRs so security review stays straightforward.
- **Match canonical naming** in [docs/BRAND-VOCAB.md](docs/BRAND-VOCAB.md) (`loco` binary, `sudoloco-*` crates, `SUDOLOCO_*` env vars, `/sudoloco/{auth,stream,vault}/1` ALPNs, `dev.sudoloco.*` IDs).

## Commit Messages

Use the format `<subsystem>: <lowercase imperative>`, for example:

- `daemon: bound idle agent socket framing`
- `worker: verify hub zero-auth routes`
- `macos: guard test flags before persisting profile`
- `docs: align hacking manual with ci parity`

For non-trivial changes, include a short plain-prose body explaining **what changed**, **previous behavior**, and **new behavior**.

## Repository Map

| Path | Role | Technical Guide |
| :--- | :--- | :--- |
| `crates/` | Rust workspace (`sudoloco-protocol`, `sudoloco-policy`, `sudoloco-pam`, `sudoloco-daemon` [`loco`], `sudoloco-agent`, `sudoloco-app`) | [HACKING.md](HACKING.md), [crates/daemon/AGENTS.md](crates/daemon/AGENTS.md), [crates/app/AGENTS.md](crates/app/AGENTS.md) |
| `worker/` | `sudoloco-hub` Cloudflare Worker + `worker/mesh/` preview coordinator & `volumes/` | [worker/AGENTS.md](worker/AGENTS.md), [worker/README.md](worker/README.md) |
| `macos/` | Pure AppKit `SudoLoco.app` menu-bar host + experimental root PAM components | [macos/AGENTS.md](macos/AGENTS.md), [docs/MACOS.md](docs/MACOS.md) |
| `desktop-plugin/` | Optional Linux Omarchy / Quickshell widget (`dev.sudoloco.widget`) | [desktop-plugin/dev.sudoloco.widget/README.md](desktop-plugin/dev.sudoloco.widget/README.md) |
| `ios/` | Sample-data native iOS Rune UI preview harness | [ios/README.md](ios/README.md) |
| `scripts/` | Build, verification, packaging, mesh, and handbook entrypoints | [scripts/README.md](scripts/README.md) |
| `docs/` | Operator guides, brand dictionary, progress handbook, and improvement register | [docs/IMPROVEMENTS.md](docs/IMPROVEMENTS.md), [docs/progress/README.md](docs/progress/README.md) |

## Non-Negotiable Security & Privacy Boundaries

- Never add approval, denial, authentication, or vault routes (`/api/approve`, `/api/deny`, `/api/auth/*`, `/api/vault/*`) or screenshot object-storage bindings to `worker/`.
- Never relax `crates/policy` auto-allow prohibitions (`ForbiddenAutoAllow`) or secret-manager stream/context blocklists.
- Never commit personal home paths, personal usernames, private Tailscale hostnames (`host.example.ts.net` only), personal Worker subdomains (`<hub>.workers.dev` only), live pairing invitations, tokens, or binary blobs >1 MB without explicit maintainer approval. Run the staged-diff privacy scan from [HACKING.md](HACKING.md) before pushing.
- **Vulnerability reporting:** do not open a public GitHub issue with exploit details. Report vulnerabilities privately to the repository maintainer with reproduction steps, affected files, and expected vs. actual behavior (see [SECURITY.md](SECURITY.md)).
