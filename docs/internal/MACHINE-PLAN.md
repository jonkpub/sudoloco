> **Status:** Design Plan — Partially Implemented (audited 2026-12-18 at commit `11cae31`). See [ARCHITECTURE.md](../../ARCHITECTURE.md) for what is built today and [docs/IMPROVEMENTS.md](../IMPROVEMENTS.md) for open gaps.
>
> **Implementation note:** Local workerd/Unkernel machine grants and handbook publishing are implemented, but the **trusted Grokbot provider adapter** described below (isolated session, arbitrary-destination blocking, re-approval on mutation) is **unimplemented** — `scripts/mesh/grokbot.py` is currently a manual copy-paste JSON SHA-256 CLI proof helper only. See [docs/IMPROVEMENTS.md](../IMPROVEMENTS.md).

# SudoLoco machine services

[Try the remote terminal, Files and Activity](../TASKS-PWA.md) · [Agent authorization](../../worker/mesh/PASSKEYS.md)

Current proof covers a hosted Unkernel guest, mobile browser reattachment and one passkey-approved signed adapter operation. Next, verify on an installed iPhone, bind each machine service to a separate grant, and implement a trusted provider adapter. For an account like Grokbot, display the requested provider action, account, target and deadline in Activity. Keep the provider session inside its trusted adapter, reject arbitrary destinations, require new approval for changes and return only the authorized result. If provider authorization cannot be delegated, require direct user sign-in and leave the request blocked.

Originally written 2026-12-16; audited and reconciled 2026-12-18. The [goal register](../progress/status.json) drives the mobile
handbook. [Remote test suite](../../worker/mesh/volumes/README.md) ·
[Recorded results](../../worker/mesh/volumes/evidence.json) ·
[Native transfer path](../../scripts/mesh/blob/README.md).

## Design decision

Prioritize a shared headless Linux machine. A phone, desktop browser and agent
attach to independently authorized interfaces over the same machine identity.
Linux owns the process tree, network namespace and files. Shell environments,
working directories and unsaved editor state remain per process. Use structured
operations first, state updates where needed and visual streams on demand.

| Order | Interface | Next acceptance gate |
|---|---|---|
| 1 | Identity, pairing | Enroll a stable machine identity by one-time QR and WebAuthn. Reject stale invites and ungranted streams. |
| 2 | Terminal | Give two devices separate PTYs. Support shared read-only viewers, exclusive writer lease, resize, replay and transfer of control. |
| 3 | Files | List real directory entries after a phone touch command, inspect contents, enforce scoped writes and moves, report conflicts. |
| 4 | Processes and events | Inspect /proc and resource stats. Deliver filtered log and filesystem events with cursor recovery. |
| 5 | Policy | Enforce alongside steps 1–4. Apply bounded PsychoScript per connection and operation, plus Linux isolation for agents. |
| 6 | Lifecycle | Persist machine and task configuration. Recover compatible checkpoints without duplicating side effects. Distinguish disconnected from stopped. |
| 7 | Display | Attach wland to the same workspace, detach without terminating unrelated jobs, send no idle frames. |
| 8 | Surfaces | Replicate authorized windows to independent viewers. Separate observation, input and audio. |

Use a common protocol for physical Linux, browser-hosted Linux and Durable
Object guests. Keep authentication and vault protocols separate. A proposed
machine session multiplexes control, terminal, files, processes, events,
agent, display and audio. Each subscription needs a lease tied to a principal,
machine, task, operation, resource, expiry and policy revision. The adapter
checks authority on open and before changing state. Directory reads confer
no input authority. A terminal can bypass file API restrictions, so restricted
agents need separate OS identities, workspace and network boundaries.

## Evidence and limits

Two concurrent remote 64 MiB VMs completed a shared revision race. A separate
test observed the same records and host IDs after the Durable Objects were
recreated during a deployment. Mounted data consists of immutable snapshots
of a small record and explicit write proposals. A second test confirmed
host signaling via RPC and authenticated fixed iroh messages via an n0 relay.
A third ran PTY takeover and file inspection on one VM. These tests run
independently. No persistent multi-device machine session is implied.

The current preview stops each VM when its request finishes. Durable Object
state survives. Linux memory, background processes and terminal scrollback
do not automatically survive. The remote machine proof uses fixed input
and guest root, so unrestricted agent execution stays disabled.

## Maintaining project state

For every change to a milestone, update the corresponding entry in
`docs/progress/status.json` with the environment, observation, remaining boundary
and next acceptance test. Update the date. Keep failed tests visible.
Use verified for a reproducible check, partial for unfinished integration,
blocked for a concrete dependency and planned for work that has not started.
Do not infer a milestone is complete from one passing check.

Run the focused test referenced in the register. For remote checks capture
a fresh redacted report with node suite.mjs from worker/mesh/volumes. Review
the report before replacing evidence.json. The live test creates synthetic
remote records. Never include private endpoints, credentials or device IDs
in the shared handbook.

Publish from the checkout root with python3 scripts/publish-handbook.py.
The script validates the record and copies only four static files. The Mac
LaunchAgent `dev.sudoloco.handbook` serves the private copy on loopback port
18446. Tailscale Serve proxies HTTPS port 8446. Use tailscale serve status
to find the URL. Existing Serve routes must be preserved. The Mac must be
awake, signed in and connected. This is a curated register. There is no
automatic telemetry or background publication.
