-- Weekly grouped invoices per participant (owner decision: "I want grouped invoices per participant weekly").
--
-- Before: every billing path (bill_completed_shift via worker completion / clock-out / authorisation /
-- the hourly sweeper, the staff shift-invoice generator, and the staff browser chain) created ONE
-- invoice per shift, keyed source_type 'client_shift' + source_id = the shift.
--
-- After:
--   * Each participant gets ONE invoice per billing week per payer. The billing week is Monday–Sunday
--     of the shift's SERVICE date (client_shifts.shift_date is already the tenant-local date). The week
--     is "closed" at Monday 00:00 in the tenant's timezone (public.tenant_tz: tenants.timezone, default
--     Australia/Sydney — every tenant in prod is Australia/Sydney today).
--   * The payer key is classification config (ndis.ndia_managed / ndis.plan_managed / ndis.self_managed /
--     aged_care.sah) + care plan + billing partner, so an NDIA-managed and a Support at Home engagement for
--     the same person never share an invoice. (Private/non-funded segments are not billed by this chain at
--     all — bill_completed_shift only bills 'ndis' and 'aged_care' segments, unchanged.)
--   * bill_completed_shift keeps every gate it had (engagement + classification, subcontractor
--     authorisation, no price, no hours, unit of measure) and now adds the shift as a LINE on the open
--     DRAFT invoice for (participant, week, payer): support item, service date, quantity, unit, rate, GST
--     treatment and shift_id per line, so NDIS claims / plan-manager invoices / SaH reporting still work
--     per line. Budget debit (now keyed per SHIFT) and subcontractor remittance stay per shift, at the
--     moment the shift is billed, exactly as before.
--   * A shift can only ever be on one live invoice: public.invoice_shift_links has a unique index on
--     shift_id among unreleased links. A link is released only when its invoice is soft-deleted (the same
--     rule #36's source dedupe used: a deleted invoice frees the shift for re-billing) or its line is
--     removed from a draft.
--   * public.finalize_weekly_invoices() (pg_cron, hourly at :50) issues every draft whose week has closed
--     (plus a 6 hour grace for late completions, i.e. from Monday 06:00 local): real invoice number via
--     next_invoice_number, status draft -> approved (the state approve_shift_invoices used for shift
--     invoices, which billing runs and accounting sync pick up), issued/due dates, lock. Then the
--     downstream bill_completed_shift used to fire per shift now fires per invoice: plan-manager review
--     queue (plan_manager_invoice route), NDIS claim drafting per line (ndia_proda route), and the invoice
--     becomes visible to accounting sync (which now skips OPEN weekly drafts).
--   * Staff can issue a closed week's draft immediately (issue_weekly_invoices = "Issue now");
--     approve_shift_invoices does the same for weekly drafts in closed weeks. An OPEN week can't be issued
--     early; its status/number can only change through the issue function.
--   * A shift completed after its week's invoice was already issued goes on a new (supplementary) draft
--     for the same participant-week-payer, issued by the next finalisation run.
--   * Legacy per-shift invoices (source_type 'client_shift') are still recognised everywhere (backfilled
--     into invoice_shift_links; helpers fall back to them). Prod had zero invoices when this was written.
--
-- Consumers updated here: _invoice_client, resolve_invoice_participant, resolve_invoice_provider,
-- bill_unbilled_completed_shifts, approve_shift_invoices, tg_shift_funding_commit, _billing_run_candidates,
-- billing_ops_overview, _mportal_reviews, mportal_statement, mportal_budget, prtcas_shift_sample,
-- get_participant_plan_statement. bill_selected_shifts / bill_my_completed_shift / authorize_shift /
-- worker_mobile_clock_out call bill_completed_shift and need no change.

-- ─────────────────────────────── 0. patch helper (this session only) ───────────────────────────────
-- Replaces exactly ONE occurrence of a snippet inside a live function definition (whitespace-insensitive)
-- and re-creates the function (grants, volatility and security are preserved by CREATE OR REPLACE).
-- Fails the migration if the snippet is missing or ambiguous, so drift is never silently skipped.
create or replace function pg_temp._wk_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'weekly invoices: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

-- ─────────────────────────────── 1. schema ───────────────────────────────
alter table public.invoices
  add column if not exists billing_client_id uuid references public.clients(id),
  add column if not exists billing_week_start date,
  add column if not exists billing_payer_key text,
  add column if not exists billing_config_key text,
  add column if not exists billing_care_plan_id uuid;

comment on column public.invoices.billing_client_id is 'Weekly participant invoices (source_type participant_week): the participant billed.';
comment on column public.invoices.billing_week_start is 'Weekly participant invoices: Monday of the billing week (service dates Mon–Sun).';
comment on column public.invoices.billing_payer_key is 'Weekly participant invoices: config_key:care_plan:partner — one invoice per participant per week per payer.';

alter table public.invoices drop constraint if exists invoices_participant_week_keys_chk;
alter table public.invoices add constraint invoices_participant_week_keys_chk check (
  source_type is distinct from 'participant_week'
  or (billing_client_id is not null and billing_week_start is not null and billing_payer_key is not null
      and extract(isodow from billing_week_start) = 1 and source_id = id));

-- One OPEN draft per participant / week / payer.
create unique index if not exists invoices_open_week_draft_uq
  on public.invoices (tenant_id, billing_client_id, billing_week_start, billing_payer_key)
  where source_type = 'participant_week' and status = 'draft' and deleted_at is null;
create index if not exists idx_invoices_participant_week
  on public.invoices (tenant_id, billing_client_id, billing_week_start)
  where source_type = 'participant_week';

alter table public.invoice_line_items
  add column if not exists shift_id uuid references public.client_shifts(id) on delete set null;
comment on column public.invoice_line_items.shift_id is 'The shift this line bills (set by the billing chain only).';
create index if not exists idx_invoice_line_items_shift on public.invoice_line_items (shift_id) where shift_id is not null;
create index if not exists idx_invoice_line_items_invoice on public.invoice_line_items (invoice_id);

-- The no-double-billing guarantee: a shift is on at most one live invoice.
create table if not exists public.invoice_shift_links (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  shift_id        uuid not null references public.client_shifts(id) on delete cascade,
  invoice_id      uuid not null references public.invoices(id) on delete cascade,
  line_item_id    uuid references public.invoice_line_items(id) on delete cascade,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  released_at     timestamptz,
  released_reason text
);
comment on table public.invoice_shift_links is
  'Which live invoice bills each shift. Unique per shift while unreleased; released only when the invoice is '
  'soft-deleted or the line is removed from a draft. Written only by the billing functions.';
create unique index if not exists invoice_shift_links_live_uq on public.invoice_shift_links (shift_id) where released_at is null;
create index if not exists idx_invoice_shift_links_invoice on public.invoice_shift_links (invoice_id);

alter table public.invoice_shift_links enable row level security;
drop policy if exists "Tenant isolation read" on public.invoice_shift_links;
create policy "Tenant isolation read" on public.invoice_shift_links
  for select to authenticated using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists staff_write_insert on public.invoice_shift_links;
drop policy if exists staff_write_update on public.invoice_shift_links;
drop policy if exists staff_write_delete on public.invoice_shift_links;
create policy staff_write_insert on public.invoice_shift_links as restrictive for insert to authenticated with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_update on public.invoice_shift_links as restrictive for update to authenticated using (public.is_tenant_staff(auth.uid())) with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_delete on public.invoice_shift_links as restrictive for delete to authenticated using (public.is_tenant_staff(auth.uid()));
-- No permissive write policy and no write grant: only the SECURITY DEFINER billing functions write links.
revoke all on public.invoice_shift_links from anon;
revoke insert, update, delete, truncate on public.invoice_shift_links from authenticated;
grant select on public.invoice_shift_links to authenticated;
grant all on public.invoice_shift_links to service_role;

-- Backfill: legacy per-shift invoices keep their shift reserved.
insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id, created_at)
select i.tenant_id, i.source_id, i.id, i.created_at
  from public.invoices i
  join public.client_shifts cs on cs.id = i.source_id
 where i.source_type in ('client_shift', 'shift') and i.deleted_at is null
