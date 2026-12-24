-- NDIS bulk claim file: mark the exported claims on the server, in one call (board task M04).
--
-- NDIS Claims builds the NDIA bulk payment request file in the browser and records each claim as exported: the
-- claim reference, the registration number, NDIS number, dates, GST code, claim type and ABN that went into the
-- file, and payment_status 'pending' (which also locks the claim's price region, tg_enforce_claim_gates). Since
-- #151 the browser marks each claim first and puts only the claims the database accepted in the file, so a claim
-- the claim gate refuses (for instance one priced for a registration group no longer on record) stays a draft
-- and is not sent. It did that with one plain update per claim, never noticed an update that changed no row,
-- and logged the 'exported' events from the browser afterwards, best-effort.
--
-- public.mark_ndis_claims_exported(_rows) does the same on the server in one call: for each claim, in its own
-- subtransaction, it stamps the claim and logs its 'exported' event with the provider values the file carries.
-- A claim it cannot mark (not a draft of the caller's organisation, or refused by the claim gate) is left
-- exactly as it was and reported with the reason. It returns {accepted: [ids], refused: [{id, claim_reference,
-- message}]}; the browser builds the file from the accepted ids only, so every claim in a file is marked and
-- logged, and no claim is marked that is not in it.
--
-- SECURITY DEFINER, as every SQL writer of the staff-only money tables must be (audit_money_security_regression
-- V2), so it checks for itself what row level security checked for the browser's updates: the caller is signed
-- in, is staff (manager, company admin or platform admin) of an organisation and not an auditor, and every claim
-- is a draft of that organisation. The claim gate trigger and the auditor write block still run on each update.
-- Nothing is widened: a caller could already make each of these updates through the API.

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
  r record;
  v_count int;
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

  for r in
    select x.*
      from jsonb_to_recordset(_rows) as x(id uuid, claim_reference text, registration_number text, ndis_number text,
                                          supports_delivered_from date, supports_delivered_to date, gst_code text,
                                          claim_type text, abn text)
  loop
    begin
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
       where c.id = r.id and c.tenant_id = v_tenant and c.status = 'draft';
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
              jsonb_build_object('registration_number', r.registration_number, 'abn', nullif(r.abn, '')), v_uid);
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
  'the accepted claims. Security definer with its own checks: staff of the claims'' organisation, not an auditor, '
  'drafts only; the claim gate still applies.';
