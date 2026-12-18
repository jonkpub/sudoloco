# SudoLoco Mesh Planning, Transfer & Cloud Adapters

> **Maturity:** 🟡 **In Progress / Preview (One-Shot 1,024-Byte SHA-256 Feasibility Jobs Only)**
> - **Workload Scope:** [`mesh.py`](mesh.py), [`oracle_job.py`](oracle_job.py), and [`azure_job.py`](azure_job.py) run **hardened one-shot 1,024-byte UTF-8 SHA-256 feasibility jobs** — **not** general-purpose agent workloads yet. Nodes receive no shell commands, file paths, executables, or callback URLs from tasks.
> - **Testing Posture:** `cd scripts/mesh && python3 -m unittest -v` runs in CI job `bridge-and-script-tests` and `scripts/verify.sh` using mocked models and mocked cloud APIs (never invokes live models or billable cloud resources).
> - **Sibling Components:**
>   - [`blob/README.md`](blob/README.md) — 🟢 Hardened native loopback `iroh-blobs` core (standalone Rust + Python suite; **local-only**, not picked up by `scripts/mesh` `unittest` and not yet wired to CI or hosted mesh).
>   - [`GROKBOT.md`](GROKBOT.md) — 🔴 Manual copy-paste JSON proof helper (no X/Grok API integration).

This preview answers one narrow question: can a real local planner arrange independent integrity checks across named execution nodes while a human approves the work in the [mesh Worker](../../worker/mesh/README.md)?

Use Python 3.9+ on macOS or Linux. Start or point to the [mesh Worker](../../worker/mesh/README.md) first and set `MESH_URL` to its HTTPS origin (or `http://127.0.0.1:<port>` for local tests). Keep credentials outside source control and isolate planning, owner submission, and node execution in separate processes. Each static pull node needs a distinct 32–256 printable ASCII secret matching `MESH_NODES` (`MESH_NODE_SECRET`); never copy `MESH_OWNER` to a node.

## Plan and Inspect

From `scripts/mesh/`, run a configured local CLI planner inside an isolated temporary directory. Only the objective and node IDs go to the model; the task input (`<= 1,024` UTF-8 bytes) is attached locally after strict schema validation. Use synthetic public data — the coordinator stores objectives, inputs, outputs, comments, and metadata in plaintext:

```sh
umask 077
python3 mesh.py plan --agent opencode-codex \
  --objective 'Compare digests across the available machines after an edge baseline' \
  --nodes edge,browser,linux,azure,oracle --input 'SudoLoco demo' > plan.json
python3 -m json.tool plan.json
```

Choose only node IDs configured in your Worker (each appears once; dependencies must reference earlier nodes; `edge` comes first if present). [`mesh.py`](mesh.py) rejects extra fields or unknown nodes, hardcodes `operation: "sha256"`, and sets `approval: true` for every non-`edge` task.

| Option | Local Behavior |
| :--- | :--- |
| `--agent codex` | Calls installed Codex CLI in an ephemeral read-only session with shell tool and web search disabled. |
| `--agent opencode --model provider/model` | Runs OpenCode standalone with all tool permissions denied. Provider access and usage limits apply. |
| `--agent opencode-codex` | Runs OpenCode against a one-request loopback provider ([`opencode_codex.py`](opencode_codex.py)) backed by the signed-in Codex CLI using temporary settings. |
| `--agent gemini` | Calls installed Gemini CLI in prompt mode; auth and flags depend on the local installation. |
| `--agent hermes --argv '["/absolute/path/to/adapter","--plan"]'` | Invokes an operator-selected local program reading the prompt on stdin and writing one JSON object on stdout. |

No provider keys are copied from the parent environment, though native CLIs use their own local sign-in/config. A temp directory does not sandbox a malicious CLI or plugin; review adapter permissions before running. There is no fallback to a scripted planner.

Proposed plan schema returned by an adapter:

```json
{"tasks":[{"node":"edge","title":"Hash the public sample","dependsOn":[]},{"node":"linux","title":"Verify the sample","dependsOn":["edge"]}]}
```

## Submit and Execute

In the owner process, set `MESH_OWNER` and submit the reviewed plan, then approve each external task in Tasks before launching one-shot pull workers. Never blindly retry submission after an ambiguous response:

```sh
python3 mesh.py submit < plan.json
```

On a pull host with its own `MESH_NODE_SECRET` and `MESH_URL`, only [`mesh.py`](mesh.py) is needed:

```sh
python3 mesh.py run --node linux --workflow "$WORKFLOW" --wait 180
```

Each invocation handles at most one task (`--once` polls once; `--expect-sha256 <hex>` fails on digest mismatch). The adapter verifies the signed operation, node, workflow, task, input, nonce, and expiry, and reserves the nonce in a local SQLite database before hashing (preserve that database between runs on persistent hosts; disposable workers rely on coordinator replay rejection). Because pull grants use HMAC with the node's shared bearer secret, the coordinator can mint grants; completion confirms a matching digest and accepted claim, not hardware identity or arbitrary workload execution.

## Send and Verify a Public Test Artifact