on conflict do nothing;
update public.invoice_line_items li set shift_id = i.source_id
  from public.invoices i
 where li.invoice_id = i.id and li.shift_id is null
   and i.source_type in ('client_shift', 'shift')
   and exists (select 1 from public.client_shifts cs where cs.id = i.source_id);

-- ─────────────────────────────── 2. helpers ───────────────────────────────
create or replace function public.shift_invoice_id(_shift_id uuid)
returns uuid
language sql stable
set search_path = public, pg_catalog
as $$
  select coalesce(
    (select l.invoice_id from public.invoice_shift_links l
      where l.shift_id = _shift_id and l.released_at is null limit 1),
    -- legacy per-shift invoice not (yet) linked
    (select i.id from public.invoices i
      where i.source_type in ('client_shift', 'shift') and i.source_id = _shift_id and i.deleted_at is null
      limit 1));
$$;
comment on function public.shift_invoice_id(uuid) is 'The live invoice billing this shift (weekly line link, or a legacy per-shift invoice), else null.';
revoke all on function public.shift_invoice_id(uuid) from public, anon;
grant execute on function public.shift_invoice_id(uuid) to authenticated, service_role;

create or replace function public.shift_billed_amount(_shift_id uuid)
returns numeric
language sql stable
set search_path = public, pg_catalog
as $$
  select coalesce(
    (select sum(li.subtotal)
       from public.invoice_shift_links l
       join public.invoices i on i.id = l.invoice_id
       join public.invoice_line_items li on li.invoice_id = l.invoice_id and li.shift_id = l.shift_id
      where l.shift_id = _shift_id and l.released_at is null
        and i.source_type = 'participant_week' and i.deleted_at is null and i.status::text <> 'cancelled'),
    (select i.total from public.invoices i
      where i.source_type in ('client_shift', 'shift') and i.source_id = _shift_id
        and i.deleted_at is null and i.status::text <> 'cancelled'
      limit 1));
$$;
comment on function public.shift_billed_amount(uuid) is 'What this shift is billed at on its live invoice (its weekly lines, or a legacy per-shift invoice total).';
revoke all on function public.shift_billed_amount(uuid) from public, anon;
grant execute on function public.shift_billed_amount(uuid) to authenticated, service_role;

create or replace function public.billing_week_start(_d date)
returns date language sql immutable set search_path = pg_catalog
-- Pure date arithmetic (ISO Monday); no timestamp cast, so it is truly immutable and independent of the
-- session TimeZone.
as $$ select _d - (extract(isodow from _d)::int - 1); $$;
revoke all on function public.billing_week_start(date) from public, anon;
grant execute on function public.billing_week_start(date) to authenticated, service_role;

-- The week is closed from Monday 00:00 in the tenant's timezone.
create or replace function public.billing_week_closed(_tenant uuid, _week_start date)
returns boolean language sql stable
set search_path = public, pg_catalog
as $$ select (now() at time zone public.tenant_tz(_tenant))::date >= _week_start + 7; $$;
revoke all on function public.billing_week_closed(uuid, date) from public, anon;
grant execute on function public.billing_week_closed(uuid, date) to authenticated, service_role;

-- Automatic issue waits this long after the week closes so late check-outs land on the right invoice.
create or replace function public.weekly_invoice_close_grace()
returns interval language sql immutable set search_path = pg_catalog
as $$ select interval '6 hours'; $$;
revoke all on function public.weekly_invoice_close_grace() from public, anon;
grant execute on function public.weekly_invoice_close_grace() to authenticated, service_role;

-- ─────────────────────────────── 3. guards and bookkeeping triggers ───────────────────────────────
-- An OPEN weekly draft is only changed by the billing functions: its status and number are assigned
-- when it is issued, and its participant/week/payer never change.
create or replace function public.tg_invoices_weekly_guard()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.source_type = 'participant_week' and current_user in ('authenticated', 'anon') then
      raise exception 'Weekly participant invoices are created by billing, not by hand' using errcode = '42501';
    end if;
    return new;
  end if;

  -- An existing invoice can't be turned into a weekly invoice from the app (billing would start adding
  -- shifts to it).
  if new.source_type = 'participant_week' and old.source_type is distinct from 'participant_week'
     and current_user in ('authenticated', 'anon') then
    raise exception 'Weekly participant invoices are created by billing, not by hand' using errcode = '42501';
  end if;

  if old.source_type = 'participant_week' then
    if new.source_type is distinct from old.source_type or new.source_id is distinct from old.source_id
       or new.billing_client_id is distinct from old.billing_client_id
       or new.billing_week_start is distinct from old.billing_week_start
       or new.billing_payer_key is distinct from old.billing_payer_key then
      raise exception 'A weekly invoice''s participant, week and payer can''t be changed' using errcode = 'P0001';
    end if;
    if old.status = 'draft'
       and (new.status is distinct from old.status or new.invoice_number is distinct from old.invoice_number)
       and coalesce(current_setting('protectorcare.weekly_invoice_issue', true), '') is distinct from old.id::text then
      raise exception 'WEEKLY_INVOICE_OPEN: this weekly invoice is still collecting shifts for the week of %. It is issued automatically after the week closes, or with "Issue now" once the week has closed.', old.billing_week_start
        using errcode = 'P0001';
    end if;
    -- Once issued, a weekly invoice never becomes an open draft again: it would start collecting new
    -- shifts under its real number and be re-issued with a second number. (Finance's "Revert" on a
    -- rejected/disputed weekly invoice goes back to approved instead.)
    if old.status <> 'draft' and new.status = 'draft' then
      raise exception 'WEEKLY_INVOICE_ISSUED: invoice % has been issued and can''t go back to draft. Revert it to approved, or cancel/delete it and its shifts will be billed again.', old.invoice_number
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists invoices_weekly_guard on public.invoices;
create trigger invoices_weekly_guard before insert or update on public.invoices
  for each row execute function public.tg_invoices_weekly_guard();

