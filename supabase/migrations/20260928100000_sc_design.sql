-- SUPPORT COORDINATOR — Desktop design, second pass (role "coord") + the handoff README's SC bullets.
--
-- Builds on 20260926110000_sc_workspace.sql. Every function is SECURITY DEFINER, gated on an ACTIVE
-- membership of an active support-coordination entity and (for participant data) an ACTIVE 'sc'
-- engagement with that participant (public._sc_entity_for). Tables stay read-only to clients.
--
--   RFS inbox        requests carry the NDIS number / aged-care ID, Core + CB amounts, funding type and
--                    consent-to-share the coordinator was sent; "Onboard client" puts a person straight
--                    onto the onboarding board; the referring provider hears the decision.
--   Participants     get_sc_participant_profile (identity, plan, contacts, supports, provider + regular
--                    worker, consents, plan manager) and the participant's documents list.
--   Goals            progress_pct on care_plan_goals, set by the coordinator; notes say which came
--                    from a shift record.
--   Case notes       goal-linked notes with duration and a billable flag; billable time becomes a DRAFT
--                    07_002 coordination billing entry for the participant's provider to approve.
--   Providers        directory with contact details; "Send referral" records the referral and notifies
--                    the provider's platform users — only when the participant has consent on record.
--   Agreements       "Chase" / "Request" notifies the participant's provider managers (once a day).
--   Approvals        shift reviews ("Mark satisfied — release for payment", routed by funding type) and
--                    client / family service requests the coordinator approves or declines.

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- RFS: richer requests, direct onboarding, decision notifications
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
alter table public.sc_service_requests
  add column if not exists participant_number text check (participant_number is null or length(participant_number) <= 40),
  add column if not exists core_budget numeric(12,2) check (core_budget is null or core_budget >= 0),
  add column if not exists cb_budget numeric(12,2) check (cb_budget is null or cb_budget >= 0),
  add column if not exists funding_type text check (funding_type is null or funding_type in ('plan_managed','ndia_managed','self_managed','aged_care')),
  add column if not exists consent_to_share boolean;

alter table public.sc_service_requests drop constraint if exists sc_service_requests_source_check;
alter table public.sc_service_requests add constraint sc_service_requests_source_check
  check (source in ('tenant_referral','ndia_rfs','mac_referral','self_referral','direct'));

