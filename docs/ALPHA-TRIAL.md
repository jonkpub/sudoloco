# SudoLoco alpha: disposable-host trial

**Status: blocked pending an installation and rollback review.** This is an
acceptance procedure for the [reduced build](ALPHA.md), not permission to
modify a daily machine. Use only an isolated Ubuntu 24.04 LTS x86-64 VM, one
test user and one physical iPhone. Do not reuse a workstation pairing, service,
socket, real credentials or production data.

## Before touching authentication

1. Record the exact reviewed revision, Linux image, sudo/PAM versions,
   iPhone model and OS, web build revision and package checksums. Verify
   both package checks from `ALPHA.md`. Use a fresh, trusted HTTPS origin.
2. Take a VM snapshot. Open a separate recovery console and prove you can
   recover the guest without sudo, the phone or the daemon. Confirm a local
   password prompt works for a fresh `sudo -k /usr/bin/id -u` request.
3. Record the original sudo PAM file's checksum, owner, group and mode in
   the VM. Keep a private backup in the guest and a recovery console open.
   Never attach the file, logs or keys to a public issue.
4. Have a second reviewer verify the proposed alpha installer, exact diff,
   local password path and rollback. Stop here until those exist. Never run
   the full-product installer as a shortcut.

## Installation proposal for review

This is a proposed layout for the **single-user disposable VM**. There is
no approved installer yet. A reviewer should be able to account for every
change before attempting the hardware trial.

| Resource | Proposed change | Reject the installation if |
| --- | --- | --- |
| Files | Put only the two reviewed Linux executables under `/opt/sudoloco-alpha/bin`. Match checksums. Require root-owned directories and regular files, with no unprivileged writer, set-ID bits, links or file capabilities. | A target already exists, a parent is writable by the test user, or the files differ from the reviewed build. |
| State | Use `/var/lib/sudoloco-alpha` and `/run/sudoloco-alpha`, private to root (`0700`). Check `state.json`, `pam.sock` and `revoke.sock` are root-only (`0600`). | Any path is shared with another install, resolves through a link or was created by an unprivileged process. |
| Configuration | Pin only the exact HTTPS phone hostname in `/etc/sudoloco-alpha/env`, owned by root (`0600`). Start with a clean environment. Keep all override variables, Worker URLs and GUI confirmation disabled. | The origin differs from the reviewed web build, a key would be reused, or a service would inherit untrusted environment settings. |
| Enrollment | Start the reviewed `loco pair` in a dedicated foreground terminal, separate from the recovery console. Keep it open for the trial. Confirm identity locally before any PAM change. Use a different terminal for test requests. | The terminal is shared or logged, a second phone is present, confirmation fails, or a different daemon is already serving. |
| Authentication | Review exactly one optional remote authentication path in the `sudo` service. Preserve existing requirements, the normal local authentication include and all other PAM phases. | The VM has other users, unusual sudo policies, an existing remote path, a passwordless test user or a custom PAM stack that the reviewer cannot fully account for. |

Review the actual Ubuntu service and its includes. The test fixture models
one `sufficient` authentication result before a local fallback. That control
can skip later authentication checks on success. Stop if it would bypass a
required local factor or policy. Verify the actual [pam_exec](https://manpages.ubuntu.com/manpages/noble/en/man8/pam_exec.8.html)
execution identity and its ability to reach the fixed root-only socket. Do
not loosen permissions, pass passwords to the helper, add a set-ID helper,
or change shared `common-*`, SSH, login or sudoers configuration.

The installer must refuse drift since review, preserve the original bytes
and metadata, stage a new file on the same filesystem and replace it
atomically. Review the proposed diff before replacement. Interrupt and
repeat the rehearsal at each file transition. Treat an unexpected file,
partial installation or changed backup as a stop condition.

## Recovery order for review

1. Keep a separate privileged recovery session open. Use it to restore the
   verified original sudo service **before** stopping the host or removing
   any helper. If restoration is uncertain, revert the clean VM snapshot.
2. Compare the original checksum, owner, group, mode and any access controls.
   In a new test shell confirm a fresh local prompt and successful login
   without a phone. A cached sudo timestamp does not count.
3. Revoke the phone while the daemon is still running, verify the old
   session loses access and forget the pairing on the phone. Remove the
   trial passkey separately if one was created. Stop the foreground daemon.
4. Remove only the reviewed trial files, verify the original service again
   and repeat fresh local authentication. Destroy the disposable guest and
   any snapshot containing test credentials after collecting sanitized results.

## Acceptance after installation review

Use the reviewed alpha install procedure in the guest. Keep the phone app in
the foreground. Exercise separate networks with VPNs disabled. Force a fresh
sudo prompt for every attempt; a cached credential invalidates the test.
Use only the harmless `id` command above and synthetic feedback. Check the
terminal and command result independently of the phone's history.

Use the physical phone directly for the camera and passkey steps.
[Apple's iPhone Mirroring limits](https://support.apple.com/en-us/120421)
exclude camera and Face ID access. A mirrored layout review cannot establish
that the correct build was installed, the camera worked, or the phone
authenticated. Keep pairing codes and prompts out of recordings.

| Check | Expected evidence | Result |
| --- | --- | --- |
| Pairing | One host in the Home Screen app. Compare every character of the host NodeID and phone fingerprint. A mismatch or cancelled enrollment grants no access. Confirm the matching attempt in the host terminal. | Pending |
| Single phone | A second enrollment is refused. Relaunch the app; the original pairing reconnects. | Pending |
| Approve | Compare the host, requester, PAM account and exact arguments with the terminal. Cancel the passkey prompt, then retry before expiry. Only the verified response grants remote approval. | Pending |
| Reply | Send “Show me the config test first.” The terminal receives the message without remote approval. Cancel any local password prompt. | Pending |
| Decline | Decline with a short comment. Check feedback and successful local password fallback separately. | Pending |
| Timeout | Let the prompt expire. A late or duplicate response cannot authorize the next request. | Pending |
| Disarm | Pause with `loco toggle --armed false`. Check an outstanding and a new request. Both require local authentication. Re-arm with `loco toggle --armed true` and start a fresh request. | Pending |
| Disconnect | Close the phone app. Test offline fallback and a second attempt with the service stopped. A lost response must never grant access. | Pending |
| History | Verify approval, reply, denial and expiry outcomes. Reopen and check replay, duplicate suppression and the visible sequence range. A restart can lose the host's in-memory records. | Pending |
| Revoke | With the service running, identify the phone with `loco status` and use `loco revoke <full-phone-node-id>`. An old session and a reconnect cannot review or approve. Forgetting locally alone cannot revoke. | Pending |
| Removal | Restore the original PAM file first, verify its checksum and metadata, then remove the trial service and helper. Verify local authentication before closing recovery. Repeat from a clean snapshot. | Pending |

Stop on any identity mismatch, certificate warning, unexpected grant, unrelated
prompt or loss of fallback. Use the independent console and the reviewed
recovery procedure. Revert to the clean VM snapshot if anything is unclear.
Record failures even after recovery.

Record a dated pass, failure or blocker for each row, with the revision and
environment. Use sanitized observations only. Keep simulated checks separate.
The [full-product phone checklist](DEVICE-CHECK.md) tracks background push,
desktop control, multiple hosts and Vault independently.
