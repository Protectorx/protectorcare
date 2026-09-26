-- PLAN MANAGER TO THE DESKTOP DESIGN — the server side of the pieces the design adds on top of the
-- existing PM workspace (intake, reviews, validation, NDIA claiming, payment runs):
--
--   1. Claims board  — get_pm_claims_board: one row per invoice under this firm's review with the state
--                      that decides its lane (review decision, NDIA claim lines by status, provider
--                      payment run, validation problems). Lane rules live in src/lib/pm-claims-board.ts.
--   2. Risk review   — get_pm_risk_flags scores each open invoice from signals the platform actually
--                      holds (price caps, the provider's NDIA rejection history, invoice volume against
--                      the provider's own baseline, new relationship, affiliation, repeat amounts) and
--                      returns the evidence manifest; pm_decide_risk_flag records a hold (the invoice is
--                      queried with the manifest as the reason) or a clear, both audit-logged.
--   3. Submission queue retry — pm_reexport_ndia_batch hands back an exported batch's file rows again
--                      (the firm re-uploads it in myplace); decrypts NDIS numbers, so audit-logged.
--   4. Remittance    — NDIA outcome lines that match no exported claim are kept (pm_ndia_remittance_
--                      exceptions) instead of only being toasted, so they can be investigated/resolved.
--   5. Rejections    — pm_alert_coordinator tells the participant's support coordinator about an
--                      insufficient-funds rejection (in-app notification to the SC firm's members).
--   6. Sidebar badges — get_pm_workspace_badges: invoices to process, invoices failing validation,
--                      open risk flags.

-- ═══ 0. shared: problem lines on an invoice (same rules as get_pm_validation) ═════════════════════
create or replace function public._pm_invoice_line_problems(_invoice_id uuid)
returns table(line_count integer, problem_count integer, max_over_pct numeric)
language sql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
  with l as (
    select nullif(btrim(li.support_item_number), '') as item,
           coalesce(li.service_date, i.issued_date, i.created_at::date) as sdate,
           li.unit_price
      from public.invoice_line_items li
      join public.invoices i on i.id = li.invoice_id
     where li.invoice_id = _invoice_id
  ), c as (
    select l.item, l.unit_price,
           exists (select 1 from ndis.papl_catalogue k where k.item_number = l.item and k.effective_from <= l.sdate
                     and (k.effective_to is null or k.effective_to >= l.sdate)) as known,
           public.ndis_price_cap(l.item, 'national', l.sdate) as cap
      from l
  )
  select count(*)::integer,
         count(*) filter (where c.item is null or not c.known or (c.cap is not null and c.unit_price > c.cap))::integer,
         max(case when c.cap is not null and c.cap > 0 and c.unit_price > c.cap then round((c.unit_price - c.cap) / c.cap * 100, 1) end)
    from c;
$$;
revoke all on function public._pm_invoice_line_problems(uuid) from public, anon, authenticated;

create or replace function public._pm_is_member(_entity_id uuid, _uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                  where m.entity_id = _entity_id and m.user_id = _uid and m.active and b.entity_type = 'plan_management');
$$;
revoke all on function public._pm_is_member(uuid, uuid) from public, anon, authenticated;

-- ═══ 1. claims board ══════════════════════════════════════════════════════════════════════════════
create or replace function public.get_pm_claims_board(_entity_id uuid)
returns table(review_id uuid, invoice_id uuid, invoice_number text, invoice_total numeric, participant_name text,
              provider_name text, provider_affiliated boolean, decision text, decided_at timestamptz, created_at timestamptz,
              invoice_paid boolean, payment_run text, draft_lines integer, exported_lines integer, paid_lines integer,
              rejected_lines integer, reject_code text, claimed_at timestamptz, ndia_paid numeric,
              line_count integer, problem_lines integer)
language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  if auth.uid() is null or not public._pm_is_member(_entity_id, auth.uid()) then return; end if;
  return query
  with base as (
    select r.id as rid, r.invoice_id as iid, i.invoice_number as inum, i.total as itotal, c.name as pname,
           coalesce(pi.provider_name, p.entity_name, t.name) as prov, r.provider_affiliated as aff, r.decision as dec,
           r.decided_at as dat, r.created_at as cat, (i.status::text = 'paid') as ipaid,
           (select b.batch_number from public.pm_payment_batch_items bi join public.pm_payment_batches b on b.id = bi.batch_id
             where bi.invoice_id = r.invoice_id and not bi.cancelled and b.status = 'draft' limit 1) as run,
           (select count(*)::integer from public.pm_ndia_claims x where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status = 'draft') as n_draft,
           (select count(*)::integer from public.pm_ndia_claims x where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status = 'exported') as n_exp,
           (select count(*)::integer from public.pm_ndia_claims x where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status in ('paid','partial')) as n_paid,
           -- open rejections: a rejected line the invoice hasn't been claimed again since (same rule as
           -- openRejections in src/lib/pm-ndia.ts)
           (select count(*)::integer from public.pm_ndia_claims x where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status = 'rejected'
               and not exists (select 1 from public.pm_ndia_claims y where y.invoice_id = x.invoice_id and y.id <> x.id
                                  and y.status <> 'cancelled' and y.created_at > x.outcome_at)) as n_rej,
           (select x.reject_code from public.pm_ndia_claims x where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status = 'rejected'
               and not exists (select 1 from public.pm_ndia_claims y where y.invoice_id = x.invoice_id and y.id <> x.id
                                  and y.status <> 'cancelled' and y.created_at > x.outcome_at)
             order by x.outcome_at desc nulls last limit 1) as rcode,
           (select max(b.exported_at) from public.pm_ndia_claims x join public.pm_ndia_claim_batches b on b.id = x.batch_id
             where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status in ('exported','paid','partial')) as clat,
           (select coalesce(sum(x.payment_amount), 0) from public.pm_ndia_claims x where x.invoice_id = r.invoice_id and x.entity_id = r.entity_id and x.status in ('paid','partial')) as npaid,
           lp.line_count as lc, lp.problem_count as pc
      from public.pm_invoice_reviews r
      join public.invoices i on i.id = r.invoice_id and i.deleted_at is null
      left join public.clients c on c.id = r.participant_id
      left join ndis.providers p on p.id = r.provider_id
      left join public.pm_invoice_intake pi on pi.invoice_id = r.invoice_id
      left join public.tenants t on t.id = i.tenant_id
      cross join lateral public._pm_invoice_line_problems(r.invoice_id) lp
     where r.entity_id = _entity_id
       and not (r.decision = 'rejected' and r.decided_at < now() - interval '30 days')
  )
  select b.rid, b.iid, b.inum, b.itotal, b.pname, b.prov, b.aff, b.dec, b.dat, b.cat, b.ipaid, b.run,
         b.n_draft, b.n_exp, b.n_paid, b.n_rej, b.rcode, b.clat, b.npaid, b.lc, b.pc
    from base b
   -- settled: the NDIA paid the claim and the provider has been paid — off the board
   where not (b.ipaid and b.n_paid > 0 and b.n_draft = 0 and b.n_exp = 0 and b.n_rej = 0)
   order by b.cat desc
   limit 500;
end; $$;
revoke all on function public.get_pm_claims_board(uuid) from public, anon;
grant execute on function public.get_pm_claims_board(uuid) to authenticated;

-- ═══ 2. risk review ═══════════════════════════════════════════════════════════════════════════════
create table if not exists public.pm_risk_reviews (
  id          uuid primary key default gen_random_uuid(),
  entity_id   uuid not null references public.business_entities(id) on delete cascade,
  invoice_id  uuid not null references public.invoices(id) on delete cascade,
  outcome     text not null check (outcome in ('held','cleared')),
  score       integer not null check (score between 0 and 100),
  manifest    jsonb not null default '[]'::jsonb,
  note        text check (note is null or length(note) <= 2000),
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now()
);
create index if not exists pm_risk_reviews_invoice_idx on public.pm_risk_reviews (invoice_id, reviewed_at desc);
alter table public.pm_risk_reviews enable row level security;
drop policy if exists pm_risk_reviews_member_read on public.pm_risk_reviews;
create policy pm_risk_reviews_member_read on public.pm_risk_reviews for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = pm_risk_reviews.entity_id and m.user_id = auth.uid() and m.active));
revoke insert, update, delete on public.pm_risk_reviews from anon, authenticated;
revoke all on public.pm_risk_reviews from anon;