drop function if exists public.log_sc_request(uuid, text, text, text, date, date, text, text);
create or replace function public.log_sc_request(
  _entity_id uuid, _source text, _participant_name text, _reference text default null,
  _plan_start date default null, _plan_end date default null, _region text default null, _details text default null,
  _participant_number text default null, _core_budget numeric default null, _cb_budget numeric default null,
  _funding_type text default null, _consent_to_share boolean default null
) returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_sc_member(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if _source not in ('ndia_rfs','mac_referral','self_referral') then raise exception 'invalid_source'; end if;
  insert into public.sc_service_requests (entity_id, participant_name, source, reference, plan_start, plan_end, region, details,
                                          participant_number, core_budget, cb_budget, funding_type, consent_to_share, created_by)
  values (_entity_id, btrim(_participant_name), _source, nullif(btrim(_reference), ''), _plan_start, _plan_end,
          nullif(btrim(_region), ''), nullif(btrim(_details), ''), nullif(btrim(_participant_number), ''),
          _core_budget, _cb_budget, nullif(_funding_type, ''), _consent_to_share, v_uid)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.log_sc_request(uuid, text, text, text, date, date, text, text, text, numeric, numeric, text, boolean) from public, anon;
grant execute on function public.log_sc_request(uuid, text, text, text, date, date, text, text, text, numeric, numeric, text, boolean) to authenticated;

-- "+ Onboard client": the coordinator already has the person — they go straight onto the board.
create or replace function public.sc_onboard_client(
  _entity_id uuid, _participant_name text, _participant_number text default null, _funding_type text default null,
  _plan_start date default null, _plan_end date default null, _details text default null
) returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_sc_member(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  insert into public.sc_service_requests (entity_id, participant_name, source, participant_number, funding_type, plan_start, plan_end,
                                          details, status, stage, decided_by, decided_at, created_by)
  values (_entity_id, btrim(_participant_name), 'direct', nullif(btrim(_participant_number), ''), nullif(_funding_type, ''),
          _plan_start, _plan_end, nullif(btrim(_details), ''), 'accepted', 'referral', v_uid, now(), v_uid)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.sc_onboard_client(uuid, text, text, text, date, date, text) from public, anon;
grant execute on function public.sc_onboard_client(uuid, text, text, text, date, date, text) to authenticated;

-- Same decision rules as before; the provider that referred the participant now hears the outcome.
create or replace function public.decide_sc_request(_request_id uuid, _accept boolean, _notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.sc_service_requests%rowtype; v_engaged boolean := false; v_firm text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.sc_service_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if not public._is_sc_member(r.entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if r.status <> 'new' then raise exception 'already_decided'; end if;
  select coalesce(b.trading_name, b.legal_name) into v_firm from public.business_entities b where b.id = r.entity_id;

  if not _accept then
    if nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;
    update public.sc_service_requests set status = 'declined', decided_by = v_uid, decided_at = now(),
           decision_notes = btrim(_notes), updated_at = now() where id = _request_id;
    if r.source = 'tenant_referral' then
      perform public._notify_user(r.tenant_id, r.created_by, 'Support coordination referral declined',
        coalesce(v_firm, 'The coordinator') || ' declined the referral for ' || r.participant_name || ': ' || btrim(_notes), 'warning', null);
    end if;
    return jsonb_build_object('status', 'declined', 'notified', r.source = 'tenant_referral');
  end if;

  update public.sc_service_requests set status = 'accepted', decided_by = v_uid, decided_at = now(),
         decision_notes = nullif(btrim(_notes), ''), updated_at = now() where id = _request_id;

  if r.source = 'tenant_referral' and r.participant_id is not null then
    update public.participant_engagements set status = 'ended', ended_at = now()
     where participant_id = r.participant_id and service_kind = 'sc' and status = 'active' and entity_id <> r.entity_id;
    if not exists (select 1 from public.participant_engagements where participant_id = r.participant_id
                    and service_kind = 'sc' and status = 'active' and entity_id = r.entity_id) then
      insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status, chosen_by)
      values (r.tenant_id, r.participant_id, r.entity_id, 'sc', 'active', v_uid);
    end if;
    v_engaged := true;
    perform public._notify_user(r.tenant_id, r.created_by, 'Support coordination referral accepted',
      coalesce(v_firm, 'The coordinator') || ' accepted the referral for ' || r.participant_name || '.', 'success', null);
  end if;
  return jsonb_build_object('status', 'accepted', 'engaged', v_engaged, 'notified', r.source = 'tenant_referral');
end; $$;
revoke all on function public.decide_sc_request(uuid, boolean, text) from public, anon;
grant execute on function public.decide_sc_request(uuid, boolean, text) to authenticated;

-- Consent to share the participant's information that is actually on record: an active
-- 'share_information' consent (a referral attestation is the referrer's word, not the participant's).
-- For a referral to another provider it must not be limited to someone else (family, plan manager…).
create or replace function public._sc_has_sharing_consent(_participant_id uuid, _to_provider boolean default false)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (
    select 1 from public.client_consents cc
     where cc.client_id = _participant_id and cc.consent_type = 'share_information'
       and cc.revoked_at is null and (cc.expires_at is null or cc.expires_at > now())
       and coalesce(cc.source, '') <> 'referral_attestation'
       and (not _to_provider or cc.share_with_kind is null or cc.share_with_kind in ('provider', 'other')));
$$;
revoke all on function public._sc_has_sharing_consent(uuid, boolean) from public, anon, authenticated;

-- Consent as the design words it: "Family access (Karen)", "Data sharing", "Photos".
create or replace function public._sc_consent_label(_type text, _kind text, _name text)
returns text language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select case
           when _type = 'share_information' and _kind = 'family' then 'Family access'
           when _type = 'share_information' then 'Data sharing'
           when _type = 'photos_media' then 'Photos'
           when _type = 'service_agreement' then 'Service agreement'
           when _type = 'research' then 'Research'
           when _type = 'emergency_contact' then 'Emergency contacts'
           else initcap(replace(coalesce(_type, 'consent'), '_', ' ')) end
         || coalesce(' (' || nullif(btrim(_name), '') || ')', '');
$$;
revoke all on function public._sc_consent_label(text, text, text) from public, anon;
grant execute on function public._sc_consent_label(text, text, text) to authenticated;

drop function if exists public.get_sc_requests();
create or replace function public.get_sc_requests()
returns table(id uuid, entity_id uuid, entity_name text, participant_id uuid, participant_name text, source text,
              reference text, plan_start date, plan_end date, region text, details text, status text, stage text,
              decision_notes text, decided_at timestamptz, created_at timestamptz, referred_by text,
              has_consent boolean, has_agreement boolean, has_booking boolean,
              participant_number text, core_budget numeric, cb_budget numeric, funding_type text, consent_to_share boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  select r.id, r.entity_id, coalesce(b.trading_name, b.legal_name), r.participant_id, r.participant_name, r.source,
         r.reference, r.plan_start, r.plan_end, r.region, r.details, r.status, r.stage, r.decision_notes, r.decided_at,
         r.created_at, t.name,
         r.participant_id is not null and public._sc_has_sharing_consent(r.participant_id, false),
         r.participant_id is not null and (
           exists (select 1 from public.service_agreements sa where sa.client_id = r.participant_id and sa.status = 'signed')
           or exists (select 1 from public.client_documents d where d.client_id = r.participant_id
                        and d.document_type = 'service_agreement' and d.status = 'signed')),
         r.participant_id is not null and exists (select 1 from public.client_shifts s where s.client_id = r.participant_id
            and s.status not in ('cancelled')),
         r.participant_number, r.core_budget, r.cb_budget, r.funding_type, r.consent_to_share
    from public.sc_service_requests r
    join public.business_entities b on b.id = r.entity_id
    left join public.tenants t on t.id = r.tenant_id
   where public._is_sc_member(r.entity_id, v_uid)
     and (r.status in ('new','accepted') or r.decided_at > now() - interval '60 days')
   order by (r.status = 'new') desc, r.created_at desc
   limit 300;
end; $$;
revoke all on function public.get_sc_requests() from public, anon;
grant execute on function public.get_sc_requests() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Participants: profile hub + documents
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.get_sc_participant_profile(_participant_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._sc_entity_for(_participant_id, auth.uid()); c record; cp record; v_mgmt text; v_pm text;
        v_worker text; v_contact jsonb; v_supports jsonb; v_consents jsonb; v_provider text;
begin
  if v_entity is null then return null; end if;
  select cl.id, cl.name, cl.segment, cl.tenant_id, cl.ndis_number_mask, cl.aged_care_number_mask, cl.plan_management_type::text as pmt,
         cl.plan_manager_name, cl.primary_language
    into c from public.clients cl where cl.id = _participant_id;
  select p.id, p.plan_start_date, p.plan_end_date, p.management_type, p.hcp_level, p.status
    into cp from public.care_plans p where p.client_id = _participant_id
   order by (p.status = 'active') desc, p.plan_start_date desc nulls last limit 1;
  v_mgmt := coalesce(cp.management_type::text, c.pmt, case when c.segment = 'aged_care' then 'aged_care' end);

  select coalesce(b.trading_name, b.legal_name) into v_pm
    from public.participant_engagements pe join public.business_entities b on b.id = pe.entity_id
   where pe.participant_id = _participant_id and pe.service_kind = 'pm' and pe.status = 'active' limit 1;
  v_pm := coalesce(v_pm, nullif(btrim(c.plan_manager_name), ''));

  select e.full_name into v_worker
    from public.client_shifts s join public.employees e on e.id = s.employee_id
   where s.client_id = _participant_id and s.status = 'completed' and s.shift_date >= current_date - 90
   group by e.id, e.full_name order by count(*) desc, max(s.shift_date) desc limit 1;

  select t.name into v_provider from public.tenants t where t.id = c.tenant_id;

  -- The contact's own family-access consent, when one names them (design: "… — full access consent").
  select jsonb_build_object('name', cc.name, 'relationship', cc.relationship, 'nominee', cc.nominee_type::text,
           'consent_scope', (select to_jsonb(coalesce(k.scope, '{}'::text[])) from public.client_consents k
                              where k.client_id = _participant_id and k.consent_type = 'share_information'
                                and k.share_with_kind = 'family' and lower(btrim(k.share_with_name)) = lower(btrim(cc.name))
                                and k.revoked_at is null and (k.expires_at is null or k.expires_at > now())
                              order by k.granted_at desc nulls last limit 1))
    into v_contact from public.client_contacts cc where cc.client_id = _participant_id
   order by cc.is_primary desc, cc.created_at limit 1;

  select coalesce(jsonb_agg(jsonb_build_object('label', coalesce(nullif(btrim(s.description), ''), s.support_category, 'Support'),
                                               'hours', s.allocated_hours) order by s.created_at), '[]'::jsonb)
    into v_supports from public.care_plan_supports s
   where cp.id is not null and s.care_plan_id = cp.id and coalesce(s.review_status, 'active') <> 'dismissed';

  select coalesce(jsonb_agg(jsonb_build_object(
           'label', public._sc_consent_label(k.consent_type, k.share_with_kind, k.share_with_name),
           'active', k.revoked_at is null and (k.expires_at is null or k.expires_at > now())) order by k.granted_at desc), '[]'::jsonb)
    into v_consents
    from (select * from public.client_consents x where x.client_id = _participant_id and coalesce(x.source, '') <> 'referral_attestation'
           order by x.granted_at desc nulls last limit 10) k;

  return jsonb_build_object(
    'participant_id', c.id, 'name', c.name, 'segment', c.segment,
    'number_label', case when c.segment = 'aged_care' then 'Aged care ID' else 'NDIS number' end,
    'number', case when c.segment = 'aged_care' then c.aged_care_number_mask else c.ndis_number_mask end,
    'plan_start', cp.plan_start_date, 'plan_end', cp.plan_end_date, 'plan_status', cp.status, 'hcp_level', cp.hcp_level,
    'management', v_mgmt, 'plan_manager', case when v_mgmt = 'plan_managed' then v_pm end,
    'primary_contact', v_contact, 'supports', v_supports, 'provider', v_provider, 'regular_worker', v_worker,
    'consents', v_consents, 'language', c.primary_language);
end; $$;
revoke all on function public.get_sc_participant_profile(uuid) from public, anon;
grant execute on function public.get_sc_participant_profile(uuid) to authenticated;

create or replace function public.get_sc_participant_documents(_participant_id uuid)
returns table(document_id uuid, file_name text, document_type text, status text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if public._sc_entity_for(_participant_id, auth.uid()) is null then return; end if;
  return query
  select d.id, d.file_name, d.document_type, d.status, d.created_at
    from public.client_documents d where d.client_id = _participant_id
   order by d.created_at desc limit 100;
end; $$;
revoke all on function public.get_sc_participant_documents(uuid) from public, anon;
grant execute on function public.get_sc_participant_documents(uuid) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Goals: coordinator-recorded progress
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
alter table public.care_plan_goals add column if not exists progress_pct smallint
  check (progress_pct is null or progress_pct between 0 and 100);

drop function if exists public.get_entity_participant_goals(uuid);
create or replace function public.get_entity_participant_goals(_participant_id uuid)
returns table(goal_id uuid, goal_text text, category text, status text, target_date date, progress_notes text,
              plan_start date, plan_end date, notes jsonb, progress_pct smallint)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if public._sc_entity_for(_participant_id, auth.uid()) is null then return; end if;
  return query
  select g.id, g.goal_text, g.category, g.status, g.target_date, g.progress_notes, cp.plan_start_date, cp.plan_end_date,
         coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'content', n.content, 'note_type', n.note_type,
                                                       'created_at', n.created_at, 'from_shift', n.shift_id is not null)
                                     order by n.created_at desc)
                     from (select * from public.client_notes n0 where n0.related_goal_id = g.id order by n0.created_at desc limit 20) n), '[]'::jsonb),
         g.progress_pct
    from public.care_plan_goals g
    join public.care_plans cp on cp.id = g.care_plan_id
   where cp.client_id = _participant_id
     and coalesce(g.review_status, 'active') <> 'dismissed'
   order by (cp.status = 'active') desc, cp.plan_start_date desc nulls last, g.created_at;
end; $$;
revoke all on function public.get_entity_participant_goals(uuid) from public, anon;
grant execute on function public.get_entity_participant_goals(uuid) to authenticated;

create or replace function public.set_sc_goal_progress(_participant_id uuid, _goal_id uuid, _status text, _progress_pct integer)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if public._sc_entity_for(_participant_id, v_uid) is null then raise exception 'not_authorised'; end if;
  if _status is not null and _status not in ('not_started','in_progress','on_track','at_risk','achieved','discontinued') then
    raise exception 'invalid_status';
  end if;
  if _progress_pct is not null and (_progress_pct < 0 or _progress_pct > 100) then raise exception 'invalid_progress'; end if;
  update public.care_plan_goals g set status = coalesce(_status, g.status), progress_pct = coalesce(_progress_pct, g.progress_pct), updated_at = now()
   where g.id = _goal_id and exists (select 1 from public.care_plans cp where cp.id = g.care_plan_id and cp.client_id = _participant_id);
  if not found then raise exception 'goal_not_found'; end if;
end; $$;
revoke all on function public.set_sc_goal_progress(uuid, uuid, text, integer) from public, anon;
grant execute on function public.set_sc_goal_progress(uuid, uuid, text, integer) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Case notes with the billable / non-billable split
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
alter table public.client_notes
  add column if not exists sc_billable boolean,
  add column if not exists sc_minutes numeric(6,1) check (sc_minutes is null or (sc_minutes > 0 and sc_minutes <= 600)),
  add column if not exists sc_billing_entry_id uuid references public.coordinator_billing_entries(id) on delete set null;

create or replace function public.add_sc_case_note(_participant_id uuid, _content text, _minutes numeric, _billable boolean, _goal_id uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._sc_entity_for(_participant_id, auth.uid()); v_tenant uuid;
        v_note uuid; v_entry uuid; v_price numeric := 0; v_item constant text := '07_002_0106_8_3';
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  if length(btrim(coalesce(_content, ''))) < 3 then raise exception 'note_too_short'; end if;
  if _minutes is null or _minutes <= 0 or _minutes > 600 then raise exception 'invalid_duration'; end if;
  if _goal_id is not null and not exists (select 1 from public.care_plan_goals g join public.care_plans cp on cp.id = g.care_plan_id
                                           where g.id = _goal_id and cp.client_id = _participant_id) then
    raise exception 'goal_not_found';
  end if;
  select c.tenant_id into v_tenant from public.clients c where c.id = _participant_id;

  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, delivered_by_entity_id, related_goal_id, sc_billable, sc_minutes)
  values (v_tenant, _participant_id, v_uid::text, 'case_note', btrim(_content), v_entity, _goal_id, coalesce(_billable, false), round(_minutes, 1))
  returning id into v_note;

  -- Billable time → a DRAFT coordination entry priced at the 07_002 cap; the provider approves and invoices it.
  if coalesce(_billable, false) and v_tenant is not null then
    begin
      v_price := coalesce(public.ndis_price_cap(v_item, 'national', current_date), 0);
    exception when others then v_price := 0;
    end;
    insert into public.coordinator_billing_entries (tenant_id, client_id, user_id, segment, support_item_number, description,
                                                    duration_minutes, unit_price, total_amount, status, idempotency_key)
    values (v_tenant, _participant_id, v_uid, 'ndis', v_item, 'Support Coordination — case note (' || round(_minutes, 1) || ' min)',
            round(_minutes, 1), v_price, round(round(_minutes, 1) / 60.0 * v_price, 2), 'draft', 'sc_note_' || v_note)
    returning id into v_entry;
    update public.client_notes set sc_billing_entry_id = v_entry where id = v_note;
  end if;
  return jsonb_build_object('note_id', v_note, 'billing_entry_id', v_entry, 'minutes', round(_minutes, 1));
end; $$;
revoke all on function public.add_sc_case_note(uuid, text, numeric, boolean, uuid) from public, anon;
grant execute on function public.add_sc_case_note(uuid, text, numeric, boolean, uuid) to authenticated;

-- The coordinator firm's own notes for a participant (goal notes logged earlier included).
create or replace function public.get_sc_case_notes(_participant_id uuid)
returns table(note_id uuid, content text, created_at timestamptz, author_name text, goal_id uuid, goal_text text,
              billable boolean, minutes numeric)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._sc_entity_for(_participant_id, auth.uid());
begin
  if v_entity is null then return; end if;
  return query
  select n.id, n.content, n.created_at, p.full_name, n.related_goal_id, g.goal_text, coalesce(n.sc_billable, false), n.sc_minutes
    from public.client_notes n
    left join public.profiles p on p.id::text = n.author_id
    left join public.care_plan_goals g on g.id = n.related_goal_id
   where n.client_id = _participant_id and n.delivered_by_entity_id = v_entity
     and n.note_type in ('case_note', 'progress')
   order by n.created_at desc limit 200;
end; $$;
revoke all on function public.get_sc_case_notes(uuid) from public, anon;
grant execute on function public.get_sc_case_notes(uuid) to authenticated;

-- This month's split for the signed-in coordinator, across the caseload.
create or replace function public.get_sc_case_note_month()
returns table(billable_minutes numeric, non_billable_minutes numeric)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(sum(n.sc_minutes) filter (where n.sc_billable), 0)::numeric,
         coalesce(sum(n.sc_minutes) filter (where not n.sc_billable), 0)::numeric
    from public.client_notes n
   where auth.uid() is not null and n.author_id = auth.uid()::text and n.note_type = 'case_note' and n.sc_minutes is not null
     and n.created_at >= date_trunc('month', now() at time zone 'Australia/Sydney') at time zone 'Australia/Sydney';
$$;
revoke all on function public.get_sc_case_note_month() from public, anon;
grant execute on function public.get_sc_case_note_month() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Provider directory + referrals
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists public.sc_provider_referrals (
  id             uuid primary key default gen_random_uuid(),
  entity_id      uuid not null references public.business_entities(id) on delete cascade,
  provider_id    uuid not null,
  participant_id uuid not null references public.clients(id) on delete cascade,
  summary        text check (summary is null or length(summary) <= 2000),
  notified       integer not null default 0,
  created_by     uuid not null,
  created_at     timestamptz not null default now()
);
create index if not exists scpr_entity_idx on public.sc_provider_referrals (entity_id, created_at desc);
alter table public.sc_provider_referrals enable row level security;
drop policy if exists scpr_member_read on public.sc_provider_referrals;
create policy scpr_member_read on public.sc_provider_referrals for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = sc_provider_referrals.entity_id and m.user_id = auth.uid() and m.active));
revoke insert, update, delete on public.sc_provider_referrals from anon, authenticated;
revoke all on public.sc_provider_referrals from anon;

