> **Status:** Point-in-time audit snapshot (superseded by live register in [docs/IMPROVEMENTS.md](../../IMPROVEMENTS.md)).
>
> **2026-12-18 Reconciliation (commit `11cae31`):** Since this 2026-12-17 snapshot (`146` tests), the mesh suite grew to `166` tests across 21 files; `nodes.mjs`, `history.mjs`, `planner.mjs`, `attestation.mjs`, `budgets.mjs`, and `governance.mjs` are now imported in `worker/mesh/src/index.mjs` and staged; and `crypto.mjs:same`, `workspace-store.mjs`, `display.mjs`, `desktop-mux.mjs`, and `history.mjs` received hardening passes. **Critical remaining gaps at `11cae31`:** 19 of 21 `worker/mesh/test/*.test.mjs` files (including all Wave 1–7 route tests) still run against **pure-Node synchronous DO mocks** rather than real async `workerd` (only `worker.test.mjs` and `machine-grant.test.mjs` run `workerd`), which directly masked a missing `await` on `attestChallenge` (`index.mjs:1169`), a critical attestation trust bypass (`index.mjs:364-377`), and enrolled Ed25519 `/claim` lockout (`index.mjs:1208-1225`). Additionally, `checkpoints.mjs`, `speculative.mjs`, `streams.mjs`, `relay.mjs`, `volumes/display.mjs`, `volumes/desktop-mux.mjs`, and `browser/workspace-store.mjs` remain unwired in `index.mjs`. See [docs/IMPROVEMENTS.md](../../IMPROVEMENTS.md).

# Independent Verification 1 — Mesh Waves 1–4

Date: 2026-12-17
Scope: `worker/mesh/src/{nodes,history,planner,policy,budgets,checkpoints,speculative,streams,governance,attestation,relay}.mjs`, `worker/mesh/volumes/{session,display,desktop-mux}.mjs`, `worker/mesh/browser/workspace-store.mjs`, and wiring in `worker/mesh/src/index.mjs` / `worker/mesh/stage.mjs`.
Method: static source audit plus targeted Node probes; no source or `docs/progress/status.json` edits.

## Verified test totals & environment

- Node: `v26.13.1`, Linux, working directory `worker/mesh`.
- Command: `npm test` (`node --test test/*.test.mjs`).
- Result: **146 tests, 146 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo** across 21 test files (suite duration 12.6–20.4s across runs; exit code 0).
- Local workerd integration test (`local workerd persists workflow and task records, gates grants and verifies results`) passed, including its two subtests.
- Note: three test files (`test/nodes.test.mjs:494-497`, `test/router-integration.test.mjs:10-11`, `test/relay.test.mjs:15-16`) monkeypatch `crypto.subtle.timingSafeEqual` because stock Node does not provide it (see finding 2).

## Concrete bugs / security gaps

1. **New Wave modules are not wired into the production worker or staged deployment (highest impact).**
   - `worker/mesh/src/index.mjs:29-30` imports only `history.mjs` and `planner.mjs` from the new modules; routes/DO handlers only add history, progress, cancellations and node checkin/cancel-ack (`index.mjs:506-514`, `703-711`, `834-854`).
   - `budgets.mjs`, `checkpoints.mjs`, `speculative.mjs`, `streams.mjs`, `governance.mjs`, `attestation.mjs`, `relay.mjs`, `volumes/display.mjs`, `volumes/desktop-mux.mjs`, and `browser/workspace-store.mjs` have **zero non-test production imports** (only tests and intra-module imports reference them). Budgets, signed policy bundles, hardware attestation, relay admission, checkpoint/speculative restore, streams and display capabilities are therefore not enforced by the deployed worker.
   - `worker/mesh/stage.mjs:43-57` copies only the old `src` set plus nodes/history/planner/policy. It does **not** copy `budgets.mjs`, `checkpoints.mjs`, `speculative.mjs`, `streams.mjs`, `governance.mjs`, `attestation.mjs`, `relay.mjs`, or the volumes/browser modules. Wiring them into `index.mjs` without updating `stage.mjs` will break staged deployments with missing-module errors.

2. **Constant-time comparison is not portable and inconsistent.**
   - `worker/mesh/src/crypto.mjs:36-40` implements `same()` with `crypto.subtle.timingSafeEqual`, which is a workerd/Cloudflare extension. On Node v26.13.1 `typeof crypto.subtle.timingSafeEqual === "undefined"` and `same("abc","abc")` throws `TypeError: crypto.subtle.timingSafeEqual is not a function` (verified directly; tests work only via monkeypatches listed above).
   - `same()` also returns early on length mismatch (`crypto.mjs:40`), leaking length; `streams.mjs:11-21` duplicates a different helper with the same early length return despite its comment claiming Node incompatibility; `attestation.mjs:28-38` masks length correctly. `relay.mjs:193` and `index.mjs:409,469,602-605,778,788` depend on `same()`.
   - `streams.mjs:11-12` explicitly documents the incompatibility but leaves `crypto.mjs` unfixed, so Node/dev/unit paths and workerd diverge.

