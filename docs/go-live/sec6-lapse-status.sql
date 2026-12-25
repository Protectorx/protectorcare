-- After migrations 20261226060300 and 20261226060400 (SEC6) are applied: expired organisations' read-only windows
-- and the purge's dry runs. Read-only: runs in a read-only transaction that is rolled back. Safe to run any time.
--
--   1. Organisations by access state: open, read_only (expired, in the window or not yet recorded), closed.
--   2. Windows: in the window, and past the window (closed, waiting for the purge), with the earliest and latest close
--      and which notices have gone out.
--   3. Each window, nearest close first.
--   4. The purge: the latest dry run or refusal of each organisation still waiting, and each real purge (counts only).
--   5. Files of real purges that the Storage API has not removed (after 5 failed attempts they wait for a person).
--      While tenant_purge_setting.live is false (as shipped) every row is a dry run or a refusal; the owner reviews
--      these counts before switching it on.
begin transaction read only;

-- 1. by access state
select public.tenant_access_state(t.id) as access, count(*) as organisations
  from public.tenants t
 group by 1
 order by 1;

-- 2. in the window / past the window
select case when w.closes_at > now() then 'in the window' else 'past the window' end as window_state,
       count(*) as organisations, min(w.closes_at) as first_close, max(w.closes_at) as last_close,
       count(*) filter (where w.notice_opened_at is not null) as told_at_opening,
       count(*) filter (where w.notice_7d_at is not null) as told_7_days,
       count(*) filter (where w.notice_1d_at is not null) as told_1_day
  from public.tenant_lapse_windows w
 group by 1
 order by 1;

-- 3. each window
select t.name, w.lock_reason, w.opened_at, w.closes_at, public.tenant_access_state(w.tenant_id) as access,
       w.notice_opened_at, w.notice_7d_at, w.notice_1d_at,
       (select count(*) from public.tenant_lapse_notices n
         where n.tenant_id = w.tenant_id and n.window_opened_at = w.opened_at and n.status = 'no_contact') as notices_no_contact
  from public.tenant_lapse_windows w join public.tenants t on t.id = w.tenant_id
 order by w.closes_at;

-- 4. the purge
select (select live from public.tenant_purge_setting) as purge_live, p.status, p.dry_run, p.purged_tenant_id,
       (select t.name from public.tenants t where t.id = p.purged_tenant_id) as name_if_still_there,
       p.window_closed_at, p.rows_total, p.logins_detached, p.files_total, p.files_deleted, p.refusal, p.created_at,
       p.row_counts
  from public.tenant_data_purges p
 order by p.created_at desc;

-- 5. files still to remove
select p.purged_tenant_id, f.bucket_id, count(*) as files, max(f.attempts) as most_attempts, min(f.last_error) as an_error
  from public.tenant_purge_files f join public.tenant_data_purges p on p.id = f.purge_id
 group by 1, 2
 order by 3 desc;

rollback;
