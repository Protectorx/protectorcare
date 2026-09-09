-- Phase I1 — audit tamper-evidence + retention machinery (NFR-SPEC §2/§3/§7).
--
-- Found live: audit_logs was UPDATE/DELETE-grantable to authenticated and
-- TRUNCATE-able by service_role — an "audit log" any compromised session
-- could rewrite. Closed here at three layers:
--
--   grants     UPDATE/DELETE/TRUNCATE revoked from every client role.
--   trigger    tg_audit_logs_immutable refuses UPDATE/DELETE outright —
--              covers definer functions and service-role paths that bypass
--              grants/RLS.
--   hash chain per-tenant: each new entry stores chain_seq, prev_hash and
--              entry_hash = sha256(prev || tenant || action || entity ||
--              payload || t). Serialised per tenant with an advisory xact
--              lock. The chain trigger NEVER throws — an audit-hash hiccup
--              must not abort care delivery, so failures leave NULL hashes,
--              which the verifier reports as unhashed rows (visible, not
--              fatal). Rows from before this migration stay unhashed; the
--              chain begins at deployment ('genesis').
--
--   verify_and_anchor_audit_chains() (daily cron) replays each tenant's
--   recent chain, records the head hash in append-only audit_chain_anchors,
--   and on a break raises a STATUTORY ops exception (new taxonomy type
--   audit_chain_break) + tells managers. True cold-storage anchoring
--   (off-platform) is a flagged follow-up — the anchor table is itself
--   insert-only, which is tamper-evident, not tamper-proof.
--
-- Retention (§3): retention_policies (7-year statutory classes, live since
-- 27 Aug 2026), legal_holds (freeze destruction per entity), delete-block
-- triggers on retention-classed tables (no interactive delete exists in ANY
-- path — only run_retention_sweep()'s transaction-local flag opens the door,
-- and nothing will be old enough to destroy until 2033), dr_drills evidence.

-- ---------------------------------------------------------------------------
-- Audit log: insert-only at every layer
-- ---------------------------------------------------------------------------
revoke update, delete, truncate on public.audit_logs from authenticated, anon, service_role;

create or replace function public.tg_audit_logs_immutable()
returns trigger language plpgsql
set search_path to 'public', 'pg_catalog' as $$
begin
  raise exception 'audit entries are immutable — the audit log is append-only for every role'
    using errcode = '42501';
end $$;

drop trigger if exists trg_audit_logs_immutable on public.audit_logs;
create trigger trg_audit_logs_immutable
  before update or delete on public.audit_logs
  for each row execute function public.tg_audit_logs_immutable();

-- ---------------------------------------------------------------------------
-- The hash chain
-- ---------------------------------------------------------------------------
alter table public.audit_logs
  add column if not exists chain_seq bigint,
  add column if not exists prev_hash text,
  add column if not exists entry_hash text;

create index if not exists audit_logs_chain_idx
  on public.audit_logs (tenant_id, chain_seq desc) where chain_seq is not null;

create or replace function public.audit_entry_hash(
  _prev text, _tenant uuid, _action text, _entity_type text,
  _entity_id uuid, _new_data jsonb, _at timestamptz
) returns text
language sql immutable
set search_path to 'public', 'pg_catalog' as $$
  select encode(digest(
    coalesce(_prev, 'genesis') || '|' || coalesce(_tenant::text, '') || '|' ||
    coalesce(_action, '') || '|' || coalesce(_entity_type, '') || '|' ||
    coalesce(_entity_id::text, '') || '|' || coalesce(_new_data::text, '') || '|' ||
    coalesce(to_char(_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), ''),
    'sha256'), 'hex');
$$;

create or replace function public.tg_audit_logs_chain()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_prev record;
begin
  -- NEVER throw: audit writes ride inside money/compliance transactions and
  -- a chain hiccup must not abort them. Failure = NULL hashes, which the
  -- verifier surfaces as unhashed rows.
  begin
    if new.tenant_id is null then return new; end if;
    perform pg_advisory_xact_lock(hashtextextended('audit_chain:' || new.tenant_id::text, 42));
    select chain_seq, entry_hash into v_prev
      from public.audit_logs
     where tenant_id = new.tenant_id and chain_seq is not null
     order by chain_seq desc limit 1;
    new.chain_seq := coalesce(v_prev.chain_seq, 0) + 1;
    new.prev_hash := v_prev.entry_hash;  -- null for the genesis entry
    new.created_at := coalesce(new.created_at, now());
    new.entry_hash := public.audit_entry_hash(
      v_prev.entry_hash, new.tenant_id, new.action, new.entity_type,
      new.entity_id, new.new_data, new.created_at);
  exception when others then
    new.chain_seq := null; new.prev_hash := null; new.entry_hash := null;
  end;
  return new;
end $$;