3. **Browser workspace store has corruption, race and accounting bugs.**
   - `browser/workspace-store.mjs:404-421`: on overwrite, the existing blob is replaced before `saveManifest`; if `saveManifest` fails, the old blob is already gone and the old manifest metadata no longer matches the new blob. Cleanup only deletes the key when `!previous`.
   - `workspace-store.mjs:481-485` deletes the blob before saving the manifest; a manifest save failure leaves the manifest pointing at a missing blob. `purgeWorkspace` has the same delete-before-save pattern (`528-533`).
   - No serialization or manifest revision/CAS around `loadManifest` → `saveManifest` (`391`, `412`, `469`, `485`): concurrent `writeFile` calls lose updates and can bypass the quota check.
   - `workspace-store.mjs:491` always returns `usage: 0` from `deleteFile` even when other files remain (verified: deleting `a.txt` from `{a.txt,b.txt}` returned `usage:0` while `b.txt` remained and `totalUsage:1`).
   - Text content bypasses `MAX_FILE_BYTES`: `normalizeContent` returns early for strings at `workspace-store.mjs:50-53`; only the binary branch checks the 64 MiB limit at `70-71`. With `quotaBytes > 64 MiB`, oversized text files are accepted.

4. **Unattached peers can acquire desktop input leases and inject input; blanket revoke is reversible.**
   - `volumes/desktop-mux.mjs:244-282` (`claimInputLease`) and `291-303` (`sendDesktopInput`) only check scopes/expiry/exclusivity, not that the peer is currently attached to that desktop's display. Verified: a peer never attached to `desk-a` (viewer count 0) claimed a lease and successfully injected input (`seq: 1`).
   - `volumes/display.mjs:148-153`: `revoke()` with no argument only detaches current viewers; it does not add them to the `revoked` WeakSet. Verified: after blanket revoke, the same peer re-attached successfully. `desktop-mux.mjs:232-236` inherits this via `display.revokeViewer()`.
   - Display blocklist matching is substring-only on `activeWindow`/`visibleWindows` (`display.mjs:219-228`); metadata fields are removed (`260-261`), but title evasion/alternate window descriptors remain a hardening area. Display `revoke(peer)` works for an explicit peer (`display.mjs:154-156`).

5. **History redaction and hash integrity have concrete bypasses.**
   - `src/history.mjs:13-20` redacts only an exact six-key set (`input`, `priorInput`, `token`, `signature`, `secret`, `ticket`). Verified: an event with `password: "secret"` is exported unchanged by `exportRedactedHistory`. Credentials such as `password`, `credential`, `apiKey`, `authorization`, and `cookie` are not covered by this exact-match set (unlike the broader regexes in `streams.mjs:286-291` and `checkpoints.mjs:155-159`).
   - `src/history.mjs:29-38` (`canonical`) and `96-107` (`redactValue`) assign attacker-controlled keys into plain `{}` objects. An own `__proto__` field from `JSON.parse` is dropped from the canonical detail digest (leaving that field unauthenticated by the chain) and dropped from redacted output; verified with a parsed event whose `__proto__` was present on the chained event but absent after `exportRedactedHistory`.
   - Same prototype-key class of bug: `checkpoints.mjs:41-52,130-140` accepts a baseline path named `__proto__` and silently drops it from the fork/digest (verified `forkWorkspace` omitted it); `speculative.mjs:61-72,147-155` allows `writeFile("__proto__", ...)`, which mutates the workspace files object's prototype instead of storing a file (verified `Object.getPrototypeOf(files).polluted === true`).

6. **`selectEligibleNode` fails open on node status/eligibility flags.**
   - `src/nodes.mjs:585-596` rejects only `status === "revoked"` for enrolled candidates; it never requires `status === "available"` or `eligible !== false`. Verified: a candidate with `{status:"offline", eligible:false}` and fresh `resourcesExpiresAt` was selected. Current `NodeRegistryDO.listNodes()` derives status, but `selectEligibleNode`/`selectGpuNodeWithBudget` accept caller-supplied candidate arrays, so flagged offline/ineligible nodes can be selected by library/API callers.

7. **Governance policy bundle loading permits rollback; audit visibility is broader than permission.**
   - `src/governance.mjs:424-433` only checks exact `pinnedVersion`; without a pin it does not require `version`/`policyRevision` monotonicity or reject an older signed bundle. A previously valid signed bundle can replace the active policy (rollback/downgrade) unless the operator pins a version.
   - `governance.mjs:245-250` (`listScopedAudit`) grants audit listing to any active grant on the resource regardless of the grant's permissions (e.g., write-only grant); `validateAcl`/`recordScopedAudit` (`69-79`, `234`) also allow unbounded `grants`/`audit` arrays.

