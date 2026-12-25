-- C17C: a shift's segment follows its client, and the platform clearance rule's aged care exception needs both the
-- shift and the client to say aged care.
--
-- Until now (20261223235300, kept by 20261224101400) a support counted as aged care, and so outside the platform
-- worker clearance condition from 1 January 2027, when either the shift or the client said aged care. Two ways round it:
--   - staff (or the data API) mark one shift aged care for an NDIS participant;
--   - a booking made for an aged care client is moved to an NDIS participant and keeps segment aged_care (Q29).
-- Both could not be closed while writers left the default segment 'ndis' on aged care clients' shifts, because
-- requiring both would then refuse real aged care work. So:
-- 1. A client receives aged care when their own segment says so (nothing else: a care plan anyone can add does not open
--    the exception). They receive NDIS supports when their segment is not aged care, or an active, reviewed NDIS plan of
--    theirs is in date (a plan can only add NDIS, which is screened). A subcontractor's mirror of a platform participant
--    (source_participant_id) is that participant: their segment decides, as it does for the mirror's claims.
-- 2. Only office staff change a client's segment (it is now half of the exception), and nobody changes a mirror's from
--    a session (it follows the participant); clients' audit trigger records each change. Changing it later does not
--    re-file existing bookings: staff edit those (a booking left NDIS is screened).
-- 3. Every writer: a shift inserted, or moved to a client, as NDIS (the column's default, or a writer that hardcodes it,
--    such as the ops inbox's escort shift) for a client with no NDIS programme is aged care, set by a trigger that runs
--    before every other one; not when the shift carries an NDIS support item, or is bound to a care plan (care_plan_id,
--    20261224102600: the binding decides its programme and refuses a mismatch). A booking moved to a client who
--    receives no aged care at all (neither their segment nor an active aged care plan) is NDIS, so it bills as one. On
--    insert, a shift marked aged care keeps its segment (billing reads it, and a client's aged care plan may fund it)
--    and is screened as NDIS by the rule (4) unless the client's segment is aged care. The onboarding wizard sets the
--    segment in the app.
-- 4. The rule (_support_is_ndis): aged care only when the shift is aged care and the client's segment is aged care. A
--    shift with no segment takes the client's programme.
-- 5. Data change: future, live, uninvoiced bookings that are NDIS (with no NDIS support item) for a client with no NDIS
--    programme, and not bound to a care plan, become aged care (_backfill_shift_segments). Counted first; each change, and each live booking marked aged
--    care for an NDIS participant (now screened as NDIS), gets an audit entry.

-- ── 1. a client's programmes ─────────────────────────────────────────────────────────────────────────────────────
-- The aged care spellings (src/lib/segment-config.ts, 20260811110000, 20261223235300).
create or replace function public._is_aged_care_segment(_v text)
returns boolean language sql immutable set search_path to 'pg_catalog' as $$
  select coalesce(lower(btrim(_v)) in ('aged_care', 'agedcare', 'aged-care', 'aged care', 'hcp', 'sah',
                                       'support_at_home', 'support-at-home', 'support at home'), false);
$$;
revoke all on function public._is_aged_care_segment(text) from public, anon, authenticated;

-- The participant a client row stands for: a subcontractor's mirror (source_participant_id) is the platform participant
-- it copies (20261029120000 bills its claims by the participant's segment and plan); any other row is itself.
create or replace function public._participant_of(_client uuid)
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce((select src.id from public.clients c join public.clients src on src.id = c.source_participant_id
                    where c.id = _client), _client);
$$;
revoke all on function public._participant_of(uuid) from public, anon, authenticated;

-- Aged care: the participant's own segment says so.
create or replace function public._client_has_aged_care(_client uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.clients c where c.id = public._participant_of(_client)
                    and public._is_aged_care_segment(c.segment));
$$;
revoke all on function public._client_has_aged_care(uuid) from public, anon, authenticated;

-- NDIS: the client's segment is not aged care, or an NDIS plan of theirs is active, reviewed and in date (a private plan,
-- or an aged care plan written with the default segment, is not NDIS).
create or replace function public._client_has_ndis(_client uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.clients c where c.id = public._participant_of(_client)
                    and not public._is_aged_care_segment(c.segment))
      or exists (select 1 from public.care_plans p
                  where p.client_id in (_client, public._participant_of(_client)) and lower(btrim(p.plan_type)) = 'ndis'
                    and not public._is_aged_care_segment(p.segment)
                    and p.status = 'active' and p.review_status = 'active'
                    and (p.plan_end_date is null or p.plan_end_date >= current_date));
$$;
revoke all on function public._client_has_ndis(uuid) from public, anon, authenticated;

-- An active aged care plan of the client or the participant (billing can fund an aged care shift from it).
create or replace function public._client_has_aged_care_plan(_client uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.care_plans p
                  where p.client_id in (_client, public._participant_of(_client))
                    and public._is_aged_care_segment(p.segment) and p.status = 'active');
$$;
revoke all on function public._client_has_aged_care_plan(uuid) from public, anon, authenticated;

-- ── 2. only office staff change a client's segment ──────────────────────────────────────────────────────────────
-- clients_update lets any member of the organisation update the row; the segment now decides whether a support is
-- screened, so from a client session only office staff of the client's organisation (not auditors) change it, and a
-- mirror's not at all (it follows the participant, which the rule reads). Server-side writes (no auth.uid()) are not
-- refused.
create or replace function public.tg_client_segment_staff_only()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.segment is distinct from old.segment and auth.uid() is not null then
    if new.source_participant_id is not null then
      raise exception 'a mirrored participant''s programme (segment) is the platform participant''s: change it there' using errcode = '42501';
    end if;
    if not (public.is_tenant_staff(auth.uid()) and not public.current_user_is_auditor()
            and new.tenant_id is not distinct from public.get_user_tenant_id(auth.uid())) then
      raise exception 'only office staff of the organisation change a client''s programme (segment)' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.tg_client_segment_staff_only() from public, anon, authenticated;
drop trigger if exists client_segment_staff_only on public.clients;
create trigger client_segment_staff_only before update of segment on public.clients
  for each row execute function public.tg_client_segment_staff_only();

-- ── 3. every writer ──────────────────────────────────────────────────────────────────────────────────────────────
-- Runs before every other trigger on client_shifts (the name sorts first), so the screening gate, billing and the
-- rest see the segment it sets.
create or replace function public.tg_client_shift_segment()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.client_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.client_id is not distinct from old.client_id then return new; end if;
  if not public._is_aged_care_segment(new.segment) and nullif(btrim(new.ndis_support_item_number), '') is null
     and new.care_plan_id is null and not public._client_has_ndis(new.client_id) then
    new.segment := 'aged_care';
  elsif tg_op = 'UPDATE' and public._is_aged_care_segment(new.segment) and new.care_plan_id is null
        and not public._client_has_aged_care(new.client_id) and not public._client_has_aged_care_plan(new.client_id) then
    new.segment := 'ndis';   -- moved to a client who receives no aged care: it is (and bills as) an NDIS support
  end if;
  return new;
end $$;
revoke all on function public.tg_client_shift_segment() from public, anon, authenticated;
drop trigger if exists client_shift_00_segment on public.client_shifts;
create trigger client_shift_00_segment before insert or update of client_id on public.client_shifts
  for each row execute function public.tg_client_shift_segment();

-- The ops inbox's escort shift (20260911090000) writes 'ndis': for a client with no NDIS programme the trigger above
-- makes it aged care, and for any other it is screened, so the function is left as it is.

-- ── 4. the rule ──────────────────────────────────────────────────────────────────────────────────────────────────
-- A support is aged care, and outside the platform clearance condition, only when the shift is aged care and the
-- client's segment is aged care. A shift with no segment takes the client's programme (aged care only for a client
-- with no NDIS programme). Same signature, so its callers (the screening gate, check-ins, offers, roster flags) are
-- unchanged.
create or replace function public._support_is_ndis(_client uuid, _segment text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select not (
    case when nullif(btrim(_segment), '') is null then not public._client_has_ndis(_client)
         else public._is_aged_care_segment(_segment) end
    and public._client_has_aged_care(_client));
$$;
revoke all on function public._support_is_ndis(uuid, text) from public, anon, authenticated;

-- ── 5. data change ───────────────────────────────────────────────────────────────────────────────────────────────
-- Future, live, uninvoiced bookings that are NDIS (and carry no NDIS support item, and are not bound to a care plan)
-- for a client with no NDIS programme become aged care, as the trigger would have set them. Delivered, approved, missed, cancelled, past and invoiced shifts
-- keep their segment (they were or will be billed by it). Counted first; each change gets an audit entry, and so does
-- each live booking marked aged care for an NDIS participant, which stays as it is and is now screened as NDIS (the
-- roster flags show any held by a platform worker without a clearance). Returns the counts.
-- The screening gate is off for the one update: it re-screens a live booking whose segment changes, so a rostered
-- worker with any unrelated compliance gap (an expired document) would stop the migration, and making a booking aged
-- care can't create an NDIS assignment it should screen. ALTER TABLE refuses while the worker-overlap constraint
-- (initially deferred) has events pending in the transaction, so those are checked first and the constraint deferred
-- again after.
create or replace function public._backfill_shift_segments()
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_fixed int; v_screened int; v_counted int; v_lock text := current_setting('lock_timeout');
begin
  create temp table _c17c_backfill on commit drop as
    select s.id, s.tenant_id, s.segment from public.client_shifts s
     where s.client_id is not null and s.shift_date >= current_date
       and coalesce(s.status, '') not in ('completed', 'cancelled', 'approved', 'in_progress', 'no_show', 'sick', 'missed')
       and nullif(btrim(s.ndis_support_item_number), '') is null and s.care_plan_id is null
       and not public._is_aged_care_segment(s.segment) and not public._client_has_ndis(s.client_id)
       and public.shift_invoice_id(s.id) is null;
  select count(*) into v_counted from _c17c_backfill;
  set constraints public.client_shift_worker_no_overlap immediate;
  -- give up rather than queue the whole system behind ALTER TABLE's lock
  perform set_config('lock_timeout', '30s', true);
  alter table public.client_shifts disable trigger trg_shift_screening_gate;
  update public.client_shifts s set segment = 'aged_care' from _c17c_backfill b where s.id = b.id;
  get diagnostics v_fixed = row_count;
  alter table public.client_shifts enable trigger trg_shift_screening_gate;
  perform set_config('lock_timeout', v_lock, true);
  set constraints public.client_shift_worker_no_overlap deferred;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  select b.tenant_id, null, 'shift_segment_backfilled', 'client_shift', b.id, jsonb_build_object('segment', b.segment),
         jsonb_build_object('segment', 'aged_care', 'reason', 'an aged care client''s booking left as NDIS (20261225094400)')
    from _c17c_backfill b;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  select s.tenant_id, null, 'shift_screened_as_ndis', 'client_shift', s.id,
         jsonb_build_object('segment', s.segment, 'reason', 'marked aged care for a client whose segment is not aged care; screened as NDIS from 20261225094400')
    from public.client_shifts s
   where s.client_id is not null and s.shift_date >= current_date
     and coalesce(s.status, '') not in ('completed', 'cancelled', 'approved', 'no_show', 'sick', 'missed')
     and public._is_aged_care_segment(s.segment) and not public._client_has_aged_care(s.client_id);
  get diagnostics v_screened = row_count;
  drop table _c17c_backfill;
  return jsonb_build_object('counted', v_counted, 'set_to_aged_care', v_fixed, 'now_screened_as_ndis', v_screened);
end $$;
revoke all on function public._backfill_shift_segments() from public, anon, authenticated, service_role;

do $$
declare r jsonb;
begin
  r := public._backfill_shift_segments();
  raise notice 'C17C: shift segments: %', r;
end $$;
