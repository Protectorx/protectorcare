-- Participant & family round 3, owner decisions on PR #42.
--
-- 1. Prices on the agreement for everyone who signs it. Plan-managed participants were shown the
--    service agreement without prices; the owner's answer is that what a person signs must show what
--    they are agreeing to. mportal_agreement and mportal_accept_agreement now always show (and the
--    acceptance snapshot + hash always include) line rates, line amounts and the total agreed value.
--    The "no dollar figures for plan-managed" rule elsewhere (budget, statements, Plan screen) is
--    unchanged.
-- 2. Legal nominee signing. Managers and admins can record that a full-access family contact is the
--    participant's legal nominee / representative (NDIS plan nominee, guardian, power of attorney or
--    another legal representative), with the nominee's own legal name and an evidence note
--    (staff_set_legal_nominee / staff_end_legal_nominee; both audit-logged). A recorded nominee may
--    sign the agreement in the app; the typed name must match the NOMINEE's recorded legal name, and
--    the acceptance row says signed_by role 'nominee', the contact, the nominee record and on whose
--    behalf. Other family contacts stay read-only.
-- 3. Legal name only. The typed name is compared with the legal name fields only: clients.name for
--    the participant (never clients.preferred_name) and participant_legal_nominees.legal_name for a
--    nominee (never the contact's display name).

-- ── 2. legal nominees ────────────────────────────────────────────────────────────────────────────
create table if not exists public.participant_legal_nominees (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  client_id     uuid not null references public.clients(id) on delete cascade,
  family_id     uuid not null references public.family_portal_users(id) on delete cascade,
  nominee_type  text not null check (nominee_type in ('ndis_plan_nominee', 'guardian', 'power_of_attorney', 'other_legal_representative')),
  legal_name    text not null check (length(btrim(legal_name)) between 2 and 160),
  evidence_note text not null check (length(btrim(evidence_note)) between 1 and 1000),
  marked_by     uuid not null,
  marked_at     timestamptz not null default now(),
  ended_at      timestamptz,
  ended_by      uuid,
  end_reason    text
);
create unique index if not exists participant_legal_nominees_one_active on public.participant_legal_nominees (family_id) where ended_at is null;
create index if not exists participant_legal_nominees_client_idx on public.participant_legal_nominees (client_id);
alter table public.participant_legal_nominees enable row level security;
drop policy if exists pln_staff_read on public.participant_legal_nominees;
create policy pln_staff_read on public.participant_legal_nominees for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.participant_legal_nominees from anon;
revoke insert, update, delete, truncate on public.participant_legal_nominees from authenticated;
grant select on public.participant_legal_nominees to authenticated;

-- A nominee record is evidence: only ending it is allowed, once, and nothing else changes.
create or replace function public.tg_pln_end_only() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if old.ended_at is not null
     or new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
     or new.client_id is distinct from old.client_id or new.family_id is distinct from old.family_id
     or new.nominee_type is distinct from old.nominee_type or new.legal_name is distinct from old.legal_name
     or new.evidence_note is distinct from old.evidence_note or new.marked_by is distinct from old.marked_by
     or new.marked_at is distinct from old.marked_at or new.ended_at is null then
    raise exception 'participant_legal_nominees can only be ended';
  end if;
  return new;
end; $$;
revoke all on function public.tg_pln_end_only() from public, anon, authenticated;
drop trigger if exists pln_end_only on public.participant_legal_nominees;
create trigger pln_end_only before update on public.participant_legal_nominees
  for each row execute function public.tg_pln_end_only();

select public._attach_auditor_write_block();

create or replace function public._legal_nominee_label(_t text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case _t when 'ndis_plan_nominee' then 'NDIS plan nominee' when 'guardian' then 'guardian'
                 when 'power_of_attorney' then 'power of attorney' else 'legal representative' end;
$$;

-- The nominee record that lets this contact sign today: recorded, not ended, and the contact still
-- approved, active, unexpired, with the participant's full-access sharing choice made.
create or replace function public._active_legal_nominee(_family_id uuid)
returns public.participant_legal_nominees language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select n.* from public.participant_legal_nominees n
    join public.family_portal_users f on f.id = n.family_id
   where n.family_id = _family_id and n.ended_at is null
     and f.client_id = n.client_id and f.tenant_id = n.tenant_id
     and coalesce(f.is_active, true) and f.revoked_at is null
     and coalesce(f.approval_status, 'approved') = 'approved'
     and (f.expires_at is null or f.expires_at > now())
     and f.access_scope = 'full' and f.access_scope_set_at is not null
   limit 1;
$$;
revoke all on function public._active_legal_nominee(uuid) from public, anon, authenticated;

create or replace function public._may_mark_legal_nominee(_uid uuid, _tenant uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select _uid is not null and public.get_user_tenant_id(_uid) = _tenant and not public.current_user_is_auditor()
     and (public.has_role(_uid, 'manager'::app_role) or public.has_role(_uid, 'company_admin'::app_role));
$$;
revoke all on function public._may_mark_legal_nominee(uuid, uuid) from public, anon, authenticated;

create or replace function public.staff_set_legal_nominee(_family_id uuid, _nominee_type text, _legal_name text, _evidence_note text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); f public.family_portal_users; v_prev public.participant_legal_nominees; v_id uuid;
        v_name text := regexp_replace(btrim(coalesce(_legal_name, '')), '\s+', ' ', 'g');
        v_note text := nullif(btrim(coalesce(_evidence_note, '')), ''); v_client record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into f from public.family_portal_users where id = _family_id for update;
  if f.id is null or f.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'contact_not_found'; end if;
  if not public._may_mark_legal_nominee(v_uid, f.tenant_id) then raise exception 'not_authorised'; end if;
  if _nominee_type is null or _nominee_type not in ('ndis_plan_nominee', 'guardian', 'power_of_attorney', 'other_legal_representative') then
    raise exception 'invalid_nominee_type';
  end if;
  if length(v_name) < 2 or length(v_name) > 160 then raise exception 'legal_name_required'; end if;
  if v_note is null then raise exception 'evidence_required'; end if;
  if length(v_note) > 1000 then raise exception 'note_too_long'; end if;
  if not (coalesce(f.is_active, true) and f.revoked_at is null and coalesce(f.approval_status, 'approved') = 'approved'
          and (f.expires_at is null or f.expires_at > now())) then
    raise exception 'contact_not_active';
  end if;
  if not (f.access_scope = 'full' and f.access_scope_set_at is not null) then raise exception 'contact_not_full_access'; end if;

  select * into v_prev from public.participant_legal_nominees where family_id = f.id and ended_at is null for update;
  if v_prev.id is not null then
    update public.participant_legal_nominees
       set ended_at = now(), ended_by = v_uid, end_reason = 'Replaced by a new nominee record'
     where id = v_prev.id;
  end if;
  insert into public.participant_legal_nominees (tenant_id, client_id, family_id, nominee_type, legal_name, evidence_note, marked_by)
  values (f.tenant_id, f.client_id, f.id, _nominee_type, v_name, v_note, v_uid)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (f.tenant_id, v_uid, 'legal_nominee_marked', 'family_portal_user', f.id,
          case when v_prev.id is not null then jsonb_build_object('nominee_id', v_prev.id, 'nominee_type', v_prev.nominee_type, 'legal_name', v_prev.legal_name) end,
          jsonb_build_object('nominee_id', v_id, 'client_id', f.client_id, 'nominee_type', _nominee_type, 'legal_name', v_name, 'evidence_note', v_note));
  select c.user_id, c.name into v_client from public.clients c where c.id = f.client_id;
  if v_client.user_id is not null then
    perform public._notify_user(f.tenant_id, v_client.user_id, f.name || ' is recorded as your ' || public._legal_nominee_label(_nominee_type),
      'Your provider recorded ' || v_name || ' as your ' || public._legal_nominee_label(_nominee_type)
        || '. They can now sign your service agreement on your behalf. Talk to your provider if this is not right.', 'info', null);
  end if;
  return jsonb_build_object('id', v_id, 'family_id', f.id, 'nominee_type', _nominee_type, 'legal_name', v_name, 'replaced', v_prev.id);
end; $$;
revoke all on function public.staff_set_legal_nominee(uuid, text, text, text) from public, anon;
grant execute on function public.staff_set_legal_nominee(uuid, text, text, text) to authenticated;

create or replace function public.staff_end_legal_nominee(_family_id uuid, _reason text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); n public.participant_legal_nominees; v_reason text := nullif(btrim(coalesce(_reason, '')), '');
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into n from public.participant_legal_nominees where family_id = _family_id and ended_at is null for update;
  if n.id is null or n.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'nominee_not_found'; end if;
  if not public._may_mark_legal_nominee(v_uid, n.tenant_id) then raise exception 'not_authorised'; end if;
  if v_reason is null then raise exception 'note_required'; end if;
  if length(v_reason) > 500 then raise exception 'reason_too_long'; end if;
  update public.participant_legal_nominees set ended_at = now(), ended_by = v_uid, end_reason = v_reason where id = n.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (n.tenant_id, v_uid, 'legal_nominee_ended', 'family_portal_user', n.family_id,
          jsonb_build_object('nominee_id', n.id, 'nominee_type', n.nominee_type, 'legal_name', n.legal_name),
          jsonb_build_object('client_id', n.client_id, 'reason', v_reason));
  return jsonb_build_object('id', n.id, 'ended', true);
end; $$;
revoke all on function public.staff_end_legal_nominee(uuid, text) from public, anon;
grant execute on function public.staff_end_legal_nominee(uuid, text) to authenticated;

-- ── acceptance record: who signed, in what capacity, on whose behalf ────────────────────────────
-- Plain (NO ACTION) references: the append-only trigger refuses an UPDATE, so ON DELETE SET NULL
-- would never work; the evidence stays and only a whole-participant cascade removes it.
alter table public.service_agreement_acceptances
  add column if not exists signed_by_contact_id uuid references public.family_portal_users(id),
  add column if not exists nominee_id uuid references public.participant_legal_nominees(id),
  add column if not exists nominee_type text,
  add column if not exists signer_legal_name text,
  add column if not exists on_behalf_of_client_id uuid references public.clients(id) on delete cascade,
  add column if not exists on_behalf_of_name text;
alter table public.service_agreement_acceptances drop constraint if exists service_agreement_acceptances_accepted_role_check;
alter table public.service_agreement_acceptances add constraint service_agreement_acceptances_accepted_role_check
  check (accepted_role in ('participant', 'nominee'));
alter table public.service_agreement_acceptances drop constraint if exists service_agreement_acceptances_nominee_fields;
alter table public.service_agreement_acceptances add constraint service_agreement_acceptances_nominee_fields
  check (accepted_role <> 'nominee' or (signed_by_contact_id is not null and nominee_id is not null and nominee_type is not null
                                       and signer_legal_name is not null and on_behalf_of_name is not null));

-- ── the agreement as the signer reads it ─────────────────────────────────────────────────────────
create or replace function public.mportal_agreement()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid; v_acc jsonb; c record; n public.participant_legal_nominees; v_signer jsonb;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole = 'family' and v.vscope <> 'full' then return jsonb_build_object('allowed', false); end if;
  select a.id into v_id from public.service_agreements a
   where a.client_id = v.vclient and a.tenant_id = v.vtenant and a.status in ('sent', 'signed')
   order by (a.status = 'sent') desc, a.version desc, a.created_at desc limit 1;
  select cl.name into c from public.clients cl where cl.id = v.vclient;
  if v.vrole = 'participant' then
    v_signer := jsonb_build_object('role', 'participant', 'legal_name', c.name);
  else
    n := public._active_legal_nominee(v.vfamily);
    if n.id is not null then
      v_signer := jsonb_build_object('role', 'nominee', 'legal_name', n.legal_name, 'nominee_type', n.nominee_type,
                                     'nominee_label', public._legal_nominee_label(n.nominee_type), 'on_behalf_of', c.name);
    end if;
  end if;
  if v_id is null then
    return jsonb_build_object('allowed', true, 'can_sign', false, 'agreement', null, 'client_name', c.name, 'signer', v_signer);
  end if;
  select jsonb_build_object('typed_name', x.typed_name, 'accepted_at', x.accepted_at, 'role', x.accepted_role,
                            'nominee_label', case when x.accepted_role = 'nominee' then public._legal_nominee_label(x.nominee_type) end,
                            'on_behalf_of', x.on_behalf_of_name) into v_acc
    from public.service_agreement_acceptances x where x.agreement_id = v_id;
  return jsonb_build_object('allowed', true, 'can_sign', v_signer is not null, 'client_name', c.name,
    'provider', coalesce(public._mportal_brand(v.vtenant)->>'provider_name', 'Your provider'),
    'money_shown', true, 'signer', v_signer,
    'agreement', public._mportal_agreement_view(v_id, true), 'acceptance', v_acc);
end; $$;
revoke all on function public.mportal_agreement() from public, anon;
grant execute on function public.mportal_agreement() to authenticated;

create or replace function public.mportal_accept_agreement(_agreement_id uuid, _typed_name text, _confirm boolean)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'extensions', 'pg_catalog' as $$
declare v record; a public.service_agreements; v_snap jsonb; v_hash text; v_hdr jsonb; v_ip text; v_ua text;
        v_client text; v_acc uuid; v_name text := regexp_replace(btrim(coalesce(_typed_name, '')), '\s+', ' ', 'g');
        n public.participant_legal_nominees; v_legal text; v_who text;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole = 'family' then
    if v.vscope <> 'full' then raise exception 'participant_only'; end if;
    n := public._active_legal_nominee(v.vfamily);
    if n.id is null then raise exception 'participant_only'; end if;
  elsif v.vrole <> 'participant' then
    raise exception 'participant_only';
  end if;
  if not coalesce(_confirm, false) then raise exception 'confirm_required'; end if;
  if length(v_name) < 2 then raise exception 'name_required'; end if;
  select * into a from public.service_agreements where id = _agreement_id for update;
  if a.id is null or a.client_id <> v.vclient or a.tenant_id <> v.vtenant then raise exception 'agreement_not_found'; end if;
  if a.status <> 'sent' then raise exception 'not_signable'; end if;
  select c.name into v_client from public.clients c where c.id = v.vclient;
  -- Legal name only: the participant's clients.name (never preferred_name); a nominee's recorded
  -- legal name (never the contact's display name).
  v_legal := case when n.id is not null then n.legal_name else v_client end;
  if public._normalise_person_name(v_name) <> public._normalise_person_name(v_legal) then raise exception 'name_mismatch'; end if;

  -- What was shown — prices included, for every funding route.
  v_snap := public._mportal_agreement_view(a.id, true);
  v_hash := encode(digest(convert_to(v_snap::text, 'UTF8'), 'sha256'::text), 'hex');
  begin v_hdr := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then v_hdr := null; end;
  v_ip := nullif(btrim(split_part(coalesce(v_hdr->>'x-forwarded-for', v_hdr->>'cf-connecting-ip', v_hdr->>'x-real-ip', ''), ',', 1)), '');
  v_ua := left(nullif(btrim(coalesce(v_hdr->>'user-agent', '')), ''), 400);

  insert into public.service_agreement_acceptances (tenant_id, client_id, agreement_id, agreement_version, accepted_by, accepted_role, typed_name,
                                                    snapshot, snapshot_sha256, ip, user_agent, signed_by_contact_id, nominee_id, nominee_type,
                                                    signer_legal_name, on_behalf_of_client_id, on_behalf_of_name)
  values (a.tenant_id, a.client_id, a.id, a.version, auth.uid(), case when n.id is not null then 'nominee' else 'participant' end, v_name,
          v_snap, v_hash, v_ip, v_ua, case when n.id is not null then v.vfamily end, n.id, n.nominee_type,
          v_legal, a.client_id, v_client)
  returning id into v_acc;
  update public.service_agreements set status = 'signed', signed_at = now(), updated_at = now() where id = a.id;
  if a.parent_id is not null then
    update public.service_agreements set status = 'superseded', updated_at = now() where id = a.parent_id and status = 'signed';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, auth.uid(), 'service_agreement_accepted_in_app', 'service_agreement', a.id,
          jsonb_build_object('client_id', a.client_id, 'acceptance_id', v_acc, 'typed_name', v_name, 'version', a.version,
                             'ip', v_ip, 'snapshot_sha256', v_hash, 'signed_by_role', case when n.id is not null then 'nominee' else 'participant' end,
                             'signed_by_contact_id', case when n.id is not null then v.vfamily end, 'nominee_id', n.id,
                             'nominee_type', n.nominee_type, 'on_behalf_of', v_client));
  v_who := case when n.id is not null
                then n.legal_name || ' (' || public._legal_nominee_label(n.nominee_type) || ') accepted version ' || a.version
                     || ' of ' || coalesce(v_client, 'the participant') || '’s service agreement in the app, on their behalf.'
                else coalesce(v_client, 'The participant') || ' accepted version ' || a.version || ' of their service agreement in the app.' end;
  perform public._mportal_notify_team(a.tenant_id, a.client_id, 'Service agreement signed — ' || coalesce(v_client, 'participant'),
    v_who, 'success', '/client-management?tab=agreements');
  if exists (select 1 from public.coordinator_assignments ca where ca.client_id = a.client_id and ca.is_active and ca.tenant_id = a.tenant_id) then
    perform public._mportal_notify_managers(a.tenant_id, 'Service agreement signed — ' || coalesce(v_client, 'participant'),
      v_who, 'success', '/client-management?tab=agreements');
  end if;
  -- The participant hears when someone signed for them.
  if n.id is not null then
    perform public._notify_user(a.tenant_id, (select c.user_id from public.clients c where c.id = a.client_id),
      'Your service agreement was signed', n.legal_name || ' signed version ' || a.version || ' of your service agreement on your behalf.', 'info', null)
      where exists (select 1 from public.clients c where c.id = a.client_id and c.user_id is not null);
  end if;
  return jsonb_build_object('status', 'signed', 'acceptance_id', v_acc, 'accepted_at', now(),
                            'signed_by_role', case when n.id is not null then 'nominee' else 'participant' end);
end; $$;
revoke all on function public.mportal_accept_agreement(uuid, text, boolean) from public, anon;
grant execute on function public.mportal_accept_agreement(uuid, text, boolean) to authenticated;
