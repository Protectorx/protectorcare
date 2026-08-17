-- Phase 6 slice 2 — extend upload quarantine from ONE bucket to all of them.
--
-- The scanning pipeline is genuinely good: magic-byte re-verification, SHA-256, a pluggable AV
-- adapter that fails CLOSED when unconfigured, and a DB-level read gate rather than a TypeScript
-- one. It covered exactly one bucket, because coverage depended on a CALL SITE remembering to fire
-- it — and only submit-form ever did. Sixteen other upload paths wrote straight to storage:
-- DocumentsTab, ShiftCompletionWizard, EsignPrepare, the generic FileUpload, WorkerDocumentsTab,
-- expenses receipts, the offline sync replay, avatars, compliance-logos, and the rest.
--
-- The fix is not "add a scan call to sixteen places", which rots the moment someone adds a
-- seventeenth. Coverage now hangs off storage.objects itself: anything that lands in a covered
-- bucket gets a scan row, whichever code path put it there — including the offline replay and direct
-- API writes that no application call site would ever have caught.
--
-- scan-upload was already bucket-agnostic (it takes {bucket, path}); nothing about the scanner
-- needed changing. Only the plumbing did.

create table if not exists public.upload_scan_policy (
  bucket text primary key,
  -- off     = not tracked
  -- record  = a scan row is created and the file is scanned, but reads are NOT gated
  -- enforce = reads are refused until the scan comes back clean
  mode text not null default 'record',
  -- Objects older than this are grandfathered, so turning enforcement on never strands files that
  -- were uploaded before there was anything to scan them.
  enforce_from timestamptz not null default now(),
  note text,
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='usp_mode_ck') then
    alter table public.upload_scan_policy add constraint usp_mode_ck
      check (mode in ('off','record','enforce'));
  end if;
end $$;

alter table public.upload_scan_policy enable row level security;
drop policy if exists usp_read on public.upload_scan_policy;
create policy usp_read on public.upload_scan_policy for select to authenticated using (true);
drop policy if exists usp_write on public.upload_scan_policy;
create policy usp_write on public.upload_scan_policy for all to authenticated
  using (public.has_role(auth.uid(),'platform_admin'))
  with check (public.has_role(auth.uid(),'platform_admin'));
grant select on public.upload_scan_policy to authenticated;

-- Every existing bucket is now tracked. intake-uploads keeps the enforcement it already had; the
-- rest start in 'record' so this migration cannot strand a working upload path overnight. Flipping
-- one to 'enforce' is a one-row change once an operator has confirmed AV_PROVIDER is set and the
-- coverage report is clean for that bucket.
insert into public.upload_scan_policy (bucket, mode, enforce_from, note)
select b.id,
       case when b.id = 'intake-uploads' then 'enforce' else 'record' end,
       now(),
       case when b.public then 'PUBLIC bucket — objects are served by CDN without RLS, so a read gate cannot bind here. Treat scanning as detective, not preventive.'
            else null end
  from storage.buckets b
on conflict (bucket) do nothing;

comment on table public.upload_scan_policy is
  'Which storage buckets are quarantined and how hard. Coverage used to depend on a call site '
  'remembering to fire the scanner, so it covered 1 bucket of 8; it now hangs off storage.objects. '
  'A PUBLIC bucket cannot be gated by RLS at all — objects are served by CDN — so for those, '
  'scanning is detective rather than preventive and the note says so.';

-- ---------------------------------------------------------------------------
-- Any object landing in a covered bucket gets a scan row and a scan
-- ---------------------------------------------------------------------------
-- NOTE: upload_scans.tenant_id is made nullable in the companion migration
-- 20260817111000, because this trigger frequently cannot know the tenant and refusing to record a
-- scan row would let the least attributable uploads skip quarantine entirely.
create or replace function public.tg_storage_object_quarantine()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_mode text; v_url text; v_key text; v_ext text;
begin
  select mode into v_mode from public.upload_scan_policy where bucket = new.bucket_id;
  if v_mode is null or v_mode = 'off' then return new; end if;

  v_ext := lower(nullif(substring(new.name from '\.([A-Za-z0-9]+)$'), ''));

  insert into public.upload_scans (bucket, path, declared_type, scan_status, created_at)
  values (new.bucket_id, new.name, v_ext, 'pending', now())
  on conflict (bucket, path) do nothing;

  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url';
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
    if v_url is not null and v_key is not null then
      perform net.http_post(
        url := v_url || '/functions/v1/scan-upload',
        body := jsonb_build_object('bucket', new.bucket_id, 'path', new.name),
        headers := jsonb_build_object('Content-Type','application/json',
                                      'Authorization','Bearer ' || v_key));
    end if;
  exception when others then
    null;
  end;

  return new;