-- Soft-deleting an invoice frees its shifts for re-billing (as #36's source dedupe did); restoring it
-- reclaims them, and fails if a shift has since been billed elsewhere.
create or replace function public.tg_invoices_release_shift_links()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update public.invoice_shift_links set released_at = now(), released_reason = 'invoice_deleted'
     where invoice_id = new.id and released_at is null;
  elsif old.deleted_at is not null and new.deleted_at is null then
    begin
      update public.invoice_shift_links set released_at = null, released_reason = null
       where invoice_id = new.id and released_reason = 'invoice_deleted';
    exception when unique_violation then
      raise exception 'This invoice can''t be restored: one of its shifts has been billed on another invoice since it was deleted'
        using errcode = '23505';
    end;
  end if;
  return new;
end $$;
revoke all on function public.tg_invoices_release_shift_links() from public, anon, authenticated;
drop trigger if exists invoices_release_shift_links on public.invoices;
create trigger invoices_release_shift_links after update of deleted_at on public.invoices
  for each row execute function public.tg_invoices_release_shift_links();

-- Lines: shift references are set only by billing; a billed line on an issued invoice can't be removed
-- or re-priced from the app (cancel/delete the invoice instead).
create or replace function public.tg_invoice_lines_shift_guard()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
declare v_status text;
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.shift_id is not null then
      raise exception 'Shift lines are added by billing, not by hand' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.shift_id is null and (tg_op = 'DELETE' or new.shift_id is null) then
    return coalesce(new, old);
  end if;
  select i.status::text into v_status from public.invoices i where i.id = old.invoice_id;
  if tg_op = 'UPDATE' then
    if new.shift_id is distinct from old.shift_id or new.invoice_id is distinct from old.invoice_id then
      raise exception 'A line''s shift can''t be changed' using errcode = '42501';
    end if;
    if v_status is distinct from 'draft'
       and (new.quantity is distinct from old.quantity or new.unit_price is distinct from old.unit_price
            or new.service_date is distinct from old.service_date
            or new.support_item_number is distinct from old.support_item_number) then
      raise exception 'This invoice has been issued; its billed lines can''t be changed' using errcode = 'P0001';
    end if;
    return new;
  end if;
  -- DELETE of a shift line
  if v_status is distinct from 'draft' then
    raise exception 'This invoice has been issued; its billed lines can''t be removed' using errcode = 'P0001';
  end if;
  return old;
end $$;
drop trigger if exists invoice_lines_shift_guard on public.invoice_line_items;
create trigger invoice_lines_shift_guard before insert or update or delete on public.invoice_line_items
  for each row execute function public.tg_invoice_lines_shift_guard();

-- Removing a line from a DRAFT releases its shift (the link row cascades with the line) and a weekly
-- draft's totals always equal its lines.
create or replace function public.tg_weekly_invoice_totals()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare v_inv uuid := coalesce(new.invoice_id, old.invoice_id);
begin
  update public.invoices i
     set subtotal = t.s, tax_amount = 0, total = t.s, updated_at = now()
    from (select coalesce(round(sum(li.subtotal), 2), 0) as s
            from public.invoice_line_items li where li.invoice_id = v_inv) t
   where i.id = v_inv and i.source_type = 'participant_week' and i.status = 'draft'
     and (i.subtotal is distinct from t.s or i.total is distinct from t.s);
  return null;
end $$;
revoke all on function public.tg_weekly_invoice_totals() from public, anon, authenticated;
drop trigger if exists invoice_lines_weekly_totals on public.invoice_line_items;
create trigger invoice_lines_weekly_totals after insert or update or delete on public.invoice_line_items
  for each row execute function public.tg_weekly_invoice_totals();

-- ─────────────────────────────── 4. bill_completed_shift → weekly draft line ───────────────────────────────
create or replace function public.bill_completed_shift(_shift_id uuid, _actor uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  s record;
  v_provider uuid;
  v_hours numeric;
  v_total numeric;
  v_invoice_id uuid;
  v_invoice_number text;
  v_prefix text;
  v_partner uuid;
  v_billing_name text;
  v_bucket uuid;
  v_code text;
  v_debited boolean := false;
  v_remit boolean := false;
  v_fee_tier text; v_fee_frac numeric; v_fee numeric; v_remit_amt numeric;
  v_on_hold boolean := false;
  v_desc text;
  v_eng jsonb; v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text;
  v_unit text; v_qty numeric; v_gst public.ndis_gst_treatment;
  v_week date; v_payer text; v_line uuid; v_sort int; v_existing uuid; v_new_invoice boolean := false;
begin
  -- Row lock: two billers of the same shift (clock-out + sweeper + generator) serialise here.
  select cs.*, c.name as client_name
    into s
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  where cs.id = _shift_id
  for update of cs;
  if not found then return jsonb_build_object('billed', false, 'reason', 'shift_not_found'); end if;

  -- Already on a live invoice (weekly line or legacy per-shift invoice): never bill twice.
  v_existing := public.shift_invoice_id(_shift_id);
  if v_existing is not null then
    return jsonb_build_object('billed', true, 'invoice_id', v_existing, 'existing', true,
      'invoice_number', (select invoice_number from public.invoices where id = v_existing));
  end if;

  if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;
  if coalesce(s.segment, 'ndis') not in ('ndis', 'aged_care') then
    return jsonb_build_object('billed', false, 'reason', 'segment_not_billable');
  end if;

  -- ---- ENGAGEMENT + CLASSIFICATION GATE ----
  v_eng := public.resolve_shift_engagement(_shift_id);
  if not coalesce((v_eng->>'resolved')::boolean, false) then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'engagement_unresolved', 'high',
      'Shift not billed: engagement could not be determined',
      format('%s — %s: %s. Bind the shift to the correct plan/package before billing.',
             s.client_name, s.shift_date, v_eng->>'reason'));
    return jsonb_build_object('billed', false, 'reason', v_eng->>'reason');
  end if;
  v_plan := (v_eng->>'care_plan_id')::uuid;

  -- Classification AS AT THE SERVICE DATE governs — not the client's current state.
  v_cfg := public.resolve_engagement_config(v_plan, s.shift_date);
  if not coalesce((v_cfg->>'claimable')::boolean, false) then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'classification_not_claimable', 'high',
      'Shift not billed: engagement classification is not confirmed',
      format('%s — %s: %s. Confirm the programme and management type on the plan, then billing will retry.',
             s.client_name, s.shift_date, coalesce(v_cfg->>'reason','not claimable')));
    return jsonb_build_object('billed', false, 'reason', coalesce(v_cfg->>'reason','classification_not_claimable'));
  end if;
  v_class_id := nullif(v_cfg->>'classification_id','')::uuid;
  v_route    := v_cfg->>'claim_route';
  v_prefix   := coalesce(v_cfg->>'invoice_prefix', 'NDIS');

  v_provider := null;
  if s.employee_id is not null then
    select e.provider_id into v_provider from public.employees e where e.id = s.employee_id;
  end if;
  if v_provider is null and s.delivered_by_entity_id is not null then
    select be.provider_id into v_provider
    from public.business_entities be where be.id = s.delivered_by_entity_id;
  end if;

  if v_provider is not null and coalesce(s.authorization_status, 'pending') <> 'authorized' then
    update public.client_shifts
    set subcontractor_liability = true, updated_at = now()
    where id = _shift_id and coalesce(subcontractor_liability, false) = false;

    begin
      perform public.record_contractor_fault(
        s.tenant_id, v_provider, 'unauthorized_delivery',
        format('Shift on %s delivered without SC+PRTCAS authorization', s.shift_date),
        _shift_id, s.employee_id);
    exception when others then null;
    end;

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'subcontractor_liability_unauthorized', 'client_shift', _shift_id,
            jsonb_build_object('client', s.client_name, 'authorization_status', s.authorization_status));

    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'unauthorized_subcontractor', 'high',
      'Shift not billed: subcontractor not authorized',
      format('%s — %s. The subcontractor bears the cost until the support coordinator and PRTCAS authorize the shift.',
             s.client_name, s.shift_date));

    return jsonb_build_object('billed', false, 'reason', 'unauthorized_subcontractor');
  end if;

  if coalesce(s.unit_price, 0) <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_no_rate', 'client_shift', _shift_id,
            jsonb_build_object('reason', 'no_ndis_unit_price', 'client', s.client_name));
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_rate', 'medium',
      'Shift not billed: no price set',
      format('%s — %s. Set the support-item price (NDIS price guide), then billing will retry automatically.',
             s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_unit_price');
  end if;

  select round(sum(a.worked_hours)::numeric, 2) into v_hours
  from public.client_attendance a
  where a.shift_id = _shift_id and a.worked_hours is not null;
  if v_hours is null or v_hours <= 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time)
    )) / 3600.0)::numeric, 2);
  end if;
  if v_hours is null or v_hours <= 0 then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_hours', 'medium',
      'Shift not billed: no worked hours',
      format('%s — %s has no attendance hours and no usable rostered span.', s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_hours');
  end if;

  -- ---- UNIT OF MEASURE (phase A2): 'H' bills worked hours, anything else one occurrence ----
  if s.ndis_support_item_number is not null then
    select pc.unit into v_unit
      from ndis.papl_catalogue pc
     where pc.item_number = s.ndis_support_item_number
       and pc.effective_from <= s.shift_date
       and (pc.effective_to is null or pc.effective_to >= s.shift_date)
     order by pc.effective_from desc
     limit 1;
    if v_unit is null then
      select case g.unit when 'Hour' then 'H' when 'Each' then 'E' when 'Day' then 'D'
                         when 'Week' then 'WK' when 'Month' then 'MON' when 'Year' then 'YR'
                         else g.unit end
        into v_unit
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and g.support_item_number = s.ndis_support_item_number
       order by g.effective_from desc nulls last
       limit 1;
    end if;
    select g.gst_treatment
      into v_gst
      from public.ndis_price_guide g
     where g.tenant_id = s.tenant_id and g.support_item_number = s.ndis_support_item_number
     order by g.effective_from desc nulls last
     limit 1;
  end if;
  if coalesce(v_unit, 'H') in ('H', 'Hour') then
    v_qty := v_hours;
  else
    v_qty := 1;
  end if;
  v_total := round(v_qty * s.unit_price, 2);
  if v_total <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_zero_total', 'client_shift', _shift_id,
            jsonb_build_object('hours', v_hours, 'unit_price', s.unit_price));
    return jsonb_build_object('billed', false, 'reason', 'zero_total');
  end if;

  -- ---- PAYER: plan manager / support coordinator named on the plan ----
  select coalesce(nullif(trim(cp.plan_manager), ''), nullif(trim(cp.support_coordinator), ''))
    into v_billing_name
  from public.care_plans cp
  where cp.id = v_plan;

  if v_billing_name is not null then
    select id into v_partner from public.partners
    where tenant_id = s.tenant_id and name = v_billing_name and deleted_at is null limit 1;
    if v_partner is null then
      insert into public.partners (tenant_id, name, is_customer, is_vendor, notes, created_by)
      values (s.tenant_id, v_billing_name, true, false,
              'Auto-created from care plan billing contact (server-side billing)', _actor)
      returning id into v_partner;
    end if;
  end if;

  -- ---- THE PARTICIPANT-WEEK-PAYER DRAFT ----
  v_week  := public.billing_week_start(s.shift_date);
  v_payer := concat_ws(':', coalesce(v_cfg->>'config_key', v_route), v_plan::text, coalesce(v_partner::text, 'none'));
  perform pg_advisory_xact_lock(hashtextextended(
    'weekly_invoice:' || s.tenant_id::text || ':' || s.client_id::text || ':' || v_week::text || ':' || v_payer, 0));

  select i.id, i.invoice_number into v_invoice_id, v_invoice_number
    from public.invoices i
   where i.tenant_id = s.tenant_id and i.source_type = 'participant_week'
     and i.billing_client_id = s.client_id and i.billing_week_start = v_week
     and i.billing_payer_key = v_payer and i.status = 'draft' and i.deleted_at is null
   for update;

  if v_invoice_id is null then
    v_invoice_id := gen_random_uuid();
    -- The real number (next_invoice_number) is assigned when the week is issued.
    v_invoice_number := 'DRAFT-' || v_invoice_id::text;
    insert into public.invoices
      (id, tenant_id, invoice_number, status, subtotal, tax_amount, total, due_date, created_by,
       source_type, source_id, partner_id, reference, notes, engagement_classification_id,
       billing_client_id, billing_week_start, billing_payer_key, billing_config_key, billing_care_plan_id)
    values
      (v_invoice_id, s.tenant_id, v_invoice_number, 'draft', 0, 0, 0, null, _actor,
       'participant_week', v_invoice_id, v_partner, s.client_name,
       format('%s weekly invoice: %s, services %s to %s. (server-billed, route %s)',
              case when v_cfg->>'program' = 'aged_care' then 'Aged-care' else 'NDIS' end,
              s.client_name, to_char(v_week, 'FMDD Mon YYYY'), to_char(v_week + 6, 'FMDD Mon YYYY'), v_route),
       v_class_id, s.client_id, v_week, v_payer, v_cfg->>'config_key', v_plan);
    v_new_invoice := true;
  end if;

  v_desc := case when s.ndis_support_item_number is not null
                 then format('NDIS %s: %s (%sh)', s.ndis_support_item_number, s.client_name, v_hours)
                 else format('Care shift: %s (%sh)', s.client_name, v_hours) end;
  select coalesce(max(li.sort_order), 0) + 1 into v_sort
    from public.invoice_line_items li where li.invoice_id = v_invoice_id;

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order,
     support_item_number, unit, gst_treatment, shift_id)
  values
    (s.tenant_id, v_invoice_id,
     format('%s — %s %s–%s', v_desc, to_char(s.shift_date, 'Dy DD Mon'),
            left(s.start_time::text, 5), left(s.end_time::text, 5)),
     v_qty, s.unit_price, 0, s.shift_date, v_sort,
     s.ndis_support_item_number, coalesce(v_unit, 'H'), v_gst, _shift_id)
  returning id into v_line;

  -- The unique index on live links makes a second bill of this shift impossible (it raises).
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id, line_item_id, created_by)
  values (s.tenant_id, _shift_id, v_invoice_id, v_line, _actor);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, _actor, case when v_new_invoice then 'created' else 'shift_added' end, 'invoice', v_invoice_id,
          jsonb_build_object('source', 'participant_week', 'week_start', v_week, 'payer_key', v_payer,
                             'shift_id', _shift_id, 'line_item_id', v_line, 'line_total', v_total,
                             'ndis_support_item', s.ndis_support_item_number,
                             'rate_source', 'ndis_price_guide', 'claim_route', v_route,
                             'config_key', v_cfg->>'config_key', 'classification_id', v_class_id,
                             'classification_version', v_cfg->>'classification_version',
                             'care_plan_id', v_plan, 'billed_by', 'server'));

  -- ---- BUDGET DEBIT: per shift (was per invoice; a weekly invoice debits once per line) ----
  v_code := public.ndis_item_bucket_code(s.ndis_support_item_number);
  select b.id into v_bucket from public.funding_buckets b
  where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
    and coalesce(b.is_active, true)
    and (v_code is null or b.category_code = v_code)
  order by b.created_at limit 1;

  if v_bucket is not null then
    begin
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, shift_id, invoice_id, idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_total,
         'shift', _shift_id, _shift_id, v_invoice_id, 'debit:shift:' || _shift_id::text,
         format('Invoice debit (week of %s)', v_week), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
      v_debited := true;
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_failed', 'medium',
        'Shift billed but the budget was not debited',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----
  if v_provider is not null
     and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id) then
    begin
      v_fee_tier := public.classify_umbrella_fee_tier(s.ndis_support_item_number, s.notes, s.service_type);
      v_fee_frac := public.umbrella_fee_fraction();
      v_fee := round(v_total * v_fee_frac, 2);
      v_remit_amt := round(v_total - v_fee, 2);

      begin
        select public.contractor_on_hold(v_provider) into v_on_hold;
      exception when others then v_on_hold := false;
      end;

      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount,
         platform_fee_pct, platform_fee_amount, remittance_amount, fee_tier, status, created_by)
      values
        (s.tenant_id, v_provider, s.client_id, _shift_id, v_invoice_id, v_total,
         round(v_fee_frac * 100, 2), v_fee, v_remit_amt, v_fee_tier,
         case when v_on_hold then 'held' else 'pending' end, _actor);
      v_remit := true;

      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (s.tenant_id, _actor, 'provider_remittance_created', 'provider_remittances', v_invoice_id,
              jsonb_build_object('provider_id', v_provider, 'shift_id', _shift_id, 'gross', v_total,
                                 'fee_pct', round(v_fee_frac * 100, 2), 'fee', v_fee,
                                 'remittance', v_remit_amt, 'fee_tier', v_fee_tier,
                                 'fee_model', 'flat'));
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'remittance_failed', 'high',
        'Shift billed but the subcontractor remittance was not recorded',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;

  return jsonb_build_object(
    'billed', true, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
    'invoice_status', 'draft', 'new_invoice', v_new_invoice,
    'week_start', v_week, 'week_closed', public.billing_week_closed(s.tenant_id, v_week),
    'line_item_id', v_line,
    'total', v_total, 'hours', v_hours, 'quantity', v_qty, 'unit', coalesce(v_unit, 'H'),
    'claim_route', v_route, 'config_key', v_cfg->>'config_key',
    'classification_version', v_cfg->>'classification_version',
    'ndis_claim_created', false, 'claim_on_issue', (v_route = 'ndia_proda' and s.ndis_support_item_number is not null),
    'budget_debited', v_debited, 'remittance_created', v_remit,
    'fee_pct', round(v_fee_frac * 100, 2));
