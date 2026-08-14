-- Make the provider-registration declaration → verification loop actually operable.
--
-- WHAT ALREADY EXISTED (and is not rebuilt here): set_tenant_registration (declare),
-- list_pending_tenant_registrations + verify_tenant_registration (platform review/decision),
-- validate_provider_registration + trg_tenant_registration_autovalidate + a daily cron
-- (auto-verify against public.provider_register), get_claiming_context (the gate the claim UIs
-- read), and the TenantRegistrationPanel UI. The loop was built but could never complete:
--
--   1. NOBODY WAS TOLD A DECLARATION HAD ARRIVED. validate_provider_registration notifies only on
--      a verified↔unverified TRANSITION. A fresh declaration goes NULL → NULL, which is not a
--      transition, so no notification fired in either direction. Declarations sat in the review
--      queue indefinitely and PRTCAS only found them by chance.
--
--   2. THE AUTOMATION WAS INERT, SILENTLY. public.provider_register has 0 rows because both
--      provider_register_sources rows carry url='' and is_active=false. _register_match therefore
--      returns register_loaded=false, validate_provider_registration returns 'register_not_loaded'
--      and writes nothing anyone sees. There was no surface anywhere reporting "the register that
--      drives auto-verification has never loaded".
--
--   3. 36 of 42 TENANTS HAD NEVER DECLARED, so they are fail-closed out of claiming entirely, and
--      nothing prompted them.
--
-- This migration closes 1 and 2 and provides the tooling for 3. It changes no existing gate: what
-- may claim directly is still status='registered' AND verified_at IS NOT NULL.

-- ---------------------------------------------------------------------------
-- 1. Tell both sides when a declaration lands and is awaiting review
-- ---------------------------------------------------------------------------
create or replace function public.tg_notify_registration_declared()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r public.tenant_registrations;
  v_platform uuid; v_tenant_name text; v_is_platform boolean; mgr record;
begin
  -- Only a *new or changed declaration* is an event. The daily revalidation cron rewrites
  -- verified_at / verification_method / register_match on the same row; ignoring updates where the
  -- declared facts are unchanged is what keeps this from firing every night.
  if tg_op = 'UPDATE'
     and NEW.status is not distinct from OLD.status
     and NEW.registration_number is not distinct from OLD.registration_number then
    return null;
  end if;

  -- Re-read the row rather than trusting NEW: trg_tenant_registration_autovalidate is AFTER and
  -- sorts earlier, so it may already have auto-verified this declaration via its own UPDATE, which
  -- NEW would not reflect. Without this re-read we would announce "awaiting review" for something
  -- that was verified microseconds ago.
  select * into r from public.tenant_registrations
   where tenant_id = NEW.tenant_id and program = NEW.program;
  if r.tenant_id is null then return null; end if;

  -- Nothing to review unless they claim to be registered and are not yet verified.
  if r.status <> 'registered' or r.verified_at is not null then
    return null;
  end if;

  select is_platform, name into v_is_platform, v_tenant_name from public.tenants where id = r.tenant_id;
  if coalesce(v_is_platform, false) then return null; end if;  -- PRTCAS self-verifies

  -- Provider side: confirm receipt and set the expectation, so "registered" not working is never a
  -- silent mystery.
  for mgr in
    select distinct ur.user_id from public.user_roles ur
      join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = r.tenant_id and ur.role = 'company_admin'::app_role
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
    values (r.tenant_id, mgr.user_id,
      upper(r.program) || ' registration submitted for verification',
      'We received your ' || upper(r.program) || ' registration number and are verifying it against the '
      || 'official register. Until it is verified you keep operating under the Protector & Care umbrella '
      || 'and cannot claim directly.',
      'info', false, '/admin');
  end loop;

  -- Platform side: this is the handoff that was missing entirely.
  select id into v_platform from public.tenants where is_platform is true order by created_at limit 1;
  if v_platform is not null then
    for mgr in
      select distinct ur.user_id from public.user_roles ur
        join public.profiles pr on pr.id = ur.user_id
       where pr.tenant_id = v_platform and ur.role = 'platform_admin'::app_role
    loop
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (v_platform, mgr.user_id,
        'Provider registration awaiting verification',
        coalesce(v_tenant_name, 'A tenant') || ' declared ' || upper(r.program) || ' registration '
        || coalesce(r.registration_number, '(no number)')
        || case when r.verification_method = 'register_review'
                then ' — the official register did not match it.'
                when coalesce((r.register_match->>'register_loaded')::boolean, false) then '.'
                else ' — the official register is not loaded, so it could not be auto-checked.' end,
        'warning', false, '/admin');
    end loop;
  end if;

  return null;
