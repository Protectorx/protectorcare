-- Participant & family gaps (Worker design "consent", "ptabs", "ftabs" + README client/family rules).
-- What the phone portals (20260928150000_mobile_portals) left without a server path:
--
-- 1. Withdrawing family access. The consent screen promises "you can change this anytime in
--    Settings", but Settings could only move a contact between 'full' and 'care' — a participant
--    had no way to stop sharing with someone altogether. mportal_revoke_family_access ends the
--    contact's access (revoked_at, inactive) and closes the consent record with the reason.
-- 2. Incident alerts to family. The design's family home says "You're notified immediately if an
--    incident is reported"; nothing did that. An incident recorded against the participant now
--    notifies every family contact the participant has chosen to share care updates with (the same
--    gate as care notes and wellbeing). The alert carries no clinical detail.
-- 3. The plan and goals. Requests are limited to "care-plan-allowed services", but the participant
--    could never see the plan itself: dates, the goals the care team works towards and the service
--    agreement's status. mportal_plan returns the active, human-approved plan (staged "suggested
--    updates" stay hidden until approved). Family see it once care updates are shared; money
--    (agreement value) only with full access and never for plan-managed participants.
-- 4. Change requests. The web portals wrote portal_requests straight into the table — including
--    free-text 'service' requests with no date, which the coordinator's approval could never turn
--    into a visit (a dead end), and from family contacts with care-updates-only consent ("no money,
--    approvals or changes"). Service requests now only go through mportal_request_service (plan-
--    funded, dated). Detail updates and extra-hours changes go through mportal_request_change, and
--    the direct-insert policy only admits those two kinds from the participant or a full-access
--    contact.

-- ── 1. withdraw family access ────────────────────────────────────────────────────────────────────
create or replace function public.mportal_revoke_family_access(_family_id uuid, _reason text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v record; f record; v_by text; v_consents uuid[];
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if length(coalesce(_reason, '')) > 500 then raise exception 'reason_too_long'; end if;
  select * into f from public.family_portal_users where id = _family_id for update;
  if f.id is null or f.client_id is null then raise exception 'contact_not_found'; end if;
  select * into v from public._mportal_viewer();
  if v.vrole = 'participant' and v.vclient = f.client_id then
    select c.name into v_by from public.clients c where c.id = f.client_id;
  elsif f.tenant_id = public.get_user_tenant_id(v_uid)
        and (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)) then
    -- Staff recording a withdrawal the participant gave on paper or by phone.
    select coalesce(p.full_name, 'Staff') into v_by from public.profiles p where p.id = v_uid;
  else
    raise exception 'not_authorised';
  end if;
  if f.revoked_at is not null then raise exception 'already_revoked'; end if;

  update public.family_portal_users
     set revoked_at = now(), is_active = false, updated_at = now()
   where id = f.id;

  -- Close every open consent record for this contact (the current choice and anything older).
  with u as (
    update public.client_consents
       set revoked_at = now(), revoked_by = v_uid,
           revocation_reason = 'withdrawn by ' || coalesce(v_by, 'participant') || coalesce(': ' || nullif(btrim(_reason), ''), '')
     where client_id = f.client_id and consent_type = 'family_portal_access' and share_with_kind = 'family'
       and evidence_ref = f.id::text and revoked_at is null
    returning id)
  select array_agg(id) into v_consents from u;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (f.tenant_id, v_uid, 'family_access_revoked', 'family_portal_user', f.id,
          jsonb_build_object('client_id', f.client_id, 'by', v_by, 'reason', nullif(btrim(_reason), ''), 'consent_ids', to_jsonb(v_consents)));
  return jsonb_build_object('revoked', true, 'family_id', f.id);
end; $$;
revoke all on function public.mportal_revoke_family_access(uuid, text) from public, anon;
grant execute on function public.mportal_revoke_family_access(uuid, text) to authenticated;

