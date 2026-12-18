# SudoLoco implementation and verification

Follow the workstation instructions in ~/AGENTS.md and its system map.

For web and PWA work, use the rune-blood-web skill when available. Pass this expectation to implementers and independent verifiers. Use the project's pinned Rune revision, app shell, storage and build. Reuse existing surfaces, interaction patterns and policy boundaries. Before adding a new screen, trace the equivalent flow in the existing app and explain any gap that requires a second implementation.

For pairing, extend the Rune pairing sheet in crates/app/src/ui.rs, the state handling in crates/app/src/state.rs and the existing scanner in crates/app/web/bridge.js. Keep host, machine and reviewer authorization scopes distinct. Never put live invitations into screenshots, URLs, logs or source control.

Verification includes confirming which existing components were reused and exercising their actual user entry points. For pairing, check the card animation, QR decoding, paste, cancellation, invalid input, reduced motion and successful attachment. Report simulated camera or authenticator coverage separately from tests on a physical iPhone. Record progress and remaining limitations in docs/progress.

## Tracking progress

For each delivery, update the related PRD rows and checks in docs/progress/status.json with the implementation scope, verifier evidence and next test. Use scripts/publish-handbook.py as described in docs/progress/README.md to add a dated update, publish and verify the served page. Keep private invitations, credentials and device inventory out of that record.
