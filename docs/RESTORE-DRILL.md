# Restore drill

**Owner:** on-call engineer
**Cadence:** quarterly (first business day of Jan/Apr/Jul/Oct), or any time the Supabase plan changes
**Time budget:** 60 minutes

We rely on Supabase Point-in-Time Recovery (PITR) as our primary backup. PITR is only useful if it actually works — a backup that's never restored is a backup we haven't proved we have. This document is the rehearsal we run every quarter so the first time we restore is **not** during a real incident.

## Pre-flight

Before starting:

- [ ] Confirm we're on a Supabase plan that includes PITR (Pro or Enterprise).
- [ ] Confirm there is a **staging** Supabase project. If there isn't, the drill is to spin one up first.
- [ ] Notify the team in `#protectorcare-eng`: "running restore drill, no prod changes expected".
- [ ] Pick a target recovery time roughly 1 hour ago (not at "now" — we want to prove we can land at a specific moment).

## Procedure

### 1. Snapshot row counts on the source (3 min)

In the **production** SQL editor, run:

```sql
SELECT 'tenants'                AS table_name, COUNT(*) AS rows FROM public.tenants
UNION ALL SELECT 'profiles',                COUNT(*) FROM public.profiles
UNION ALL SELECT 'clients',                 COUNT(*) FROM public.clients
UNION ALL SELECT 'client_shifts',           COUNT(*) FROM public.client_shifts
UNION ALL SELECT 'invoices',                COUNT(*) FROM public.invoices
UNION ALL SELECT 'payments',                COUNT(*) FROM public.payments
UNION ALL SELECT 'system_events',           COUNT(*) FROM public.system_events
UNION ALL SELECT 'audit_logs',              COUNT(*) FROM public.audit_logs
ORDER BY table_name;
```

Paste the result into the drill ticket.

Also capture one sample tenant's full row count for a deeper sanity check:

```sql
SELECT id, name, created_at
FROM public.tenants
ORDER BY created_at
LIMIT 1;
```

Record the tenant id; we'll use it again in step 4.

### 2. Initiate PITR restore (5 min)

Supabase Dashboard → **Settings → Database → Point-in-time Recovery**:

1. Select **Restore**.
2. Set recovery target = 1 hour before now (record the exact UTC timestamp in the ticket).
3. Choose the **staging** project as the destination.
4. Start the restore.

Note the start time and the estimated completion time the dashboard quotes. Most restores complete in 10–30 minutes for our data volume.

### 3. Wait for completion (15–30 min)

Useful things to do while waiting:

- Confirm `SENTRY_DSN_EDGE`, `DLQ_CRON_SECRET`, and the rest of the function-secret list (see `README.md`) are also configured on staging. They're not part of the DB restore.
- Re-check the runbook (`RUNBOOK.md`) to make sure the steps still match reality.

### 4. Verify the restored database (15 min)

Connect to **staging** via the SQL editor and run the same row-count query from step 1. Expected: every count is **at or very close to** the production counts as of the recovery timestamp (small drift is fine if writes were in flight at the cut).

Then pull the sample tenant to confirm the restore landed at the right point in time, not "now":

```sql
SELECT id, name, created_at
FROM public.tenants
WHERE id = '<sample tenant id from step 1>';
```

```sql
-- This row's audit log should NOT include any entries newer than the
-- recovery target. If it does, the restore landed at the wrong moment.
SELECT MAX(created_at) AS latest_log_ts
FROM public.audit_logs
WHERE tenant_id = '<sample tenant id from step 1>';
```

Record the largest `latest_log_ts` value and confirm it's earlier than the recovery target.

### 5. Smoke test on staging (5 min)

- [ ] Sign in as a test tenant admin on the staging frontend.
- [ ] Open one client record. Confirm care plan + recent shifts render.
- [ ] Open Finance → Invoices. Confirm at least one invoice appears and the partner name resolves.
- [ ] Open System health (admin → System) and confirm `v_system_health` reports clean.

If any of these fail the restore is partial — escalate to Supabase support before declaring success.

### 6. Record results (2 min)

In the quarterly ops ticket:

- [ ] Recovery target timestamp (UTC)
- [ ] Restore start + end time
- [ ] Wall-clock duration
- [ ] Row-count drift table (prod vs restored)
- [ ] Pass/fail flag for each smoke-test step
- [ ] Anything that surprised us

## What "good" looks like

- **End-to-end time < 60 min**, including verification. If we're closer to 90, escalate to Supabase about restore performance for our project.
- **Zero unexpected drift** between the recovery target and the latest audit log. Any drift > 60s means the recovery point didn't land where we asked.
- **All five smoke-test steps pass.**

## What we do if any step fails

1. Save the staging restore — do not delete the project. We'll need it for the postmortem.
2. Open a Supabase support ticket with: drill ticket link, project IDs, recovery target timestamp, restore start/end, the failed step(s).
3. Block the next production data-model change until we either repeat the drill successfully or have a documented workaround.

## When to run an *unscheduled* drill

- After any change to the storage architecture (new bucket, new RLS pattern, partition switch, table rename).
- After upgrading to a new Supabase plan tier.
- Before any large historical backfill — proves we can roll back if the backfill goes sideways.
- Immediately after a real partial-data incident, to confirm PITR didn't regress.

---

*Last reviewed: 2026-06-26.*
