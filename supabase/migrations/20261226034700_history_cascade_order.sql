-- RISK1: deleting a client or an organisation no longer depends on the order in which foreign-key cascades fire.
--
-- Three history tables only grow: a row goes only with its parent entry. Their guards refused deleting a history
-- row while the parent entry still existed. But each history table also has its own cascade from the client or
-- the organisation, beside its parent's:
--   coordination_client_risk_updates  client_id and tenant_id cascades, beside coordination_client_risks'
--   client_waitlist_events            tenant_id cascade, beside client_waitlist's
--   client_referral_events            tenant_id cascade, beside client_referrals'
-- Deleting the client or organisation worked only when the parent's cascade fired first. Postgres fires those
-- foreign-key triggers in name order (RI_ConstraintTrigger_a_<oid>, compared as text), so it is safe today in
-- every build, but the order flips if a migration recreates the parent's foreign key, if the OID counter crosses a
-- power of ten between the two, or after OID wraparound. Then the client or organisation could not be deleted
-- (55000 "... is history and goes only with its entry").
--
-- As the risk-assessment and observation guards already do (tg_client_risk_assessment_guard,
-- tg_client_observation_guard), each guard now refuses only while the parent entry, the entry's client (for a risk)
-- and the entry's organisation all still exist. A cascade runs after its parent row is gone, so whichever cascade
-- comes first finds a missing row and goes through. The client and organisation looked up are the entry's own, not
-- the history row's: a history row that named another client or organisation than its entry (only a direct write by
-- the owner or the service role could make one) does not go with that other one; the delete is refused. A direct
-- delete of a history row, while all of them exist, is still refused. No app login can delete these rows directly
-- (no grant and no policy), so the lookups, which run with the caller's rights, see every row. Found by b-rights (25
-- Dec 2026, reversing every foreign key's firing order); the organisation paths and the referral history by
-- b-safety.

create or replace function public.tg_p10_history_append_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception '% is history and is not truncated', tg_table_name using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    raise exception '% is history and does not change', tg_table_name using errcode = '55000';
  end if;
  -- (each table's own columns, looked at only on that table.) A delete goes through once the entry, or the entry's
  -- client or organisation, is gone: that is a cascade, in whichever order the cascades fire.
  if tg_table_name = 'client_waitlist_events' then
    if exists (select 1 from public.client_waitlist w join public.tenants t on t.id = w.tenant_id
                where w.id = old.waitlist_id) then
      raise exception '% is history and goes only with its entry', tg_table_name using errcode = '55000';
    end if;
  elsif exists (select 1 from public.coordination_client_risks r join public.clients c on c.id = r.client_id
                  join public.tenants t on t.id = r.tenant_id
                 where r.id = old.risk_id) then
    raise exception '% is history and goes only with its entry', tg_table_name using errcode = '55000';
  end if;
  return old;
end $$;
revoke all on function public.tg_p10_history_append_only() from public, anon, authenticated;

create or replace function public.tg_client_referral_events_append_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception 'client_referral_events is history and is not truncated' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'client_referral_events is history and does not change' using errcode = '55000';
  end if;
  -- a delete goes through once the referral or the organisation is gone (a cascade, in whichever order they fire);
  -- the referral's client is set null when the client goes, so it takes no history with it
  if exists (select 1 from public.client_referrals r join public.tenants t on t.id = r.tenant_id
              where r.id = old.referral_id) then
    raise exception 'client_referral_events is history and goes only with its referral' using errcode = '55000';
  end if;
  return old;
end $$;
revoke all on function public.tg_client_referral_events_append_only() from public, anon, authenticated;

-- self-check (structural only: the behaviour, with every firing order, is in history_cascade_order_regression.sql;
-- recreating foreign keys here would lock and re-validate the client and organisation tables in production)
do $$
declare v_p10 text := pg_get_functiondef('public.tg_p10_history_append_only()'::regprocedure);
        v_ref text := pg_get_functiondef('public.tg_client_referral_events_append_only()'::regprocedure);
begin
  if position('from public.client_waitlist w join public.tenants t on t.id = w.tenant_id' in v_p10) = 0
     or position('from public.coordination_client_risks r join public.clients c on c.id = r.client_id' in v_p10) = 0
     or position('join public.tenants t on t.id = r.tenant_id' in v_p10) = 0
     or position('from public.client_referrals r join public.tenants t on t.id = r.tenant_id' in v_ref) = 0 then
    raise exception 'RISK1 self-check: a history guard does not let its entry''s client or organisation cascade through';
  end if;
  if (select count(*) from pg_trigger g
       where g.tgenabled = 'O' and not g.tgisinternal
         and (g.tgrelid, g.tgname) in (('public.coordination_client_risk_updates'::regclass, 'trg_coordination_client_risk_updates_append_only'),
                                      ('public.coordination_client_risk_updates'::regclass, 'trg_coordination_client_risk_updates_no_truncate'),
                                      ('public.client_waitlist_events'::regclass, 'trg_client_waitlist_events_append_only'),
                                      ('public.client_waitlist_events'::regclass, 'trg_client_waitlist_events_no_truncate'),
                                      ('public.client_referral_events'::regclass, 'trg_client_referral_events_append_only'),
                                      ('public.client_referral_events'::regclass, 'trg_client_referral_events_no_truncate'))) <> 6 then
    raise exception 'RISK1 self-check: a history guard trigger is missing or disabled';
  end if;
  if has_table_privilege('authenticated', 'public.client_waitlist_events', 'delete')
     or has_table_privilege('authenticated', 'public.coordination_client_risk_updates', 'delete')
     or has_table_privilege('authenticated', 'public.client_referral_events', 'delete')
     or has_table_privilege('anon', 'public.client_waitlist_events', 'delete')
     or has_table_privilege('anon', 'public.coordination_client_risk_updates', 'delete')
     or has_table_privilege('anon', 'public.client_referral_events', 'delete')
     or exists (select 1 from pg_policy p
                 where p.polrelid in ('public.client_waitlist_events'::regclass, 'public.coordination_client_risk_updates'::regclass,
                                      'public.client_referral_events'::regclass)
                   and p.polcmd in ('d', '*') and p.polpermissive) then
    raise exception 'RISK1 self-check: an app login may delete history rows directly (the guards'' lookups assume not)';
  end if;
end $$;