-- Scores open invoices (pending, or approved and not yet claimed or paid). Each signal carries its
-- weight; the score is their sum capped at 100. Signals that lower concern are listed with weight 0
-- so the manifest reads as evidence, not just accusations. An invoice already reviewed drops off
-- until its score rises above the score it was reviewed at.
create or replace function public.get_pm_risk_flags(_entity_id uuid)
returns table(invoice_id uuid, invoice_number text, invoice_total numeric, participant_name text, provider_name text,
              decision text, score integer, signals jsonb, last_outcome text, last_reviewed_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  if auth.uid() is null or not public._pm_is_member(_entity_id, auth.uid()) then return; end if;
  return query
  with inv as (
    select r.invoice_id as iid, r.participant_id as pid, r.decision as dec, r.provider_affiliated as aff,
           i.invoice_number as inum, i.total as itotal, coalesce(i.issued_date, i.created_at::date) as idate, i.created_at as icreated,
           c.name as pname, coalesce(pi.provider_name, p.entity_name, t.name) as prov,
           coalesce(nullif(regexp_replace(coalesce(pi.provider_abn, ''), '\D', '', 'g'), ''), r.provider_id::text, 'tenant:' || i.tenant_id::text) as pkey
      from public.pm_invoice_reviews r
      join public.invoices i on i.id = r.invoice_id and i.deleted_at is null
      left join public.clients c on c.id = r.participant_id
      left join ndis.providers p on p.id = r.provider_id
      left join public.pm_invoice_intake pi on pi.invoice_id = r.invoice_id
      left join public.tenants t on t.id = i.tenant_id
     where r.entity_id = _entity_id
  ), open_inv as (
    select v.* from inv v
     where (v.dec = 'pending' or (v.dec = 'approved'
            and not exists (select 1 from public.pm_ndia_claims x where x.invoice_id = v.iid and x.status not in ('rejected','cancelled'))
            and not exists (select 1 from public.pm_payment_batch_items bi where bi.invoice_id = v.iid and not bi.cancelled)))
       and v.icreated > now() - interval '120 days'
  ), sig as materialized (
    select o.iid,
           lp.line_count as lc, lp.problem_count as pc, lp.max_over_pct as overpct,
           (select count(*) from public.pm_ndia_claims x join inv v2 on v2.iid = x.invoice_id
             where x.entity_id = _entity_id and x.status = 'rejected' and v2.pkey = o.pkey
               and x.outcome_at > now() - interval '180 days') as rej_hist,
           (select count(*) from inv v2 where v2.pkey = o.pkey and v2.icreated > now() - interval '30 days') as vol_30,
           (select count(*) from inv v2 where v2.pkey = o.pkey and v2.icreated <= now() - interval '30 days'
                                          and v2.icreated > now() - interval '120 days') as vol_prior90,
           (select min(v2.icreated) from inv v2 where v2.pkey = o.pkey) as first_seen,
           (select v2.inum from inv v2 where v2.pkey = o.pkey and v2.pid = o.pid and v2.iid <> o.iid
               and v2.itotal = o.itotal and abs(v2.idate - o.idate) <= 14 limit 1) as dup_of
      from open_inv o
      cross join lateral public._pm_invoice_line_problems(o.iid) lp
  ), manifest as materialized (
    select s.iid,
      (case when s.overpct is not null then jsonb_build_array(jsonb_build_object('code','over_cap','weight',35,
             'text','rate ' || trim(to_char(s.overpct, 'FM999990.0')) || '% above the NDIS price limit'))
            when s.lc > 0 and s.pc = 0 then jsonb_build_array(jsonb_build_object('code','within_caps','weight',0,'text','all line items within the price limits'))
            else '[]'::jsonb end)
      || (case when s.pc > 0 and s.overpct is null then jsonb_build_array(jsonb_build_object('code','item_problem','weight',10,
             'text', s.pc || ' line' || case when s.pc = 1 then '' else 's' end || ' without a valid support item')) else '[]'::jsonb end)
      || (case when s.rej_hist > 0 then jsonb_build_array(jsonb_build_object('code','rejection_history','weight',least(25, 10 * s.rej_hist)::int,
             'text', s.rej_hist || ' NDIA rejection' || case when s.rej_hist = 1 then '' else 's' end || ' for this provider in the last 6 months')) else '[]'::jsonb end)
      || (case when s.vol_prior90 > 0 and s.vol_30 >= 2 and s.vol_30::numeric / (s.vol_prior90::numeric / 3) >= 2
             then jsonb_build_array(jsonb_build_object('code','volume_spike','weight',20,
             'text','invoice volume up ' || round((s.vol_30::numeric / (s.vol_prior90::numeric / 3) - 1) * 100)::text || '% this month vs the provider''s 3-month baseline'))
             else '[]'::jsonb end)
      || (case when s.first_seen > now() - interval '90 days' then jsonb_build_array(jsonb_build_object('code','new_provider','weight',10,
             'text','new provider relationship (first 90 days)')) else '[]'::jsonb end)
      || (case when o.aff then jsonb_build_array(jsonb_build_object('code','affiliated','weight',15,
             'text','provider affiliated with the umbrella — conflict-of-interest disclosure required')) else '[]'::jsonb end)
      || (case when s.dup_of is not null then jsonb_build_array(jsonb_build_object('code','repeat_amount','weight',20,
             'text','same amount billed for this participant within 14 days (' || s.dup_of || ')')) else '[]'::jsonb end)
      as m
      from sig s join open_inv o on o.iid = s.iid
  ), scored as (
    select mf.iid, mf.m, least(100, coalesce((select sum((e->>'weight')::int) from jsonb_array_elements(mf.m) e), 0))::int as sc
      from manifest mf
  )
  select o.iid, o.inum, o.itotal, o.pname, o.prov, o.dec, sd.sc, sd.m, lr.outcome, lr.reviewed_at
    from scored sd
    join open_inv o on o.iid = sd.iid
    left join lateral (select rr.outcome, rr.reviewed_at, rr.score from public.pm_risk_reviews rr
                        where rr.invoice_id = sd.iid and rr.entity_id = _entity_id
                        order by rr.reviewed_at desc limit 1) lr on true
   where sd.sc > 0
     and (lr.outcome is null or sd.sc > lr.score)
   order by sd.sc desc, o.icreated desc;
end; $$;
revoke all on function public.get_pm_risk_flags(uuid) from public, anon;
grant execute on function public.get_pm_risk_flags(uuid) to authenticated;

-- Hold = the invoice is queried with the manifest as the reason (it moves to Exceptions on the
-- board); an on-platform provider's managers are notified. Clear = noted. Both land in audit_logs.
create or replace function public.pm_decide_risk_flag(_entity_id uuid, _invoice_id uuid, _outcome text, _note text default null)
returns text language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.pm_invoice_reviews%rowtype; f record; v_reason text; v_tenant uuid; v_inum text;
        v_on_platform boolean; v_n int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if _outcome not in ('held','cleared') then raise exception 'invalid_outcome'; end if;
  select * into r from public.pm_invoice_reviews rv where rv.invoice_id = _invoice_id and rv.entity_id = _entity_id for update;
  if r.id is null then raise exception 'invoice_not_found'; end if;
  select * into f from public.get_pm_risk_flags(_entity_id) g where g.invoice_id = _invoice_id;
  if f.invoice_id is null then raise exception 'not_flagged'; end if;

  if _outcome = 'held' then
    select string_agg(e->>'text', ' · ') into v_reason from jsonb_array_elements(f.signals) e where (e->>'weight')::int > 0;
    v_reason := 'Risk hold (score ' || f.score || '): ' || coalesce(v_reason, 'see manifest')
                || coalesce(' — ' || nullif(btrim(_note), ''), '');
    update public.pm_invoice_reviews set decision = 'queried', reasoning = left(v_reason, 2000), reviewer_id = v_uid, decided_at = now()
     where id = r.id;
    select i.tenant_id, i.invoice_number, not exists (select 1 from public.pm_invoice_intake pi where pi.invoice_id = i.id)
      into v_tenant, v_inum, v_on_platform from public.invoices i where i.id = _invoice_id;
    if v_on_platform then
      v_n := public._notify_tenant_managers(v_tenant, 'Invoice queried by the plan manager',
        coalesce('Invoice ' || v_inum, 'An invoice') || ' is on hold: ' || left(v_reason, 400), 'warning', '/finance');
    end if;
  end if;

  insert into public.pm_risk_reviews (entity_id, invoice_id, outcome, score, manifest, note, reviewed_by)
  values (_entity_id, _invoice_id, _outcome, f.score, f.signals, nullif(btrim(_note), ''), v_uid);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'pm_risk_' || _outcome, 'invoices', _invoice_id,
          jsonb_build_object('entity_id', _entity_id, 'score', f.score, 'manifest', f.signals, 'note', nullif(btrim(_note), '')));
  return case when _outcome = 'cleared' then 'cleared' when v_n > 0 then 'held_notified' else 'held' end;