-- ── 2. incident alert to family ──────────────────────────────────────────────────────────────────
create or replace function public.tg_incident_notify_family() returns trigger
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record; v_first text; v_day text;
begin
  if new.client_id is null or coalesce(new.is_demo_data, false) then return new; end if;
  select coalesce(nullif(btrim(c.preferred_name), ''), split_part(c.name, ' ', 1)) into v_first
    from public.clients c where c.id = new.client_id;
  v_day := to_char((coalesce(new.occurred_at, new.created_at, now()) at time zone public.tenant_tz(new.tenant_id)), 'Dy DD Mon');
  for r in select distinct f.user_id from public.family_portal_users f
            where f.client_id = new.client_id and f.tenant_id = new.tenant_id and f.user_id is not null
              and coalesce(f.is_active, true) and f.revoked_at is null
              and coalesce(f.approval_status, 'approved') = 'approved'
              and (f.expires_at is null or f.expires_at > now())
              and f.access_scope_set_at is not null loop
    perform public._notify_user(new.tenant_id, r.user_id,
      'Incident reported — ' || coalesce(v_first, 'your family member'),
      'An incident involving ' || coalesce(v_first, 'your family member') || ' was reported on ' || v_day
        || '. The care team is following it up and will contact you if anything is needed.',
      'warning', null);
  end loop;
  return new;
exception when others then
  -- An incident report must never be lost because an alert could not be written; staff still see
  -- the incident in the register. Surface the failure in the database log.
  raise warning 'incident family alert failed for %: %', new.id, sqlerrm;
  return new;
end; $$;
revoke all on function public.tg_incident_notify_family() from public, anon, authenticated;
drop trigger if exists trg_incident_notify_family on public.incidents;
create trigger trg_incident_notify_family after insert on public.incidents
  for each row execute function public.tg_incident_notify_family();

-- ── 3. plan and goals ────────────────────────────────────────────────────────────────────────────
create or replace function public.mportal_plan()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_funding text; cp record; v_goals jsonb; v_agreement jsonb; v_money boolean;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if not public._mportal_notes_shared(v.vrole, v.vfamily) then
    return jsonb_build_object('shared', false);
  end if;
  v_funding := public._mportal_funding(v.vclient);
  v_money := (v.vrole = 'participant' or v.vscope = 'full') and v_funding <> 'plan_managed';

  select p.id, p.plan_type, p.segment, p.plan_start_date, p.plan_end_date, p.hcp_level, p.sah_classification into cp
    from public.care_plans p
   where p.client_id = v.vclient and p.tenant_id = v.vtenant and p.status = 'active'
     and coalesce(p.review_status, 'active') = 'active'
   order by p.plan_start_date desc nulls last limit 1;

  if cp.id is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', g.id, 'goal', g.goal_text, 'category', g.category, 'status', g.status,
             'target_date', g.target_date, 'progress_pct', g.progress_pct)
             order by (g.status = 'achieved'), g.target_date nulls last, g.created_at), '[]'::jsonb)
      into v_goals
      from public.care_plan_goals g
     where g.care_plan_id = cp.id and g.tenant_id = v.vtenant
       and coalesce(g.review_status, 'active') = 'active'
       and coalesce(g.status, 'active') not in ('dismissed', 'cancelled', 'deleted');
  end if;

  select jsonb_build_object('status', a.status, 'version', a.version, 'start', a.start_date, 'end', a.end_date,
           'sent_at', a.sent_at, 'signed_at', a.signed_at,
           'value', case when v_money then a.total_value end,
           'services', (select coalesce(jsonb_agg(distinct nullif(btrim(coalesce(l->>'service', l->>'name', l->>'description', l->>'support_item_name')), '')), '[]'::jsonb)
                          from jsonb_array_elements(case when jsonb_typeof(a.lines) = 'array' then a.lines else '[]'::jsonb end) l))
    into v_agreement
    from public.service_agreements a
   where a.client_id = v.vclient and a.tenant_id = v.vtenant and a.status in ('sent', 'signed')
   order by (a.status = 'signed') desc, a.version desc, a.created_at desc limit 1;

  return jsonb_build_object(
    'shared', true, 'funding', v_funding,
    'plan', case when cp.id is null then null else jsonb_build_object(
      'type', cp.plan_type, 'segment', cp.segment, 'start', cp.plan_start_date, 'end', cp.plan_end_date,
      'level', coalesce(cp.sah_classification, cp.hcp_level)) end,
    'goals', coalesce(v_goals, '[]'::jsonb),
    'agreement', v_agreement);
end; $$;
revoke all on function public.mportal_plan() from public, anon;
grant execute on function public.mportal_plan() to authenticated;

