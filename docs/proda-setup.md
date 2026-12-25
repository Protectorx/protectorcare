# PRODA B2B Unattended — Implementation

Implements the full PRODA B2B Unattended lifecycle per Services Australia
Vendor Developer's Guide v3.7 (2020-11): **Activate Device → Authorise →
Refresh Key**.

## What's in this changeset

```
supabase/
├── migrations/
│   └── 20260427120000_proda_b2b_credentials.sql   # NEW — schema + pgsodium key vault
├── functions/
│   ├── _shared/
│   │   └── proda.ts                               # NEW — JWK gen, JWT signing,
│   │                                                Sydney timestamp parsing,
│   │                                                endpoint URLs, error mapping
│   ├── proda-activate-device/
│   │   └── index.ts                               # NEW — first-time device activation
│   ├── proda-refresh-key/
│   │   └── index.ts                               # NEW — key rotation (manual + cron)
│   └── submit-proda-claims/
│       └── index.ts                               # REPLACED — multi-tenant + cached
src/
└── components/admin/
    └── ProdaSetupPanel.tsx                        # NEW — admin UI tab
```

## Spec coverage vs the audit

| § | Requirement | Before | After |
|---|---|---|---|
| 4.1.4 | Generate RSA keypair (≥2048, RS256) | ❌ no codepath | ✅ `generateRsaKeyPair()` |
| 4.2 | Activate Device endpoint | ❌ missing | ✅ `proda-activate-device` |
| 4.3 | Token exchange | ✅ | ✅ (refactored, shared) |
| 4.3.1 | Token reuse / cache | ⚠️ no cache | ✅ `proda_token_cache` |
| 4.3.4.2.3.1 | Parse `key_expiry` / `device_expiry` as Sydney strings | ❌ NaN | ✅ `parseSydneyTimestamp()` |
| 4.3.4.2.3.4 | Distinguish `device_error` sub-cases | ⚠️ collapsed | ✅ `statusFromProdaError()` |
| 4.4 | Refresh Device Key | ❌ missing | ✅ `proda-refresh-key` (cron + manual) |
| §4.2.2.2 | Required `dhs-*` headers | ❌ missing | ✅ `buildDhsHeaders()` |
| — | Multi-tenant credential isolation | ❌ env-var only | ✅ `tenant_proda_credentials` |
| — | Private key encrypted at rest | ❌ plaintext env | ✅ pgsodium `aead-det` |

## Deploy steps

1. **Run the migration.** It creates `tenant_proda_credentials`,
   `proda_token_cache`, `proda_audit_log`, the pgsodium key vault entry,
   and the two `SECURITY DEFINER` accessors. The `pg_cron` extension is
   created but the schedule is registered separately so URLs don't get
   baked into a migration that runs across environments.

2. **Deploy the three edge functions.** Standard `supabase functions
   deploy`. They share `_shared/proda.ts` so deploy that as part of any
   `_shared` deploy you already do.

3. **Schedule the refresh cron.** After deploy, run once with the actual
   project URL + service role key:

   ```sql
   SELECT cron.schedule(
     'proda-refresh-keys',
     '0 */6 * * *',
     $$
     SELECT net.http_post(
       url := 'https://<PROJECT_REF>.supabase.co/functions/v1/proda-refresh-key',
       headers := jsonb_build_object(
         'Authorization', 'Bearer <SERVICE_ROLE_KEY>',
         'Content-Type', 'application/json'
       ),
       body := '{"all_tenants": true}'::jsonb
     )
     $$
   );
   ```

   Every 6 hours, the function refreshes any active credential whose key
   expires within 72 hours. With the 11-day prod TTL, this gives ~6.5
   days of headroom per rotation — wide enough to absorb a transient
   PRODA outage without any tenant going dark.

4. **Wire the admin tab.** In `src/pages/Admin.tsx`, add a new `<TabsTrigger
   value="proda">PRODA</TabsTrigger>` and matching `<TabsContent
   value="proda"><ProdaSetupPanel /></TabsContent>`. Import from
   `@/components/admin/ProdaSetupPanel`.

5. **Remove the old env vars.** `PRODA_ORG_ID`, `PRODA_DEVICE_NAME`,
   `PRODA_CLIENT_ID`, `PRODA_PRIVATE_KEY`, `PRODA_ENV` are no longer read
   anywhere — credentials live per-tenant in the DB now. Delete them
   from the Supabase Edge Function secrets after a successful first
   migration so nobody can accidentally reintroduce single-tenant mode.