end; $$;
revoke all on function public.pm_decide_risk_flag(uuid, uuid, text, text) from public, anon;
grant execute on function public.pm_decide_risk_flag(uuid, uuid, text, text) to authenticated;

-- ═══ 3. submission queue: download an exported batch's file again ════════════════════════════════
create or replace function public.pm_reexport_ndia_batch(_entity_id uuid, _batch_number text)
returns table(batch_number text, claim_id uuid, registration_number text, ndis_number text, delivered_from date,
              delivered_to date, support_item_number text, claim_reference text, quantity numeric, hours numeric,
              unit_price numeric, gst_code text, claim_type text, cancellation_reason text, provider_abn text)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_reg text; v_tenant uuid; v_batch uuid; v_n int;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  select nullif(btrim(be.ndis_registration_id), ''), be.tenant_id into v_reg, v_tenant from public.business_entities be where be.id = _entity_id;
  if v_reg is null then raise exception 'registration_number_missing'; end if;
  select b.id into v_batch from public.pm_ndia_claim_batches b where b.entity_id = _entity_id and b.batch_number = _batch_number;
  if v_batch is null then raise exception 'batch_not_found'; end if;
  -- Only lines still waiting for the NDIA are re-sent; paid or rejected lines would duplicate.
  select count(*) into v_n from public.pm_ndia_claims c where c.batch_id = v_batch and c.status = 'exported';
  if v_n = 0 then raise exception 'nothing_awaiting'; end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (v_tenant, v_uid, 'pm_ndia_claim_reexport', 'pm_ndia_claims',
          jsonb_build_object('entity_id', _entity_id, 'batch', _batch_number, 'lines', v_n, 'ndis_numbers_decrypted', true));

  return query
  select _batch_number, c.id, v_reg, pgp_sym_decrypt(p.ndis_number_enc, public._pii_key()), c.delivered_from, c.delivered_to,
         c.support_item_number, c.claim_reference, c.quantity, c.hours, c.unit_price, c.gst_code, c.claim_type,
         c.cancellation_reason, c.provider_abn
    from public.pm_ndia_claims c join public.clients p on p.id = c.participant_id
   where c.batch_id = v_batch and c.status = 'exported'
   order by c.claim_reference;