Complete the source node's SHA-256 task first. The coordinator only authorizes transferring the exact bytes of that task's UTF-8 input (`<= 1,024` bytes; the `32 KiB` relay cap cannot override the source check). Use public synthetic data: this path relays plaintext through the Worker and is **not** `iroh-blobs` or E2EE (for the separate native loopback `iroh-blobs` preview, see [`blob/README.md`](blob/README.md)).

Request and approve the transfer via the owner/reviewer API (see [`../../worker/mesh/README.md`](../../worker/mesh/README.md)), then run [`transfer.py`](transfer.py) on each endpoint with its own `MESH_NODE_SECRET` and locally pinned `DIGEST`, `BYTES`, `SOURCE_TASK`, `WORKFLOW`, and `TRANSFER`:

```sh
DIGEST=$(python3 -c 'import hashlib;print(hashlib.sha256(b"SudoLoco demo").hexdigest())')
BYTES=13

# Source host (exact file contents matching DIGEST, no trailing newline mismatch)
python3 transfer.py send --node mac --peer linux --task "$SOURCE_TASK" \
  --workflow "$WORKFLOW" --transfer "$TRANSFER" --sha256 "$DIGEST" \
  --bytes "$BYTES" --file ./sample.txt

# Destination host (new file path inside a private directory; never overwrites)
python3 transfer.py receive --node linux --peer mac --task "$SOURCE_TASK" \
  --workflow "$WORKFLOW" --transfer "$TRANSFER" --sha256 "$DIGEST" \
  --bytes "$BYTES" --out ./received.txt
```

Once claimed, the relay deletes its copy even if receipt delivery is interrupted; inspect workflow state and the destination path before requesting a new transfer. Revocation cannot erase bytes already received.

## Optional Temporary Cloud Nodes (One-Shot SHA-256 Preview Only)

Both [`azure_job.py`](azure_job.py) and [`oracle_job.py`](oracle_job.py) default to **read-only preflight** and require `--execute` to provision anything. Neither runs general-purpose agent workloads: both inject `mesh.py` to claim and complete **one preapproved 1,024-byte SHA-256 task** and then clean up. Always use a fresh per-node secret, remove it afterward, and verify resource deletion.

### Azure Container Apps (`azure_job.py`)

Requires a signed-in Azure CLI (`az`) and `AZURE_ENVIRONMENT_ID` pointing to an existing Container Apps managed environment with a `Consumption` workload profile:

```sh
python3 azure_job.py --workflow "$WORKFLOW"            # read-only preflight
python3 azure_job.py --workflow "$WORKFLOW" --execute  # launch & clean up one SHA-256 job
```

Execution creates one random job running a digest-pinned official `python:3.12-slim-bookworm` image (`0.25` vCPU, `0.5 GiB`, `1` replica, `0` retries, `60s` timeout), passing `MESH_NODE_SECRET` via a secret reference and payload over stdin. Cleanup verifies a unique `sl-owner` ownership tag before deleting. If interrupted, verify deletion of the printed job name; execution consumes subscription allowances and can incur [Azure charges](https://azure.microsoft.com/en-us/pricing/details/container-apps/).

### Oracle Cloud Infrastructure (`oracle_job.py`)

Requires the OCI Python SDK, local OCI config, and a private network state file at `~/.oci/exit-node-network-state.json` (original gateway instance, availability domain, subnet, VCN, and tenancy IDs):

```sh
python3 oracle_job.py --workflow "$WORKFLOW"            # read-only preflight
python3 oracle_job.py --workflow "$WORKFLOW" --execute  # launch & terminate one E2 Micro SHA-256 job
python3 oracle_job.py --cleanup                         # reconcile interrupted launch from ~/.oci/sudoloco/oracle-preview.json
```

Preflight requires the home region, exactly one existing `VM.Standard.E2.1.Micro` gateway, remaining Micro quota, zero subnet ingress security rules, and headroom for a 50 GB boot volume within the 200 GB combined storage limit. No SSH keys, NSGs, or inbound rules are created. Cloud-init passes the one-time node secret (visible to sufficiently privileged cloud operators), runs `mesh.py run --once` as `nobody` with a 50s timeout, and triggers shutdown while the local helper terminates the `sl-preview`-tagged instance and verifies boot-volume deletion. Review [Oracle Free Tier limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

## Automated Tests

Runs in CI (`.github/workflows/ci.yml` job `bridge-and-script-tests`) and `scripts/verify.sh`:

```sh
cd scripts/mesh
python3 -m unittest -v
```

Covers [`test_mesh.py`](test_mesh.py), [`test_transfer.py`](test_transfer.py), [`test_cloud.py`](test_cloud.py), and [`test_grokbot.py`](test_grokbot.py) (planner validation, env filtering, loopback provider auth, HMAC signatures, expiry, concurrent replay, digest mismatches, HTTPS origin enforcement, artifact transfers, and mocked Azure/Oracle cleanup — no live models or cloud charges). Does **not** run [`blob/`](blob/README.md); see [`blob/README.md`](blob/README.md) for its local Rust + Python test commands.
