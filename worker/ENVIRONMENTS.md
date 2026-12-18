# Disposable Linux environments

This Worker implements account-scoped lifecycle coordination and a revocable metadata ledger in UserHubDO. It requires a private Linux provider for provisioning. The ordinary command check endpoint is a separate service. Neither file bytes nor secret material belong in this API.

## Calling the coordinator

Send a JSON POST to `/api/environments` with the existing host relay authorization. The phone relay credential has no direct access. The authenticated account determines the hub. Give phone-originated requests to the paired host for local authorization. Never copy the host credential to a phone.

| action | Additional fields | Result |
|---|---|---|
| list | none | Active boxes, configured flag and capacity |
| create | host_id, request_id | One box per UUIDv4 retry key within the retention window. Use the same request ID after a timeout. |
| attach, resume | box_id | Provider-confirmed box and runtime node ID |
| destroy | box_id | Stops checks immediately. Retry with the same ID if provider disposal failed. |
| grant | box_id, source, recipient, grant_id, resource_id, operation, expires | One immutable grant. Times are Unix milliseconds. |
| grants | box_id | Grant records with expiry, receipt and revocation flags |
| check | Same fields as grant except expires | Active matching metadata only |
| receipt | Same fields as check | Host acknowledgement of a file read |
| revoke | box_id, grant_id | Invalidate future checks for that grant |

Source and recipient are the registered host and runtime iroh node IDs in lowercase hexadecimal. The host creates random UUIDv4 identifiers for each grant and resource. For a file use the iroh transfer ID as the resource ID and `file-read` as the operation. For `secret-use` pass a random host-local mapping ID. The Worker must never see the actual secret, its name, a vault locator, a bearer capability or a filename. Revoke before rotating to fresh IDs. Revocation cannot erase bytes already received.

The coordinator limits each account to 32 active leases. Each lasts an hour with at most 128 issued grants and a 15-minute maximum grant lifetime. Expired leases immediately stop validating. Tombstones are cleaned on requests after 24 additional hours.

## Runtime contract and remaining work

Bind a private `UNKERNEL_ENVIRONMENTS` Fetcher that accepts POST `/environments` with action, box_id, source and expires. Provision a unique Linux environment and unique runtime identity per box. Retrying the same box must not create additional resources. The provider must enforce hard expiry independently, bind all requests to the source and box, and ensure destroy wins over a late create. Success returns the exact box_id, status ready and recipient node ID, or status destroyed for cleanup. No binding means provisioning fails with HTTP 503. The check-only provider must never address these boxes.

The provider, app controls and paired iroh file and vault handlers require integration. Both endpoints must authenticate the peer independently and recheck local policy, expiry and the exact current grant before use. Fail closed on any disagreement. A successful metadata check alone cannot authorize a transfer or a secret release. Receipts are host-reported metadata, without proof of delivery. For files verify the payload hash over iroh before recording receipt. For secrets resolve only inside the authorized runtime, never in the Worker. Service disconnection and peer revocation must close existing sessions.

Run `node --test test/environment-check.mjs` with Node 24 or newer from worker. These tests exercise SQLite with a synthetic service binding, not a deployed provider.