end; $$;
revoke all on function public.pm_reexport_ndia_batch(uuid, text) from public, anon;
grant execute on function public.pm_reexport_ndia_batch(uuid, text) to authenticated;

-- ═══ 4. remittance lines that match no claim ═════════════════════════════════════════════════════
create table if not exists public.pm_ndia_remittance_exceptions (
  id              uuid primary key default gen_random_uuid(),
  entity_id       uuid not null references public.business_entities(id) on delete cascade,
  claim_reference text,
  status          text,
  amount          numeric(12,2),
  reject_code     text,
  reject_reason   text,
  imported_by     uuid not null,
  imported_at     timestamptz not null default now(),
  resolved_at     timestamptz,
  resolved_by     uuid,
  resolution      text check (resolution is null or length(resolution) <= 2000),
  constraint pnre_resolution check ((resolved_at is null) = (resolution is null))
);
create index if not exists pnre_entity_open_idx on public.pm_ndia_remittance_exceptions (entity_id) where resolved_at is null;
alter table public.pm_ndia_remittance_exceptions enable row level security;
drop policy if exists pnre_member_read on public.pm_ndia_remittance_exceptions;
create policy pnre_member_read on public.pm_ndia_remittance_exceptions for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = pm_ndia_remittance_exceptions.entity_id and m.user_id = auth.uid() and m.active));
revoke insert, update, delete on public.pm_ndia_remittance_exceptions from anon, authenticated;
revoke all on public.pm_ndia_remittance_exceptions from anon;

