# SudoLoco planning and execution adapters

This preview answers one question. Can a real planner arrange independent
integrity checks across named execution nodes, with a human approving the work?
The only task operation is SHA-256 over up to 1,024 UTF-8 bytes. A node receives
no shell command, file path, executable or callback URL from the task.

Use Python 3.9+ on macOS or Linux. Start the [mesh Worker](../../worker/mesh/)
first. Set `MESH_URL` to its HTTPS origin, or to HTTP on localhost for local
tests. Keep credentials outside source control and use separate processes for
planning, owner submissions and node execution. Each node requires a different
credential of 32–256 printable ASCII characters, matching its entry in
`MESH_NODES`. Never send the owner credential to a node.

## Plan and inspect

From this directory, run an authenticated local CLI in a temporary directory.
The objective and node names go to the model. The input is attached locally
after validating its response. Use synthetic data. The coordinator can see the
objective, inputs, outputs, comments and task metadata.

```sh
umask 077
python3 mesh.py plan --agent opencode-codex \
  --objective 'Compare digests across the available machines after an edge baseline' \
  --nodes edge,browser,linux,azure,oracle --input 'SudoLoco demo' > plan.json
python3 -m json.tool plan.json
```

Choose only node IDs configured in your Worker. Each appears exactly once in
this planner. Dependencies must reference earlier nodes. Models can supply
titles, ordering and dependencies. The adapter rejects extra fields or unknown
nodes and sets approval for every external task.

| Option | Local behavior |
|---|---|
| `--agent codex` | Calls the installed Codex CLI with an ephemeral read-only session, shell and web search disabled. |
| `--agent opencode --model provider/model` | Runs OpenCode standalone with tools denied. Provider access and usage limits apply. |
| `--agent opencode-codex` | OpenCode uses a one-request loopback provider backed by the signed-in Codex CLI. Uses temporary OpenCode settings. |
| `--agent gemini` | Calls the installed Gemini CLI in prompt mode. Authentication and supported flags depend on that installation. |
| `--agent hermes --argv '["/absolute/path/to/adapter","--plan"]'` | Uses a local administrator-selected program accepting a prompt on stdin and a single JSON object on stdout. Replace the program and agent ID for Grokbot, Muse or other tools. |

No provider keys are taken from the parent environment. Native CLIs may access
their own existing local sign-in and configuration. These are trusted local
programs. A temporary directory does not isolate a malicious CLI or plugin.
Only run configured adapters whose permissions you have reviewed. A real
provider may charge for usage. There is no fallback to a scripted agent.

An adapter returns a proposed plan with this schema.

```json
{"tasks":[{"node":"edge","title":"Hash the public sample","dependsOn":[]},{"node":"linux","title":"Verify the sample","dependsOn":["edge"]}]}
```

## Submit and execute

In the owner process, set `MESH_OWNER` to the owner credential and submit the
reviewed plan. Read the returned workflow ID. The ID and plan are visible to
authorized reviewers. Approve individual operations there before launching
one-shot workers. Never blindly retry a submission after an ambiguous response.

```sh
python3 mesh.py submit < plan.json
```

On a Linux host with its own `MESH_NODE_SECRET` and `MESH_URL`, only
`mesh.py` is required. Set `WORKFLOW` to the ID from the coordinator.

```sh
python3 mesh.py run --node linux --workflow "$WORKFLOW" --wait 180
```

Each run handles at most one task. Use `--once` to poll once after approval.
Use `--expect-sha256` with a locally pinned 64-character lowercase hex digest
to report failure on a mismatch. The adapter checks the signed operation,
node, workflow, task, input, nonce and expiry. It reserves the nonce in a
local SQLite database before hashing. Keep that database between runs on a
persistent machine. A disposable node relies on the coordinator to reject
a second completion after the node is gone. Clock skew may cause a refusal.

The grant uses HMAC with the same secret used for node authentication. The
trusted coordinator can mint grants or impersonate a node. Successful
completion confirms a matching digest and an accepted claim. This does not
attest hardware identity, establish an independent digital signature or
implement a general-purpose file transfer. A disconnected worker should be
reconciled using the workflow record.

## Send and verify a public test artifact