create or replace function public.get_sc_provider_directory()
returns table(provider_id uuid, entity_name text, affiliated boolean, registration_status text, email text, phone text,
              address text, on_platform boolean, referred_participants uuid[])
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                                   where m.user_id = v_uid and m.active and b.entity_type = 'support_coordination' and b.status = 'active') then
    return;
  end if;
  return query
  select p.id, p.entity_name, public.is_provider_affiliated(p.id), p.ndis_registration_status, p.email, p.phone, p.address,
         exists (select 1 from public.business_entities be where be.provider_id = p.id and be.status = 'active')
           or exists (select 1 from ndis.provider_users pu where pu.provider_id = p.id),
         coalesce((select array_agg(distinct r.participant_id) from public.sc_provider_referrals r
                    join public.business_entity_members m on m.entity_id = r.entity_id and m.user_id = v_uid and m.active
                   where r.provider_id = p.id), '{}'::uuid[])
    from ndis.providers p
   where p.entity_name is not null
   order by p.entity_name
   limit 2000;
end; $$;
revoke all on function public.get_sc_provider_directory() from public, anon;
grant execute on function public.get_sc_provider_directory() to authenticated;

-- Only with the participant's consent on record; the summary is what the coordinator writes.
create or replace function public.send_sc_provider_referral(_participant_id uuid, _provider_id uuid, _summary text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._sc_entity_for(_participant_id, auth.uid()); v_name text; v_firm text;
        v_n int := 0; v_k int; e record; v_id uuid; v_msg text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  if not exists (select 1 from ndis.providers p where p.id = _provider_id) then raise exception 'provider_not_found'; end if;
  if not public._sc_has_sharing_consent(_participant_id, true) then raise exception 'consent_required'; end if;
  -- One referral per participant and provider a day: the button shows "Referral sent ✓", this stops repeats.
  if exists (select 1 from public.sc_provider_referrals r where r.entity_id = v_entity and r.provider_id = _provider_id
              and r.participant_id = _participant_id and r.created_at > now() - interval '24 hours') then
    raise exception 'recently_referred';
  end if;
  select c.name into v_name from public.clients c where c.id = _participant_id;
  select coalesce(b.trading_name, b.legal_name) into v_firm from public.business_entities b where b.id = v_entity;
  v_msg := coalesce(v_firm, 'A support coordinator') || ' referred ' || coalesce(v_name, 'a participant') || ' to you'
           || coalesce(': ' || nullif(btrim(_summary), ''), '.');

  for e in select be.id from public.business_entities be where be.provider_id = _provider_id and be.status = 'active' loop
    v_k := public._notify_entity_members(e.id, 'New referral from a support coordinator', left(v_msg, 1000), 'info', null, true);
    v_n := v_n + coalesce(v_k, 0);
  end loop;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select pr.tenant_id, pu.user_id, 'New referral from a support coordinator', left(v_msg, 1000), 'info', null
    from ndis.provider_users pu join public.profiles pr on pr.id = pu.user_id
   where pu.provider_id = _provider_id and pr.tenant_id is not null;
  get diagnostics v_k = row_count;
  v_n := v_n + v_k;

  insert into public.sc_provider_referrals (entity_id, provider_id, participant_id, summary, notified, created_by)
  values (v_entity, _provider_id, _participant_id, nullif(btrim(_summary), ''), v_n, v_uid) returning id into v_id;
  return jsonb_build_object('referral_id', v_id, 'notified', v_n);
end; $$;
revoke all on function public.send_sc_provider_referral(uuid, uuid, text) from public, anon;
grant execute on function public.send_sc_provider_referral(uuid, uuid, text) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Agreements & consents: chase a signature / request a consent
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists public.sc_instrument_requests (
  id             uuid primary key default gen_random_uuid(),
  entity_id      uuid not null references public.business_entities(id) on delete cascade,
  participant_id uuid not null references public.clients(id) on delete cascade,
  kind           text not null check (kind in ('agreement','consent')),
  notified       integer not null default 0,
  created_by     uuid not null,
  created_at     timestamptz not null default now()
);
create index if not exists scir_lookup_idx on public.sc_instrument_requests (participant_id, kind, created_at desc);
alter table public.sc_instrument_requests enable row level security;
drop policy if exists scir_member_read on public.sc_instrument_requests;
create policy scir_member_read on public.sc_instrument_requests for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = sc_instrument_requests.entity_id and m.user_id = auth.uid() and m.active));
revoke insert, update, delete on public.sc_instrument_requests from anon, authenticated;
revoke all on public.sc_instrument_requests from anon;