-- ── 4. change requests ───────────────────────────────────────────────────────────────────────────
create or replace function public.mportal_request_change(_kind text, _details text, _hours numeric default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; r public.portal_requests; c record; v_details text := nullif(btrim(coalesce(_details, '')), '');
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _kind not in ('update_details', 'additional_hours') then raise exception 'invalid_kind'; end if;
  if _kind = 'update_details' and v_details is null then raise exception 'details_required'; end if;
  if _kind = 'additional_hours' and (_hours is null or _hours <= 0 or _hours > 80) then raise exception 'invalid_hours'; end if;
  if length(coalesce(v_details, '')) > 1000 then raise exception 'note_too_long'; end if;
  select cl.name into c from public.clients cl where cl.id = v.vclient;

  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload, message)
  values (v.vtenant, v.vclient, auth.uid(), case v.vrole when 'family' then 'family' else 'client' end, _kind,
          case _kind when 'additional_hours' then jsonb_build_object('hours', _hours, 'source', 'portal')
                     else jsonb_build_object('fields', jsonb_build_object('note', v_details), 'source', 'portal') end,
          coalesce(v_details, 'Requested ' || _hours || ' additional hours per week'))
  returning * into r;
  perform public._mportal_notify_team(v.vtenant, v.vclient,
    case _kind when 'additional_hours' then 'Extra hours request — ' else 'Details update request — ' end || c.name,
    coalesce(v_details, _hours || ' additional hours per week') || ' · requested by '
      || case v.vrole when 'family' then coalesce(v.vname, 'family') || ' (family)' else 'the client' end,
    'info', '/requests');
  return jsonb_build_object('id', r.id, 'kind', r.request_type, 'status', r.status, 'created_at', r.created_at);
end; $$;
revoke all on function public.mportal_request_change(text, text, numeric) from public, anon;
grant execute on function public.mportal_request_change(text, text, numeric) to authenticated;

-- Detail-update / extra-hours requests and where they are up to (service requests show on home).
create or replace function public.mportal_change_requests()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  return coalesce((select jsonb_agg(jsonb_build_object(
             'id', r.id, 'kind', r.request_type, 'status', r.status, 'message', r.message,
             'hours', r.payload->>'hours', 'decision_note', r.review_notes, 'created_at', r.created_at,
             'reviewed_at', r.reviewed_at, 'mine', r.requested_by = auth.uid()) order by r.created_at desc)
      from (select * from public.portal_requests pr
             where pr.client_id = v.vclient and pr.tenant_id = v.vtenant
               and pr.request_type in ('update_details', 'additional_hours')
             order by pr.created_at desc limit 20) r), '[]'::jsonb);
end; $$;
revoke all on function public.mportal_change_requests() from public, anon;
grant execute on function public.mportal_change_requests() to authenticated;

-- Direct inserts (legacy web path): only detail/extra-hours changes, and only from the participant
-- or a family contact with full-access consent. Service requests must come through
-- mportal_request_service so they are plan-funded and dated.
create or replace function public.portal_user_may_request_change(_uid uuid, _client_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.clients c where c.id = _client_id and c.user_id = _uid and c.deleted_at is null)
      or exists (select 1 from public.family_portal_users f
                  where f.user_id = _uid and f.client_id = _client_id
                    and coalesce(f.is_active, true) and f.revoked_at is null
                    and coalesce(f.approval_status, 'approved') = 'approved'
                    and (f.expires_at is null or f.expires_at > now())
                    and f.access_scope = 'full');
$$;
revoke all on function public.portal_user_may_request_change(uuid, uuid) from public, anon;
grant execute on function public.portal_user_may_request_change(uuid, uuid) to authenticated;

drop policy if exists "Requesters create own portal requests" on public.portal_requests;
create policy "Requesters create own portal requests" on public.portal_requests
  for insert to authenticated
  with check (
    requested_by = auth.uid()
    and tenant_id = public.portal_user_tenant(auth.uid())
    and public.portal_user_linked_to_client(auth.uid(), client_id)
    and public.portal_user_may_request_change(auth.uid(), client_id)
    and request_type in ('update_details', 'additional_hours')
    and status = 'pending'
    and reviewed_by is null and reviewed_at is null and review_notes is null
  );