## The organisation's switch (PRODA1)

Sending claims to the NDIA from the app is each organisation's choice, and it is off by default:

* **Where:** Settings, Company, "Send claims to NDIA from the app". It is stored in
  `tenants.ndia_claiming_enabled`.
* **Who:** only a company admin of the organisation can turn it on or off, through
  `set_tenant_ndia_claiming(boolean)`. Every change goes to `audit_logs` as
  `tenant_ndia_claiming_changed`, including changes made with the service role or in the SQL editor.
* **What it gates:**
  - `submit-proda-claims` asks `svc_proda_submit_gate(user)` before it reads a credential, decrypts an
    NDIS number or calls PRODA. It goes on only for a company admin, manager or platform admin of an
    organisation that has the switch on and a verified NDIS registration (`tenant_can_claim_directly`).
    Otherwise it answers 401 or 403, with `error` set to one of `unauthenticated`, `no_tenant`,
    `auditor_read_only`, `not_permitted`, `ndia_claiming_off` or `not_registered`.
  - While the switch is off, `proda_claim_queue` refuses any new row waiting to be sent, whoever writes
    it. It also refuses any status change to anything but a finished or abandoned claim's status:
    `submitted`, `failed`, `error`, `rejected`, `paid` or `cancelled`. A row already queued while the
    switch was on keeps its other details editable, and may leave the queue. The allowlist lives in the
    trigger: a new in-flight or outcome status added with live lodgement must be added there.
* **Limits:** even with the switch on, the function answers `vendor_registration_required` (412)
  straight after the gate (`LIVE_LODGEMENT_WIRED` in `submit-proda-claims/gate.ts`). It reads no
  credential, decrypts no NDIS number, calls no PRODA endpoint and writes nothing. Live lodgement needs Services
  Australia software-vendor registration and the NDIA bulk payment request (task X07). When that is
  wired, check the gate again at the point of sending.
* **Not affected by the switch:** `proda-activate-device` and the `proda-refresh-keys` cron. They
  activate devices and refresh keys with PRODA, and send no claims.

## Operational runbook

* **First-time setup for a new tenant:** Authorised PRODA contact
  registers the device in the PRODA web app → copies the DAC, org ID,
  device name, OAuth client_id → admin pastes them into Admin → PRODA
  → Activate device. The keypair is generated client-side in the edge
  function, stored encrypted, and the public JWK is sent to PRODA in
  the same call. The DAC burns on success.

* **Day-to-day:** Nothing. The cron handles it.

* **If a credential goes `expired`:** The auto-refresh path can't
  recover it (key TTL elapsed, or the device itself expired at
  6 months). Operator requests a fresh DAC from the PRODA web app and
  re-runs Activate device using the *same* device name. The encrypted
  private key is overwritten and the credential flips back to `active`.

* **If a credential goes `locked`:** PRODA locks a device after 5
  failed auth attempts (spec §4.3.4.2.3). Same recovery as `expired`:
  fresh DAC + reactivate. The audit log shows which call failed.

## Why the cache is keyed by `service_audience`

A single device can request access tokens for multiple Service Providers
(NDIS, Medicare, PBS — see `PRODA_SERVICE_AUDIENCES` in `_shared/proda.ts`).
Each token is bound to one downstream service via the `token.aud` claim.
We cache per `(credential_id, service_audience)` so a tenant submitting
NDIS claims and Medicare claims back-to-back doesn't re-mint either token
just because the other was cached.

## Things deliberately left out

* **NDIS bulk-claim payload mapping.** `submit-proda-claims` mints a
  spec-correct bearer token for NDIS but the `submitClaimsToNdis()` body
  is still a stub. The actual NDIA Bulk Payment Request shape (CSV vs
  JSON, line-level error mapping) is a separate piece of work and
  doesn't affect the PRODA layer. The TODO marker calls out exactly
  what to fill in.

* **`jti` in the assertion.** Spec §4.3.4.2.3 lists six required claims
  and mentions no others. IBM ISAM-backed token endpoints (which is
  what PRODA is, judging by the `Set-Cookie` examples in the spec) can
  be strict about extra claims. We omit `jti` for safety; if a future
  spec revision requires it, add it in `buildAssertion()`.
