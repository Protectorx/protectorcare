# Rust cutover: Wave 1 implementation blockers

Status is deliberately conservative. Tooling or a fixture is not evidence that the corresponding production behaviour exists.

| Area | Current state | Required to close |
|---|---|---|
| MFA | Frontend and SQL rules require AAL2; Rust password sign-in always issues AAL1 and has no factor routes. | Implement Supabase-compatible TOTP enrol, challenge, verify, unenroll and AAL discovery; bind challenges to user/session/factor; rate-limit attempts; upgrade the existing session atomically to AAL2; preserve AMR; revoke sessions when the last factor is removed only according to the existing policy. Add auth-js browser tests and SQL/API tests for replay, expiry, lockout and concurrent verify. |
| Google and enterprise SSO | `sso-lookup` and frontend SSO configuration exist; Rust has no OAuth/OIDC flow. | Port discovery, state/PKCE/nonce, exact redirect allowlists, issuer/audience/signature validation, account linking and error redirects. Test Google and SAML/OIDC tenants separately. Never link by unverified email alone. |
| Email change | Rust `PUT /auth/v1/user` deliberately permits password only. | Add current-email notification and new-email confirmation, single-use hashed tokens, enumeration-safe responses, verified-address uniqueness and session policy. Keep `email_change` out of password updates. |
| Admin user management | Deno invite/create-auditor paths remain deployed. | Port list/get/invite/update/ban/delete only after matching platform/company-admin and tenant/entity scope. Use service-only auth DB access, audit every mutation, prevent self-lockout and cross-tenant role grants. |
| Storage | Verified copy and copy-back tooling is present; no environment migration has been run. | Complete staging rehearsal, live-write freeze/delta protocol, bucket policy comparison and signed-download parity. Preserve the original store through the rollback window. |
| Realtime | Presence, system events, notifications, manager dashboard, record messages, Team Chat and secure messaging use bounded polling or foreground React Query refreshes. Dexie already has owner-bound replay tests; Workbox API navigation bypass is explicit and checked in generated-worker text. | Run the full frontend suites and production build, then run offline replay tests against Rust, including owner switch, duplicate retry, refused writes and expired sessions. Any future genuinely interactive socket/SSE replacement needs its own authenticated contract and rollback gate. |
| Remaining handlers | Wave 0 route inventory is the authority; absence from Rust is not retirement evidence. | Assign every commercially required route an owner and parity pack; port in dependency order. Retire only after deployed caller analysis, source/deployed hash evidence, a no-traffic observation window and a documented rollback owner. |
| Production cutover | Not approved. | Complete the staging rehearsal and every gate below. |

## Auth parity acceptance matrix

At minimum, compare both implementations for: password sign-in with/without verified TOTP; enrolment QR/secret shape; valid/invalid/expired/replayed codes; AAL1→AAL2 refresh; AAL persistence across refresh; last-factor removal; org/user MFA policy; Google account linking; SSO-enforced password refusal; email-change interception/replay; admin cross-tenant attempts; disabled/deleted users; concurrent invite/role changes; and session revocation.

Do not relax a database `_is_aal2()` rule or bypass MFA in the frontend to make a Rust request pass.

## Offline and service-worker gate

Run the existing Dexie suites (`offline-*`, `shift-completion`, shared-device and queue-owner tests) with the Rust auth and REST facades. Local network-level tests now cover response loss after a committed insert, exact duplicate read-back, mismatched duplicate refusal and permanent RLS refusal. The live gate still requires a different signed-in owner to be unable to replay queued work, duplicate retry to be idempotent, permanent refusals to stay visible/queued rather than becoming `synced`, and expired sessions to follow the existing reauthentication policy.

The generated service worker must return network/API responses—not `index.html`—for `/auth/v1/*`, `/rest/v1/*`, `/functions/v1/*`, `/storage/v1/*`, `/v1/*`, `/health` and calendar feeds. Verify this against the production build, not just the configuration source.

## Handler retirement rule

A legacy domain may be retired only when all are true: no deployed caller or scheduled owner; equivalent Rust behaviour and side effects pass; DNS/ingress no longer route it; audit/export access is retained where legally required; and a dated restore path exists. Childcare or other confirmed removed domains need evidence of their existing removal, not a second destructive migration.
