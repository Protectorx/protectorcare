-- NDIS claim deadlines: warn before the 90-day claiming timeframe runs out (board task C03).
--
-- The rule. From 1 Dec 2026 a payment request must be made within 90 days of the day the support was
-- delivered; a later request is not paid unless exceptional circumstances apply (then a Claim and Payment
-- Enquiry). Providers who invoice a plan manager must send the invoice promptly so the plan manager can claim
-- in time, and service dates must not be changed to bring a claim inside the window. The NDIA also says it is
-- increasing its scrutiny of older claims and may ask for evidence before paying. Sources, read 23 Dec 2026:
-- ndis.gov.au/news/11764 "New 90-day claiming timeframe starts 1 December 2026" (updated 11 Dec 2026) and
-- ndis.gov.au/providers/pricing-and-payments/payments/guide-getting-paid (updated 9 Dec 2026).
--
-- The claim gate (tg_enforce_claim_gates, 20261220100000) already refuses a NEW claim once the support is
-- older than statutory_claim_window_days() (narrowed by claim_gate_config.claim_window_days). Nothing warned
-- anyone before that. This migration adds:
--
--   1. public.ndis_claim_deadline(): pure. Where a support stands on a date against its window, with the
--      warning level. Mirrors claimDeadline() in src/lib/claim-deadline.ts; the two must agree.
--   2. public.ndis_claim_ageing: a read-only view (security_invoker, so the caller's own row level security
--      applies) of NDIS supports delivered but not yet claimed from the NDIA, with days left.
--   3. public.ndis_claim_deadline_alerts and public.notify_ndis_claim_deadlines(): a daily digest to each
--      organisation's managers when supports reach 60, 75 and 85 days (30, 15 and 5 days left), pass 90 days,
--      or pass the deadline. Each support is reported once per level.
--
-- Warning levels count against 90 days for every support, including those delivered before 1 Dec 2026 that
-- the claim gate still allows for 730 days: whether the old window survives for them is not settled (the
-- amending Act has no transitional rule that we found), so the safe course is to claim them within 90 days
-- too. Those show as past_90_days, not expired, until the gate's own window ends. Nothing here changes what
-- the claim gate accepts.

-- ---------------------------------------------------------------------------------------------------------
-- 1. Deadline for one support
-- ---------------------------------------------------------------------------------------------------------
-- statutory_window_days  statutory_claim_window_days(delivery): 90 from 1 Dec 2026, 730 before
-- window_days            what the claim gate allows: statutory, narrowed (never widened) by the organisation
-- warn_window_days       the window, but never more than 90: what the warnings count against
-- warn_deadline          delivery + warn_window_days: the date to claim by
-- deadline               delivery + window_days: the last day the claim gate accepts a new claim
-- days_left              warn_window_days - age_days; negative once the 90-day mark (or a narrower window) has gone
-- age_days               days from delivery to _on
-- level                  ok | due_soon (<= 30 left) | urgent (<= 15) | final (<= 5) | past_90_days | expired
create or replace function public.ndis_claim_deadline(
  _delivered date,
  _on date,
  _org_window_days integer default 0,
  out statutory_window_days integer,
  out window_days integer,
  out warn_window_days integer,
  out warn_deadline date,
  out deadline date,
  out days_left integer,
  out age_days integer,
  out level text)
returns record
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select w.stat,
         w.win,
         w.warn,
         _delivered + w.warn,
         _delivered + w.win,
         w.warn - (_on - _delivered),
         _on - _delivered,
         case
           when _on - _delivered > w.win then 'expired'
           when _on - _delivered > w.warn then 'past_90_days'
           when w.warn - (_on - _delivered) <= 5 then 'final'
           when w.warn - (_on - _delivered) <= 15 then 'urgent'
           when w.warn - (_on - _delivered) <= 30 then 'due_soon'
           else 'ok'
         end
    from (select s.stat, s.win, least(s.win, 90) as warn
            from (select st.stat,
                         case when coalesce(_org_window_days, 0) > 0 then least(_org_window_days, st.stat)
                              else st.stat end as win
                    from (select public.statutory_claim_window_days(_delivered) as stat) st) s) w
   where _delivered is not null and _on is not null;