end; $$;
revoke all on function public.bill_completed_shift(uuid, uuid) from public, anon, authenticated;
grant execute on function public.bill_completed_shift(uuid, uuid) to service_role;

-- ─────────────────────────────── 5. issuing a week ───────────────────────────────
-- Internal: number, approve, lock, then the per-invoice downstream. Callers decide WHEN (cron after the
-- week closes; staff "Issue now" for a closed week).
create or replace function public._issue_weekly_invoice(_invoice_id uuid, _actor uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  inv record; l record;
  v_prefix text; v_route text; v_number text; v_total numeric; v_lines int; v_today date;
  v_claims int := 0; v_claim_errors int := 0; v_claims_relinked int := 0; v_pm uuid; v_pm_error text;
  v_claim record;
begin
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.source_type is distinct from 'participant_week' then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'not_a_weekly_invoice');
  end if;
  if inv.deleted_at is not null then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'deleted');
  end if;
  if inv.status <> 'draft' then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'already_issued',
                              'invoice_number', inv.invoice_number);
  end if;

  select count(*), coalesce(round(sum(li.subtotal), 2), 0) into v_lines, v_total
    from public.invoice_line_items li where li.invoice_id = inv.id;
  if v_lines = 0 or v_total <= 0 then
    -- Every line was removed: withdraw the empty draft rather than issue a $0 invoice.
    update public.invoices
       set deleted_at = now(), updated_at = now(),
           notes = coalesce(notes || ' ', '') || '[Withdrawn at week close: no billable lines]'
     where id = inv.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (inv.tenant_id, _actor, 'weekly_invoice_withdrawn_empty', 'invoice', inv.id,
            jsonb_build_object('week_start', inv.billing_week_start));
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'empty');
  end if;

  select cc.invoice_prefix, cc.claim_route into v_prefix, v_route
    from public.classification_configs cc where cc.key = inv.billing_config_key;
  v_prefix := coalesce(v_prefix, 'NDIS');
  v_number := public.next_invoice_number(inv.tenant_id, v_prefix);
  v_today  := (now() at time zone public.tenant_tz(inv.tenant_id))::date;

  perform set_config('protectorcare.weekly_invoice_issue', inv.id::text, true);
  update public.invoices
     set invoice_number = v_number, status = 'approved',
         subtotal = v_total, tax_amount = 0, total = v_total,
         issued_date = v_today, due_date = v_today + 14,
         approved_at = now(), approved_by = _actor,
         is_locked = true, locked_at = now(), updated_at = now()
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_issue', '', true);

  -- Plan-manager review queue only where the route collects via a plan manager.
  if v_route = 'plan_manager_invoice' then
    begin
      v_pm := public.ensure_pm_invoice_review(inv.id);
      if v_pm is null then
        v_pm_error := 'no active plan-manager engagement for this participant';
      end if;
    exception when others then
      v_pm_error := sqlerrm;
    end;
    if v_pm_error is not null then
      perform public._notify_tenant_managers(inv.tenant_id,
        'Weekly invoice not queued for plan-manager review',
        format('%s (%s, week of %s) was issued but could not be queued for plan-manager review: %s',
               v_number, inv.reference, to_char(inv.billing_week_start, 'FMDD Mon'), v_pm_error),
        'warning', '/finance');
    end if;
  end if;

  -- NDIA/PRODA lodgement: one draft claim per billed line, only when the ROUTE says so.
  if v_route = 'ndia_proda' then
    for l in
      select li.id, li.shift_id, li.support_item_number, li.quantity, li.unit_price, li.subtotal,
             li.service_date, li.unit, li.gst_treatment, cs.client_id, cs.employee_id, c.name as client_name
        from public.invoice_line_items li
        join public.client_shifts cs on cs.id = li.shift_id
        join public.clients c on c.id = cs.client_id
       where li.invoice_id = inv.id and li.shift_id is not null and li.support_item_number is not null
       order by li.sort_order
    loop
      -- One claim per shift, ever. If the shift already has a claim that is still a DRAFT and whose invoice
      -- was deleted (the shift was freed and re-billed), point it at this invoice with this line's values,
      -- so no claim is left on a deleted invoice. A submitted/paid claim is never touched.
      select c.id, c.status, c.invoice_id into v_claim
        from public.ndis_claims c
       where c.tenant_id = inv.tenant_id and c.shift_id = l.shift_id
       order by c.created_at desc limit 1;
      if found then
        if coalesce(v_claim.status, 'draft') = 'draft'
           and (v_claim.invoice_id is null
                or not exists (select 1 from public.invoices i2 where i2.id = v_claim.invoice_id and i2.deleted_at is null)) then
          begin
            update public.ndis_claims
               set invoice_id = inv.id, quantity = l.quantity, unit_price = l.unit_price, total = round(l.subtotal, 2),
                   updated_at = now()
             where id = v_claim.id;
            v_claims_relinked := v_claims_relinked + 1;
          exception when others then
            v_claim_errors := v_claim_errors + 1;
            perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
              'claim_draft_failed', 'medium',
              'Invoice issued but the existing NDIS claim could not be moved to it',
              format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
          end;
        end if;
        continue;
      end if;
      begin
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code,
           status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (inv.tenant_id, l.client_id, l.support_item_number, l.quantity, l.unit_price, round(l.subtotal, 2),
           l.service_date, l.service_date, l.service_date,
           case when coalesce(l.unit, 'H') in ('H', 'Hour') then l.quantity end,
           case l.gst_treatment::text when 'taxable' then 'P1' when 'out_of_scope' then 'P5' else 'P2' end,
           'draft', inv.id, l.shift_id,
           format('Auto-generated from weekly invoice %s (service %s)', v_number, l.service_date),
           inv.engagement_classification_id);
        v_claims := v_claims + 1;
      exception when others then
        v_claim_errors := v_claim_errors + 1;
        perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
          'claim_draft_failed', 'medium',
          'Invoice issued but NDIS claim was refused',
          format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
      end;
    end loop;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, _actor, 'weekly_invoice_issued', 'invoice', inv.id,
          jsonb_build_object('invoice_number', v_number, 'week_start', inv.billing_week_start,
                             'lines', v_lines, 'total', v_total, 'claim_route', v_route,
                             'ndis_claims_created', v_claims, 'ndis_claims_relinked', v_claims_relinked,
                             'ndis_claim_errors', v_claim_errors,
                             'pm_review_id', v_pm, 'pm_review_error', v_pm_error,
                             'issued_by', case when _actor is null then 'schedule' else 'staff' end));

  return jsonb_build_object('issued', true, 'invoice_id', inv.id, 'invoice_number', v_number,
    'total', v_total, 'lines', v_lines, 'week_start', inv.billing_week_start, 'claim_route', v_route,
    'ndis_claims_created', v_claims, 'ndis_claims_relinked', v_claims_relinked, 'ndis_claim_errors', v_claim_errors,
    'pm_review_id', v_pm, 'pm_review_error', v_pm_error);