drop trigger if exists trg_audit_logs_chain on public.audit_logs;
create trigger trg_audit_logs_chain
  before insert on public.audit_logs
  for each row execute function public.tg_audit_logs_chain();

-- Anchors: append-only record of each tenant's chain head.
create table if not exists public.audit_chain_anchors (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  head_seq bigint not null,
  head_hash text not null,
  hashed_entries bigint not null,
  unhashed_entries bigint not null default 0,
  verified_ok boolean not null,
  first_break_seq bigint,
  anchored_at timestamptz not null default now()
);
alter table public.audit_chain_anchors enable row level security;
drop policy if exists audit_chain_anchors_read on public.audit_chain_anchors;
create policy audit_chain_anchors_read on public.audit_chain_anchors
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
grant select on public.audit_chain_anchors to authenticated;
grant select, insert on public.audit_chain_anchors to service_role;

create or replace function public.tg_anchors_immutable()
returns trigger language plpgsql
set search_path to 'public', 'pg_catalog' as $$
begin
  raise exception 'chain anchors are immutable' using errcode = '42501';
end $$;
drop trigger if exists trg_anchors_immutable on public.audit_chain_anchors;
create trigger trg_anchors_immutable
  before update or delete on public.audit_chain_anchors
  for each row execute function public.tg_anchors_immutable();

-- Replays a tenant's chain tail and reports the first break.
create or replace function public.verify_audit_chain(_tenant uuid, _last_n integer default 1000)
returns jsonb
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog' as $$
declare
  r record;
  v_prev text := null;
  v_first_seq bigint := null;
  v_break bigint := null;
  v_checked int := 0;
  v_unhashed bigint;
begin
  -- Start from a full-chain point: the earliest of the last N entries; its
  -- prev_hash seeds the replay.
  select min(seq) into v_first_seq from (
    select chain_seq as seq from public.audit_logs
     where tenant_id = _tenant and chain_seq is not null
     order by chain_seq desc limit _last_n) tail;
  if v_first_seq is null then
    return jsonb_build_object('checked', 0, 'ok', true, 'note', 'no hashed entries yet');
  end if;

  for r in
    select chain_seq, prev_hash, entry_hash, tenant_id, action, entity_type, entity_id, new_data, created_at
      from public.audit_logs
     where tenant_id = _tenant and chain_seq >= v_first_seq
     order by chain_seq
  loop
    if v_checked = 0 then
      v_prev := r.prev_hash; -- trust the seed; everything after must link
    elsif r.prev_hash is distinct from v_prev then
      v_break := r.chain_seq; exit;
    end if;
    if r.entry_hash is distinct from public.audit_entry_hash(
         r.prev_hash, r.tenant_id, r.action, r.entity_type, r.entity_id, r.new_data, r.created_at) then
      v_break := r.chain_seq; exit;
    end if;
    v_prev := r.entry_hash;
    v_checked := v_checked + 1;
  end loop;

  select count(*) into v_unhashed from public.audit_logs
   where tenant_id = _tenant and chain_seq is null
     and created_at > (select min(created_at) from public.audit_logs
                        where tenant_id = _tenant and chain_seq is not null);

  return jsonb_build_object('checked', v_checked, 'ok', v_break is null,
                            'first_break_seq', v_break, 'unhashed_after_genesis', v_unhashed);
end $$;
revoke all on function public.verify_audit_chain(uuid, integer) from public, anon;
grant execute on function public.verify_audit_chain(uuid, integer) to authenticated, service_role;

-- The daily job: verify + anchor every tenant with a chain; break = statutory.
create or replace function public.verify_and_anchor_audit_chains()
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
declare
  rec record; v_res jsonb; v_anchored int := 0; v_breaks int := 0;
begin
  for rec in
    select tenant_id, max(chain_seq) as head_seq, count(*) as n
      from public.audit_logs where chain_seq is not null group by tenant_id
  loop
    v_res := public.verify_audit_chain(rec.tenant_id, 1000);
    insert into public.audit_chain_anchors
      (tenant_id, head_seq, head_hash, hashed_entries, unhashed_entries, verified_ok, first_break_seq)
    select rec.tenant_id, rec.head_seq,
           (select entry_hash from public.audit_logs
             where tenant_id = rec.tenant_id and chain_seq = rec.head_seq),
           rec.n, coalesce((v_res->>'unhashed_after_genesis')::bigint, 0),
           (v_res->>'ok')::boolean, nullif(v_res->>'first_break_seq', '')::bigint;
    v_anchored := v_anchored + 1;
    if not (v_res->>'ok')::boolean then
      v_breaks := v_breaks + 1;
      perform public.emit_ops_exception(
        rec.tenant_id, 'audit_chain_break', 'statutory',
        format('AUDIT CHAIN BREAK at seq %s — the audit log shows signs of tampering or corruption. Treat as a security incident.',
               v_res->>'first_break_seq'),
        'audit_logs', rec.tenant_id::text || ':' || coalesce(v_res->>'first_break_seq', '0'),
        '[]'::jsonb, '{}'::jsonb, now(), null,
        jsonb_build_array(jsonb_build_object('key', 'investigate', 'label', 'Open a security incident', 'suggested', true)),
        'AUDIT-CHAIN', 1);
      begin
        perform public.notify_tenant_managers(
          'Audit chain integrity failure',
          'The tamper-evidence check on the audit log failed. This is treated as a security incident — contact support immediately.',
          'error', '/ops-inbox');
      exception when others then null;
      end;
    end if;
  end loop;
  return jsonb_build_object('anchored', v_anchored, 'breaks', v_breaks, 'run_at', now());