8. **Input bounds, replay stores, and durability gaps remain in the new modules.**
   - `streams.mjs:370-374` accepts any `maxBuffer >= 1` with no upper bound; `streams.mjs:130-139` accepts unbounded `totalBytes`/`chunkSize`; `assembleTransfer` allocates `new Uint8Array(state.totalBytes)` (`243`). `history.mjs:77-94` has no event-count/size bound and `canonical` has no depth cap. `checkpoints.mjs:103-150,256-300` has no baseline-file/size or checkpoint-state bound. `isSecretPath` (`checkpoints.mjs:54-72`) omits common credential paths such as `id_ecdsa`, `id_dsa`, `.netrc`, `.git-credentials`.
   - `budgets.mjs:1-8,53-76,193-208`: ledgers are in-memory caller-owned values; `validateLedger` does not validate individual task/approval entries; budget increases trust the caller-supplied `actor` string and record spend can exceed caps without an overrun flag. Nothing enforces budgets on the `index.mjs` claim/complete path.
   - `attestation.mjs:323-326`: passing `expectedChallenge` as a raw string disables node-ID and challenge-expiry binding; consumed nonce stores (`366-380`) are caller-owned and unbounded/no pruning. `attestation.mjs` is not called from node enrollment/check-in in `index.mjs`.
   - `relay.mjs:143-147,197` prunes `usedNonces` only during admission; expired session cleanup (`200-204`) skips the same endpoint (overwritten immediately), and tickets use `crypto.mjs:same` (finding 2). Relay admission is not wired into `index.mjs`.
   - `policy.mjs:568-596` (`issueCapability`) does not reject `delegationDepth > 0` with `parentGrantDigest === null` even though `validCapabilityShape` (`506`) rejects it at enforcement; this only creates unusable caps, but issuance and validation should agree. `validatePsychoScriptPolicy` (`261-385`) is a hand-rolled lexer/regex screen that does not lex regex literals; treat it as defense-in-depth, not a sandbox boundary.

## Positive controls observed

- Policy context sanitization rejects forbidden keys and uses null-prototype objects; match/deny precedence and fail-closed rule validation tests pass (`src/policy.mjs:82-149,226-256,392-465`), and capability MAC verification uses WebCrypto `subtle.verify` (`519-548`).
- Node invite/enrollment/checkin uses Ed25519 signatures, invite hashing, timestamp skew and transaction-scoped nonce replay checks (`src/nodes.mjs:238-456`).
- Checkpoints use AES-256-GCM with random 12-byte IV and AAD binding checkpoint/machine/policy (`src/checkpoints.mjs:256-301,305-370`).
- Attestation validates trusted Ed25519 key, measurement allowlist, expiry and nonce replay (`src/attestation.mjs:382-471`); stream redaction rejects prototype keys (`src/streams.mjs:310-325`); browser workspace manifest/path parsing uses null-prototype maps and strict path checks (`browser/workspace-store.mjs:107-157`).

## Top 5 prioritized improvements before production launch

1. **Wire and stage every feature into the real authority path.** Import and expose a durable workflow for budgets, policy bundles, attestation, relay admission, streams, checkpoints/speculative restore, display/mux and browser workspace store in `src/index.mjs` (enforcing budgets/attestation/policy on claim/complete, not just library calls). Update `stage.mjs:43-57` to copy all reachable modules and add a staged-workerd smoke test plus HTTP-level integration tests for each new feature.
2. **Make workspace persistence atomic and bounded.** Add a serialized writer/CAS manifest revision in `browser/workspace-store.mjs`; write versioned/temp blobs, commit manifest, then delete old blobs with rollback; fix `deleteFile` usage reporting (`491`) and enforce `MAX_FILE_BYTES` for text (`50-53`) as well as binary; add failure-injection/concurrency tests.
3. **Harden display/mux authorization and revocation.** Require the input-lease holder to be an actively attached viewer of that desktop (`desktop-mux.mjs:244-303`), clear leases on detach/scope loss/desktop close, make blanket `display.revoke()` permanently revoke or destroy sessions so peers cannot re-attach (`display.mjs:148-153`), and add tests for unattached injection, blanket revoke, reconnect and session isolation.
4. **Eliminate prototype-key and redaction gaps; bound all untrusted inputs.** Reject `__proto__`/`constructor`/`prototype` in history canonicalization/redaction, checkpoint baseline paths, and speculative workspace paths; use null-prototype or `Map` internally; broaden history sensitive-key redaction and fail closed on unknown sensitive fields; add hard limits to history events/depth, stream buffers, transfer total/chunk sizes, checkpoint state/baseline sizes, and require `status === "available" && eligible !== false` in `selectEligibleNode` (`nodes.mjs:585-596`).
5. **Use one portable constant-time primitive and harden governance/attestation replay fencing.** Replace `crypto.mjs:36-40`'s workerd-only `crypto.subtle.timingSafeEqual` with a shared length-masked constant-time helper used by `crypto.mjs`, `streams.mjs`, `attestation.mjs`, and `relay.mjs`; remove the test monkeypatches. Require structured `expectedChallenge` with node/expiry binding and durable consumed-nonce stores with pruning; enforce monotonic bundle version/revision (or mandatory pin) and permission-check audit reads in `governance.mjs`, with durable budget ledgers tied to authenticated approver identity rather than caller string `actor`.
