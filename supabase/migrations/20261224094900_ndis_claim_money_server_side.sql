-- NDIS claim money on the server (board task SEC2, fix F1).
--
-- Every NDIS claim's total was worked out in the browser (quantity x unit price, split across funding periods) and
-- saved as sent. The claim gate (tg_enforce_claim_gates) checks the unit price against the price limit, but never
-- the total, and it does not run at all when only total or quantity change. Nothing stopped a claim's amount, item
-- or dates from being changed after it was lodged with the NDIA. invoice_ndis_claims and the billing views add up
-- these stored totals.
--
-- This adds one BEFORE INSERT OR UPDATE trigger on ndis_claims:
--   * A claim not yet lodged (a draft that has not been exported or submitted; a claim with no status counts as a
--     draft, as invoice_ndis_claims and the weekly re-issue treat it) always gets
--     total = round(quantity x unit_price, 2), or hours x unit_price when it has no quantity: the NDIA pays the
--     quantity (or hours) at the unit price, and the bulk payment request file carries no total, so this is the amount
--     that is actually claimed.
--   * Once a claim has left draft, been exported to the bulk claim file (payment_status set, and a claim reference,
--     which only the export sets: a reference also marks a claim exported and later re-opened before this migration,
--     as the retention rule and the weekly re-issue already read it) or been submitted (submitted_at set), its
--     participant (client and NDIS number), provider identity (registration number, ABN), service booking, support
--     item, quantity, hours, unit price, total, GST code, shift, delivery dates, claim date and claim type cannot
--     change: correcting a lodged claim means a new claim. The lock is stamped on the claim (money_locked_at, a new column, set the first time it is lodged and kept
--     from then on), so re-opening a claim to draft, which the claim gates allow and check again when it is sent,
--     does not unlock its money. Status, payment outcome, references and notes stay editable, as the outcome import,
--     invoicing and re-export need. The NDIS number is held encrypted (tg_ndis_claims_encrypt_pii re-encrypts it on
--     every write that sends it), so when the ciphertext changes the two numbers are decrypted and compared; this is
--     why the function runs with the owner's rights.
--   * A claim stamped as lodged cannot be deleted (the retention rule already refuses one with a reference, a
--     submission or a payment outcome; this covers one whose reference and outcome were later cleared).
-- A claim lodged before this migration keeps the total it was saved with.
--
-- The trigger function runs with the owner's rights only to decrypt the two NDIS numbers it compares. It is named so that it
-- runs after trg_ndis_claims_gates (triggers of one kind fire in name order), so the price-limit check sees the unit
-- price first.

alter table public.ndis_claims add column if not exists money_locked_at timestamptz;
comment on column public.ndis_claims.money_locked_at is
  'When the claim was first lodged (left draft, exported or submitted); from then on its money and identity columns are '
  'locked, even if it is re-opened to draft. Set and kept by tg_ndis_claims_money (SEC2 F1); a write cannot clear it.';

create or replace function public.tg_ndis_claims_money()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'UPDATE'
     and (old.money_locked_at is not null
          or coalesce(old.status, 'draft') <> 'draft' or old.payment_status is not null or old.submitted_at is not null
          or old.claim_reference is not null) then
    new.money_locked_at := coalesce(old.money_locked_at, now());   -- kept, whatever the write sent
    if new.client_id is distinct from old.client_id
       or new.ndis_number_mask is distinct from old.ndis_number_mask
       or (new.ndis_number_enc is distinct from old.ndis_number_enc
           and (new.ndis_number_enc is null or old.ndis_number_enc is null
                or pgp_sym_decrypt(new.ndis_number_enc, public._pii_key())
                   is distinct from pgp_sym_decrypt(old.ndis_number_enc, public._pii_key())))
       or new.registration_number is distinct from old.registration_number
       or new.abn is distinct from old.abn
       or new.service_booking_id is distinct from old.service_booking_id
       or new.support_item_number is distinct from old.support_item_number
       or new.quantity is distinct from old.quantity
       or new.hours is distinct from old.hours
       or new.unit_price is distinct from old.unit_price
       or new.total is distinct from old.total
       or new.gst_code is distinct from old.gst_code
       or new.shift_id is distinct from old.shift_id
       or new.supports_delivered_from is distinct from old.supports_delivered_from
       or new.supports_delivered_to is distinct from old.supports_delivered_to
       or new.claim_date is distinct from old.claim_date
       or new.claim_type is distinct from old.claim_type then
      raise exception
        'Claim % has been lodged (exported or submitted), so its participant, provider, item, quantity, price, total, GST code, shift, dates and claim type cannot change. Make a new claim to correct it.',
        coalesce(old.claim_reference, old.id::text)
        using errcode = '22023';
    end if;
    return new;   -- a lodged claim keeps the total it was lodged with
  end if;

  new.total := round(coalesce(nullif(new.quantity, 0), new.hours, 0) * coalesce(new.unit_price, 0), 2);
  new.money_locked_at := case
    when coalesce(new.status, 'draft') <> 'draft' or new.payment_status is not null or new.submitted_at is not null
         or new.claim_reference is not null
    then now() end;
  return new;
