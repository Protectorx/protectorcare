# Deno/Rust contract and financial parity pack

This pack is a **release gate**, not a collection of suggestions. Both implementations must satisfy the same fixture against an isolated staging database with synthetic tenants and externally verified expected state.

## Run locally

Validate the pack without contacting any environment:

```bash
node --test scripts/parity/*.test.mjs
node scripts/parity/validate.mjs
```

Run the public smoke group against a staging facade:

```bash
node scripts/parity/run.mjs --target rust=https://rust-staging.example.test --tag smoke
```

Run every case against both implementations:

```bash
node scripts/parity/run.mjs \
  --target deno=https://deno-staging.example.test \
  --target rust=https://rust-staging.example.test
```

Each target URL is a staging HTTP facade exposing the deployed-compatible `/auth/v1`, `/rest/v1`, `/functions/v1`, `/storage/v1` and `/health` paths. Do not point this runner at production. All `PARITY_*` environment variables come from the staging secret store. Tokens, passwords and object contents never belong in fixture files, logs or committed output.

A missing required environment variable fails the case. A case with `known_gap` also fails by default. `--allow-known-gaps` is for diagnostic evidence collection only and can never approve cutover. `--tag smoke` deliberately selects only smoke cases; it is not a full parity pass.

## Route fixture contract

Each case defines an exact method/path, optional JSON, token source and headers, and expected status/body/headers. `json_subset` is for responses containing legitimate dynamic fields; `required_json_paths` proves tokens and identifiers exist without committing their values. Use exact `json` for errors and empty isolation results. `repeat`, `concurrency` and `repeat_identical` exercise safe retry and concurrent refresh behaviour.

The pack covers success and error JSON, CORS, no-store/cache headers, request limits, roles, cross-tenant isolation, idempotency and concurrent refresh. Some entries carry `known_gap` because current Deno and Rust behaviour is not yet aligned. These are explicit implementation work, not waivers.

### Required out-of-band assertions

HTTP parity alone is insufficient. For each run, the staging harness must also verify:

- tenant B rows and Storage objects remain unreadable and unchanged;
- replay creates exactly one financial/external effect;
- a stale refresh token after the grace window revokes the whole session;
- response logs contain no access token, refresh token, password, service key or full object path carrying a secret;
- both targets used the same migration replay, seed revision and synthetic clock.

## Financial golden cases

`fixtures/financial-golden.json` covers SCHADS ordinary/penalty/overtime lines, payroll aggregation, travel, sleepover disturbance, broken shifts, simplified PAYG rounding, super, GST invoices, claim duplicate rejection, remittance rounding, tenant isolation and idempotent pay-run approval. DST spring-forward, repeated autumn wall time, and overnight date boundaries are mandatory.

All money is integer AUD cents. Time calculations use UTC instants; organisation time zones affect category/date allocation only after elapsed time is known. Rates are deliberately synthetic so the fixtures test exact implementation parity without masquerading as current SCHADS/ATO advice. Before production, a payroll specialist must separately approve current legal rates, tax tables, effective dates and rounding rules.

## Adding a ported route

1. Capture the current Deno request and response from staging, including error and preflight cases.
2. Add one fixture per role and failure mode; do not encode a newly invented Rust-only response as the contract.
3. Record dynamic fields with `required_json_paths` rather than deleting important assertions.
4. Add database/object-store side-effect assertions to the staging harness.
5. Run both targets with no known gaps. Attach the JSON result and seed/migration hashes to the route's cutover evidence.