end; $$;
revoke all on function public._issue_weekly_invoice(uuid, uuid) from public, anon, authenticated;
grant execute on function public._issue_weekly_invoice(uuid, uuid) to service_role;

-- Staff "Issue now": only weeks that have closed.
create or replace function public.issue_weekly_invoices(_invoice_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  r record;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_issued int := 0;
  v_not int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can issue invoices' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select array_agg(distinct x) into v_ids from unnest(_invoice_ids) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'Select at least one invoice'; end if;
  if array_length(v_ids, 1) > 500 then raise exception 'Too many invoices in one request (max 500)'; end if;

  select count(*) into v_found from public.invoices
   where id = any(v_ids) and tenant_id = v_tenant and source_type = 'participant_week';
  if v_found <> array_length(v_ids, 1) then
    raise exception 'Some selected invoices are not weekly invoices in your organisation' using errcode = 'P0002';
  end if;

  for r in
    select i.id, i.billing_week_start from public.invoices i
     where i.id = any(v_ids) order by i.billing_week_start, i.created_at
  loop
    if not public.billing_week_closed(v_tenant, r.billing_week_start) then
      v_res := jsonb_build_object('issued', false, 'invoice_id', r.id, 'reason', 'week_open',
                                  'week_start', r.billing_week_start);
    else
      -- Each invoice in its own subtransaction: one failure is reported against that invoice (and rolled
      -- back completely) without hiding the others' results.
      begin
        v_res := public._issue_weekly_invoice(r.id, v_uid);
      exception when others then
        v_res := jsonb_build_object('issued', false, 'invoice_id', r.id, 'reason', 'error',
                                    'error', sqlerrm, 'week_start', r.billing_week_start);
      end;
    end if;
    if coalesce((v_res->>'issued')::boolean, false) then v_issued := v_issued + 1; else v_not := v_not + 1; end if;
    v_results := v_results || v_res;
  end loop;

  return jsonb_build_object('issued', v_issued, 'not_issued', v_not, 'results', v_results);
end; $$;
revoke all on function public.issue_weekly_invoices(uuid[]) from public, anon;
grant execute on function public.issue_weekly_invoices(uuid[]) to authenticated, service_role;

-- pg_cron: issue every draft whose week closed (plus the grace). Idempotent — an issued invoice is no
-- longer a draft, and a failure on one invoice is reported and does not stop the others.
create or replace function public.finalize_weekly_invoices(_limit integer default 500)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  r record; v_res jsonb;
  v_issued int := 0; v_skipped int := 0; v_failed int := 0; v_scanned int := 0;
begin
  for r in
    select i.id, i.tenant_id, i.reference, i.billing_week_start
      from public.invoices i
     where i.source_type = 'participant_week' and i.status = 'draft' and i.deleted_at is null
       and (now() at time zone public.tenant_tz(i.tenant_id))
           >= (i.billing_week_start + 7)::timestamp + public.weekly_invoice_close_grace()
     order by i.billing_week_start, i.created_at
     limit greatest(_limit, 1)
  loop
    v_scanned := v_scanned + 1;
    begin
      v_res := public._issue_weekly_invoice(r.id, null);
      if coalesce((v_res->>'issued')::boolean, false) then v_issued := v_issued + 1;
      else v_skipped := v_skipped + 1; end if;
    exception when others then
      v_failed := v_failed + 1;
      raise warning '[finalize_weekly_invoices] invoice % failed: %', r.id, sqlerrm;
      begin
        perform public._notify_tenant_managers(r.tenant_id,
          'Weekly invoice could not be issued',
          format('%s, week of %s: %s. It stays a draft and will be retried next hour.',
                 coalesce(r.reference, 'Participant'), to_char(r.billing_week_start, 'FMDD Mon'), sqlerrm),
          'error', '/finance');
      exception when others then
        raise warning '[finalize_weekly_invoices] could not notify managers for invoice %: %', r.id, sqlerrm;
      end;
    end;
  end loop;
  return jsonb_build_object('scanned', v_scanned, 'issued', v_issued, 'skipped', v_skipped, 'failed', v_failed);
end; $$;
revoke all on function public.finalize_weekly_invoices(integer) from public, anon, authenticated;
grant execute on function public.finalize_weekly_invoices(integer) to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'finalize-weekly-invoices') then
      perform cron.unschedule('finalize-weekly-invoices');
    end if;
    perform cron.schedule('finalize-weekly-invoices', '50 * * * *', 'select public.finalize_weekly_invoices();');
  end if;