Complete the source node's digest task first. The current coordinator only
authorizes the same bytes as that task's UTF-8 input, at most 1,024 bytes.
The relay format can carry 32 KiB but cannot circumvent the source check.
Use public, synthetic data. This path uses a Worker relay visible to the
coordinator. It does not implement iroh-blobs or end-to-end encryption.

Using the owner API, request a transfer for the specific workflow, task,
source, destination, hash and byte length, then approve the pending transfer.
See the [Worker API](../../worker/mesh/README.md). Record its transfer ID.
Each endpoint needs its own node secret and local confirmation of the
expected peer, byte count, source task ID and lowercase SHA-256.

For example, if the source node is named `mac`, the destination is `linux`
and the input matches the earlier sample, use these values on both hosts.

```sh
DIGEST=$(python3 -c 'import hashlib;print(hashlib.sha256(b"SudoLoco demo").hexdigest())')
BYTES=13
```

On the source machine, use the local file whose exact contents produced
that digest. An extra newline will fail the local check.

```sh
python3 transfer.py send --node mac --peer linux --task "$SOURCE_TASK" \
  --workflow "$WORKFLOW" --transfer "$TRANSFER" --sha256 "$DIGEST" \
  --bytes "$BYTES" --file ./sample.txt
```

On the destination machine, choose a new file in an existing private directory.

```sh
python3 transfer.py receive --node linux --peer mac --task "$SOURCE_TASK" \
  --workflow "$WORKFLOW" --transfer "$TRANSFER" --sha256 "$DIGEST" \
  --bytes "$BYTES" --out ./received.txt
```

The receiver verifies the grant, decodes the bytes, checks the digest and
commits without overwriting an existing file. A separate HMAC authenticates
the receipt. Once claimed, the relay discards its copy even if receipt
delivery fails. An interrupted response may leave a committed file and an
unconfirmed receipt. Inspect the workflow and destination before requesting
new authority. Revocation does not erase copies already received.

## Optional temporary cloud nodes

Both helpers default to read-only preflight. Check the account, public HTTPS
origin, credentials, resource limits and potential charges before opting in
with `--execute`. Preapprove the corresponding task. Limit access to a fresh
per-node secret, remove that secret afterward and verify the coordinator
receipt. Neither helper enables arbitrary agent execution in the cloud.

**Azure** requires a signed-in Azure CLI and `AZURE_ENVIRONMENT_ID` pointing
to an existing Container Apps environment with a Consumption profile.

```sh
python3 azure_job.py --workflow "$WORKFLOW"
```

Execution creates a random job using a pinned official Python image with
one replica, 0.25 vCPU, 0.5 GiB, no retries and a 60-second replica timeout.
The job uses a secret reference. Its payload goes to the Azure CLI on stdin.
The helper verifies a unique ownership tag before cleanup. If interrupted,
inspect the printed job name and verify deletion. This consumes subscription
allowances and can incur [Azure charges](https://azure.microsoft.com/en-us/pricing/details/container-apps/).

**Oracle** requires the OCI SDK and local OCI configuration. The preview
expects a private network inventory file at
`~/.oci/exit-node-network-state.json` containing the original gateway
instance, availability domain, subnet, VCN and tenancy IDs.

```sh
python3 oracle_job.py --workflow "$WORKFLOW"
```

Preflight requires exactly one existing E2 Micro gateway in the home region,
available Micro quota, no subnet ingress rules and room for an additional
50 GB boot disk under the combined 200 GB allowance. It creates no network
rules or SSH keys. The guest receives the one-time node secret in cloud-init
user data, which is visible to sufficiently privileged infrastructure
operators. It runs the hash as an unprivileged user then requests shutdown.
The local helper terminates its own tagged instance and verifies boot disk
cleanup. Keep it running through termination. If interrupted, inspect
`~/.oci/sudoloco/oracle-preview.json` and run `python3 oracle_job.py --cleanup`
to reconcile only that launch. A stopped machine can still hold storage.
Review [Oracle eligibility and limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

## Local checks

```sh
python3 -m unittest -v
```

Tests cover model constraints, environment filtering, loopback provider
authentication, signature verification, expiration, concurrent replay,
digest mismatches, secure origins, artifact transfer and mocked cloud cleanup. They do not
contact a model or launch chargeable infrastructure.