-- Same contract and rules as 20260927100000 (bounded payment amounts); an unmatched line is now also
-- kept for investigation (once), and lines for claims that already have a result are reported as
-- already_recorded rather than unmatched.
create or replace function public.pm_record_ndia_outcomes(_entity_id uuid, _outcomes jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); o jsonb; v_status text; v_id uuid; v_matched integer := 0; v_unmatched jsonb := '[]'::jsonb;
        v_already jsonb := '[]'::jsonb; v_amount numeric;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if jsonb_typeof(_outcomes) <> 'array' then raise exception 'invalid_outcomes'; end if;

  for o in select * from jsonb_array_elements(_outcomes) loop
    v_status := o->>'status';
    if v_status in ('paid','partial','rejected') then
      update public.pm_ndia_claims
         set status = v_status,
             payment_amount = case when v_status = 'rejected' then 0
                                   else least(greatest(coalesce(nullif(o->>'amount','')::numeric, total), 0), total) end,
             reject_code = nullif(o->>'reject_code',''),
             reject_reason = nullif(o->>'reject_reason',''),
             outcome_at = now()
       where entity_id = _entity_id and claim_reference = o->>'claim_reference' and status = 'exported'
       returning id into v_id;
    end if;
    if v_id is null then
      -- A line for a claim that already has its result (the same file imported twice, or a results
      -- file that repeats earlier lines) is not a mystery payment — don't raise it as one.
      if exists (select 1 from public.pm_ndia_claims x where x.entity_id = _entity_id and x.claim_reference = o->>'claim_reference'
                    and x.status in ('paid','partial','rejected','cancelled')) then
        v_already := v_already || jsonb_build_array(o->>'claim_reference');
      else
        v_unmatched := v_unmatched || jsonb_build_array(o->>'claim_reference');
        v_amount := case when (o->>'amount') ~ '^-?[0-9]+(\.[0-9]+)?$' then (o->>'amount')::numeric end;
        -- Kept once: re-importing the same file neither stacks duplicates nor re-opens a line already
        -- investigated. (A line with no reference can only be matched against open ones.)
        if not exists (select 1 from public.pm_ndia_remittance_exceptions x
                        where x.entity_id = _entity_id
                          and (x.resolved_at is null or x.claim_reference is not null)
                          and x.claim_reference is not distinct from left(nullif(o->>'claim_reference', ''), 100)
                          and x.status is not distinct from left(v_status, 30) and x.amount is not distinct from v_amount) then
          insert into public.pm_ndia_remittance_exceptions (entity_id, claim_reference, status, amount, reject_code, reject_reason, imported_by)
          values (_entity_id, left(nullif(o->>'claim_reference', ''), 100), left(v_status, 30), v_amount,
                  left(nullif(o->>'reject_code', ''), 30), left(nullif(o->>'reject_reason', ''), 500), v_uid);
        end if;
      end if;
    else
      v_matched := v_matched + 1;
    end if;
    v_id := null;
  end loop;
  return jsonb_build_object('matched', v_matched, 'unmatched', v_unmatched, 'already_recorded', v_already);
