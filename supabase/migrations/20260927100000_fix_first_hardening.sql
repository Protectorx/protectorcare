-- FIX-FIRST HARDENING — from the full-system security review (2026-09-26).
--
-- 1. Attendance: a check-in must fall near the rostered shift, and billed/paid hours can't silently
--    exceed the roster. Enforced on client_attendance itself so the web portal, the mobile app and
--    any backfill all get the same rule.
-- 2. Plan-manager invoice decisions belong to the plan manager: provider staff get read-only access to
--    pm_invoice_reviews (decisions go through record_pm_invoice_decision), and the "subcontractors
--    bill via PRTCAS" rule now also fires on INSERT.
-- 3. Job board privacy: free-text details and funding notes reach a subcontractor only after it has
--    accepted; a listing's source portal request must belong to the same participant and tenant.
-- 4. Mileage entered on the phone becomes a km reimbursement (payroll pays from those).
-- 5. Smaller hardening: plan-manager payment amounts bounded; coordinator assignments tied to the
--    tenant; mobile messaging checks the thread's tenant; FDV leave type kept out of audit payloads.

-- ═══ 1. attendance window + roster cap ═══════════════════════════════════════════════════════════
alter table public.client_attendance
  add column if not exists recorded_hours numeric(6,2),
  add column if not exists overrun_approved_by uuid,
  add column if not exists overrun_approved_at timestamptz;

-- Rostered span of a shift as timestamptz in the tenant's timezone (overnight shifts roll over).
create or replace function public._shift_bounds(_shift_id uuid, out starts_at timestamptz, out ends_at timestamptz, out rostered_hours numeric)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select (s.shift_date + s.start_time) at time zone public.tenant_tz(s.tenant_id),
         (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
           at time zone public.tenant_tz(s.tenant_id),
         round((extract(epoch from ((s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
                                  - (s.shift_date + s.start_time))) / 3600.0)::numeric, 2)
    from public.client_shifts s
   where s.id = _shift_id and s.start_time is not null and s.end_time is not null;
$$;
revoke all on function public._shift_bounds(uuid) from public, anon, authenticated;

create or replace function public.tg_attendance_roster_guard() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare b record; v_cap numeric;
begin
  if new.shift_id is null then return new; end if;
  select * into b from public._shift_bounds(new.shift_id);
  if b.starts_at is null then return new; end if;

  -- Check-in window: from 2 hours before the rostered start to 2 hours after the rostered end.
  if tg_op = 'INSERT' and new.check_in is not null
     and (new.check_in < b.starts_at - interval '2 hours' or new.check_in > b.ends_at + interval '2 hours') then
    raise exception 'outside_shift_window'
      using hint = 'Check-in is open from 2 hours before the shift starts until 2 hours after it ends.';
  end if;

  -- Hours cap: up to 30 minutes over the roster is accepted as-is; anything more is held at the
  -- rostered length until a manager approves the overrun (approve_hours_overrun). The worker's
  -- recorded figure is kept, and the manager is alerted.
  if new.worked_hours is not null and new.overrun_approved_at is null and b.rostered_hours > 0 then
    v_cap := b.rostered_hours + 0.5;
    if new.worked_hours > v_cap then
      new.recorded_hours := new.worked_hours;
      new.worked_hours := b.rostered_hours;
      begin
        perform public._raise_shift_alert(new.tenant_id, new.shift_id, new.client_id, new.employee_id,
          'hours_over_roster', 'medium', 'Hours over the roster — approval needed',
          format('Recorded %s h against a %s h roster. Billing and pay use %s h until a manager approves the extra time.',
                 new.recorded_hours, b.rostered_hours, b.rostered_hours));
      exception when others then null;
      end;
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.tg_attendance_roster_guard() from public, anon, authenticated;
drop trigger if exists attendance_roster_guard on public.client_attendance;
create trigger attendance_roster_guard before insert or update of check_in, check_out, worked_hours on public.client_attendance
  for each row execute function public.tg_attendance_roster_guard();

-- Manager approves the extra time on a shift: pay uses the worker's recorded hours (or the figure the
-- manager enters). The participant was already billed at the rostered hours; billing extra time needs
-- the participant's agreement and is done as a separate invoice.
create or replace function public.approve_hours_overrun(_shift_id uuid, _hours numeric default null, _notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_hours numeric;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select ca.* into a from public.client_attendance ca
   where ca.shift_id = _shift_id and ca.recorded_hours is not null and ca.overrun_approved_at is null
   order by ca.check_in desc limit 1;
  if a.id is null then raise exception 'nothing_to_approve'; end if;
  if a.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  v_hours := coalesce(_hours, a.recorded_hours);
  if v_hours <= 0 or v_hours > a.recorded_hours then raise exception 'invalid_hours'; end if;
  update public.client_attendance
     set worked_hours = v_hours, overrun_approved_by = v_uid, overrun_approved_at = now()
   where id = a.id;
  update public.shift_alerts set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
         resolution_notes = coalesce(nullif(btrim(_notes), ''), format('Approved %s h', v_hours))
   where shift_id = _shift_id and alert_type = 'hours_over_roster' and status <> 'resolved';
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (a.tenant_id, v_uid, 'hours_overrun_approved', 'client_attendance', a.id,
          jsonb_build_object('worked_hours', a.worked_hours, 'recorded_hours', a.recorded_hours),
          jsonb_build_object('worked_hours', v_hours, 'notes', _notes));
  return jsonb_build_object('attendance_id', a.id, 'worked_hours', v_hours);
end; $$;
revoke all on function public.approve_hours_overrun(uuid, numeric, text) from public, anon;
grant execute on function public.approve_hours_overrun(uuid, numeric, text) to authenticated;

-- ═══ 2. plan-manager decisions stay with the plan manager ═══════════════════════════════════════
drop policy if exists pmr_staff_all on public.pm_invoice_reviews;
drop policy if exists pmr_staff_read on public.pm_invoice_reviews;
create policy pmr_staff_read on public.pm_invoice_reviews for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role)));
revoke insert, update, delete on public.pm_invoice_reviews from authenticated;