end $$;

-- Staff view of weekly drafts (open weeks collecting shifts, closed weeks waiting to be issued). Runs as
-- the caller (RLS applies); closure is computed in the tenant's timezone on the server.
create or replace function public.weekly_invoice_drafts()
returns table (invoice_id uuid, participant_id uuid, participant text, week_start date, week_end date,
               week_closed boolean, auto_issue_at timestamptz, payer_key text, payer_name text,
               lines integer, total numeric, created_at timestamptz)
language sql
stable
set search_path = public, pg_catalog
as $$
  select i.id, i.billing_client_id, c.name, i.billing_week_start, i.billing_week_start + 6,
         public.billing_week_closed(i.tenant_id, i.billing_week_start),
         ((i.billing_week_start + 7)::timestamp + public.weekly_invoice_close_grace()) at time zone public.tenant_tz(i.tenant_id),
         i.billing_payer_key, p.name,
         (select count(*)::integer from public.invoice_line_items li where li.invoice_id = i.id),
         i.total, i.created_at
    from public.invoices i
    left join public.clients c on c.id = i.billing_client_id
    left join public.partners p on p.id = i.partner_id
   where i.tenant_id = public.get_user_tenant_id(auth.uid())
     and i.source_type = 'participant_week' and i.status = 'draft' and i.deleted_at is null
   order by i.billing_week_start, c.name;