end;
$$;

-- Plain AFTER INSERT OR UPDATE, not `UPDATE OF status, registration_number`: `UPDATE OF` matches the
-- columns named in the UPDATE *statement* rather than the columns that changed, so it is not a
-- reliable filter. The body compares OLD/NEW explicitly instead, which is exact.
drop trigger if exists trg_registration_declared_notify on public.tenant_registrations;
create trigger trg_registration_declared_notify
  after insert or update on public.tenant_registrations
  for each row execute function public.tg_notify_registration_declared();

comment on function public.tg_notify_registration_declared() is
  'Notifies the declaring provider and PRTCAS platform admins when a registration is declared and is awaiting verification. Closes the gap where validate_provider_registration only notified on a verified<->unverified transition, so a fresh declaration (NULL -> NULL) told nobody.';

-- ---------------------------------------------------------------------------
-- 2. One place that answers "is this workflow actually working?"
-- ---------------------------------------------------------------------------
create or replace function public.registration_workflow_status()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_out jsonb;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'programs', (
      select coalesce(jsonb_agg(x order by x->>'program'), '[]'::jsonb) from (
        select jsonb_build_object(
          'program', p,
          -- Auto-verification is impossible while this is 0; that is the single most important
          -- number on this whole surface.
          'register_rows', (select count(*) from public.provider_register pr where pr.program = p),
          'register_last_loaded', (select max(pr.imported_at) from public.provider_register pr where pr.program = p),
          'sources', (
            select coalesce(jsonb_agg(jsonb_build_object(
              'id', s.id, 'label', s.source_label,
              'url', s.url, 'configured', coalesce(nullif(btrim(s.url), ''), null) is not null,
              'format', s.format, 'is_active', s.is_active,
              'last_run_at', s.last_run_at, 'last_status', s.last_status,
              'last_error', s.last_error, 'last_rows', s.last_rows) order by s.source_label), '[]'::jsonb)
            from public.provider_register_sources s where s.program = p),
          'declared_registered',   (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'registered'),
          'verified',              (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'registered' and r.verified_at is not null),
          'awaiting_verification', (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'registered' and r.verified_at is null),
          'register_review',       (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.verification_method = 'register_review'),
          'under_umbrella',        (select count(*) from public.tenant_registrations r
                                     where r.program = p and r.status = 'unregistered'),
          'not_declared',          (select count(*) from public.tenants t
                                     where not exists (select 1 from public.tenant_registrations r2
                                                        where r2.tenant_id = t.id and r2.program = p))
        ) as x
        from unnest(array['ndis','aged_care']) p
      ) s2
    ),
    'tenants_total', (select count(*) from public.tenants),
    'tenants_no_declaration_at_all', (
      select count(*) from public.tenants t
       where not exists (select 1 from public.tenant_registrations r where r.tenant_id = t.id)),
    'checked_at', now()
  ) into v_out;

  return v_out;
end;
$$;

revoke all on function public.registration_workflow_status() from public, anon;
grant execute on function public.registration_workflow_status() to authenticated;

comment on function public.registration_workflow_status() is
  'Platform-only health view of the registration workflow: how many rows each official register holds (0 = auto-verification cannot work), each source''s configuration and last ingest result, and the per-program declaration funnel (declared / verified / awaiting / register_review / under umbrella / never declared).';

