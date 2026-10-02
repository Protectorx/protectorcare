-- G1 — public demo requests and "Contact sales" reach PRTCAS sales (they were stored and went nowhere).
--
--  * demo_requests gains source ('demo' | 'contact_sales'), plan_interest (a public plan code or null),
--    lead_id and notified_admins.
--  * On INSERT (submit-demo-request is the only writer, service role) a BEFORE trigger creates a lead in
--    the PRTCAS platform tenant's CRM (`leads`, source website_demo / website_contact_sales) and notifies
--    every PRTCAS operator (platform_admin, or company_admin of the platform tenant — is_prtcas_operator).
--    It runs after the per-email rate-limit trigger (trigger names fire alphabetically). If no platform
--    tenant is flagged the insert FAILS (no_platform_tenant): the form then reports the failure instead
--    of confirming an enquiry nobody can see.
--  * PRTCAS "Sales enquiries": prtcas_sales_enquiries(_status) lists website enquiries with their notes;
--    prtcas_set_enquiry_status(_lead_id, _status, _note) moves one through new → contacted → qualified →
--    converted | lost, with an optional note (notes table) and an audit_logs row. PRTCAS-only.
--  * admin_nav_badges() gains 'sales_enquiries' (new website enquiries) for PRTCAS operators.

alter table public.demo_requests add column if not exists source text not null default 'demo';
alter table public.demo_requests add column if not exists plan_interest text;
alter table public.demo_requests add column if not exists lead_id uuid;
alter table public.demo_requests add column if not exists notified_admins integer;
do $$ begin
  alter table public.demo_requests add constraint demo_requests_source_chk check (source in ('demo','contact_sales'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.demo_requests add constraint demo_requests_plan_interest_chk
    check (plan_interest is null or plan_interest in ('starter','professional','business','enterprise'));
exception when duplicate_object then null; end $$;

alter table public.leads add column if not exists plan_interest text;
alter table public.leads add column if not exists message text;
alter table public.leads add column if not exists demo_request_id uuid;
alter table public.leads add column if not exists status_changed_at timestamptz;
alter table public.leads add column if not exists status_changed_by uuid;
create unique index if not exists leads_demo_request_uidx on public.leads (demo_request_id) where demo_request_id is not null;
create index if not exists leads_website_enquiries_idx on public.leads (tenant_id, created_at desc) where demo_request_id is not null;

-- Every PRTCAS operator (same rule as is_prtcas_operator()).
create or replace function public._prtcas_operator_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select distinct ur.user_id from public.user_roles ur
   where ur.role = 'platform_admin'::app_role
  union
  select distinct ur.user_id from public.user_roles ur
    join public.profiles p on p.id = ur.user_id
    join public.tenants t on t.id = p.tenant_id and t.is_platform is true
   where ur.role = 'company_admin'::app_role
$$;
revoke all on function public._prtcas_operator_ids() from public, anon, authenticated;

create or replace function public.tg_demo_request_to_lead()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_plat uuid; v_lead uuid; v_n int := 0; v_uid uuid; v_title text; v_msg text;
begin
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    raise exception 'no_platform_tenant' using errcode = 'P0001',
      hint = 'No tenant is flagged is_platform, so a website enquiry would reach nobody.';
  end if;
  new.source := coalesce(new.source, 'demo');
  insert into public.leads (tenant_id, name, email, phone, company, source, status, plan_interest, message, demo_request_id)
  values (v_plat, new.name, new.email, new.phone, new.company,
          case when new.source = 'contact_sales' then 'website_contact_sales' else 'website_demo' end,
          'new', new.plan_interest, new.message, new.id)
  returning id into v_lead;
  v_title := case when new.source = 'contact_sales' then 'New sales enquiry' else 'New demo request' end
             || case when new.plan_interest is not null then ' (' || initcap(new.plan_interest) || ')' else '' end;
  v_msg := new.name || coalesce(' — ' || nullif(new.company, ''), '') || ' · ' || new.email;
  for v_uid in select * from public._prtcas_operator_ids() loop
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (v_plat, v_uid, v_title, v_msg, 'info', '/admin/sales-enquiries?lead=' || v_lead::text);
    v_n := v_n + 1;
  end loop;
  new.lead_id := v_lead;
  new.notified_admins := v_n;
  return new;
end;
$$;
revoke all on function public.tg_demo_request_to_lead() from public, anon, authenticated;
drop trigger if exists trg_demo_requests_zz_lead on public.demo_requests;
create trigger trg_demo_requests_zz_lead before insert on public.demo_requests
  for each row execute function public.tg_demo_request_to_lead();

-- ── PRTCAS Sales enquiries ──────────────────────────────────────────────────────────────────────
-- _status: 'open' (new / contacted / qualified) | 'closed' (converted / lost) | 'all'
create or replace function public.prtcas_sales_enquiries(_status text default 'open')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_plat uuid; v_status text := coalesce(_status, 'open');
begin
  perform public._require_prtcas();
  if v_status not in ('open','closed','all') then raise exception 'invalid_status' using errcode = '22023'; end if;
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then raise exception 'no_platform_tenant' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'counts', jsonb_build_object(
      'new', (select count(*) from public.leads l where l.tenant_id = v_plat and l.demo_request_id is not null and l.deleted_at is null and l.status = 'new'),
      'open', (select count(*) from public.leads l where l.tenant_id = v_plat and l.demo_request_id is not null and l.deleted_at is null and l.status in ('new','contacted','qualified')),
      'closed', (select count(*) from public.leads l where l.tenant_id = v_plat and l.demo_request_id is not null and l.deleted_at is null and l.status in ('converted','lost'))),
    'enquiries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'name', l.name, 'email', l.email, 'phone', l.phone, 'company', l.company,
               'message', l.message, 'source', l.source, 'plan_interest', l.plan_interest, 'status', l.status,
               'created_at', l.created_at, 'status_changed_at', l.status_changed_at,
               'notes', coalesce((select jsonb_agg(jsonb_build_object('body', n.body, 'created_at', n.created_at,
                                                                     'author', (select p.full_name from public.profiles p where p.id = n.created_by))
                                                   order by n.created_at desc)
                                    from public.notes n where n.tenant_id = v_plat and n.entity_type = 'lead' and n.entity_id = l.id), '[]'::jsonb))
             order by (l.status <> 'new'), l.created_at desc)
        from (select * from public.leads x
               where x.tenant_id = v_plat and x.demo_request_id is not null and x.deleted_at is null
                 and (v_status = 'all'
                      or (v_status = 'open' and x.status in ('new','contacted','qualified'))
                      or (v_status = 'closed' and x.status in ('converted','lost')))
               order by x.created_at desc limit 300) l), '[]'::jsonb));
