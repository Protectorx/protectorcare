-- Kilometre reimbursements on the server (board task SEC2, fix F2).
--
-- A worker's travel reimbursement (ATO cents-per-km) was priced in the browser: km x a rate hard-coded in
-- src/lib/km-reimbursement.ts, and saved as sent. The pay run adds it to the worker's NET pay, untaxed. Row level
-- security lets a worker insert and update their own rows (Tenant isolation, worker_self_scope), and nothing else
-- checked them, so a worker could set any amount or rate, or set added_to_payroll back to false after being paid and
-- be paid again.
--
-- Two triggers on km_reimbursements. The pricing runs BEFORE the write; every refusal runs AFTER it, so row level
-- security and the tenant ties refuse first, as they always have, and these rules only ever refuse a write those
-- policies would have let through (raising AFTER the write still undoes it).
--   * The amount is the server's: rate_per_km = ato_km_rate(the shift's date; for a row with no shift, the date it
--     was made in the organisation's time zone) and total_amount = round(distance_km x rate_per_km, 2), on every
--     insert and every change of the km, shift, rate or amount. Kilometres cannot be negative.
--   * A worker (a signed-in user who is not staff) may only insert a row for a shift rostered to them, for the
--     mileage recorded on that shift (at most 1000 km, the mobile app's limit), not marked as paid or billed and not
--     in a pay run, once per shift: the row must carry the idempotency key 'km_<shift id>' that the app and the
--     mobile RPC use (its unique index then refuses a second claim, even two sent at once), and no other row may
--     exist for the shift. A worker may not change or delete a row.
--   * Once a row is in a pay run that is no longer a draft (approved or paid), nobody can change what it pays
--     (employee, km, rate, amount, pay run) or delete it; only discarding a draft run (discard_payroll_run) releases
--     its rows, as before. Its shift, client and invoice links can still change (client billing, and a deleted
--     shift or invoice setting the link to null).
-- Calls with no signed-in user (the worker mobile app's RPCs, which run as the owner and price km themselves with
-- ato_km_rate) keep working; the amount is still set here.
--
-- Rows not yet paid (not in a pay run and not marked added to payroll) are re-priced once at the end, so a row saved
-- with a browser-made amount before this migration is paid at the server's amount (the pay run adds up the stored
-- amounts before it links them).
--
-- Still open (for the pay run on the server, board task SEC7): the shift's mileage is entered by the worker and
-- nothing checks it before it is paid (client_shifts.mileage_verified is never set by the app).

create or replace function public.tg_km_reimbursements_price()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.distance_km is null or new.distance_km < 0 then
    raise exception 'Kilometres must be zero or more.' using errcode = '22023';
  end if;
  -- an update that leaves the km, the shift, the rate and the amount as they were (a billing flag, a pay run link)
  -- keeps the row's price, so a later change of the ATO rate or of the shift's date does not re-price a paid row
  if tg_op = 'UPDATE' and new.distance_km is not distinct from old.distance_km and new.shift_id is not distinct from old.shift_id
     and new.rate_per_km is not distinct from old.rate_per_km and new.total_amount is not distinct from old.total_amount then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.shift_id is null and old.shift_id is not null then
    new.rate_per_km := old.rate_per_km;   -- the shift link was cleared (a deleted shift): keep the shift's rate
  else
    new.rate_per_km := public.ato_km_rate(coalesce(
      (select cs.shift_date from public.client_shifts cs where cs.id = new.shift_id),
      (coalesce(new.created_at, now()) at time zone public.tenant_tz(new.tenant_id))::date));
  end if;
  new.total_amount := round(new.distance_km * new.rate_per_km, 2);
  return new;
end $$;
revoke all on function public.tg_km_reimbursements_price() from public, anon, authenticated;
comment on function public.tg_km_reimbursements_price() is
  'km_reimbursements BEFORE INSERT/UPDATE: rate = ato_km_rate(the shift''s date), total = km x rate; km >= 0 (SEC2 F2).';

create or replace function public.tg_km_reimbursements_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_worker boolean := v_uid is not null and not public.is_tenant_staff(v_uid);
  v_shift record;
  v_run_status text;