end; $$;
revoke all on function public.pm_record_ndia_outcomes(uuid, jsonb) from public, anon;
grant execute on function public.pm_record_ndia_outcomes(uuid, jsonb) to authenticated;

create or replace function public.get_pm_remittance_exceptions(_entity_id uuid)
returns table(id uuid, claim_reference text, status text, amount numeric, reject_code text, reject_reason text,
              imported_at timestamptz, resolved_at timestamptz, resolution text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if auth.uid() is null or not public._pm_is_member(_entity_id, auth.uid()) then return; end if;
  return query
  select x.id, x.claim_reference, x.status, x.amount, x.reject_code, x.reject_reason, x.imported_at, x.resolved_at, x.resolution
    from public.pm_ndia_remittance_exceptions x
   where x.entity_id = _entity_id and (x.resolved_at is null or x.resolved_at > now() - interval '30 days')
   order by (x.resolved_at is null) desc, x.imported_at desc
   limit 200;
end; $$;
revoke all on function public.get_pm_remittance_exceptions(uuid) from public, anon;
grant execute on function public.get_pm_remittance_exceptions(uuid) to authenticated;

create or replace function public.pm_resolve_remittance_exception(_id uuid, _resolution text)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select x.entity_id into v_entity from public.pm_ndia_remittance_exceptions x where x.id = _id and x.resolved_at is null for update;
  if v_entity is null then raise exception 'not_found'; end if;
  if not public._is_pm_admin(v_entity, v_uid) then raise exception 'not_authorised'; end if;
  if coalesce(btrim(_resolution), '') = '' then raise exception 'reason_required'; end if;
  update public.pm_ndia_remittance_exceptions set resolved_at = now(), resolved_by = v_uid, resolution = left(btrim(_resolution), 2000)
   where id = _id;
end; $$;
revoke all on function public.pm_resolve_remittance_exception(uuid, text) from public, anon;
grant execute on function public.pm_resolve_remittance_exception(uuid, text) to authenticated;

-- ═══ 5. rejections: alert the participant's support coordinator ══════════════════════════════════
create or replace function public.pm_alert_coordinator(_claim_id uuid)
returns integer language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); c public.pm_ndia_claims%rowtype; v_firm text; v_name text; v_n int := 0; e record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into c from public.pm_ndia_claims x where x.id = _claim_id;
  if c.id is null then raise exception 'claim_not_found'; end if;
  if not public._is_pm_admin(c.entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if c.status <> 'rejected' then raise exception 'not_rejected'; end if;
  select coalesce(b.trading_name, b.legal_name) into v_firm from public.business_entities b where b.id = c.entity_id;
  select cl.name into v_name from public.clients cl where cl.id = c.participant_id;
  for e in select distinct pe.entity_id from public.participant_engagements pe
            where pe.participant_id = c.participant_id and pe.service_kind = 'sc' and pe.status = 'active' loop
    v_n := v_n + public._notify_entity_members(e.entity_id, 'Plan funds: claim rejected',
      coalesce(v_firm, 'The plan manager') || ': a claim for ' || coalesce(v_name, 'a participant') || ' was rejected by the NDIA'
      || coalesce(' (' || c.reject_code || ')', '') || coalesce(' — ' || c.reject_reason, '')
      || '. The budget may need a reallocation or plan review.', 'warning', '/entity?s=budgets', false);
  end loop;
  if v_n = 0 then raise exception 'no_coordinator'; end if;
  insert into public.pm_ndia_claim_events (claim_id, from_status, to_status, detail, actor)
  values (c.id, c.status, c.status, jsonb_build_object('coordinator_alerted', v_n), v_uid);
  return v_n;
end; $$;
revoke all on function public.pm_alert_coordinator(uuid) from public, anon;
grant execute on function public.pm_alert_coordinator(uuid) to authenticated;

-- ═══ 6. sidebar badges ═══════════════════════════════════════════════════════════════════════════
create or replace function public.get_pm_workspace_badges(_entity_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_intake int; v_validation int; v_risk int;
begin
  if auth.uid() is null or not public._pm_is_member(_entity_id, auth.uid()) then return '{}'::jsonb; end if;
  select count(*) into v_intake from public.pm_invoice_intake pi
   where pi.entity_id = _entity_id and pi.status in ('received','extracted','needs_info');
  select count(*) into v_validation from public.pm_invoice_reviews r
   cross join lateral public._pm_invoice_line_problems(r.invoice_id) lp
   where r.entity_id = _entity_id and r.decision = 'pending' and lp.problem_count > 0;
  select count(*) into v_risk from public.get_pm_risk_flags(_entity_id) f where f.score >= 50;
  return jsonb_build_object('invoices', v_intake, 'validation', v_validation, 'risk', v_risk);
end; $$;
revoke all on function public.get_pm_workspace_badges(uuid) from public, anon;
grant execute on function public.get_pm_workspace_badges(uuid) to authenticated;

-- Auditors read everything and write nothing (same guard as the other PM tables).
do $$ begin
  create policy auditor_no_insert on public.pm_risk_reviews as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.pm_risk_reviews as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.pm_risk_reviews as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;
do $$ begin
  create policy auditor_no_insert on public.pm_ndia_remittance_exceptions as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.pm_ndia_remittance_exceptions as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.pm_ndia_remittance_exceptions as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;
