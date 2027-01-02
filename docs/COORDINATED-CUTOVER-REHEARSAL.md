# Coordinated staging cutover and rollback rehearsal

No production cutover is authorised by this runbook. The rehearsal must use isolated staging projects, synthetic/sanitised data, separate credentials and non-production integration endpoints.

## Entry gates

- Clean database replay from the repository plus a provenance report with no unexplained production/staging drift.
- Route register has an owner and disposition for every deployed handler and scheduler.
- Full route/financial parity pack passes on both implementations with no known gaps or skipped credentials.
- MFA, SSO, email change and admin-user acceptance matrices pass.
- Storage snapshot/copy/verify/copy-back passes, including every quarantine state.
- Dexie offline and service-worker API bypass tests pass against Rust.
- Log, metrics, alerting, support and incident owners are watching the rehearsal.

## Timed rehearsal

1. **Record baseline:** source/deployed hashes, database migration/object manifests, scheduler list, object counts/bytes, Auth user/factor counts and integration queue depths.
2. **Stop ownership ambiguity:** disable Deno scheduler ownership in the documented order; prove no job is running in both systems. Do not stop a job before its Rust replacement has passed its isolated schedule test.
3. **Freeze or dual-write:** block Storage and financial writes briefly, or use a tested synchronous dual-write. Record the exact fence timestamp/token.
4. **Final delta:** apply database/Storage deltas, then verify hashes, counts, quarantine states, idempotency ledgers and outbox/queue positions.
5. **Switch ingress:** move one synthetic tenant/canary first, then the staging façade. Preserve Host/TLS, CSP, CORS, cache and referral behaviour.
6. **Exercise business paths:** sign-in/MFA/SSO, roster/offline replay, payroll and SCHADS golden cases, invoice/claims/remittance, upload/scan/download, webhooks and scheduled jobs.
7. **Observe:** compare error rate, latency, throttling, DB connection/lock metrics, queue depth and external side effects against baseline. Any financial duplication, cross-tenant result or quarantine bypass is an immediate stop.
8. **Rollback:** re-fence writes, copy back final Storage deltas, restore scheduler ownership in reverse order, switch ingress back and run the same smoke/business checks.
9. **Reopen and reconcile:** prove no request was accepted by both systems without one idempotent effect, no queued write was lost, and no object exists only in the wrong store.

## Evidence required for a production decision

Signed timestamped results for each gate, exact source/deployed hashes, parity JSON output, database and Storage manifests, scheduler ownership log, ingress change record, rollback timings, unresolved differences and named go/no-go approvers. A successful forward cutover without a successful measured rollback is a failed rehearsal.

Production approval remains a separate explicit owner decision after reviewing that evidence.