$$;
revoke all on function public.weekly_invoice_drafts() from public, anon;
grant execute on function public.weekly_invoice_drafts() to authenticated, service_role;

-- ─────────────────────────────── 6. the hourly sweeper + provider approval ───────────────────────────────
create or replace function public.bill_unbilled_completed_shifts(_limit integer default 50)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  r record; res jsonb;
  v_billed int := 0; v_skipped int := 0; v_scanned int := 0;
begin
  for r in
    select cs.id
    from public.client_shifts cs
    where cs.status = 'completed'
      and coalesce(cs.segment, 'ndis') in ('ndis', 'aged_care')
      and coalesce(cs.subcontractor_liability, false) = false
      and coalesce(cs.completed_at, cs.updated_at, now()) > now() - interval '60 days'
      and not exists (select 1 from public.invoice_shift_links l
                       where l.shift_id = cs.id and l.released_at is null)
      and not exists (
        select 1 from public.invoices i
        where i.tenant_id = cs.tenant_id and i.source_type in ('client_shift', 'shift')
          and i.source_id = cs.id and i.deleted_at is null)
    order by cs.completed_at nulls last
    limit greatest(_limit, 1)
  loop
    v_scanned := v_scanned + 1;
    begin
      res := public.bill_completed_shift(r.id, null);
      if coalesce((res->>'billed')::boolean, false) then v_billed := v_billed + 1;
      else v_skipped := v_skipped + 1; end if;
    exception when others then
      v_skipped := v_skipped + 1;
      raise warning '[bill_unbilled_completed_shifts] shift % failed: %', r.id, sqlerrm;
    end;
  end loop;

  return jsonb_build_object('scanned', v_scanned, 'billed', v_billed, 'skipped', v_skipped);
end; $$;
revoke all on function public.bill_unbilled_completed_shifts(integer) from public, anon, authenticated;
grant execute on function public.bill_unbilled_completed_shifts(integer) to service_role;

create or replace function public.approve_shift_invoices(_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_n int; v_open int := 0; v_failed int := 0; r record; v_res jsonb; v_problems jsonb := '[]'::jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if coalesce(array_length(_ids, 1), 0) = 0 then return jsonb_build_object('approved', 0, 'still_open', 0); end if;
  if array_length(_ids, 1) > 500 then raise exception 'too_many'; end if;
  -- legacy per-shift drafts
  with done as (
    update public.invoices i set status = 'approved', approved_at = now(), approved_by = v_uid, updated_at = now()
     where i.id = any(_ids) and i.tenant_id = v_tenant and i.deleted_at is null
       and i.source_type = 'client_shift' and i.status = 'draft'
    returning i.id
  )
  select count(*) into v_n from done;
  -- weekly drafts: issued (numbered, downstream fired) once their week has closed; an open week keeps collecting
  for r in
    select i.id, i.billing_week_start from public.invoices i
     where i.id = any(_ids) and i.tenant_id = v_tenant and i.deleted_at is null
       and i.source_type = 'participant_week' and i.status = 'draft'
  loop
    if public.billing_week_closed(v_tenant, r.billing_week_start) then
      begin
        v_res := public._issue_weekly_invoice(r.id, v_uid);
      exception when others then
        v_res := jsonb_build_object('issued', false, 'reason', 'error', 'error', sqlerrm);
      end;
      if coalesce((v_res->>'issued')::boolean, false) then v_n := v_n + 1;
      else
        v_failed := v_failed + 1;
        v_problems := v_problems || jsonb_build_object('invoice_id', r.id, 'reason', v_res->>'reason', 'error', v_res->>'error');
      end if;
    else
      v_open := v_open + 1;
    end if;
  end loop;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'shift_invoices_approved', 'invoice', null,
          jsonb_build_object('requested', array_length(_ids, 1), 'approved', v_n, 'still_open', v_open, 'not_issued', v_failed));
  return jsonb_build_object('approved', v_n, 'still_open', v_open, 'not_issued', v_failed, 'problems', v_problems);
