> **Status:** Design Plan — Partially Implemented (audited 2026-12-18 at commit `11cae31`). See [ARCHITECTURE.md](../../ARCHITECTURE.md) for what is built today and [docs/IMPROVEMENTS.md](../IMPROVEMENTS.md) for open gaps.
>
> **Implementation note:** Host-side selective revocation via `/var/lib/sudoloco/revoke.sock` (`crates/daemon/src/admin.rs`) and host-confirmed PsychoScript policy updates (`crates/daemon/src/lib.rs`) are implemented. Per-device Hub Worker credentials and push-subscription revocation (`A03` Worker scope) remain unimplemented; see [docs/IMPROVEMENTS.md](../IMPROVEMENTS.md).

# Device access and policy controls

## Revoke a direct pairing on the host

Run these commands under the account that owns the running daemon and its data directory. Use the same daemon configuration for both. The standard system service usually runs as root. For a per-user daemon, omit `sudo`.

```sh
sudo loco status
```

Match the intended device to the **full 64-character peer NodeID** listed under paired peers. Verify the ID independently of the device label. The host’s own NodeID and an abbreviated peer ID are invalid targets. Selective revocation ends direct access until the device pairs again. Run the following only when you intend that change, replacing the placeholder with that full peer ID.

```sh
sudo loco revoke '<full-peer-node-id>'
sudo loco status
```

The running daemon accepts the operation over its private `revoke.sock`, verifies the host identity, writes the pairing list and invalidates direct access. Its connection handlers close the revoked device’s lanes. Local shell sessions receive a close request. The host also removes its transfer routes, Live Peek session, and vault unlock. Other paired devices stay registered. Verify the intended ID disappeared and the others remain. If confirmation times out, recheck the host before retrying. An operation already accepted by the host may have finished.

**Scope.** This command does not remove the phone’s local profile, delete a passkey from a password manager, undo prior commands, erase transferred data or retire any separate worker credentials and push subscriptions. A worker using shared credentials still needs its own access review. The website’s embedded guest is disposable and is not a control surface for your installed daemon.

## Apply a policy from the paired app

Use matching builds of the PWA, agent and host. On an authenticated direct connection, a paired peer needs approval access and a registered passkey. The daemon rejects policy updates in view-only mode. Dry-run keeps the editor local. Explicit application sends the candidate and exact base script to the host. An empty candidate is sent as a separate clear operation.

Use a `routeNotification(ctx)` or `evaluateSudo(ctx)` function, or both. The limit is 8,192 bytes. The daemon tests the hooks with synthetic inputs and enforces the decision allowlist at runtime. A successful reply follows the host write. A stale base, validation failure or unsuccessful write keeps the previous policy. Re-read the authoritative host version and reconcile the draft before resubmitting. A lost acknowledgement does not prove the host rejected the update. Worker refreshes can still update other notification preferences but cannot replace the host’s policy script.

## Verification scope

Local tests exercise the host socket with temporary identities, invalid and stale policy attempts, explicit clearing, worker refresh protection, and persistence after subsequent writes. A separate loopback check uses two real iroh peer keys with relays disabled. It verifies revocation closes the first peer’s auth, stream and vault connections, reconnecting that key yields no host status, and the other peer still receives status. Enrollment and session interruption on physical devices and worker-side revocation remain separate checks. The earlier acceptance plan below records the original gaps and test cases.

---

# Access and policy acceptance plan

These are proposed changes and test cases based on the inspected source. Use isolated test identities, synthetic commands, a temporary daemon data directory and loopback workers. Do not run reset or edit a live identity database. Neither selective revocation nor a phone action to commit policy is available in the inspected product.

## A03 · Device management

**Existing paths.** In `crates/app/web/bridge.js`, `profiles` and `saveProfiles` already support both plain and protected records. `activateHost` selects the first profile and reloads. A separate forget action can reuse this storage and clear only that host’s drafts and local history. The last encrypted record requires an explicit empty-state path because `unseal` rejects an empty list. Forgetting a profile cannot remove an authenticator credential from a password manager and does not revoke host access.