end $$;
revoke all on function public.verify_and_anchor_audit_chains() from public, anon, authenticated;
grant execute on function public.verify_and_anchor_audit_chains() to service_role;

-- Taxonomy: audit_chain_break joins the exception types (spec §4: extensible).
alter table public.ops_exceptions drop constraint if exists ops_exceptions_type_check;
alter table public.ops_exceptions add constraint ops_exceptions_type_check
  check (type in ('incident_clock','screening_block','claim_rejection','timesheet_delta',
                  'cancellation_payable','remittance_mismatch','funding_period_gap',
                  'handoff_expiring','roc_drift','unfunded_booking','document_missing',
                  'audit_chain_break'));

select cron.schedule('audit-chain-anchor', '30 2 * * *',
                     $$select public.verify_and_anchor_audit_chains();$$)
 where not exists (select 1 from cron.job where jobname = 'audit-chain-anchor');

-- ---------------------------------------------------------------------------
-- Retention & destruction (§3)
-- ---------------------------------------------------------------------------
create table if not exists public.retention_policies (
  retention_class text primary key,
  years integer not null,
  description text not null
);
insert into public.retention_policies (retention_class, years, description) values
  ('incident', 7, 'Incident records — statutory 7 years (Act No. 66 of 2026, live 27 Aug 2026)'),
  ('complaint', 7, 'Complaints — statutory 7 years'),
  ('restrictive_practice', 7, 'Restrictive practice records — statutory 7 years'),
  ('screening', 7, 'Worker screening records — statutory 7 years'),
  ('claim', 7, 'Claim-related records — statutory 7 years'),
  ('worker_record', 7, 'Worker records — 7 years post-employment'),
  ('breach_assessment', 7, 'Data-breach assessments — statutory 7 years')
on conflict (retention_class) do update set years = excluded.years, description = excluded.description;

alter table public.retention_policies enable row level security;
drop policy if exists retention_policies_read on public.retention_policies;
create policy retention_policies_read on public.retention_policies
  for select to authenticated using (true);
grant select on public.retention_policies to authenticated, service_role;

create table if not exists public.legal_holds (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  entity_type text not null,
  entity_id uuid not null,
  reason text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_by uuid
);
create index if not exists legal_holds_active_idx
  on public.legal_holds (tenant_id, entity_type, entity_id) where released_at is null;

alter table public.legal_holds enable row level security;
drop policy if exists legal_holds_read on public.legal_holds;
create policy legal_holds_read on public.legal_holds
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists legal_holds_admin on public.legal_holds;
create policy legal_holds_admin on public.legal_holds
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'company_admin'::public.app_role)
           or public.has_role(auth.uid(), 'platform_admin'::public.app_role)))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.has_role(auth.uid(), 'company_admin'::public.app_role)
                or public.has_role(auth.uid(), 'platform_admin'::public.app_role)));
grant select, insert, update on public.legal_holds to authenticated;
grant select, insert, update, delete on public.legal_holds to service_role;

-- No interactive delete of retention-classed data — on ANY path. Only the
-- sweep's transaction-local flag opens the door (the RPC-only write pattern).
create or replace function public.tg_retention_no_delete()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if coalesce(current_setting('app.retention_destruction', true), '') = 'on' then
    return old;
  end if;
  raise exception 'this record class carries a statutory retention period — it cannot be deleted interactively. Destruction happens only via the scheduled, legal-hold-aware retention job.'
    using errcode = '42501';
end $$;