begin
  -- a row in an approved or paid pay run is final, for everyone
  if tg_op in ('UPDATE', 'DELETE') and old.payroll_run_id is not null then
    select pr.status::text into v_run_status from public.payroll_runs pr where pr.id = old.payroll_run_id;
    if v_run_status is not null and v_run_status <> 'draft'
       and (tg_op = 'DELETE'
            or new.employee_id is distinct from old.employee_id or new.tenant_id is distinct from old.tenant_id
            or new.distance_km is distinct from old.distance_km or new.rate_per_km is distinct from old.rate_per_km
            or new.total_amount is distinct from old.total_amount
            or new.added_to_payroll is distinct from old.added_to_payroll
            or new.payroll_run_id is distinct from old.payroll_run_id) then
      raise exception 'This travel reimbursement was paid in pay run % (%), so it cannot be changed or removed.',
        old.payroll_run_id, v_run_status
        using errcode = '22023';
    end if;
  end if;

  if not v_worker then
    return null;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Only a manager or admin can remove a travel reimbursement.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'Only a manager or admin can change a travel reimbursement.' using errcode = '42501';
  end if;
  select cs.id, cs.employee_id, cs.mileage_km, cs.tenant_id into v_shift
    from public.client_shifts cs where cs.id = new.shift_id;
  if v_shift.id is null or v_shift.employee_id is distinct from public.my_employee_id()
     or new.employee_id is distinct from v_shift.employee_id or new.tenant_id is distinct from v_shift.tenant_id then
    raise exception 'A travel reimbursement can only be claimed for a shift rostered to you.' using errcode = '42501';
  end if;
  if coalesce(v_shift.mileage_km, 0) <= 0 or v_shift.mileage_km > 1000
     or new.distance_km is distinct from round(v_shift.mileage_km, 2) then
    raise exception 'The kilometres claimed must be the mileage recorded on the shift (% km, at most 1000).', coalesce(v_shift.mileage_km, 0)
      using errcode = '22023';
  end if;
  if coalesce(new.added_to_payroll, false) or new.payroll_run_id is not null
     or coalesce(new.added_to_client_billing, false) or new.invoice_id is not null then
    raise exception 'A travel reimbursement cannot be claimed already paid or billed.' using errcode = '42501';
  end if;
  if new.idempotency_key is distinct from 'km_' || new.shift_id::text then
    raise exception 'A travel claim must carry the key km_<shift id> (one claim per shift).' using errcode = '22023';
  end if;
  if exists (select 1 from public.km_reimbursements k where k.shift_id = new.shift_id and k.id <> new.id) then
    raise exception 'Travel for this shift has already been claimed.' using errcode = '23505';
  end if;
  return null;
end $$;
revoke all on function public.tg_km_reimbursements_guard() from public, anon, authenticated;
comment on function public.tg_km_reimbursements_guard() is
  'km_reimbursements AFTER INSERT/UPDATE/DELETE: what a row in an approved or paid pay run pays is final; a worker may '
  'only insert once per shift (key km_<shift>) for their own shift at its recorded mileage (<= 1000 km), not paid, '
  'billed or in a run, and may not change or delete rows (SEC2 F2). Runs after row level security, so its policies '
  'refuse first.';

drop trigger if exists trg_km_reimbursements_price on public.km_reimbursements;
create trigger trg_km_reimbursements_price
  before insert or update on public.km_reimbursements
  for each row execute function public.tg_km_reimbursements_price();

drop trigger if exists trg_km_reimbursements_guard on public.km_reimbursements;
create trigger trg_km_reimbursements_guard
  after insert or update or delete on public.km_reimbursements
  for each row execute function public.tg_km_reimbursements_guard();

-- Re-price the rows not yet paid (see the header). No signed-in user here, so only the pricing applies.
do $$
declare n int;
begin
  update public.km_reimbursements k
     set rate_per_km = -1   -- any change makes the pricing trigger price the row
   where k.payroll_run_id is null and not coalesce(k.added_to_payroll, false)
     and k.distance_km >= 0
     and (k.rate_per_km, k.total_amount) is distinct from (
           public.ato_km_rate(coalesce((select cs.shift_date from public.client_shifts cs where cs.id = k.shift_id),
                                       (coalesce(k.created_at, now()) at time zone public.tenant_tz(k.tenant_id))::date)),
           round(k.distance_km * public.ato_km_rate(coalesce((select cs.shift_date from public.client_shifts cs where cs.id = k.shift_id),
                                       (coalesce(k.created_at, now()) at time zone public.tenant_tz(k.tenant_id))::date)), 2));
  get diagnostics n = row_count;
  raise notice 'km_reimbursement_server_side: % unpaid travel reimbursement(s) re-priced at the ATO rate', n;
end $$;