**Host ownership.** `crates/daemon/src/state.rs` provides `State::remove_peer` and a normalization test. There is no selective revoke entry point using it. The current reset in `main.rs` affects every device. Start with a host-admin action bound to the paired node identity. Use the live daemon as the single writer. Verify host identity and persist under the state lock before confirming. Account for writes by `Ctx::persist_fields`, which can otherwise retain stale peers from memory. Reject subsequent traffic, terminate existing sessions and discard pending device-specific transfers and subscriptions. The auth and stream registries, vault unlocking, shell ownership and transfer table are in `crates/daemon/src/iroh_node.rs`. Inventory worker access too. The current host status uses a shared phone token, so removing an iroh peer does not itself isolate that peer from every worker API. Scope any worker authorization and push subscriptions per device before claiming full revocation.

**Acceptance**

- [ ] Pair A and B to a temporary host. On A, add another test host and forget only the first. Confirm the second profile, saved policy and app lock still work. Confirm B remains connected to the first host. Repeat with a single locked profile and check the empty-state flow.
- [ ] Re-pair A. Start a shell, a viewer, a transfer and a vault session. Revoke A through an authorized host action. Verify A loses access to those resources and to pending requests. Confirm B receives a new request and can still act.
- [ ] Restart the daemon and repeat the connection checks. Validate that a concurrent audit write and a repeated revoke cannot restore A. A failed disk write must surface an error and must not send success.
- [ ] Verify a previously received worker grant and a stale push endpoint for A cannot access or receive new activity. Keep the scope open until this is tested separately from the iroh disconnect.
- [ ] Verify no secret, pairing token or credential material enters the audit trail.

## R03 · Host-confirmed PsychoScript changes

**Existing paths.** `crates/protocol/src/lib.rs` exposes `NotificationRules.policy_script`, but `DeliveryChange` currently handles only forwarding, quiet hours and per-app preferences. The authenticated change/ack path is `Cmd::Delivery` in `crates/app/src/net_wasm.rs`, `ChangeDelivery` in `crates/daemon/src/iroh_node.rs`, `Ctx::change_delivery` in `crates/daemon/src/lib.rs` and `DeliverySaved` in the protocol. It already checks the host identity, saves current rules under lock and broadcasts to the agent. Dry-run lives in `crates/app/src/state.rs`. It should remain independent of committing.

**Implementation dependencies.** Require explicit authority to manage policy on the selected host. Check view-only status on the host. Add a policy-only update with an expected revision or base digest and explicit clear operation. Preserve unrelated rule fields. Validate under the resource limits and decision restrictions in `crates/policy/src/lib.rs`. Reject invalid syntax, invalid outcomes, direct auto-approval and oversized input. Keep runtime checks on every request because samples cannot establish all program behavior. Return the request identity, authoritative script or digest and revision only once the save succeeds. Keep the last valid policy active on failure. Reconcile returns in `receive_rules` while preserving any newer unsaved edits. The separate encrypted worker refresh in `crates/daemon/src/worker.rs` currently replaces an entire rule set. Apply the same validation, conflict and persistence guarantees there, or exclude policy modifications from that route.

**Acceptance**

- [ ] Edit a notification script on A. Dry-run it and verify that the daemon and another client remain unchanged. Apply explicitly. Confirm the UI changes only on the matching host acknowledgement and that restart restores the change.
- [ ] Submit an invalid script and an unsupported result, then exceed the evaluator time or size budget. Verify the last known-good policy persists and error text does not expose source or secrets.
- [ ] Exercise an unauthorized and a read-only device. Both must fail before persistence. Monitor for a client showing false success.
- [ ] Edit A on two devices, save on the first and attempt the stale save on the second. Reconcile the conflict without discarding its draft. Repeat with a concurrent worker refresh and an unrelated quiet-hours update.
- [ ] Disconnect after submission but before acknowledgement. Re-read status after reconnect without automatic replay. Switch to host B and ensure a late A reply cannot alter its editor. Verify an older daemon yields a recoverable unsupported response.
