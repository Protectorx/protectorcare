-- Close the three gaps left open by the quarantine extension.
--
-- CORRECTION TO THE PREVIOUS MIGRATION'S PREMISE: all eight buckets are PRIVATE
-- (storage.buckets.public = false for every one). The earlier note about avatars and
-- compliance-logos being CDN-served and therefore ungateable was wrong — it came from how the app
-- builds URLs for them, not from the bucket configuration. The read gate can bind on every bucket
-- here, so nothing is permanently unprotectable. The public-bucket handling below is kept as a
-- backstop for a bucket that is made public later; it is not currently load-bearing.

-- ---------------------------------------------------------------------------
-- 1. Enforcement, but only where the scanner has DEMONSTRABLY worked
-- ---------------------------------------------------------------------------
create or replace function public.scanner_is_working(_bucket text, _within interval default interval '30 days')
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  -- A real engine, a real verdict, recently. 'clean' with no engine is the unconfigured no-op that
  -- used to be recorded before the adapter failed closed, and must not count as proof of anything.
  select exists (
    select 1 from public.upload_scans
     where bucket = _bucket
       and scan_engine is not null
       and coalesce(scan_detail, '') not ilike '%not set%'
       and scan_status in ('clean','infected')
       and scanned_at > now() - _within
  );
$$;

revoke all on function public.scanner_is_working(text,interval) from public, anon;
grant execute on function public.scanner_is_working(text,interval) to authenticated, service_role;

create or replace function public.enable_upload_enforcement(_bucket text, _force boolean default false)
returns text language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_unscanned int; v_public boolean;
begin
  if not public.has_role(auth.uid(),'platform_admin') then
    raise exception 'only a platform administrator can change quarantine enforcement'
      using errcode='42501';
  end if;
  if not exists (select 1 from public.upload_scan_policy where bucket = _bucket) then
    raise exception 'bucket % is not tracked', _bucket using errcode='42704';
  end if;

  select b.public into v_public from storage.buckets b where b.id = _bucket;
  if coalesce(v_public,false) then
    raise exception
      'bucket % is PUBLIC — objects are served by CDN without RLS, so a read gate cannot bind. Make the bucket private first, or rely on infected-object removal.',
      _bucket using errcode='22023';
  end if;

  -- Enforcing with an unconfigured scanner makes every new upload unreadable: the adapter returns
  -- 'unconfigured', scan-upload maps that to 'error', and the gate refuses anything but 'clean'.
  if not _force and not public.scanner_is_working(_bucket) then
    raise exception
      'refusing to enforce on %: no real AV verdict recorded in the last 30 days, so every new upload would be stranded as unreadable. Set AV_PROVIDER (and its credentials), upload one file, then retry.',
      _bucket using errcode='22023';
  end if;

  select count(*) into v_unscanned
    from storage.objects o
    left join public.upload_scans s on s.bucket=o.bucket_id and s.path=o.name
   where o.bucket_id = _bucket and s.bucket is null;

  -- Grandfather everything that exists right now, so switching on cannot orphan a working file.
  update public.upload_scan_policy
     set mode = 'enforce', enforce_from = now(), updated_at = now()
   where bucket = _bucket;

  return format('enforcing on %s; %s pre-existing object(s) grandfathered', _bucket, v_unscanned);
end $$;

revoke all on function public.enable_upload_enforcement(text,boolean) from public, anon, authenticated;
grant execute on function public.enable_upload_enforcement(text,boolean) to authenticated, service_role;

comment on function public.enable_upload_enforcement(text,boolean) is
  'Turns on the quarantine read gate for one bucket. Refuses unless a real AV engine has returned a '
  'verdict recently, because enforcing with an unconfigured scanner makes every new upload unreadable.';

-- ---------------------------------------------------------------------------
-- 2. Attribution: derive what was derivable, keep the record unconditional
-- ---------------------------------------------------------------------------
update public.upload_scans s
   set tenant_id = t.id
  from public.tenants t
 where s.tenant_id is null
   and split_part(s.path, '/', 1) ~ '^[0-9a-fA-F-]{36}$'
   and t.id = split_part(s.path, '/', 1)::uuid;

update public.upload_scans s
   set tenant_id = p.tenant_id
  from storage.objects o
  join public.profiles p on p.id = o.owner
 where s.tenant_id is null
   and o.bucket_id = s.bucket and o.name = s.path
   and p.tenant_id is not null;

create or replace function public.unattributed_upload_scans()
returns table (bucket text, path text, scan_status text, created_at timestamptz)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select s.bucket, s.path, s.scan_status::text, s.created_at
    from public.upload_scans s where s.tenant_id is null order by s.created_at desc;
$$;

revoke all on function public.unattributed_upload_scans() from public, anon;
grant execute on function public.unattributed_upload_scans() to service_role;

-- ---------------------------------------------------------------------------
-- 3. Backstop: if a bucket is ever made public, an infected object is removed
-- ---------------------------------------------------------------------------
create or replace function public.tg_remove_infected_public_object()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_public boolean;
begin
  if new.scan_status <> 'infected' then return new; end if;
  if coalesce(old.scan_status::text,'') = 'infected' then return new; end if;
  select b.public into v_public from storage.buckets b where b.id = new.bucket;
  if not coalesce(v_public,false) then return new; end if;

  delete from storage.objects where bucket_id = new.bucket and name = new.path;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (new.tenant_id, null, 'infected_public_object_removed', 'storage_object', null,
          jsonb_build_object('bucket', new.bucket, 'path', new.path,
                             'engine', new.scan_engine, 'detail', new.scan_detail,
                             'why', 'a public bucket is served by CDN without RLS, so the read gate cannot bind — removal is the only enforcement'));
  return new;
end $$;

drop trigger if exists trg_remove_infected_public_object on public.upload_scans;
create trigger trg_remove_infected_public_object
  after update of scan_status on public.upload_scans
  for each row execute function public.tg_remove_infected_public_object();

do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                  where c.relname='upload_scans' and t.tgname='trg_remove_infected_public_object') then
    raise exception 'the infected-public-object removal trigger is missing';
  end if;
end $$;
