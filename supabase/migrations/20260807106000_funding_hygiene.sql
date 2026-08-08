-- Audit fix #7: funding hygiene.
--
-- 1. COMMIT-AT-ROSTER BECOMES STRUCTURAL. The audit found three shift-creation paths that skip
--    the funding gate/commit entirely (recurring "Generate This Week", care-plan pre-assigned
--    shifts, CSV import) and one more added later (offer accept — fixed in the previous
--    migration). Patching four UI paths leaves the fifth unwritten one broken; a trigger on
--    client_shifts catches every path, past and future. Commits are idempotency-keyed
--    'commit:shift:<id>' — identical to funding-engine.ts commitFunding — so the TS paths that
--    DO commit collide harmlessly with this trigger.
--
-- 2. CANCEL RELEASES THE COMMIT. Cancelling a shift was a bare status update; the roster-time
--    commit lived forever, inflating committed_amount until the funding gate false-blocked real
--    shifts. The ledger is append-only, so release = an offsetting negative commit
--    ('release:shift:<id>'), the same pattern the PM payment-run cancel uses.
--
-- 3. NDIS NUMBER FORMAT IS FINALLY ENFORCED. The clients CHECK constraint was doubly broken:
--    wrong pattern (^43\d{8}$ — ten digits; real participant numbers are NINE digits starting
--    43) and unreachable (the BEFORE trigger NULLs the plaintext before the constraint ever
--    sees it). Validation now lives INSIDE the encrypt trigger — the one place every write
--    passes through — and the constraint is corrected to match as documentation/backstop.

-- ---------------------------------------------------------------------------
-- 1 + 2: one trigger owns roster-commit and cancel-release for every path.
-- ---------------------------------------------------------------------------
create or replace function public.tg_shift_funding_commit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_bucket uuid; v_code text; v_hours numeric; v_est numeric;
begin
  -- Roster commit: an assigned, priced, live shift ring-fences its estimated cost.
  if new.status in ('scheduled', 'in_progress')
     and new.employee_id is not null
     and coalesce(new.unit_price, 0) > 0
     and coalesce(new.is_demo_data, false) = false
     and (tg_op = 'INSERT'
          or old.employee_id is distinct from new.employee_id
          or old.status is distinct from new.status
          or old.unit_price is distinct from new.unit_price)
  then
    v_hours := round((extract(epoch from (
      (new.shift_date + new.end_time
        + case when new.end_time <= new.start_time then interval '24 hours' else interval '0' end)
      - (new.shift_date + new.start_time))) / 3600.0)::numeric, 2);
    v_est := round(coalesce(v_hours, 0) * new.unit_price, 2);
    if v_est > 0 then
      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = new.client_id and b.segment = coalesce(new.segment, 'ndis')
        and coalesce(b.is_active, true)
        and (v_code is null or b.category_code = v_code)
      order by b.created_at limit 1;
      if v_bucket is not null then
        insert into public.budget_ledger
          (tenant_id, client_id, funding_bucket_id, entry_type, amount,
           source_type, source_id, shift_id, idempotency_key, description, created_by)
        values
          (new.tenant_id, new.client_id, v_bucket, 'commit', v_est,
           'shift', new.id, new.id, 'commit:shift:' || new.id::text, 'Roster commit (shift)',
           nullif(new.created_by, '')::uuid)
        on conflict (idempotency_key) where idempotency_key is not null do nothing;
      end if;
    end if;
  end if;

  -- Cancel release: give the ring-fenced money back, once, append-only.
  if tg_op = 'UPDATE' and new.status = 'cancelled' and old.status is distinct from new.status then
    insert into public.budget_ledger
      (tenant_id, client_id, funding_bucket_id, entry_type, amount,
       source_type, source_id, shift_id, idempotency_key, description)
    select bl.tenant_id, bl.client_id, bl.funding_bucket_id, 'commit', -bl.amount,
           'shift', new.id, new.id, 'release:shift:' || new.id::text,
           'Released — shift cancelled'
    from public.budget_ledger bl
    where bl.idempotency_key = 'commit:shift:' || new.id::text
    on conflict (idempotency_key) where idempotency_key is not null do nothing;
  end if;

  return new;
exception when others then
  -- Budget bookkeeping must never block rostering or cancelling care. The recompute stays
  -- consistent because the ledger write either fully happened or fully didn't.
  raise warning '[tg_shift_funding_commit] shift %: %', new.id, sqlerrm;
  return new;
end; $$;

drop trigger if exists shift_funding_commit on public.client_shifts;
create trigger shift_funding_commit
  after insert or update of status, employee_id, unit_price on public.client_shifts
  for each row execute function public.tg_shift_funding_commit();

comment on function public.tg_shift_funding_commit() is
  'Structural commit-at-roster and release-on-cancel for EVERY shift path (UI, RPC, import, offer-accept). Idempotency keys match funding-engine.ts so TS-side commits collide harmlessly. Never blocks the shift write itself.';

-- ---------------------------------------------------------------------------
-- 3: NDIS participant-number format, enforced where every write passes.
-- ---------------------------------------------------------------------------
create or replace function public.tg_clients_encrypt_pii()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare k text;
begin
  if new.ndis_number is not null
     and (tg_op = 'INSERT' or new.ndis_number is distinct from old.ndis_number)
  then
    -- AU NDIS participant number: NINE digits starting 43 (myplace provider portal, bulk
    -- payment requests). The table CHECK can never see the plaintext (this trigger NULLs it),
    -- so this is the enforcement point. Strip spaces first — humans paste "43 123 4567".
    new.ndis_number := regexp_replace(new.ndis_number, '\s', '', 'g');
    if new.ndis_number !~ '^43\d{7}$' then
      raise exception 'Invalid NDIS participant number: must be 9 digits starting with 43'
        using errcode = '23514';
    end if;
    k := public._pii_key();
    new.ndis_number_enc  := pgp_sym_encrypt(new.ndis_number, k);
    new.ndis_number_mask := public._pii_mask(new.ndis_number);
    new.ndis_number      := null;   -- no cleartext at rest
  end if;

  if new.aged_care_number is not null
     and (tg_op = 'INSERT' or new.aged_care_number is distinct from old.aged_care_number)
  then
    if k is null then k := public._pii_key(); end if;
    new.aged_care_number_enc  := pgp_sym_encrypt(new.aged_care_number, k);
    new.aged_care_number_mask := public._pii_mask(new.aged_care_number);
    new.aged_care_number      := null;
  end if;

  return new;
end;
$$;

-- Correct the constraint's pattern (was ^43\d{8}$ — ten digits). It remains unreachable while
-- the trigger NULLs plaintext, but a wrong pattern is worse than a redundant right one: it
-- documents the format and backstops the day the trigger is dropped.
alter table public.clients drop constraint if exists clients_ndis_number_format;
alter table public.clients add constraint clients_ndis_number_format
  check (ndis_number is null or ndis_number ~ '^43\d{7}$');