do $$
declare t text;
begin
  foreach t in array array['incidents','privacy_complaints','data_breach_assessments','regulatory_notifications']
  loop
    execute format('drop trigger if exists trg_retention_no_delete on public.%I', t);
    execute format('create trigger trg_retention_no_delete before delete on public.%I
                    for each row execute function public.tg_retention_no_delete()', t);
  end loop;
end $$;

-- Claims: drafts remain deletable (working state); anything submitted or
-- reconciled is a claim-related record under the 7-year rule.
create or replace function public.tg_claims_retention_delete()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if old.status = 'draft'
     or coalesce(current_setting('app.retention_destruction', true), '') = 'on' then
    return old;
  end if;
  raise exception 'submitted claims carry a 7-year statutory retention period — they cannot be deleted'
    using errcode = '42501';
end $$;
drop trigger if exists trg_claims_retention_delete on public.ndis_claims;
create trigger trg_claims_retention_delete
  before delete on public.ndis_claims
  for each row execute function public.tg_claims_retention_delete();

-- The destruction job. Legal-hold aware, audit-emitting, and — because the
-- platform is younger than every retention period — a no-op until 2033.
create or replace function public.run_retention_sweep()
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_incidents int := 0; v_complaints int := 0; v_breaches int := 0;
  v_cutoff timestamptz;
  rec record;
begin
  perform set_config('app.retention_destruction', 'on', true);

  select now() - make_interval(years => years) into v_cutoff
    from public.retention_policies where retention_class = 'incident';
  for rec in
    select i.id, i.tenant_id from public.incidents i
     where i.created_at < v_cutoff
       and not exists (select 1 from public.legal_holds lh
                        where lh.tenant_id = i.tenant_id and lh.entity_type = 'incident'
                          and lh.entity_id = i.id and lh.released_at is null)
  loop
    delete from public.incidents where id = rec.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (rec.tenant_id, null, 'retention_destruction', 'incidents', rec.id,
            jsonb_build_object('policy', 'incident', 'cutoff', v_cutoff));
    v_incidents := v_incidents + 1;
  end loop;

  select now() - make_interval(years => years) into v_cutoff
    from public.retention_policies where retention_class = 'complaint';
  for rec in
    select c.id, c.tenant_id from public.privacy_complaints c
     where c.created_at < v_cutoff
       and not exists (select 1 from public.legal_holds lh
                        where lh.tenant_id = c.tenant_id and lh.entity_type = 'privacy_complaint'
                          and lh.entity_id = c.id and lh.released_at is null)
  loop
    delete from public.privacy_complaints where id = rec.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (rec.tenant_id, null, 'retention_destruction', 'privacy_complaints', rec.id,
            jsonb_build_object('policy', 'complaint', 'cutoff', v_cutoff));
    v_complaints := v_complaints + 1;
  end loop;

  select now() - make_interval(years => years) into v_cutoff
    from public.retention_policies where retention_class = 'breach_assessment';
  for rec in
    select b.id, b.tenant_id from public.data_breach_assessments b
     where b.created_at < v_cutoff
       and not exists (select 1 from public.legal_holds lh
                        where lh.tenant_id = b.tenant_id and lh.entity_type = 'data_breach_assessment'
                          and lh.entity_id = b.id and lh.released_at is null)
  loop
    delete from public.data_breach_assessments where id = rec.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (rec.tenant_id, null, 'retention_destruction', 'data_breach_assessments', rec.id,
            jsonb_build_object('policy', 'breach_assessment', 'cutoff', v_cutoff));
    v_breaches := v_breaches + 1;
  end loop;

  return jsonb_build_object('incidents', v_incidents, 'complaints', v_complaints,
                            'breach_assessments', v_breaches, 'run_at', now());
end $$;
revoke all on function public.run_retention_sweep() from public, anon, authenticated;
grant execute on function public.run_retention_sweep() to service_role;

select cron.schedule('retention-sweep', '0 3 1 * *',
                     $$select public.run_retention_sweep();$$)
 where not exists (select 1 from cron.job where jobname = 'retention-sweep');

-- DR drill evidence (§7 gate 5: restore evidence ≤ 90 days old).
create table if not exists public.dr_drills (
  id uuid primary key default gen_random_uuid(),
  drill_at timestamptz not null default now(),
  kind text not null default 'restore',
  evidence text not null,
  checksum_ok boolean not null,
  performed_by text,
  created_at timestamptz not null default now(),
  check (kind in ('restore', 'failover'))
);
alter table public.dr_drills enable row level security;
grant select, insert on public.dr_drills to service_role;

-- Trigger-fn EXECUTE sweep (hosted migrations grant PUBLIC on new functions).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
declare
  v_priv int;
begin
  select count(*) into v_priv
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'audit_logs'
     and grantee in ('anon', 'authenticated', 'service_role')
     and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE');
  if v_priv <> 0 then
    raise exception 'audit_logs still carries % mutable grants', v_priv;
  end if;
  if not exists (select 1 from cron.job where jobname = 'audit-chain-anchor') then
    raise exception 'the chain anchor cron is not scheduled';
  end if;
  if not exists (select 1 from cron.job where jobname = 'retention-sweep') then
    raise exception 'the retention sweep cron is not scheduled';
  end if;
  if (select years from public.retention_policies where retention_class = 'incident') <> 7 then
    raise exception 'incident retention must be the statutory 7 years';
  end if;
end $$;