create or replace function public.tg_pm_review_subcontractor_redirect() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.decision = 'approved'
     and (tg_op = 'INSERT' or new.decision is distinct from old.decision)
     and public._pm_invoice_direct_subcontractor(new.invoice_id) is not null then
    raise exception 'subcontractor_must_bill_via_prtcas'
      using hint = 'This provider is a PRTCAS subcontractor: it must invoice PRTCAS, and PRTCAS invoices the plan manager.';
  end if;
  return new;
end; $$;
drop trigger if exists pm_review_subcontractor_redirect on public.pm_invoice_reviews;
create trigger pm_review_subcontractor_redirect before insert or update of decision on public.pm_invoice_reviews
  for each row execute function public.tg_pm_review_subcontractor_redirect();

-- ═══ 3. job board privacy ════════════════════════════════════════════════════════════════════════
create or replace function public.get_my_job_offers()
returns table(offer_id uuid, listing_id uuid, offer_status text, listing_status text, service_summary text, service_type text,
              frequency text, hours_per_visit numeric, starts_on date, suburb text, funding_note text, details text,
              approved_by_name text, approved_at timestamptz, respond_by date, others_notified integer, participant_name text,
              offered_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  select o.id, l.id,
         case when o.status = 'offered' and l.respond_by < (now() at time zone 'Australia/Sydney')::date
              then 'expired' else o.status end,
         l.status, l.service_summary, l.service_type, l.frequency, l.hours_per_visit, l.starts_on,
         l.suburb,
         -- Free text can identify the participant: only once this subcontractor has taken the work.
         case when o.status = 'accepted' then l.funding_note end,
         case when o.status = 'accepted' then l.details end,
         dp.full_name, l.decided_at, l.respond_by,
         (select count(*)::int - 1 from public.job_board_offers o2 where o2.listing_id = l.id),
         case when o.status = 'accepted' then c.name end,
         o.offered_at
    from public.job_board_offers o
    join public.job_board_listings l on l.id = o.listing_id
    join public.clients c on c.id = l.participant_id
    left join public.profiles dp on dp.id = l.decided_by
   where exists (select 1 from public.business_entity_members m
                  where m.entity_id = o.entity_id and m.user_id = v_uid and m.active and m.role in ('owner','admin'))
   order by (o.status = 'offered') desc, o.offered_at desc
   limit 100;
end; $$;

create or replace function public.raise_job_listing(
  _participant_id uuid, _service_summary text, _frequency text default null, _hours_per_visit numeric default null,
  _starts_on date default null, _service_type text default null, _funding_note text default null, _details text default null,
  _source text default null, _source_request_id uuid default null
) returns uuid language plpgsql security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_suburb text; v_source text; v_exclude uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select tenant_id, city into v_tenant, v_suburb from public.clients
   where id = _participant_id and deleted_at is null;
  if v_tenant is null then raise exception 'participant_not_found'; end if;

  v_exclude := public._allocated_provider_entity(_participant_id, v_uid);
  if public._is_participant_coordinator(_participant_id, v_uid) then
    v_source := coalesce(_source, 'coordinator');
  elsif public.get_user_tenant_id(v_uid) = v_tenant and public.is_tenant_staff(v_uid) then
    v_source := coalesce(_source, 'staff');
  elsif v_exclude is not null then
    v_source := 'provider_cannot_deliver';
  else
    raise exception 'not_authorised';
  end if;
  if v_source not in ('client_request','family_request','provider_cannot_deliver','coordinator','staff') then
    raise exception 'invalid_source';
  end if;
  if _frequency is not null and _frequency not in ('one_off','weekly','fortnightly','monthly') then
    raise exception 'invalid_frequency';
  end if;
  -- A source request must be this participant's, in this tenant — it drives who gets notified.
  if _source_request_id is not null and not exists (
       select 1 from public.portal_requests pr
        where pr.id = _source_request_id and pr.tenant_id = v_tenant and pr.client_id = _participant_id) then
    raise exception 'invalid_source_request';
  end if;

  insert into public.job_board_listings (
    tenant_id, participant_id, source, source_request_id, service_summary, service_type, frequency,
    hours_per_visit, starts_on, suburb, funding_note, details, exclude_entity_id, raised_by)
  values (v_tenant, _participant_id, v_source, _source_request_id, btrim(_service_summary), _service_type,
    _frequency, _hours_per_visit, _starts_on, v_suburb, _funding_note, _details, v_exclude, v_uid)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.raise_job_listing(uuid,text,text,numeric,date,text,text,text,text,uuid) from public, anon;
grant execute on function public.raise_job_listing(uuid,text,text,numeric,date,text,text,text,text,uuid) to authenticated;

-- ═══ 4. mobile mileage → km reimbursement ═══════════════════════════════════════════════════════
-- ATO cents-per-km, mirroring src/lib/km-reimbursement.ts.
create or replace function public.ato_km_rate(_on date) returns numeric
language sql immutable set search_path to 'pg_catalog' as $$
  select case when _on >= date '2024-07-01' then 0.88
              when _on >= date '2023-07-01' then 0.85
              else 0.78 end;
$$;

create or replace function public.worker_mobile_complete_shift(
  _session_token text, _shift_id uuid, _lat double precision, _lng double precision,
  _note text, _wellbeing jsonb default '{}'::jsonb, _km numeric default null, _declared boolean default false,
  _incident jsonb default null
) returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; _shift record; v_hours numeric; v_wb text; v_note_id uuid; v_inc_id uuid; v_sev text; v_program text; v_rate numeric;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not coalesce(_declared, false) then raise exception 'declaration_required'; end if;
  if length(btrim(coalesce(_note, ''))) < 20 then raise exception 'note_too_short'; end if;
  if _km is not null and (_km < 0 or _km > 1000) then raise exception 'invalid_km'; end if;
  if _incident is not null and length(btrim(coalesce(_incident->>'description', ''))) < 20 then raise exception 'incident_description_too_short'; end if;

  select s.id, s.client_id, s.tenant_id, s.shift_date, c.segment into _shift
    from public.client_shifts s left join public.clients c on c.id = s.client_id
   where s.id = _shift_id and s.tenant_id = _session.tenant_id and s.employee_id = _session.employee_id;
  if _shift.id is null then raise exception 'Shift not found for this worker'; end if;

  v_hours := public.worker_mobile_clock_out(_session_token, _shift_id, _lat, _lng, _note);

  if _km is not null then
    update public.client_shifts set mileage_km = _km, updated_at = now() where id = _shift_id;
    if _km > 0 then
      v_rate := public.ato_km_rate(_shift.shift_date);
      insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount, idempotency_key)
      values (_shift.tenant_id, _session.employee_id, _shift_id, _shift.client_id, _km, v_rate, round(_km * v_rate, 2), 'km_' || _shift_id::text)
      on conflict (idempotency_key) do nothing;
    end if;
  end if;

  v_wb := nullif(concat_ws(' · ',
            case when _wellbeing ? 'mood' then 'mood ' || (_wellbeing->>'mood') end,
            case when _wellbeing ? 'meals' then 'meals ' || (_wellbeing->>'meals') end,
            case when _wellbeing ? 'mobility' then 'mobility ' || (_wellbeing->>'mobility') end), '');
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
  values (_shift.tenant_id, _shift.client_id, _session.employee_id::text, 'progress',
          btrim(_note) || coalesce(e'\n\nWellbeing: ' || v_wb, ''), _shift_id)
  returning id into v_note_id;

  if _incident is not null then
    v_sev := case lower(coalesce(_incident->>'severity', 'minor'))
               when 'reportable' then 'critical' when 'moderate' then 'medium' else 'low' end;
    v_program := case _shift.segment when 'aged_care' then 'aged_care' when 'childcare' then 'childcare' else 'ndis' end;
    insert into public.incidents (tenant_id, client_id, shift_id, employee_id, incident_type, severity, description,
                                  status, reported_at, occurred_at, became_aware_at, program, triage_status, source)
    values (_shift.tenant_id, _shift.client_id, _shift_id, _session.employee_id,
            coalesce(nullif(_incident->>'type', ''), 'other'), v_sev, btrim(_incident->>'description'),
            'open', now(), coalesce((_incident->>'occurred_at')::timestamptz, now()), now(), v_program, 'needs_triage', 'worker_mobile')
    returning id into v_inc_id;
  end if;

  return jsonb_build_object('hours', v_hours, 'note_id', v_note_id, 'incident_id', v_inc_id);