end; $$;
revoke all on function public.approve_shift_invoices(uuid[]) from public, anon;
grant execute on function public.approve_shift_invoices(uuid[]) to authenticated, service_role;

-- ─────────────────────────────── 7. consumers that assumed one invoice per shift ───────────────────────────────
create or replace function public._invoice_client(_source_type text, _source_id uuid)
returns uuid
language sql
stable security definer
set search_path = public, pg_catalog
as $$
  select case _source_type
           when 'client_shift'     then (select client_id from public.client_shifts where id = _source_id)
           when 'shift'            then (select client_id from public.client_shifts where id = _source_id)
           when 'ndis_claim'       then (select client_id from public.ndis_claims where id = _source_id)
           when 'participant_week' then (select billing_client_id from public.invoices where id = _source_id)
         end;
$$;

create or replace function public.resolve_invoice_participant(_invoice_id uuid)
returns uuid
language sql
stable security definer
set search_path = public, pg_catalog
as $$
  select coalesce(
    -- a weekly participant invoice
    (select i.billing_client_id from public.invoices i
      where i.id = _invoice_id and i.source_type = 'participant_week'),
    -- a legacy per-shift invoice
    (select cs.client_id from public.invoices i
       join public.client_shifts cs on cs.id = i.source_id
      where i.id = _invoice_id and i.source_type = 'client_shift'),
    -- received from a third party, or keyed by hand, through PM intake
    (select pi.participant_id from public.pm_invoice_intake pi where pi.invoice_id = _invoice_id)
  );
$$;

create or replace function public.resolve_invoice_provider(_invoice_id uuid)
returns uuid
language sql
stable security definer
set search_path = public, pg_catalog
as $$
  select coalesce(
    -- a weekly invoice has one delivering provider only when every billed shift was delivered by it
    (select case when count(*) > 0 and count(e.provider_id) = count(*) and count(distinct e.provider_id) = 1
                 then (array_agg(e.provider_id))[1] end
       from public.invoices i
       join public.invoice_shift_links l on l.invoice_id = i.id and l.released_at is null
       join public.client_shifts cs on cs.id = l.shift_id
       left join public.employees e on e.id = cs.employee_id
      where i.id = _invoice_id and i.source_type = 'participant_week'),
    (select e.provider_id
       from public.invoices i
       join public.client_shifts cs on cs.id = i.source_id
       join public.employees e on e.id = cs.employee_id
      where i.id = _invoice_id and i.source_type = 'client_shift'),
    (select pi.matched_provider_id from public.pm_invoice_intake pi where pi.invoice_id = _invoice_id)
  );
$$;

-- Cancelling a shift releases its roster commit unless the shift was billed.
select pg_temp._wk_patch('public.tg_shift_funding_commit()',
$old$
    if not exists (
      select 1 from public.invoices
      where tenant_id = new.tenant_id and source_type = 'client_shift'
        and source_id = new.id and deleted_at is null
    ) then
$old$,
$new$
    if public.shift_invoice_id(new.id) is null then
$new$);

-- Billing runs must never pick up an OPEN weekly draft (it is still collecting shifts).
select pg_temp._wk_patch('public._billing_run_candidates(uuid,text,date,date)',
$old$
             and inv.status in ('draft','approved')
$old$,
$new$
             and inv.status in ('draft','approved')
             and not (inv.source_type = 'participant_week' and inv.status = 'draft')
$new$);

select pg_temp._wk_patch('public.billing_ops_overview()',
$old$
             and not exists (select 1 from public.invoices i where i.source_id = s.id and i.source_type in ('client_shift','shift') and i.deleted_at is null)
$old$,
$new$
             and public.shift_invoice_id(s.id) is null
$new$);

select pg_temp._wk_patch('public._mportal_reviews(uuid)',
$old$
           'invoice', (select i.invoice_number from public.invoices i where i.source_type in ('client_shift', 'shift') and i.source_id = s.id and i.deleted_at is null limit 1),
$old$,
$new$
           'invoice', (select i.invoice_number from public.invoices i where i.id = public.shift_invoice_id(s.id)),
$new$);

select pg_temp._wk_patch('public.mportal_statement(date)',
$old$
                       (select i.total from public.invoices i where i.source_type in ('client_shift', 'shift') and i.source_id = s.id
                           and i.deleted_at is null and i.status::text <> 'cancelled' limit 1) end)
$old$,
$new$
                       public.shift_billed_amount(s.id) end)
$new$);

-- Self-managed invoice list: a weekly invoice is labelled by its week.
select pg_temp._wk_patch('public.mportal_budget()',
$old$
             'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')), 'date', s.shift_date,
$old$,
$new$
             'service', case when i.source_type = 'participant_week'
                             then 'Week of ' || to_char(i.billing_week_start, 'FMDD Mon')
                             else coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')) end,
             'date', coalesce(s.shift_date, i.billing_week_start),
$new$);
-- Plan-managed "latest invoice": never an open weekly draft.
select pg_temp._wk_patch('public.mportal_budget()',
$old$
                         where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text <> 'cancelled'
                           and public._invoice_client(i.source_type, i.source_id) = v.vclient
$old$,
$new$
                         where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text <> 'cancelled'
                           and not (i.source_type = 'participant_week' and i.status::text = 'draft')
                           and public._invoice_client(i.source_type, i.source_id) = v.vclient
$new$);
-- Aged-care itemised charges: one row per billed shift, at what that shift is billed.
select pg_temp._wk_patch('public.mportal_budget()',
$old$
                                'date', s.shift_date, 'who', e.full_name, 'amt', i.total) as x
        from public.invoices i
        join public.client_shifts s on i.source_type in ('client_shift', 'shift') and s.id = i.source_id
        left join public.employees e on e.id = s.employee_id
       where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text <> 'cancelled'
         and s.client_id = v.vclient and s.shift_date >= v_month
$old$,
$new$
                                'date', s.shift_date, 'who', e.full_name, 'amt', public.shift_billed_amount(s.id)) as x
        from public.client_shifts s
        left join public.employees e on e.id = s.employee_id
       where s.tenant_id = v.vtenant and public.shift_billed_amount(s.id) is not null
         and s.client_id = v.vclient and s.shift_date >= v_month
$new$);

select pg_temp._wk_patch('public.prtcas_shift_sample(uuid,date,date,integer)',
$old$
         exists (select 1 from public.invoices i where i.source_type = 'client_shift' and i.source_id = s.id)
$old$,
$new$
         public.shift_invoice_id(s.id) is not null
$new$);

select pg_temp._wk_patch('public.get_participant_plan_statement(uuid,date,date)',
$old$
        (i.source_type = 'client_shift' and exists (
$old$,
$new$
        (i.source_type = 'participant_week' and i.status::text <> 'draft' and i.billing_client_id = _participant_id)
        or (i.source_type = 'client_shift' and exists (
$new$);

drop function pg_temp._wk_patch(text, text, text);

select public._attach_auditor_write_block();
