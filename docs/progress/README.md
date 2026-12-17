# Project tracking

The handbook reads `status.json`. The PRD register covers FR-001 through FR-040. Each entry records a priority, scope, status, evidence and next acceptance check. A verified experiment can support a partially implemented requirement. Only mark a requirement verified when its full stated behavior has been exercised.

For every delivery, the implementer updates the applicable requirement, milestone and check. The verifier records the actual environment, result, failures and remaining test. The documentation owner appends a dated change and publishes the four allowlisted files to the private handbook. The publisher rejects missing IDs, invalid references, erased history and silent changes to progress. A visible browser refreshes within a minute and checks again when foregrounded. Code changes alone do not update the record.

From the repository root, validate and publish an update with the actual result and relevant references.

```sh
python3 scripts/publish-handbook.py --check
python3 scripts/publish-handbook.py --title "$TITLE" --note "$RESULT" --ref checks/interactive --ref goals/FR-011
```

Open the Tailscale Serve handbook on HTTPS port 8446 and confirm the new entry, linked evidence and timestamp from the served page. Never add invitations, owner endpoints, personal identifiers, access tokens, actual private shell content or signed URLs to the shared record.