end; $$;
revoke all on function public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb) from public;
grant execute on function public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb) to anon, authenticated;

-- ═══ 5a. plan-manager payment amounts bounded ═══════════════════════════════════════════════════
create or replace function public.pm_record_ndia_outcomes(_entity_id uuid, _outcomes jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); o jsonb; v_status text; v_id uuid; v_matched integer := 0; v_unmatched jsonb := '[]'::jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if jsonb_typeof(_outcomes) <> 'array' then raise exception 'invalid_outcomes'; end if;

  for o in select * from jsonb_array_elements(_outcomes) loop
    v_status := o->>'status';
    if v_status not in ('paid','partial','rejected') then
      v_unmatched := v_unmatched || jsonb_build_array(o->>'claim_reference');
      continue;
    end if;
    -- A payment can't be negative or more than was claimed.
    update public.pm_ndia_claims
       set status = v_status,
           payment_amount = case when v_status = 'rejected' then 0
                                 else least(greatest(coalesce(nullif(o->>'amount','')::numeric, total), 0), total) end,
           reject_code = nullif(o->>'reject_code',''),
           reject_reason = nullif(o->>'reject_reason',''),
           outcome_at = now()
     where entity_id = _entity_id and claim_reference = o->>'claim_reference' and status = 'exported'
     returning id into v_id;
    if v_id is null then v_unmatched := v_unmatched || jsonb_build_array(o->>'claim_reference');
    else v_matched := v_matched + 1; end if;
    v_id := null;
  end loop;
  return jsonb_build_object('matched', v_matched, 'unmatched', v_unmatched);
