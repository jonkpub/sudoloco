# SudoLoco mesh proof

This preview checks a small public release sample. A CLI agent proposes task ordering and titles. Local code chooses which endpoints to include and fixes the operation and input. Reviewers authorize tasks and one bounded file transfer. No arbitrary command from a model or a network request runs on the host.

## Replay from the original Mac

Install [Tasks](https://sudoloco-mesh-preview.newbpwn.workers.dev/app/?tasks=1) in Safari using Share → Add to Home Screen. Open the installed PWA and choose Connect. Only the reviewer value in the private file `~/.config/sudoloco/mesh-preview/reviewer.txt` belongs on the phone. Keep it private. The preview uses a session token. Existing host passkeys do not authorize mesh actions.

From the checkout run

```sh
node worker/mesh/browser/demo.mjs
```

Use Node 22.13+, Python 3.9+, the site's Playwright Chromium installation and authenticated OpenCode and Codex CLIs. The script reads the Mac's preview configuration, runs OpenCode through a local Codex provider and never provisions cloud machines. To use Codex directly append `codex`. For other agent adapters see [the CLI guide](../../../scripts/mesh/README.md).

Review the task inputs and destinations on the phone. Approve the two service Workers, Mac and browser tasks individually. The edge baseline runs automatically. After a revision change check the new details before deciding. The sender and browser wait for a separate transfer approval. The task wait lasts ten minutes, and the transfer request expires after five minutes. Deliberately denying an operation stops this run. The browser guest closes after verification. Previous workflows remain under Plans.

The hosted demo keeps preview task inputs and comments in coordinator storage. Only use public data. Device-specific secrets, shell text, credentials and private workspaces do not belong in these inputs. The user-facing reviewer role covers this preview workspace. It cannot submit plans. Local temporary demo files contain only the public sample.

## Local integration check

From the repository root, install the site and Worker dependencies as described in their guides and build the guest assets. Use a new disposable local Worker directory with distinct owner, reviewer, linux and browser credentials (see [Worker setup](../README.md)). Stage assets before starting Wrangler.

```sh
bash worker/mesh/browser/stage.sh site/dist "$SESSION/assets"
```

Pass a third argument pointing to a standard release PWA build to stage the task dashboard too. Start the isolated Worker locally on port 8792. Then run

```sh
node --env-file="$SESSION/.dev.vars" worker/mesh/browser/check.mjs
```

The test uses a local Python sender under the linux test label and a fresh Alpine kernel inside Chromium. It verifies the digest, accepts a signed receipt and checks a second claim returns HTTP 409. The guest receives bytes from its browser adapter via a read-only mount, copies them into its disposable filesystem and computes the digest with BusyBox. The browser's IndexedDB reserves the nonce before execution. The staged browser node is at `/browser`.

## Boundaries

The coordinator mediates transfer of up to 1,024 bytes of public task input. This is not an iroh-blobs path. Shared HMAC keys allow endpoint and coordinator verification. The checks do not attest to machine identity or prove execution of arbitrary software. The existing Quick Shell, host enrollment and Live Peek lanes remain separate. The task demo does not attach to live agent PTYs or transfer keyboard ownership.