-- ---------------------------------------------------------------------------
-- 3. Configure a register source from the UI instead of by hand-written SQL
-- ---------------------------------------------------------------------------
create or replace function public.set_provider_register_source(
  _program text,
  _source_label text,
  _url text,
  _format text default 'csv',
  _is_active boolean default false
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if _program not in ('ndis','aged_care') then
    raise exception 'invalid program: %', _program using errcode = '22023';
  end if;
  if _format not in ('csv','xlsx') then
    raise exception 'invalid format: %', _format using errcode = '22023';
  end if;
  -- Refuse to activate a source with no URL: that is exactly the state that made the whole
  -- automation silently inert.
  if _is_active and coalesce(btrim(_url), '') = '' then
    raise exception 'cannot activate a source with no url' using errcode = '22023';
  end if;
  if coalesce(btrim(_url), '') <> '' and _url !~* '^https?://' then
    raise exception 'url must be http(s)' using errcode = '22023';
  end if;

  insert into public.provider_register_sources (program, source_label, url, format, is_active)
  values (_program, _source_label, btrim(coalesce(_url,'')), _format, _is_active)
  on conflict (program, source_label) do update
    set url = excluded.url, format = excluded.format,
        is_active = excluded.is_active, updated_at = now();
end;
$$;

revoke all on function public.set_provider_register_source(text,text,text,text,boolean) from public, anon;
grant execute on function public.set_provider_register_source(text,text,text,text,boolean) to authenticated;

comment on function public.set_provider_register_source(text,text,text,text,boolean) is
  'Platform-only: point a program''s official-register ingest at a URL. Refuses to activate a source with an empty URL, since an active-but-empty source is what left provider_register at 0 rows and auto-verification permanently inert.';

-- ---------------------------------------------------------------------------
-- 4. Nudge the tenants who have never declared (they are fail-closed out of claiming)
-- ---------------------------------------------------------------------------
create or replace function public.nudge_undeclared_registrations(_program text default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_n int := 0; rec record;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if _program is not null and _program not in ('ndis','aged_care') then
    raise exception 'invalid program: %', _program using errcode = '22023';
  end if;

  for rec in
    select distinct t.id as tenant_id, ur.user_id, p.program
      from public.tenants t
      cross join unnest(case when _program is null then array['ndis','aged_care']
                             else array[_program] end) as p(program)
      join public.profiles pr on pr.tenant_id = t.id
      join public.user_roles ur on ur.user_id = pr.id and ur.role = 'company_admin'::app_role
     where coalesce(t.is_platform, false) = false
       and not exists (select 1 from public.tenant_registrations r
                        where r.tenant_id = t.id and r.program = p.program)
       -- Only nudge about a programme they actually operate in.
       and exists (select 1 from public.tenant_capabilities tc
                    where tc.tenant_id = t.id and tc.enabled
                      and tc.capability = 'care.' || p.program)
       -- Don't re-send if an unread nudge for this programme is already sitting there.
       and not exists (select 1 from public.notifications n
                        where n.tenant_id = t.id and n.user_id = ur.user_id and not n.is_read
                          and n.title = upper(p.program) || ' registration not declared')
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
    values (rec.tenant_id, rec.user_id,
      upper(rec.program) || ' registration not declared',
      'You have not told us whether you are a registered ' || upper(rec.program) || ' provider. '
      || 'Until you declare it we cannot route your claims — declare it in Admin → Registration.',
      'warning', false, '/admin');
    v_n := v_n + 1;
  end loop;

  return v_n;
end;
$$;

revoke all on function public.nudge_undeclared_registrations(text) from public, anon;
grant execute on function public.nudge_undeclared_registrations(text) to authenticated;

comment on function public.nudge_undeclared_registrations(text) is
  'Platform-only: notify company admins of tenants that have never declared a registration for a programme they hold the capability for. Idempotent — skips tenants with an unread nudge already outstanding.';
