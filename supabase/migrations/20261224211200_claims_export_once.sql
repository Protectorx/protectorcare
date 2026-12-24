-- NDIS bulk claim file: a claim goes into a file once, and only for supports already delivered (board tasks Q21, Q20).
--
-- Q21. An exported claim stays a draft (mark_ndis_claims_exported sets payment_status 'pending', not the status),
-- and the function only checked status = 'draft'. So the same claim was offered as valid again in the next bulk
-- claim file, and marking it a second time was accepted: two files carrying the same claim line, which could claim
-- it from the NDIA twice.
--
-- Q20. The bulk file checked the delivery dates' format and order only, so a claim for supports not yet delivered
-- was exported. The NDIS pricing rules let a provider claim a support only once it has been delivered (NDIS Pricing
-- Arrangements and Price Limits, and the NDIA's guide to getting paid, ndis.gov.au, checked 2026-12-24; the narrow
-- exception, deposits and milestone payments on quoted high-cost supports, is not claimed through this file here).
--
-- mark_ndis_claims_exported(_rows) keeps its signature; each row may now carry "resend": true and "resend_of" (the time
-- of the export being repeated). Each claim, in its own subtransaction and locked as before, is now also refused (left
-- exactly as it was, and reported with the reason) when:
--   * it was already sent in a bulk claim file: its payment_status is 'pending', or an 'exported' event is on record
--     for it (so clearing payment_status does not hide an earlier export). It goes again only when its own row says
--     "resend": true, which the review dialog sets per claim behind an explicit choice (for a file that was never
--     lodged) showing when the claim was sent, and only when "resend_of" names its latest export: a review opened
--     before another export of the claim cannot repeat it. A resend keeps the reference the claim was sent with (the
--     outcome file is matched back by it), is logged on its 'exported' event (detail.resend), and passes through the
--     registration recheck again, as a first export does. A claim rejected and put back to draft is sent again the same
--     way;
--   * its payment outcome is recorded (payment_status paid, partial, rejected, or any other value): it is never
--     sent again; a correction is a new claim;
--   * it has no delivery date, its dates are the wrong way round, or its supports run past today (the latest of the
--     dates the file carries and the dates on the claim, against today in the organisation's time zone).
-- Everything else is unchanged (staff of the claim's organisation, not an auditor, drafts only, the claim gate still
-- applies).
--
-- The export history has to be the server's for that: ndis_claim_events can be inserted by the organisation's
-- members (the browser logs 'validated', 'payment_outcome' and other events), so a new trigger refuses a client
-- insert of an 'exported' event (only this function writes those) and stamps a client insert's created_at with the
-- time it is made. Client rows cannot be updated or deleted (no such policy), as before.

create or replace function public.tg_ndis_claim_events_client_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user in ('authenticated', 'anon') then   -- a direct client insert, not a security-definer function
    if new.event_type = 'exported' then
      raise exception 'A claim is recorded as exported only by the bulk claim export (mark_ndis_claims_exported).'
        using errcode = '42501';
    end if;
    new.created_at := now();
  end if;
  return new;
end $$;
revoke all on function public.tg_ndis_claim_events_client_guard() from public, anon, authenticated;
comment on function public.tg_ndis_claim_events_client_guard() is
  'ndis_claim_events BEFORE INSERT: a client cannot record an exported event (only mark_ndis_claims_exported does), '
  'and a client row is stamped with the time it is made (Q21).';
drop trigger if exists trg_ndis_claim_events_client_guard on public.ndis_claim_events;
create trigger trg_ndis_claim_events_client_guard
  before insert on public.ndis_claim_events
  for each row execute function public.tg_ndis_claim_events_client_guard();

create or replace function public.mark_ndis_claims_exported(_rows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_today date;
  r record;
  v_claim record;
  v_last_export timestamptz;
  v_last_ref text;
  v_delivered date;
  v_count int;
  v_resent boolean;
  v_accepted uuid[] := '{}';
  v_refused jsonb := '[]'::jsonb;
begin
  if _rows is null or jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then
    raise exception 'No claims to mark as exported.' using errcode = '22023';
  end if;
  if v_uid is null or v_tenant is null then
    raise exception 'Only a signed-in member of an organisation can mark its claims as exported.' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'Only a manager or admin of the organisation can mark its claims as exported.' using errcode = '42501';
  end if;
  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;

  for r in
    select x.*
      from jsonb_to_recordset(_rows) as x(id uuid, claim_reference text, registration_number text, ndis_number text,
                                          supports_delivered_from date, supports_delivered_to date, gst_code text,
                                          claim_type text, abn text, resend boolean, resend_of timestamptz)
  loop
    begin
      -- the claim as it is now, locked so two exports of it cannot both pass
      select c.status, c.payment_status, c.claim_reference, c.supports_delivered_from, c.supports_delivered_to into v_claim
        from public.ndis_claims c
       where c.id = r.id and c.tenant_id = v_tenant
         for update;
      if v_claim.status is distinct from 'draft' then
        raise exception 'Claim % could not be marked as exported: it is not a draft claim of your organisation that you can change.',
          coalesce(r.claim_reference, r.id::text)
          using errcode = '22023';
      end if;
      v_resent := false;
      if v_claim.payment_status is not null and v_claim.payment_status <> 'pending' then
        raise exception 'Claim % already has a payment outcome (%), so it is not sent again. Make a new claim to correct it.',
          coalesce(r.claim_reference, r.id::text), v_claim.payment_status
          using errcode = '22023';
      end if;
      -- the claim's latest export on record (only mark_ndis_claims_exported writes these) and the reference it went with
      select e.created_at, e.claim_reference into v_last_export, v_last_ref
        from public.ndis_claim_events e
       where e.tenant_id = v_tenant and e.claim_id = r.id and e.event_type = 'exported'
       order by e.created_at desc, e.id desc
       limit 1;
      if v_claim.payment_status = 'pending' or v_last_export is not null then
        if not coalesce(r.resend, false) then
          raise exception 'Claim % is already in a bulk claim file and awaiting its outcome, so it is not sent again: that could claim it twice. Send it again only if that file was never lodged with the NDIA.',
            coalesce(r.claim_reference, r.id::text)
            using errcode = '22023';
        end if;
        if r.resend_of is distinct from v_last_export then
          raise exception 'Claim % was sent again since this review was opened (last sent %): open the bulk claim review again.',
            coalesce(r.claim_reference, r.id::text), coalesce(to_char(v_last_export, 'DD/MM/YYYY HH24:MI:SS'), 'never')
            using errcode = '22023';
        end if;
        if coalesce(v_claim.claim_reference, v_last_ref) is not null
           and r.claim_reference is distinct from coalesce(v_claim.claim_reference, v_last_ref) then
          raise exception 'Claim % is sent again under a different reference (%): a resend keeps the reference it was sent with, so its outcome can be matched.',
            coalesce(v_claim.claim_reference, v_last_ref), coalesce(r.claim_reference, '(none)')
            using errcode = '22023';
        end if;
        v_resent := true;
      end if;
      if r.supports_delivered_from is not null and r.supports_delivered_to is not null
         and r.supports_delivered_from > r.supports_delivered_to then
        raise exception 'Claim %: its supports end (%) before they start (%).', coalesce(r.claim_reference, r.id::text),
          to_char(r.supports_delivered_to, 'DD/MM/YYYY'), to_char(r.supports_delivered_from, 'DD/MM/YYYY')
          using errcode = '22023';
      end if;
      -- the file must carry a delivery date (it is written to the claim)
      if r.supports_delivered_from is null and r.supports_delivered_to is null then
        raise exception 'Claim % has no delivery date, so it cannot be claimed.', coalesce(r.claim_reference, r.id::text)
          using errcode = '22023';
      end if;
      -- the latest of what the file carries and what is on the claim (greatest ignores a null)
      v_delivered := greatest(r.supports_delivered_from, r.supports_delivered_to,
                              v_claim.supports_delivered_from, v_claim.supports_delivered_to);
      if v_delivered > v_today then
        raise exception 'Claim %: its supports run to %, after today (%). A support can only be claimed once it has been delivered.',
          coalesce(r.claim_reference, r.id::text), to_char(v_delivered, 'DD/MM/YYYY'), to_char(v_today, 'DD/MM/YYYY')
          using errcode = '22023';
      end if;

      if v_resent and v_claim.payment_status = 'pending' then
        -- back to unsent first, so the move to 'pending' below passes the registration recheck again
        -- (tg_ndis_claims_registration_recheck acts on a claim going from draft to the NDIA)
        update public.ndis_claims c set payment_status = null where c.id = r.id and c.tenant_id = v_tenant;
      end if;
      update public.ndis_claims c
         set claim_reference = r.claim_reference,
             registration_number = r.registration_number,
             ndis_number = r.ndis_number,
             supports_delivered_from = r.supports_delivered_from,
             supports_delivered_to = r.supports_delivered_to,
             gst_code = r.gst_code,
             claim_type = nullif(r.claim_type, ''),
             abn = nullif(r.abn, ''),
             payment_status = 'pending'
       where c.id = r.id and c.tenant_id = v_tenant and c.status = 'draft'
         and c.payment_status is null;
      get diagnostics v_count = row_count;
      if v_count <> 1 then
        raise exception 'Claim % could not be marked as exported: it is not a draft claim of your organisation that you can change.',
          coalesce(r.claim_reference, r.id::text)
          using errcode = '22023';
      end if;
      -- What this claim's file carried for the provider (the claim row is overwritten by any later export). The
      -- participant's NDIS number is not repeated here: it is personal information and is on the claim itself.
      insert into public.ndis_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail, created_by)
      values (v_tenant, r.id, r.claim_reference, 'validated', 'exported', 'exported',
              jsonb_build_object('registration_number', r.registration_number, 'abn', nullif(r.abn, ''))
                || case when v_resent then jsonb_build_object('resend', true) else '{}'::jsonb end,
              v_uid);
      v_accepted := v_accepted || r.id;
    exception when others then
      -- this claim's update and event are undone; the claims before and after it are not affected
      v_refused := v_refused || jsonb_build_array(jsonb_build_object(
        'id', r.id, 'claim_reference', r.claim_reference, 'message', sqlerrm));
    end;
  end loop;
  return jsonb_build_object('accepted', to_jsonb(v_accepted), 'refused', v_refused);
end $$;
revoke all on function public.mark_ndis_claims_exported(jsonb) from public, anon;
grant execute on function public.mark_ndis_claims_exported(jsonb) to authenticated, service_role;
comment on function public.mark_ndis_claims_exported(jsonb) is
  'Marks the claims of one NDIA bulk claim file as exported (stamps what the file carries, payment_status pending, '
  'one exported event each), each in its own subtransaction, and returns {accepted, refused}; the file holds only '
  'the accepted claims. Refuses a claim already sent (payment_status pending, or an export on record) unless its row '
  'says resend, names its latest export (resend_of) and keeps its reference; a claim with an outcome; and supports '
  'running past today in the organisation''s time zone (Q21, Q20). Security definer with its own checks: staff of '
  'the claims'' organisation, not an auditor, drafts only; the claim gate still applies.';