end; $$;

-- ═══ 5b. coordinator assignments tied to the tenant ══════════════════════════════════════════════
drop policy if exists coordinator_assignments_manager_write on public.coordinator_assignments;
create policy coordinator_assignments_manager_write on public.coordinator_assignments for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role)))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role))
         and exists (select 1 from public.clients c where c.id = coordinator_assignments.client_id and c.tenant_id = coordinator_assignments.tenant_id)
         and exists (select 1 from public.profiles p where p.id = coordinator_assignments.user_id and p.tenant_id = coordinator_assignments.tenant_id));

-- ═══ 5c. mobile messaging: the thread must be in the worker's tenant ════════════════════════════
create or replace function public.worker_mobile_get_messages(_session_token text, _thread_id uuid)
returns table(id uuid, mine boolean, sender_name text, body text, created_at timestamptz)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare w record;
begin
  select * into w from public._worker_mobile_user(_session_token);
  if not exists (select 1 from public.thread_participants tp join public.message_threads t on t.id = tp.thread_id
                  where tp.thread_id = _thread_id and tp.user_id = w.user_id and t.tenant_id = w.tenant_id) then
    raise exception 'not_a_participant';
  end if;
  update public.thread_participants set last_read_at = now() where thread_id = _thread_id and user_id = w.user_id;
  return query
  select m.id, m.sender_id = w.user_id, coalesce(pr.full_name, 'Team'), public._msg_decode(m.encrypted_content), m.created_at
    from public.secure_messages m left join public.profiles pr on pr.id = m.sender_id
   where m.thread_id = _thread_id
   order by m.created_at desc limit 200;