end $$;
revoke all on function public.tg_ndis_claims_money() from public, anon, authenticated;
comment on function public.tg_ndis_claims_money() is
  'ndis_claims BEFORE INSERT/UPDATE: a claim not yet lodged gets total = round(quantity (or hours) x unit_price, 2); a lodged '
  'claim (not a draft, exported, submitted or referenced, or ever lodged: money_locked_at) cannot change its '
  'participant, NDIS number, provider, booking, item, quantity, hours, price, total, GST code, shift, dates or claim '
  'type (SEC2 F1).';

create or replace function public.tg_ndis_claims_locked_no_delete()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if old.money_locked_at is not null and coalesce(current_setting('app.retention_destruction', true), '') <> 'on' then
    raise exception 'Claim % has been lodged, so it cannot be deleted.', coalesce(old.claim_reference, old.id::text)
      using errcode = '42501';
  end if;
  return old;
end $$;
revoke all on function public.tg_ndis_claims_locked_no_delete() from public, anon, authenticated;
comment on function public.tg_ndis_claims_locked_no_delete() is
  'ndis_claims BEFORE DELETE: a claim stamped as lodged (money_locked_at) cannot be deleted, except by the statutory '
  'retention destruction run (SEC2 F1).';

drop trigger if exists trg_ndis_claims_locked_no_delete on public.ndis_claims;
create trigger trg_ndis_claims_locked_no_delete
  before delete on public.ndis_claims
  for each row execute function public.tg_ndis_claims_locked_no_delete();

drop trigger if exists trg_ndis_claims_money on public.ndis_claims;
create trigger trg_ndis_claims_money
  before insert or update on public.ndis_claims
  for each row execute function public.tg_ndis_claims_money();

-- Drafts saved before this migration whose total is not quantity x unit price are corrected now, so a draft that is
-- exported next carries the amount it actually claims. Only claims never lodged (no reference) and not on an invoice are touched
-- (a draft on an invoice keeps the total the invoice was issued with until the invoice is re-issued); each corrected
-- claim gets an ndis_claim_events row 'total_corrected' with the old and new totals. The claim gate does not run
-- (total is not one of its columns).
do $$
declare n int;
begin
  with fixed as (
    update public.ndis_claims c
       set total = round(coalesce(nullif(c.quantity, 0), c.hours, 0) * coalesce(c.unit_price, 0), 2)
      from public.ndis_claims o
     where o.id = c.id
       and coalesce(c.status, 'draft') = 'draft' and c.payment_status is null and c.submitted_at is null
       and c.claim_reference is null and c.invoice_id is null
       and c.total is distinct from round(coalesce(nullif(c.quantity, 0), c.hours, 0) * coalesce(c.unit_price, 0), 2)
    returning c.id, c.tenant_id, c.claim_reference, c.status, o.total as old_total, c.total as new_total
  )
  insert into public.ndis_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail)
  select f.tenant_id, f.id, f.claim_reference, coalesce(f.status, 'draft'), coalesce(f.status, 'draft'), 'total_corrected',
         jsonb_build_object('old_total', f.old_total, 'new_total', f.new_total,
                            'reason', 'total set to quantity (or hours) x unit price (migration 20261224094900, SEC2 F1)')
    from fixed f;
  get diagnostics n = row_count;
  raise notice 'ndis_claim_money_server_side: % draft claim total(s) corrected to quantity x unit price', n;
end $$;