create or replace function public.sc_request_instrument(_participant_id uuid, _kind text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._sc_entity_for(_participant_id, auth.uid()); v_tenant uuid; v_name text;
        v_firm text; v_n int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  if _kind not in ('agreement','consent') then raise exception 'invalid_kind'; end if;
  if exists (select 1 from public.sc_instrument_requests r where r.participant_id = _participant_id and r.kind = _kind
              and r.entity_id = v_entity and r.created_at > now() - interval '24 hours') then
    raise exception 'recently_requested';
  end if;
  select c.tenant_id, c.name into v_tenant, v_name from public.clients c where c.id = _participant_id;
  select coalesce(b.trading_name, b.legal_name) into v_firm from public.business_entities b where b.id = v_entity;
  if v_tenant is not null then
    v_n := coalesce(public._notify_tenant_managers(v_tenant,
      case _kind when 'agreement' then 'Service agreement signature awaited' else 'Consent requested by the support coordinator' end,
      coalesce(v_firm, 'The support coordinator') || case _kind
        when 'agreement' then ' is chasing the service agreement for ' || coalesce(v_name, 'a participant') || ' — it is not signed yet.'
        else ' asked for ' || coalesce(v_name, 'a participant') || '’s consent to share information to be recorded.' end,
      'info', '/clients'), 0);
  end if;
  insert into public.sc_instrument_requests (entity_id, participant_id, kind, notified, created_by)
  values (v_entity, _participant_id, _kind, v_n, v_uid);
  return jsonb_build_object('notified', v_n);
end; $$;
revoke all on function public.sc_request_instrument(uuid, text) from public, anon;
grant execute on function public.sc_request_instrument(uuid, text) to authenticated;

drop function if exists public.get_entity_instruments();
create or replace function public.get_entity_instruments()
returns table(participant_id uuid, participant_name text, kind text, instrument text, status text, expires_at timestamptz,
              granted_at timestamptz, last_requested_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  with mine as (
    select distinct pe.participant_id as pid from public.participant_engagements pe
      join public.business_entities b on b.id = pe.entity_id and b.entity_type = 'support_coordination' and b.status = 'active'
      join public.business_entity_members m on m.entity_id = pe.entity_id and m.user_id = v_uid and m.active
     where pe.service_kind = 'sc' and pe.status = 'active'
  ), ins as (
    -- Consents: "Consent — family access (Karen, personal details, progress notes)".
    select c.id as pid, c.name as pname, 'consent'::text as k,
           'Consent — ' || lower(public._sc_consent_label(cc.consent_type, cc.share_with_kind, null))
             || case when coalesce(cc.share_with_name, cc.share_with_kind) is null and coalesce(cardinality(cc.scope), 0) = 0 then ''
                     else ' (' || concat_ws(', ', coalesce(cc.share_with_name, replace(cc.share_with_kind, '_', ' ')),
                                            nullif(replace(array_to_string(cc.scope, ', '), '_', ' '), '')) || ')' end as instr,
           case when cc.revoked_at is not null then 'Revoked'
                when cc.expires_at is not null and cc.expires_at <= now() then 'Expired'
                when cc.expires_at is not null and cc.expires_at <= now() + interval '30 days' then 'Expiring'
                else 'Granted' end as st,
           cc.expires_at as exp, cc.granted_at as granted
      from mine join public.clients c on c.id = mine.pid
      join public.client_consents cc on cc.client_id = c.id
     where (cc.revoked_at is null or cc.revoked_at > now() - interval '90 days')
       and coalesce(cc.source, '') <> 'referral_attestation'
    union all
    -- Structured service agreements (the provider's register): "Service agreement — Harbour Care".
    select c.id, c.name, 'agreement'::text,
           case when sa.parent_id is not null then 'Agreement variation — ' else 'Service agreement — ' end || coalesce(t.name, 'provider'),
           case sa.status when 'signed' then 'Active'
                          when 'sent' then case when sa.parent_id is not null then 'Variation pending' else 'Signature awaited' end
                          else case when sa.parent_id is not null then 'Variation pending' else 'Draft' end end,
           sa.end_date::timestamptz, coalesce(sa.signed_at, sa.sent_at, sa.created_at)
      from mine join public.clients c on c.id = mine.pid
      join public.service_agreements sa on sa.client_id = c.id and sa.status in ('draft','sent','signed')
      left join public.tenants t on t.id = sa.tenant_id
    union all
    -- Agreements filed only as a document (uploaded, no structured record behind them).
    select c.id, c.name, 'agreement'::text, coalesce(d.file_name, 'Service agreement'),
           case d.status when 'signed' then 'Active' when 'requested' then 'Signature awaited' else initcap(coalesce(d.status, 'draft')) end,
           null::timestamptz, d.created_at
      from mine join public.clients c on c.id = mine.pid
      join public.client_documents d on d.client_id = c.id and d.document_type = 'service_agreement'
     where not exists (select 1 from public.service_agreements sa where sa.signed_document_id = d.id)
    union all
    select c.id, c.name, 'consent'::text, 'Consent — data sharing', 'Not yet given', null::timestamptz, null::timestamptz
      from mine join public.clients c on c.id = mine.pid
     where not public._sc_has_sharing_consent(c.id, false)
  )
  select ins.pid, ins.pname, ins.k, ins.instr, ins.st, ins.exp, ins.granted,
         (select max(r.created_at) from public.sc_instrument_requests r where r.participant_id = ins.pid and r.kind = ins.k
             and exists (select 1 from public.business_entity_members m where m.entity_id = r.entity_id and m.user_id = v_uid and m.active))
    from ins
   order by 2, 3, 4;
end; $$;
revoke all on function public.get_entity_instruments() from public, anon;
grant execute on function public.get_entity_instruments() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- Approvals: shift reviews (release for payment) and client / family service requests
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists public.sc_shift_reviews (
  shift_id    uuid primary key references public.client_shifts(id) on delete cascade,
  entity_id   uuid not null references public.business_entities(id) on delete cascade,
  route       text not null check (route in ('plan_managed','ndia_managed','self_managed','aged_care','unknown')),
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now()
);
alter table public.sc_shift_reviews enable row level security;
drop policy if exists scsr_member_read on public.sc_shift_reviews;
create policy scsr_member_read on public.sc_shift_reviews for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = sc_shift_reviews.entity_id and m.user_id = auth.uid() and m.active));
revoke insert, update, delete on public.sc_shift_reviews from anon, authenticated;
revoke all on public.sc_shift_reviews from anon;

-- How a participant's services are paid: the care plan's management type, else the client's.
create or replace function public._funding_route(_participant_id uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(
    (select case when p.management_type::text in ('plan_managed','ndia_managed','self_managed') then p.management_type::text end
       from public.care_plans p where p.client_id = _participant_id order by (p.status = 'active') desc, p.plan_start_date desc nulls last limit 1),
    (select case when c.segment = 'aged_care' then 'aged_care' else c.plan_management_type::text end from public.clients c where c.id = _participant_id),
    'unknown');
$$;
revoke all on function public._funding_route(uuid) from public, anon, authenticated;

create or replace function public.get_sc_shift_reviews()
returns table(shift_id uuid, participant_id uuid, participant_name text, shift_date date, start_time time, end_time time,
              service text, worker_name text, route text, reviewed_at timestamptz, reviewed_by_name text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  with mine as (
    select distinct pe.participant_id as pid from public.participant_engagements pe
      join public.business_entities b on b.id = pe.entity_id and b.entity_type = 'support_coordination' and b.status = 'active'
      join public.business_entity_members m on m.entity_id = pe.entity_id and m.user_id = v_uid and m.active
     where pe.service_kind = 'sc' and pe.status = 'active'
  )
  select s.id, s.client_id, c.name, s.shift_date, s.start_time, s.end_time,
         coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support'), e.full_name,
         coalesce(rv.route, public._funding_route(s.client_id)), rv.reviewed_at, p.full_name
    from mine join public.client_shifts s on s.client_id = mine.pid
    join public.clients c on c.id = s.client_id
    left join public.employees e on e.id = s.employee_id
    left join public.sc_shift_reviews rv on rv.shift_id = s.id
    left join public.profiles p on p.id = rv.reviewed_by
   where s.status = 'completed' and s.shift_date >= current_date - 45
   order by (rv.shift_id is null) desc, s.shift_date desc, s.start_time desc
   limit 300;
end; $$;
revoke all on function public.get_sc_shift_reviews() from public, anon;
grant execute on function public.get_sc_shift_reviews() to authenticated;

create or replace function public.sc_release_shift(_shift_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); s record; v_entity uuid; v_route text; v_n int := 0; v_pm uuid; v_pm_n int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select cs.id, cs.client_id, cs.tenant_id, cs.status, cs.shift_date, c.name into s
    from public.client_shifts cs join public.clients c on c.id = cs.client_id where cs.id = _shift_id;
  if s.id is null then raise exception 'shift_not_found'; end if;
  v_entity := public._sc_entity_for(s.client_id, v_uid);
  if v_entity is null then raise exception 'not_authorised'; end if;
  if s.status <> 'completed' then raise exception 'shift_not_completed'; end if;
  if exists (select 1 from public.sc_shift_reviews r where r.shift_id = _shift_id) then raise exception 'already_released'; end if;
  v_route := public._funding_route(s.client_id);
  insert into public.sc_shift_reviews (shift_id, entity_id, route, reviewed_by) values (_shift_id, v_entity, v_route, v_uid);
  v_n := coalesce(public._notify_tenant_managers(s.tenant_id, 'Coordinator released a shift for payment',
    coalesce(s.name, 'Participant') || ' · ' || to_char(s.shift_date, 'DD Mon') || ' — the support coordinator is satisfied. '
    || case v_route when 'plan_managed' then 'Bill it to the plan manager.'
                    when 'ndia_managed' then 'Include it in the next NDIA claim batch.'
                    when 'self_managed' then 'Invoice the participant or their representative.'
                    when 'aged_care' then 'Include it in the package statement.'
                    else 'Check the participant’s funding type before billing.' end,
    'success', '/billing-ops'), 0);
  -- Plan-managed: the participant's plan manager hears it is coming, so the invoice is expected.
  if v_route = 'plan_managed' then
    select pe.entity_id into v_pm from public.participant_engagements pe
     where pe.participant_id = s.client_id and pe.service_kind = 'pm' and pe.status = 'active' limit 1;
    if v_pm is not null then
      v_pm_n := coalesce(public._notify_entity_members(v_pm, 'Shift released for payment by the coordinator',
        coalesce(s.name, 'Participant') || ' · ' || to_char(s.shift_date, 'DD Mon')
        || ' — the support coordinator is satisfied; expect the provider''s invoice for it.', 'info', '/entity?s=claims', false), 0);
    end if;
  end if;
  return jsonb_build_object('route', v_route, 'notified', v_n, 'plan_manager_notified', v_pm_n);
end; $$;
revoke all on function public.sc_release_shift(uuid) from public, anon;
grant execute on function public.sc_release_shift(uuid) to authenticated;

create or replace function public.get_sc_portal_requests()
returns table(id uuid, participant_id uuid, participant_name text, requester_role text, request_type text, message text,
              payload jsonb, status text, created_at timestamptz, reviewed_at timestamptz, review_notes text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  with mine as (
    select distinct pe.participant_id as pid from public.participant_engagements pe
      join public.business_entities b on b.id = pe.entity_id and b.entity_type = 'support_coordination' and b.status = 'active'
      join public.business_entity_members m on m.entity_id = pe.entity_id and m.user_id = v_uid and m.active
     where pe.service_kind = 'sc' and pe.status = 'active'
  )
  select r.id, r.client_id, c.name, r.requester_role, r.request_type, r.message, r.payload, r.status, r.created_at,
         r.reviewed_at, r.review_notes
    from mine join public.portal_requests r on r.client_id = mine.pid
    join public.clients c on c.id = r.client_id
   where r.request_type in ('service','additional_hours')
     and (r.status = 'pending' or r.reviewed_at > now() - interval '60 days')
   order by (r.status = 'pending') desc, r.created_at desc
   limit 200;
end; $$;
revoke all on function public.get_sc_portal_requests() from public, anon;
grant execute on function public.get_sc_portal_requests() to authenticated;

create or replace function public.sc_decide_portal_request(_request_id uuid, _approve boolean, _notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.portal_requests%rowtype; v_name text; v_n int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.portal_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if r.client_id is null or public._sc_entity_for(r.client_id, v_uid) is null then raise exception 'not_authorised'; end if;
  if r.request_type not in ('service','additional_hours') then raise exception 'not_a_service_request'; end if;
  if r.status <> 'pending' then raise exception 'already_decided'; end if;
  if not _approve and nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;
  select c.name into v_name from public.clients c where c.id = r.client_id;

  update public.portal_requests set status = case when _approve then 'approved' else 'rejected' end,
         reviewed_by = v_uid, reviewed_at = now(),
         review_notes = case when _approve then 'Approved by the support coordinator' || coalesce(' — ' || nullif(btrim(_notes), ''), '')
                             else btrim(_notes) end
   where id = _request_id;

  if _approve then
    v_n := coalesce(public._notify_tenant_managers(r.tenant_id, 'Service request approved by the coordinator',
      coalesce(v_name, 'A participant') || coalesce(' — ' || nullif(btrim(r.message), ''), '') || '. Match a worker or send it to the job board.',
      'info', '/portals'), 0);
  end if;
  perform public._notify_user(r.tenant_id, r.requested_by,
    case when _approve then 'Your request was approved' else 'Your request was not approved' end,
    case when _approve then 'Your support coordinator approved it — your provider will arrange a worker.'
         else 'Your support coordinator: ' || btrim(_notes) end,
    case when _approve then 'success' else 'warning' end, null);
  return jsonb_build_object('status', case when _approve then 'approved' else 'rejected' end, 'notified', v_n);
end; $$;
revoke all on function public.sc_decide_portal_request(uuid, boolean, text) from public, anon;
grant execute on function public.sc_decide_portal_request(uuid, boolean, text) to authenticated;
