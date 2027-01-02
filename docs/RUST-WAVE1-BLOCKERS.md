# Rust cutover: Wave 1 implementation blockers

Status is deliberately conservative. Tooling or a fixture is not evidence that the corresponding production behaviour exists.

| Area | Current state | Required to close |
|---|---|---|
| MFA | Rust TOTP enrolment, challenge, verification, unenrolment, factor metadata and AAL2 session/refresh handling are implemented. Challenges are single-use and bound to user/session/factor; failed attempts are counted per factor; AMR is stored and preserved. This is not yet production-validated. | Run the full locked backend build and test suite, the PostgreSQL compatibility build, and the MFA SQL/API tests for invalid codes, replay, expiry, lockout, concurrent verification, refresh and unenrolment policy. Run the repository auth-js tests in their own toolchain. Keep MFA open until those checks pass; do not relax `_is_aal2()` or frontend gates. |
| Google and enterprise SSO | `sso-lookup` and frontend SSO configuration exist; Rust has no OAuth/OIDC flow. | Port discovery, state/PKCE/nonce, exact redirect allowlists, issuer/audience/signature validation, account linking and error redirects. Test Google and SAML/OIDC tenants separately. Never link by unverified email alone. |
| Email change | Rust `PUT /auth/v1/user` deliberately permits password only. | Add current-email notification and new-email confirmation, single-use hashed tokens, enumeration-safe responses, verified-address uniqueness and session policy. Keep `email_change` out of password updates. |
| Admin user management | Deno invite/create-auditor paths remain deployed. | Port list/get/invite/update/ban/delete only after matching platform/company-admin and tenant/entity scope. Use service-only auth DB access, audit every mutation, prevent self-lockout and cross-tenant role grants. |
| Storage | Verified copy and copy-back tooling is present; no environment migration has been run. | Complete staging rehearsal, live-write freeze/delta protocol, bucket policy comparison and signed-download parity. Preserve the original store through the rollback window. |
| Realtime | Presence, system events, notifications, manager dashboard, record messages, Team Chat and secure messaging use bounded polling or foreground React Query refreshes. Dexie already has owner-bound replay tests; Workbox API navigation bypass is explicit and checked in generated-worker text. | Run the full frontend suites and production build, then run offline replay tests against Rust, including owner switch, duplicate retry, refused writes and expired sessions. Any future genuinely interactive socket/SSE replacement needs its own authenticated contract and rollback gate. |
| Remaining handlers | Wave 0 route inventory is the authority; absence from Rust is not retirement evidence. | Assign every commercially required route an owner and parity pack; port in dependency order. Retire only after deployed caller analysis, source/deployed hash evidence, a no-traffic observation window and a documented rollback owner. |
| Production cutover | Not approved. | Complete the staging rehearsal and every gate below. |

## MFA implementation evidence

The MFA source and dependency changes through commit `565264bed0d6f72362c5d1514bee13974a9184db` have the following limited local evidence:

- An isolated locked harness compiled the real `backend/src/mfa.rs` with contract-compatible auth/error code and narrow stubs for unrelated infrastructure. `cargo test --locked mfa::tests` passed 3/3 tests for RFC 6238 SHA-1 TOTP, Base32 secrets and authenticator URI encoding. This is not a full-backend build.
- The exact published `backend/Cargo.lock` blob is `2ebb53f487e7d827723f79afe2dd6415f35739a3`. Removing only the QR dependency entries reproduces the original base blob `6f9820755c9e4f143f13ab9c3188e2ca34f61b25`; the locked isolated test above used that exact published lockfile.
- Two unique Node/Vitest contract tests using the real auth-js client passed for factor/AAL discovery and enrol/challenge/verify/session replacement/unenrolment. They use a deterministic facade, not a running Rust server or browser.
- Rustfmt passed for the five corrected Rust files. Independent remote reads matched the reviewed blobs for `account.rs`, `lib.rs`, `mfa.rs`, `signin.rs`, the SQL/API MFA test and the auth-js contract test.
- At commit `565264bed0d6f72362c5d1514bee13974a9184db`, all five repository path-filtered workflows were skipped. Only the Vercel preview-comment check succeeded; that is not functional test evidence.

No full locked backend suite, PostgreSQL migration build, MFA SQL/API integration test, repository-wide browser suite or production build has passed for this implementation. The SQL/API tests are present but have not run against PostgreSQL.

## Auth parity acceptance matrix

At minimum, compare both implementations for: password sign-in with/without verified TOTP; enrolment QR/secret shape; valid/invalid/expired/replayed codes; AAL1→AAL2 refresh; AAL persistence across refresh; last-factor removal; org/user MFA policy; Google account linking; SSO-enforced password refusal; email-change interception/replay; admin cross-tenant attempts; disabled/deleted users; concurrent invite/role changes; and session revocation.

Do not relax a database `_is_aal2()` rule or bypass MFA in the frontend to make a Rust request pass.

## Offline and service-worker gate

Run the existing Dexie suites (`offline-*`, `shift-completion`, shared-device and queue-owner tests) with the Rust auth and REST facades. Local network-level tests now cover response loss after a committed insert, exact duplicate read-back, mismatched duplicate refusal and permanent RLS refusal. The live gate still requires a different signed-in owner to be unable to replay queued work, duplicate retry to be idempotent, permanent refusals to stay visible/queued rather than becoming `synced`, and expired sessions to follow the existing reauthentication policy.

The generated service worker must return network/API responses—not `index.html`—for `/auth/v1/*`, `/rest/v1/*`, `/functions/v1/*`, `/storage/v1/*`, `/v1/*`, `/health` and calendar feeds. Verify this against the production build, not just the configuration source.

## Handler retirement rule

A legacy domain may be retired only when all are true: no deployed caller or scheduled owner; equivalent Rust behaviour and side effects pass; DNS/ingress no longer route it; audit/export access is retained where legally required; and a dated restore path exists. Childcare or other confirmed removed domains need evidence of their existing removal, not a second destructive migration.