end; $$;

create or replace function public.worker_mobile_send_message(_session_token text, _thread_id uuid, _body text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare w record; v_thread uuid := _thread_id; v_name text;
begin
  select * into w from public._worker_mobile_user(_session_token);
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select full_name into v_name from public.employees where id = w.employee_id;
  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, created_by)
    values (w.tenant_id, 'direct', coalesce(v_name, 'Worker') || ' — managers', w.user_id)
    returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, w.user_id, 'owner');
    insert into public.thread_participants (thread_id, user_id, role)
    select distinct v_thread, ur.user_id, 'member'
      from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = w.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role)
       and ur.user_id <> w.user_id;
  elsif not exists (select 1 from public.thread_participants tp join public.message_threads t on t.id = tp.thread_id
                     where tp.thread_id = v_thread and tp.user_id = w.user_id and t.tenant_id = w.tenant_id) then
    raise exception 'not_a_participant';
  end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type)
  values (w.tenant_id, v_thread, w.user_id, public._msg_encode(btrim(_body)), 'text');
  update public.message_threads set updated_at = now() where id = v_thread;
  update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = w.user_id;
  return v_thread;
end; $$;

-- ═══ 5d. FDV leave type stays out of audit payloads ═════════════════════════════════════════════
create or replace function public.worker_mobile_request_leave(_session_token text, _type text, _start date, _end date, _reason text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_uid uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _start is null or _end is null or _end < _start then raise exception 'invalid_dates'; end if;
  if _type not in ('annual', 'sick', 'personal', 'unpaid', 'fdv') then raise exception 'invalid_type'; end if;
  if exists (select 1 from public.leave_requests l where l.employee_id = _session.employee_id and l.status in ('pending', 'approved')
              and l.start_date <= _end and l.end_date >= _start) then
    raise exception 'overlapping_leave';
  end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
  values (_session.tenant_id, _session.employee_id, _type::public.leave_type, 'pending', _start, _end, nullif(btrim(_reason), ''))
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, v_uid, 'leave_requested', 'leave_request', v_id,
          jsonb_build_object('type', case when _type = 'fdv' then 'confidential' else _type end,
                             'start', _start, 'end', _end, 'via', 'worker_mobile'));
  perform public._notify_tenant_managers(_session.tenant_id, 'Leave request',
    (select full_name from public.employees where id = _session.employee_id) || ' requested leave from ' ||
    to_char(_start, 'DD Mon') || case when _end <> _start then ' to ' || to_char(_end, 'DD Mon') else '' end || '.', 'info', '/time-off');
  return v_id;
end; $$;

create or replace function public.request_leave(_type text, _start date, _end date, _reason text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_id uuid;
begin
  if v_emp is null or v_tenant is null then raise exception 'not_a_worker'; end if;
  if _start is null or _end is null or _end < _start then raise exception 'invalid_dates'; end if;
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
    values (v_tenant, v_emp, _type::public.leave_type, 'pending', _start, _end, _reason)
    returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, auth.uid(), 'leave_requested', 'leave_request', v_id,
            jsonb_build_object('type', case when _type = 'fdv' then 'confidential' else _type end, 'start', _start, 'end', _end));
  return jsonb_build_object('id', v_id, 'status', 'pending');
end; $$;

-- ═══ 6. completing a shift: tenant timezone, and from the shift's start ═════════════════════════
-- The old check read the rostered END time as UTC: a Sydney shift ending 11:00 couldn't be completed
-- until 21:00, and a worker who finished early couldn't complete at all. A shift is "future" when it
-- hasn't started yet (15 minutes' grace), in the tenant's own timezone.
create or replace function public.client_shifts_completion_date_check() returns trigger
language plpgsql set search_path to 'public' as $$
declare shift_start timestamptz;
begin
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    shift_start := (new.shift_date::timestamp + coalesce(new.start_time, '00:00'::time)) at time zone public.tenant_tz(new.tenant_id);
    if shift_start > now() + interval '15 minutes' then
      raise exception 'Cannot mark a future-dated shift as completed (shift on %)', new.shift_date
        using errcode = '22000';
    end if;
  end if;
  return new;
end; $$;
