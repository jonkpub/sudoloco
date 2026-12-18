# Grok Bot via Private Chat

> **Maturity:** 🔴 **Incomplete — Manual Copy-Paste JSON Proof Helper**
> - **Scope:** [`grokbot.py`](grokbot.py) is a **manual operator copy-paste CLI** that prints a 128-bit hex SHA-256 challenge prompt and validates a pasted JSON plan targeting `edge`, `edge2`, and `edge3`.
> - **Not Implemented:** No X/Grok API integration, no automated polling, no node enrollment, and no general agent workload execution.
> - **Testing Posture:** Schema and digest validation in `grokbot.py` is covered by [`test_grokbot.py`](test_grokbot.py) via `cd scripts/mesh && python3 -m unittest` (CI job `bridge-and-script-tests`).

Run from `scripts/mesh/` with Python 3.9+. This manual helper wraps the [`mesh.py`](mesh.py) plan validator: Grok Bot computes the SHA-256 digest of a fresh 128-bit hex challenge and proposes task titles/ordering across `["edge", "edge2", "edge3"]` (`edge2` and `edge3` parallel after `edge`). Digest comparison runs locally before submission; the coordinator receives the challenge and validated plan.

## Manual Workflow

1. Generate a prompt containing a fresh 32-hex-character challenge and send it to Grok Bot in private chat:
   ```sh
   python3 grokbot.py
   ```
2. Save only the bot's JSON response (`challengeSha256` + `tasks`) to a temporary file outside the checkout.
3. Validate the digest and graph locally (substitute the 32-character hex `CHALLENGE` printed in step 1) and inspect the output:
   ```sh
   python3 grokbot.py CHALLENGE < /tmp/bot-response.json > /tmp/bot-plan.json
   python3 -m json.tool /tmp/bot-plan.json
   ```
4. Submit through the separate owner CLI and review the two dependent checks (`edge2`, `edge3`) in Tasks:
   ```sh
   # With MESH_URL and MESH_OWNER configured locally
   python3 mesh.py submit < /tmp/bot-plan.json
   ```

## Boundaries

- Use a fresh challenge every run and never share credentials or secrets with the bot.
- A matching digest proves only that the returned hash equals SHA-256 of the challenge; it does not establish which machine ran the computation.
- See [`README.md`](README.md) for the broader mesh planning and execution preview.
