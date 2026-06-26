# PII encryption cutover runbook

**Status today:** infrastructure live; auto-encrypt trigger live; cutover NOT yet enabled.
**Owner:** Ozzie / lead engineer.
**Estimated time:** 30 min total. Step 1 is safe to run on any tenant size; steps 2-3 should be done after staging rehearsal.

## What's already in prod

After migrations 20260628001200 + 20260628001300:

- `vault.secrets` contains a 32-byte `pii_encryption_key` (encrypted at rest by Supabase's KMS).
- `public.clients` has `ndis_number_enc bytea` and `aged_care_number_enc bytea` alongside the plaintext columns.
- `tg_clients_encrypt_pii` BEFORE-trigger auto-populates `_enc` on every INSERT/UPDATE.
- `encrypt_client_pii(uuid, text, text)` — service-role only.
- `decrypt_client_pii(uuid)` — authenticated callers, tenant-guarded. Cross-tenant test in `src/test/cross-tenant-rls.test.ts`.

So writes are already double-stored. The plaintext columns are still readable; this runbook is the cutover that removes that surface.

## When to do this

- Not during the first paying customer's onboarding day. Pick a low-traffic window.
- Operator must have applied all migrations through 20260628001400.
- A backup snapshot or known PITR target should exist immediately before step 2.

---

## Step 1 — Verify everything in production (5 min, safe any time)

```sql
-- A. Confirm vault key exists and resolves.
SELECT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'pii_encryption_key') AS has_key;

-- B. Confirm trigger is attached.
SELECT trigger_name, event_manipulation
FROM information_schema.triggers
WHERE event_object_schema='public'
  AND event_object_table='clients'
  AND trigger_name='tg_clients_encrypt_pii';

-- C. Confirm every existing plaintext row has a matching ciphertext.
SELECT
  (SELECT COUNT(*) FROM public.clients WHERE ndis_number IS NOT NULL)        AS plaintext_ndis,
  (SELECT COUNT(*) FROM public.clients WHERE ndis_number_enc IS NOT NULL)    AS encrypted_ndis,
  (SELECT COUNT(*) FROM public.clients WHERE aged_care_number IS NOT NULL)   AS plaintext_aged_care,
  (SELECT COUNT(*) FROM public.clients WHERE aged_care_number_enc IS NOT NULL) AS encrypted_aged_care;
```

`plaintext_*` and `encrypted_*` counts must match. If not, run the backfill:

```sql
DO $$
DECLARE k text := public._pii_key();
BEGIN
  UPDATE public.clients
  SET ndis_number_enc = pgp_sym_encrypt(ndis_number, k)
  WHERE ndis_number IS NOT NULL AND ndis_number_enc IS NULL;

  UPDATE public.clients
  SET aged_care_number_enc = pgp_sym_encrypt(aged_care_number, k)
  WHERE aged_care_number IS NOT NULL AND aged_care_number_enc IS NULL;
END $$;
```

## Step 2 — Switch app reads to decrypt_client_pii (1-2 hrs of work, low operational risk)

Today the app reads `clients.ndis_number` directly via PostgREST. Switch reads to call the RPC. Files that need updating (from `grep -l 'ndis_number\|aged_care_number' src/`):

- `src/components/client-management/CarePlansTab.tsx`
- `src/components/client-management/CarePlanUpload.tsx`
- `src/components/client-management/ClientsTab.tsx`
- `src/components/client-management/FamilyVerificationForm.tsx`
- `src/components/client-management/NDISServiceBookings.tsx`
- `src/components/onboarding/GuidedOnboardingWizard.tsx`
- `src/pages/DataMigration.tsx`
- `src/lib/data-transfer.ts`
- `src/lib/demo-data.ts`
- `src/lib/migration-samples.ts`
- `src/lib/validation/client-schema.ts`

Suggested pattern: drop a `src/lib/client-pii.ts` helper:

```typescript
import { supabase } from "@/integrations/supabase/client";

export async function getClientPii(clientId: string) {
  const { data, error } = await supabase
    .rpc("decrypt_client_pii", { _client_id: clientId })
    .single();
  if (error || !data) {
    return { ndis_number: null, aged_care_number: null };
  }
  return data as { ndis_number: string | null; aged_care_number: string | null };
}
```

Then in every `.select("...,ndis_number,aged_care_number,...")` call:
- Remove those columns from the select.
- Where the value is needed for display/print, call `getClientPii(client.id)` lazily.
- Where the value is needed in a bulk listing (rare — usually only the ID and name are shown), batch via a second loop or accept that the column is empty in list views.

Ship + monitor for a release cycle. The `audit_row_trigger` on `clients` will record any UPDATE that touches PII columns, so you can spot regressions.

## Step 3 — Drop the plaintext columns (5 min, irreversible without PITR)

Once step 2 has been live for at least one full smoke-test cycle and the audit log shows no app component reading the plaintext columns:

```sql
-- Apply as a real migration named 20260YYYYxxxxxx_drop_clients_plaintext_pii.sql
ALTER TABLE public.clients
  DROP COLUMN ndis_number,
  DROP COLUMN aged_care_number;
```

After this, `pg_dump` of `public.clients` contains only ciphertext for these fields. A leaked dump no longer exposes PII.

> **Rollback plan:** if step 3 was a mistake, the audit_logs entries from `tg_audit_row` contain the encrypted blobs in `new_data` and `old_data`. PITR to T-15min is faster.

## Step 4 — Optional: tighten further

- Add a similar `_enc` column for `date_of_birth`. Requires converting from `date` to encrypted text, plus a new helper. Worth doing for HIPAA-grade posture.
- Add a `pii_encryption_key_v2` rotation migration: re-encrypt every `_enc` row with a new key, then revoke the old. Pattern documented in the supabase_vault docs.

## What the trigger does NOT cover

- `clients` plaintext column drops will fail any view, function, or column-default referencing `ndis_number`/`aged_care_number`. Grep first.
- Edge functions that read `ndis_number` directly (e.g., `family-verify`) must also be switched to `decrypt_client_pii` before step 3.
- `family-verify` matches an incoming NDIS number against `clients.ndis_number` to verify a family member. That equality match doesn't work against ciphertext (deterministic encryption is a separate effort). Two options:
  - Keep an HMAC-of-NDIS column for equality match alongside the encrypted column.
  - Move the family-verify lookup to be by `client_id` instead of by NDIS number.

I lean toward option (b) — link the family invite to a client_id at issuance and never match on NDIS number again.