end $$;

drop trigger if exists trg_storage_object_quarantine on storage.objects;
create trigger trg_storage_object_quarantine
  after insert on storage.objects
  for each row execute function public.tg_storage_object_quarantine();

-- ---------------------------------------------------------------------------
-- The read gate, as a RESTRICTIVE policy so it composes with the per-bucket ones
-- ---------------------------------------------------------------------------
create or replace function public.upload_read_allowed(_bucket text, _name text, _created timestamptz)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when not exists (select 1 from public.upload_scan_policy p
                      where p.bucket = _bucket and p.mode = 'enforce') then true
    when _created < (select enforce_from from public.upload_scan_policy where bucket = _bucket) then true
    else exists (select 1 from public.upload_scans s
                  where s.bucket = _bucket and s.path = _name and s.scan_status = 'clean')
  end;
$$;

revoke all on function public.upload_read_allowed(text,text,timestamptz) from public;
grant execute on function public.upload_read_allowed(text,text,timestamptz) to anon, authenticated, service_role;

drop policy if exists quarantine_gate on storage.objects;
create policy quarantine_gate on storage.objects
  as restrictive for select to authenticated
  using (public.upload_read_allowed(bucket_id, name, created_at));

comment on function public.upload_read_allowed(text,text,timestamptz) is
  'The quarantine read gate. RESTRICTIVE, so it ANDs with each bucket''s own policies rather than '
  'replacing them, and returns true for buckets that are not in enforce mode — adding it cannot '
  'break a path that works today.';

-- ---------------------------------------------------------------------------
-- Catch what the trigger missed, and show the gap
-- ---------------------------------------------------------------------------
create or replace function public.sweep_unscanned_uploads(_limit int default 100)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_url text; v_key text; n int := 0;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
  if v_url is null or v_key is null then return 0; end if;

  for r in
    select o.bucket_id, o.name
      from storage.objects o
      join public.upload_scan_policy p on p.bucket = o.bucket_id and p.mode <> 'off'
      left join public.upload_scans s on s.bucket = o.bucket_id and s.path = o.name
     where s.bucket is null or s.scan_status = 'pending'
     order by o.created_at desc
     limit _limit
  loop
    insert into public.upload_scans (bucket, path, scan_status, created_at)
    values (r.bucket_id, r.name, 'pending', now())
    on conflict (bucket, path) do nothing;

    perform net.http_post(
      url := v_url || '/functions/v1/scan-upload',
      body := jsonb_build_object('bucket', r.bucket_id, 'path', r.name),
      headers := jsonb_build_object('Content-Type','application/json',
                                    'Authorization','Bearer ' || v_key));
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.sweep_unscanned_uploads(int) from public, anon, authenticated;

create or replace function public.upload_scan_coverage()
returns table (bucket text, mode text, is_public boolean, objects bigint,
               scanned bigint, pending bigint, infected bigint, unscanned bigint)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select p.bucket, p.mode, b.public,
         count(o.name),
         count(*) filter (where s.scan_status = 'clean'),
         count(*) filter (where s.scan_status = 'pending'),
         count(*) filter (where s.scan_status = 'infected'),
         count(*) filter (where s.bucket is null)
    from public.upload_scan_policy p
    left join storage.buckets b on b.id = p.bucket
    left join storage.objects o on o.bucket_id = p.bucket
    left join public.upload_scans s on s.bucket = o.bucket_id and s.path = o.name
   group by p.bucket, p.mode, b.public
   order by p.bucket;
$$;

revoke all on function public.upload_scan_coverage() from public, anon;
grant execute on function public.upload_scan_coverage() to authenticated, service_role;

select cron.schedule('sweep-unscanned-uploads', '*/15 * * * *',
                     $$select public.sweep_unscanned_uploads(200);$$)
 where not exists (select 1 from cron.job where jobname = 'sweep-unscanned-uploads');

do $$
declare n int;
begin
  select count(*) into n from public.upload_scan_policy;
  if n < 1 then raise exception 'no buckets are covered'; end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                  join pg_namespace ns on ns.oid=c.relnamespace
                 where ns.nspname='storage' and c.relname='objects'
                   and t.tgname='trg_storage_object_quarantine') then
    raise exception 'the storage quarantine trigger is missing — coverage would still depend on call sites';
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects'
                   and policyname='quarantine_gate' and permissive='RESTRICTIVE') then
    raise exception 'the quarantine read gate is missing or not restrictive';
  end if;
end $$;