$$;
revoke all on function public.ndis_claim_deadline(date, date, integer) from public, anon;
grant execute on function public.ndis_claim_deadline(date, date, integer) to authenticated, service_role;
comment on function public.ndis_claim_deadline(date, date, integer) is
  'Where an NDIS support delivered on _delivered stands on _on against its claim window (statutory, narrowed by '
  'the organisation''s claim_window_days when positive): statutory and effective windows, the 90-day warning '
  'window and its date, the claim gate''s last day, days left and level (ok, due_soon, urgent, final, '
  'past_90_days, expired). Mirrors claimDeadline() in src/lib/claim-deadline.ts.';

-- The view's not-exists test for "this shift already has a claim" (ndis_claims had no index on shift_id).
create index if not exists ndis_claims_shift_idx on public.ndis_claims (shift_id) where shift_id is not null;

-- ---------------------------------------------------------------------------------------------------------
-- 2. Delivered but not yet claimed
-- ---------------------------------------------------------------------------------------------------------
-- One row per support still waiting for its payment request:
--   source_kind 'claim': an ndis_claims row that has not reached the NDIA, at one of these stages:
--     claim_draft       a draft never exported to the bulk claim file
--     awaiting_outcome  exported to the bulk claim file with no payment outcome imported, once 7 days have
--                       passed since the export or 7 or fewer days are left: the file may never have been
--                       uploaded, so the deadline may still be running
--     claim_rejected    rejected by the NDIA (a corrected claim is a new payment request, inside the same
--                       window), until a replacement claim is made after the rejection (for the same shift,
--                       or for a claim with no shift the same participant, item and first day), or its Ops
--                       Inbox card is written off or dismissed. Resolving the card as "resubmit" lodges
--                       nothing, so the claim stays listed until the new claim exists.
--   source_kind 'shift': a completed NDIS shift with no claim at all, at one of these stages:
--     not_invoiced      not on any live invoice (billing has not picked it up, usually an open shift alert)
--     invoice_draft     on an invoice that has not been issued yet (draft or on hold)
--     invoice_returned  on an invoice the payer sent back or that was cancelled: rejected, disputed or
--                       cancelled, or a plan manager on the platform rejected or queried it
--     claim_missing     on an issued NDIA-managed invoice, but no claim was created
--   A shift on an issued plan-managed or self-managed invoice is otherwise not listed: the plan manager or
--   the participant makes that payment request (for a plan manager outside the platform there is no review
--   row to tell us otherwise).
-- Rows stay listed for 30 days after their deadline, so a missed deadline is seen; older ones drop off.
-- "Today" is the organisation's local date (tenant_tz, worked out once per organisation, not per row: it
-- checks pg_timezone_names, which costs milliseconds a call). That is never earlier than the claim gate's
-- current_date in Australia, so the view errs towards warning early. A signed-in user sees one organisation
-- (tenants' own row level security), so this is one call; a caller that bypasses row level security (the
-- daily job) pays it once per organisation.
-- shift_id is the shift a row belongs to (a claim's own shift, or the shift itself): the digest reports a
-- support once whether it is a shift or, later, that shift's claim.
-- work_order sorts rows in the order to work through them: final, urgent, due_soon, past_90_days, ok, expired.
-- Supports past 90 days that the claim gate still accepts come after those with a deadline days away, so a
-- backlog of them can never push the last-days rows past the panel's row limit.
create or replace view public.ndis_claim_ageing
with (security_invoker = on) as
with tz as materialized (
  select t.id as tenant_id, z.name as tz_name, (now() at time zone z.name)::date as today
    from public.tenants t
    cross join lateral (select public.tenant_tz(t.id) as name) z
),
unclaimed as (
  select 'claim'::text as source_kind,
         c.id as source_id,
         c.tenant_id,
         c.client_id,
         c.shift_id,
         case when c.status = 'rejected' then 'claim_rejected'
              when c.payment_status is not null then 'awaiting_outcome'
              else 'claim_draft' end as stage,
         coalesce(c.supports_delivered_from, c.claim_date) as delivered_on,
         c.support_item_number,
         c.total::numeric as amount,
         null::text as claim_route,
         c.claim_reference,
         case when c.status = 'rejected' then nullif(concat_ws(': ', c.reject_code, c.reject_reason), '') end as note,
         case when c.status = 'draft' and c.payment_status = 'pending' then coalesce(ex.exported_at, c.updated_at) end as exported_at
    from public.ndis_claims c
    left join lateral (
      select max(e.created_at) as exported_at
        from public.ndis_claim_events e
       where e.tenant_id = c.tenant_id and e.claim_id = c.id and e.event_type = 'exported') ex
      on c.status = 'draft' and c.payment_status = 'pending'
   where coalesce(c.supports_delivered_from, c.claim_date) >= current_date - 762
     and ((c.status = 'draft' and c.payment_status is null)
          -- exported, no outcome: the 7-day grace is applied below, where the days left are known
          or (c.status = 'draft' and c.payment_status = 'pending')
          or (c.status = 'rejected'
              -- replaced: a claim, not rejected, made after this one was rejected, for the same shift (or, when
              -- this claim has no shift, for the same participant, item and first day)
              and not exists (
                select 1 from public.ndis_claims c3
                 where c3.tenant_id = c.tenant_id and c3.id <> c.id and c3.status <> 'rejected'
                   and c3.created_at > coalesce(c.reconciled_at, c.created_at)
                   and case when c.shift_id is not null then c3.shift_id = c.shift_id
                            else c3.client_id = c.client_id
                                 and c3.support_item_number = c.support_item_number
                                 and coalesce(c3.supports_delivered_from, c3.claim_date)
                                     = coalesce(c.supports_delivered_from, c.claim_date) end)
              -- given up on in the Ops Inbox (written off or dismissed), and not rejected again since
              and not (exists (
                         select 1 from public.ops_exceptions o
                          where o.tenant_id = c.tenant_id and o.type = 'claim_rejection'
                            and o.source_table = 'ndis_claims' and o.source_id = c.id::text
                            and (o.status = 'dismissed' or (o.status = 'resolved' and o.resolution_action = 'write_off')))
                       and not exists (
                         select 1 from public.ops_exceptions o
                          where o.tenant_id = c.tenant_id and o.type = 'claim_rejection'
                            and o.source_table = 'ndis_claims' and o.source_id = c.id::text
                            and o.status = 'open'))))
  union all
  select 'shift'::text,
         s.id,
         s.tenant_id,
         s.client_id,
         s.id,
         case when inv.id is null then 'not_invoiced'
              when inv.status in ('draft', 'hold') then 'invoice_draft'
              when inv.status in ('rejected', 'disputed', 'cancelled') or pr.decision in ('rejected', 'queried') then 'invoice_returned'
              else 'claim_missing'
         end,
         s.shift_date,
         s.ndis_support_item_number,
         case when lk.line_item_id is not null then li.subtotal
              when inv.source_type in ('client_shift', 'shift') and inv.source_id = s.id then inv.total
         end,
         cc.claim_route,
         null::text,
         case when inv.id is null then
                (select a.title from public.shift_alerts a
                  where a.shift_id = s.id and a.status = 'open'
                  order by a.created_at desc limit 1)
              when pr.decision in ('rejected', 'queried') then
                nullif(concat_ws(': ', 'Plan manager ' || pr.decision, pr.reasoning), '')
         end,
         null::timestamptz
    from public.client_shifts s
    left join lateral (
      select l.invoice_id, l.line_item_id
        from public.invoice_shift_links l
       where l.shift_id = s.id and l.released_at is null
       limit 1) lk on true
    left join lateral (
      select i.id, i.status::text as status, i.billing_config_key, i.source_type, i.source_id, i.total
        from public.invoices i
       where i.id = lk.invoice_id and i.deleted_at is null
      union all
      -- a legacy per-shift invoice that was never linked
      select i.id, i.status::text, i.billing_config_key, i.source_type, i.source_id, i.total
        from public.invoices i
       where lk.invoice_id is null
         and i.tenant_id = s.tenant_id
         and i.source_type in ('client_shift', 'shift') and i.source_id = s.id and i.deleted_at is null
      limit 1) inv on true
    left join public.classification_configs cc on cc.key = inv.billing_config_key
    left join public.invoice_line_items li on li.id = lk.line_item_id
    left join public.pm_invoice_reviews pr on pr.invoice_id = inv.id
   where s.status = 'completed'
     and coalesce(s.segment, 'ndis') = 'ndis'
     and s.shift_date >= current_date - 762
     and not exists (select 1 from public.ndis_claims c2 where c2.shift_id = s.id)
     and (inv.id is null
          or inv.status in ('draft', 'hold', 'rejected', 'disputed', 'cancelled')
          or pr.decision in ('rejected', 'queried')
          or cc.claim_route = 'ndia_proda')
)
select u.source_kind,
       u.source_id,
       u.tenant_id,
       u.client_id,
       u.shift_id,
       cl.name as client_name,
       u.stage,
       u.delivered_on,
       u.support_item_number,
       round(u.amount, 2) as amount,
       u.claim_route,
       u.claim_reference,
       coalesce(u.note,
                case when u.exported_at is not null then
                  format('Exported to the bulk claim file on %s; no payment outcome imported yet',
                         to_char(u.exported_at at time zone coalesce(tz.tz_name, 'Australia/Sydney'), 'FMDD Mon YYYY'))
                end) as note,
       d.today,
       d.age_days,
       d.statutory_window_days,
       d.window_days,
       d.warn_window_days,
       d.warn_deadline,
       d.deadline,
       d.days_left,
       d.level,
       case d.level when 'final' then 0 when 'urgent' then 1 when 'due_soon' then 2
                    when 'past_90_days' then 3 when 'ok' then 4 else 5 end as work_order
  from unclaimed u
  left join tz on tz.tenant_id = u.tenant_id
  left join public.clients cl on cl.id = u.client_id
  left join public.claim_gate_config g on g.tenant_id = u.tenant_id
  cross join lateral (
    select coalesce(tz.today, (now() at time zone 'Australia/Sydney')::date) as today, x.*
      from public.ndis_claim_deadline(u.delivered_on,
                                      coalesce(tz.today, (now() at time zone 'Australia/Sydney')::date),
                                      coalesce(g.claim_window_days, 0)) x) d
 where d.age_days <= d.window_days + 30
   -- an exported claim waits 7 days for its outcome, unless its deadline is closer than that
   and (u.exported_at is null or u.exported_at < now() - interval '7 days' or d.days_left <= 7);

revoke all on public.ndis_claim_ageing from public, anon;
grant select on public.ndis_claim_ageing to authenticated, service_role;
comment on view public.ndis_claim_ageing is
  'NDIS supports delivered but not yet claimed from the NDIA (unlodged, exported without an outcome, or rejected '
  'claims, and completed NDIS shifts with no claim), with the days left before the claim deadline. Read-only; '
  'security_invoker, so each caller sees only rows their own row level security allows. Rows stay for 30 days '
  'after the deadline.';

-- ---------------------------------------------------------------------------------------------------------
-- 3. Daily digest to managers
-- ---------------------------------------------------------------------------------------------------------
-- One row per support and level already reported, so each support is reported once per level. A support is a
-- shift when there is one (a shift and, later, its claim are the same support), else the claim. Written only by
-- notify_ndis_claim_deadlines(), and only once a manager has been told; no client role can read or write it.
create table if not exists public.ndis_claim_deadline_alerts (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source_kind text not null check (source_kind in ('claim', 'shift')),
  source_id uuid not null,
  level text not null check (level in ('due_soon', 'urgent', 'final', 'past_90_days', 'expired')),
  alerted_at timestamptz not null default now(),
  primary key (source_kind, source_id, level)
);
create index if not exists ndis_claim_deadline_alerts_tenant_idx
  on public.ndis_claim_deadline_alerts (tenant_id, alerted_at);
alter table public.ndis_claim_deadline_alerts enable row level security;
revoke all on public.ndis_claim_deadline_alerts from public, anon, authenticated;
grant all on public.ndis_claim_deadline_alerts to service_role;
comment on table public.ndis_claim_deadline_alerts is
  'Which claim-deadline warning levels have been reported to managers for each unclaimed NDIS support '
  '(notify_ndis_claim_deadlines). Internal: no client access.';

-- Returns the number of notifications written.
create or replace function public.notify_ndis_claim_deadlines()
returns integer
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  c_levels constant text[] := array['due_soon', 'urgent', 'final', 'past_90_days', 'expired'];
  v_groups jsonb;
  g record;
  v_parts text[];
  v_msg text;
  v_sent int;
  n int := 0;
begin
  -- New this run: a support at a warning level when nothing at that level or a higher one was reported for it.
  with rows_now as (
    select a.tenant_id,
           case when a.shift_id is not null then 'shift' else a.source_kind end as k,
           coalesce(a.shift_id, a.source_id) as i,
           a.level
      from public.ndis_claim_ageing a
     where a.level = any (c_levels)
  ), per_support as (
    select distinct on (r.k, r.i) r.tenant_id, r.k, r.i, r.level
      from rows_now r
     order by r.k, r.i, array_position(c_levels, r.level) desc
  ), due as (
    select p.* from per_support p
     where not exists (
       select 1 from public.ndis_claim_deadline_alerts x
        where x.source_kind = p.k and x.source_id = p.i
          and array_position(c_levels, x.level) >= array_position(c_levels, p.level))
  )
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into v_groups
    from (select tenant_id,
                 jsonb_agg(jsonb_build_object('k', k, 'i', i, 'l', level)) as items,
                 count(*) filter (where level = 'due_soon') as due_soon,
                 count(*) filter (where level = 'urgent') as urgent,
                 count(*) filter (where level = 'final') as final_days,
                 count(*) filter (where level = 'past_90_days') as past_90_days,
                 count(*) filter (where level = 'expired') as expired,
                 count(*) as total
            from due group by tenant_id) x;

  for g in
    select * from jsonb_to_recordset(v_groups)
      as r(tenant_id uuid, items jsonb, due_soon int, urgent int, final_days int, past_90_days int, expired int, total int)
  loop
    v_parts := array_remove(array[
      case when g.final_days > 0 then format('%s with 5 days or fewer left', g.final_days) end,
      case when g.urgent > 0 then format('%s with 15 days or fewer left', g.urgent) end,
      case when g.due_soon > 0 then format('%s with 30 days or fewer left', g.due_soon) end,
      case when g.past_90_days > 0 then format('%s already more than 90 days old (delivered before 1 Dec 2026, so the claim gate still accepts them, but it is not settled that the old two-year window still applies)', g.past_90_days) end,
      case when g.expired > 0 then format('%s past the claim deadline', g.expired) end
    ], null);
    v_msg := format('%s NDIS support%s delivered but not yet claimed reached a new warning: %s. ',
                    g.total, case when g.total = 1 then '' else 's' end, array_to_string(v_parts, '; '))
          || 'For a support delivered from 1 Dec 2026, the NDIA does not pay a claim made more than 90 days after '
          || 'delivery unless exceptional circumstances apply. See Billing Ops, Claim deadlines.';
    v_sent := coalesce(public._notify_tenant_managers(g.tenant_id, 'NDIS claim deadlines', v_msg, 'warning',
                                                      '/admin/billing-ops#claim-deadlines'), 0);
    -- Recorded only once someone has been told: an organisation with no manager yet is told when it has one.
    if v_sent > 0 then
      insert into public.ndis_claim_deadline_alerts (tenant_id, source_kind, source_id, level)
      select g.tenant_id, it.k, it.i, it.l
        from jsonb_to_recordset(g.items) as it(k text, i uuid, l text)
      on conflict do nothing;
    end if;
    n := n + v_sent;
  end loop;
  return n;
end $$;
revoke all on function public.notify_ndis_claim_deadlines() from public, anon, authenticated;
grant execute on function public.notify_ndis_claim_deadlines() to service_role;
comment on function public.notify_ndis_claim_deadlines() is
  'Daily: tells each organisation''s managers about NDIS supports that newly reached a claim-deadline warning '
  '(30, 15 or 5 days left, past 90 days, or past the deadline). Each support is reported once per level.';

-- An auditor login writes nothing, as on every table (CI gate _tables_missing_auditor_block).
select public._attach_auditor_write_block();

-- 07:30 in Sydney in summer (06:30 in winter): before the working day.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'notify-ndis-claim-deadlines') then
      perform cron.unschedule('notify-ndis-claim-deadlines');
    end if;
    perform cron.schedule('notify-ndis-claim-deadlines', '30 20 * * *', 'select public.notify_ndis_claim_deadlines();');
  end if;
end $$;