end;
$$;
revoke all on function public.prtcas_sales_enquiries(text) from public, anon;
grant execute on function public.prtcas_sales_enquiries(text) to authenticated;

create or replace function public.prtcas_set_enquiry_status(_lead_id uuid, _status text, _note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := public._require_prtcas(); v_plat uuid; l public.leads; v_note text := nullif(btrim(coalesce(_note, '')), '');
begin
  if public.current_user_is_auditor() then raise exception 'not_authorised' using errcode = '42501'; end if;
  if _status is null or _status not in ('new','contacted','qualified','converted','lost') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if v_note is not null and length(v_note) > 2000 then raise exception 'note_too_long' using errcode = '22023'; end if;
  select id into v_plat from public.tenants where is_platform is true limit 1;
  select * into l from public.leads where id = _lead_id and tenant_id = v_plat and demo_request_id is not null and deleted_at is null for update;
  if l.id is null then raise exception 'enquiry_not_found' using errcode = '42501'; end if;
  if l.status = _status and v_note is null then raise exception 'no_change' using errcode = '22023'; end if;
  update public.leads
     set status = _status,
         status_changed_at = case when status <> _status then now() else status_changed_at end,
         status_changed_by = case when status <> _status then v_uid else status_changed_by end,
         assigned_to = coalesce(assigned_to, v_uid),
         updated_at = now()
   where id = l.id;
  if v_note is not null then
    insert into public.notes (tenant_id, entity_type, entity_id, body, created_by) values (v_plat, 'lead', l.id, v_note, v_uid);
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_plat, v_uid, 'sales_enquiry_status', 'lead', l.id,
          jsonb_build_object('status', l.status), jsonb_build_object('status', _status, 'note', v_note is not null));
  return jsonb_build_object('ok', true, 'status', _status, 'previous', l.status);
end;
$$;
revoke all on function public.prtcas_set_enquiry_status(uuid, text, text) from public, anon;
grant execute on function public.prtcas_set_enquiry_status(uuid, text, text) to authenticated;

-- ── sidebar badge ───────────────────────────────────────────────────────────────────────────────
create or replace function public.admin_nav_badges()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_prtcas boolean;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then return '{}'::jsonb; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  v_prtcas := public.is_prtcas_operator(v_uid);
  return jsonb_strip_nulls(jsonb_build_object(
    'timesheet_approvals', (select count(*) from public.worker_timesheets w where w.tenant_id = v_tenant and w.status = 'submitted'),
    'profile_change_approvals', (select count(*) from public.profile_change_requests r where r.tenant_id = v_tenant and r.status = 'pending'),
    'subcontractor_claims', (select count(*) from public.subcontractor_shift_claims c where c.tenant_id = v_tenant and c.status = 'pending_review'),
    'restricted_payments', (select count(*) from public.payment_restrictions p where p.tenant_id = v_tenant and p.status <> 'cleared'),
    'portal_requests',
        (select count(*) from public.portal_requests pr where pr.tenant_id = v_tenant and pr.status = 'pending')
      + (select count(*) from public.approval_requests ar where ar.tenant_id = v_tenant and ar.request_type = 'worker_access' and ar.status = 'pending'),
    'prtcas_approvals', case when v_prtcas then
        (select count(*) from public.approval_instances i join public.approval_workflows w on w.id = i.workflow_id
          where i.tenant_id = v_tenant and i.status = 'pending'
            and (public.has_role(v_uid, 'platform_admin'::app_role)
                 or exists (select 1 from public.user_roles ur where ur.user_id = v_uid
                             and ur.role::text = (coalesce(i.steps, w.steps) -> i.current_step ->> 'approver_role'))))
      + (select count(*) from public.business_entities b where b.tenant_id = v_tenant and b.onboarding_status in ('submitted', 'changes_requested'))
      + (select count(*) from public.employees e where e.tenant_id = v_tenant and e.onboarding_status = 'submitted')
      + (select count(*) from public.care_plans cp where cp.tenant_id = v_tenant and cp.review_status = 'pending_review') end,
    'regulatory_notices', case when v_prtcas then
        (select count(*) from public.platform_regulatory_notices n where n.status <> 'acknowledged') end,
    'ai_staged', case when v_prtcas then
        (select count(*) from public.care_plans cp where cp.review_status = 'pending_review')
      + (select count(*) from public.pm_invoice_intake i where i.status = 'extracted') end,
    'sales_enquiries', case when v_prtcas then
        (select count(*) from public.leads l join public.tenants t on t.id = l.tenant_id and t.is_platform is true
          where l.demo_request_id is not null and l.deleted_at is null and l.status = 'new') end));
end; $$;
revoke all on function public.admin_nav_badges() from public, anon;
grant execute on function public.admin_nav_badges() to authenticated;
