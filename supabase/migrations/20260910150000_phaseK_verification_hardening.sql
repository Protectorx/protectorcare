-- Phase K — verification-pass hardening. The full-program audit (advisors +
-- two independent adversarial reviews + live definition checks) surfaced the
-- findings below; every fix here was confirmed against the live definitions
-- first. Grouped: SECURITY, MONEY, INTEGRITY.
--
-- SECURITY
--  K1  webhook_endpoints/api_clients were SELECT-able by EVERY tenant user
--      (H1 regression): signing secrets + client hashes visible to portal
--      personas → forged webhook posts. Reads are admin-only again.
--  K2  The SIL freeze trigger had three escapes: the claim_id-backfill
--      exemption allowed smuggling other column changes, status was read from
--      the NEW row (repointing reconciliation_id skipped the freeze), and
--      INSERT wasn't covered (new lines could join claimed history).
--  K3  Submitted claims could be deleted via status-regression to 'draft'.
--  K4  emit_ops_exception accepted any tenant user (not just staff): forged
--      statutory cards + outbound webhooks with attacker text.
--  K5  The ops-inbox hard floor lived only in the RPC — direct PostgREST
--      updates bypassed it (and a TOCTOU raced the group check). Resolution
--      transitions now require the RPCs' transaction-local flag AT THE ROW.
--  K6  resolve_api_token ignored api_clients.revoked_at (revoked clients'
--      tokens lived up to 1h). issue_api_token gained constant-work crypt so
--      client existence can't be timed.
--  K7  ops_policy_rule_for + verify_audit_chain lacked tenant guards
--      (cross-tenant config/metadata reads); two pure fns lacked pinned
--      search_path.
--
-- MONEY
--  K8  Fill supersession never matched OVERNIGHT windows (raw time-column
--      comparison) → double-pay on every cancelled sleepover; also now fires
--      on shift UPDATE (rescheduling into the freed window supersedes too).
--  K9  rollover_funding_period had no row lock (concurrent double-credit)
--      and would roll into an already-rolled next period.
--
-- INTEGRITY
--  K10 verify_and_anchor never re-checked prior anchors: a table owner could
--      rewrite a ≥1000-row suffix or truncate the head and the daily job
--      stayed green. It now asserts the last anchor still holds and alarms
--      when the chain SHRINKS; manager alerts use _notify_tenant_managers
--      (the auth-context variant that actually works under cron).
--  K11 Once-resolved exceptions re-opened forever on every sweep for types
--      without a stay-closed guard; the rule is now global in emit.
--  K12 Confirming a handed-off booking left its expiry nag open forever;
--      the state machine also refused handed_off→cancelled_by_clinic and a
--      day-8 confirmation of an expired handoff.

-- ---------------------------------------------------------------------------
-- K1: secrets readable only by admins (writes were already admin-gated)
-- ---------------------------------------------------------------------------
drop policy if exists webhook_endpoints_read on public.webhook_endpoints;
drop policy if exists api_clients_read on public.api_clients;

-- ---------------------------------------------------------------------------
-- K2: the freeze trigger, airtight
-- ---------------------------------------------------------------------------
create or replace function public.tg_sil_recon_lines_freeze()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_status text;
begin
  -- The OLD row's reconciliation decides (an UPDATE repointing
  -- reconciliation_id must not pick its own judge); INSERT uses NEW.
  select status into v_status from public.sil_reconciliations
   where id = case when tg_op = 'INSERT' then new.reconciliation_id
                   else old.reconciliation_id end;
  if v_status = 'claimed' then
    -- The ONLY permitted write on claimed history: a claim_id back-fill where
    -- every other column is byte-identical.
    if tg_op = 'UPDATE'
       and (to_jsonb(new) - 'claim_id') = (to_jsonb(old) - 'claim_id') then
      return new;
    end if;
    raise exception 'this reconciliation has been claimed — its lines are frozen (no inserts, edits or deletes)'
      using errcode = '42501';
  end if;
  -- An UPDATE moving a line INTO a claimed reconciliation is also refused.
  if tg_op = 'UPDATE' and new.reconciliation_id is distinct from old.reconciliation_id then
    select status into v_status from public.sil_reconciliations where id = new.reconciliation_id;
    if v_status = 'claimed' then
      raise exception 'cannot move a line into a claimed reconciliation' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists trg_sil_recon_lines_freeze on public.sil_reconciliation_lines;
create trigger trg_sil_recon_lines_freeze
  before insert or update or delete on public.sil_reconciliation_lines
  for each row execute function public.tg_sil_recon_lines_freeze();

-- ---------------------------------------------------------------------------
-- K3: a claim that was ever submitted keeps its 7 years, whatever its status
-- ---------------------------------------------------------------------------
create or replace function public.tg_claims_retention_delete()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if coalesce(current_setting('app.retention_destruction', true), '') = 'on' then
    return old;
  end if;
  -- 'draft' alone is not enough: submission evidence (reference, submitted_at,
  -- a payment outcome, a stamped funding period) pins retention even if the
  -- status was regressed to draft afterwards.
  if old.status = 'draft'
     and old.claim_reference is null
     and old.submitted_at is null
     and old.payment_status is null then
    return old;
  end if;
  raise exception 'submitted claims carry a 7-year statutory retention period — they cannot be deleted'
    using errcode = '42501';
end $$;

-- ---------------------------------------------------------------------------
-- K4 + K11: emit requires staff; once closed, an exception stays closed
-- ---------------------------------------------------------------------------
create or replace function public.emit_ops_exception(
  _tenant uuid,
  _type text,
  _severity text,
  _cause text,
  _source_table text,
  _source_id text,
  _entities jsonb default '[]'::jsonb,
  _impact jsonb default '{}'::jsonb,
  _deadline timestamptz default null,
  _group_key text default null,
  _actions jsonb default '[]'::jsonb,
  _rule_id text default null,
  _rule_version integer default null
)
returns uuid
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is not null then
    if not public.has_role(v_uid, 'platform_admin'::public.app_role)
       and _tenant is distinct from public.get_user_tenant_id(v_uid) then
      raise exception 'cannot emit an exception for another organisation' using errcode = '42501';
    end if;
    -- Portal personas (participant/family) must not inject cards into the
    -- admin queue — or trigger outbound webhooks carrying their text.
    if not public.is_tenant_staff(v_uid) then
      raise exception 'only staff can emit operational exceptions' using errcode = '42501';
    end if;
  end if;

  -- Once a human closed this exact situation, automation never re-opens it;
  -- a genuinely new situation has a new source (or a human re-opens by hand).
  if exists (select 1 from public.ops_exceptions
              where tenant_id = _tenant and type = _type
                and source_table = _source_table and source_id = _source_id
                and status in ('resolved', 'dismissed')) then
    return null;
  end if;

  insert into public.ops_exceptions
    (tenant_id, type, severity, cause, source_table, source_id,
     entities, impact, deadline, group_key, actions, rule_id, rule_version)
  values
    (_tenant, _type, _severity, _cause, _source_table, _source_id,
     coalesce(_entities, '[]'::jsonb), coalesce(_impact, '{}'::jsonb),
     _deadline, _group_key, coalesce(_actions, '[]'::jsonb), _rule_id, _rule_version)
  on conflict (tenant_id, type, source_table, source_id) where status = 'open'
  do update set cause = excluded.cause,
                impact = excluded.impact,
                deadline = excluded.deadline,
                group_key = excluded.group_key,
                actions = excluded.actions,
                updated_at = now()
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- K5: the hard floor moves to the ROW; the RPCs carry a transaction flag
-- ---------------------------------------------------------------------------
create or replace function public.tg_ops_exceptions_resolution_floor()
returns trigger language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
declare v_mode text := coalesce(current_setting('app.ops_resolution', true), '');
begin
  if old.status = 'open' and new.status in ('resolved', 'dismissed') then
    if old.severity = 'statutory' and v_mode <> 'single' then
      raise exception 'statutory exceptions resolve one at a time through the inbox — never in bulk, never by direct update'
        using errcode = '42501';
    end if;
    if v_mode not in ('single', 'group', 'system') then
      raise exception 'exceptions resolve through the inbox actions, not by direct update'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_ops_exceptions_resolution_floor on public.ops_exceptions;
create trigger trg_ops_exceptions_resolution_floor
  before update on public.ops_exceptions
  for each row execute function public.tg_ops_exceptions_resolution_floor();

create or replace function public.resolve_ops_exception(
  _exception uuid, _action text, _note text default null
)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  e public.ops_exceptions;
begin
  select * into e from public.ops_exceptions where id = _exception;
  if e.id is null then raise exception 'exception not found' using errcode = 'P0002'; end if;
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and e.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'exception belongs to another organisation' using errcode = '42501';
  end if;
  if v_uid is not null and not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can resolve exceptions' using errcode = '42501';
  end if;
  if e.status <> 'open' then
    return jsonb_build_object('resolved', 0, 'reason', 'not_open');
  end if;

  perform set_config('app.ops_resolution', 'single', true);
  update public.ops_exceptions
     set status = case when _action = 'dismiss' then 'dismissed' else 'resolved' end,
         resolution_action = _action, resolution_note = _note,
         resolved_by = v_uid, resolved_at = now(), updated_at = now()
   where id = _exception;
  perform set_config('app.ops_resolution', '', true);

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (e.tenant_id, v_uid, 'ops_exception_resolved', 'ops_exceptions', e.id,
            jsonb_build_object('type', e.type, 'severity', e.severity, 'action', _action));
  exception when others then null;
  end;
  return jsonb_build_object('resolved', 1);
end $$;

create or replace function public.resolve_ops_exception_group(
  _group_key text, _action text, _note text default null
)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_n int;
begin
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_uid is null then
    raise exception 'group resolution is a human commit — no service path' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can resolve exceptions' using errcode = '42501';
  end if;

  -- The row trigger enforces the statutory floor per row (closing the TOCTOU
  -- between this check and the update); the pre-check stays for a clean error.
  if exists (select 1 from public.ops_exceptions
              where tenant_id = v_tenant and group_key = _group_key
                and status = 'open' and severity = 'statutory') then
    raise exception 'statutory exceptions must be resolved individually — bulk actions are cause-level only for money and operational items';
  end if;

  perform set_config('app.ops_resolution', 'group', true);
  update public.ops_exceptions
     set status = case when _action = 'dismiss' then 'dismissed' else 'resolved' end,
         resolution_action = _action, resolution_note = _note,
         resolved_by = v_uid, resolved_at = now(), updated_at = now()
   where tenant_id = v_tenant and group_key = _group_key and status = 'open';
  get diagnostics v_n = row_count;
  perform set_config('app.ops_resolution', '', true);

  if v_n > 0 then
    begin
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (v_tenant, v_uid, 'ops_exception_group_resolved', 'ops_exceptions', null,
              jsonb_build_object('group_key', _group_key, 'action', _action, 'count', v_n));
    exception when others then null;
    end;
  end if;
  return jsonb_build_object('resolved', v_n, 'group_key', _group_key);
end $$;

-- System-side self-resolutions (the fill-supersession trigger, sweep expiry)
-- carry the 'system' flag.
create or replace function public.tg_supersede_cancellation_pay()
returns trigger
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  p public.cancellation_pay_items;
  v_new_start timestamptz;
  v_new_end timestamptz;
begin
  if new.employee_id is null or coalesce(new.status, '') = 'cancelled' then
    return new;
  end if;
  -- K8: compare on TIMESTAMPS with overnight normalisation — a 22:00→06:00
  -- freed window spans midnight, and raw time-column comparison can never
  -- match it (every cancelled sleepover was double-paid).
  v_new_start := new.shift_date + new.start_time;
  v_new_end   := new.shift_date + new.end_time
                 + case when new.end_time <= new.start_time then interval '1 day' else interval '0' end;
  select * into p
    from public.cancellation_pay_items cpi
   where cpi.tenant_id = new.tenant_id
     and cpi.employee_id = new.employee_id
     and cpi.status = 'pending'
     and cpi.shift_date between new.shift_date - 1 and new.shift_date + 1
     and (cpi.shift_date + cpi.window_start) < v_new_end
     and (cpi.shift_date + cpi.window_end
          + case when cpi.window_end <= cpi.window_start then interval '1 day' else interval '0' end)
         > v_new_start
   limit 1;
  if p.id is null then return new; end if;

  update public.cancellation_pay_items
     set status = 'superseded', fill_shift_id = new.id, updated_at = now()
   where id = p.id and status = 'pending';
  if not found then return new; end if;  -- raced: payroll already paid it
  update public.shift_cancellations
     set fill_shift_id = new.id, superseded_at = now()
   where pay_item_id = p.id;
  perform set_config('app.ops_resolution', 'system', true);
  update public.ops_exceptions
     set status = 'resolved', resolution_action = 'fill_shift_accepted',
         resolution_note = 'a fill shift covering the window superseded the pay item',
         resolved_at = now(), updated_at = now()
   where tenant_id = new.tenant_id and type = 'cancellation_payable'
     and source_table = 'cancellation_pay_items' and source_id = p.id::text
     and status = 'open';
  perform set_config('app.ops_resolution', '', true);

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (new.tenant_id, auth.uid(), 'cancellation_pay_superseded', 'cancellation_pay_items', p.id,
            jsonb_build_object('fill_shift_id', new.id, 'cancelled_shift_id', p.shift_id,
                               'hours_no_longer_payable', p.hours));
  exception when others then null;
  end;
  return new;
end $$;

drop trigger if exists trg_supersede_cancellation_pay on public.client_shifts;
create trigger trg_supersede_cancellation_pay
  after insert or update of employee_id, shift_date, start_time, end_time on public.client_shifts
  for each row execute function public.tg_supersede_cancellation_pay();

-- ---------------------------------------------------------------------------
-- K6: revocation is immediate; unknown clients cost the same crypt
-- ---------------------------------------------------------------------------
create or replace function public.resolve_api_token(_token text)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog', 'extensions'
as $$
declare
  t public.api_access_tokens;
begin
  select at.* into t
    from public.api_access_tokens at
    join public.api_clients c on c.id = at.api_client_id
   where at.token_hash = encode(digest(_token, 'sha256'), 'hex')
     and at.expires_at > now()
     and c.revoked_at is null;   -- revoking the client kills live tokens too
  if t.id is null then return null; end if;
  return jsonb_build_object('tenant_id', t.tenant_id, 'api_client_id', t.api_client_id,
                            'scopes', t.scopes, 'sandbox', t.is_sandbox);
end $$;

create or replace function public.issue_api_token(_client_id text, _client_secret text)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog', 'extensions'
as $$
declare
  c public.api_clients;
  v_token text := 'pat_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_ok boolean := false;
begin
  select * into c from public.api_clients where client_id = _client_id;
  if c.id is not null then
    v_ok := (c.revoked_at is null and c.secret_hash = crypt(_client_secret, c.secret_hash));
  else
    -- Constant work for unknown clients: the bcrypt runs either way, so the
    -- response time never says whether the client_id exists.
    perform crypt(_client_secret, gen_salt('bf'));
  end if;
  if not v_ok then
    return jsonb_build_object('error', 'invalid_client');
  end if;

  delete from public.api_access_tokens
   where api_client_id = c.id and expires_at < now();

  insert into public.api_access_tokens (tenant_id, api_client_id, token_hash, scopes, is_sandbox, expires_at)
  values (c.tenant_id, c.id, encode(digest(v_token, 'sha256'), 'hex'), c.scopes, c.is_sandbox,
          now() + interval '1 hour');
  update public.api_clients set last_used_at = now() where id = c.id;

  return jsonb_build_object('access_token', v_token, 'token_type', 'Bearer',
                            'expires_in', 3600, 'scope', array_to_string(c.scopes, ' '),
                            'sandbox', c.is_sandbox);
end $$;

-- ---------------------------------------------------------------------------
-- K7: tenant guards + search_path pins
-- ---------------------------------------------------------------------------
create or replace function public.ops_policy_rule_for(_tenant uuid, _rule text)
returns public.ops_policy_rules
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  r public.ops_policy_rules;
begin
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and _tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not your policy configuration' using errcode = '42501';
  end if;
  select * into r from public.ops_policy_rules where tenant_id = _tenant and rule_id = _rule;
  if not found then
    r.tenant_id := _tenant;
    r.rule_id := _rule;
    r.enabled := (_rule = 'CANC-01');
    r.version := 1;
    r.params := case _rule
      when 'TS-01' then '{"tolerance_minutes": 15, "geofence_required": false}'::jsonb
      when 'CANC-01' then '{"worker_pay_window_hours": 48}'::jsonb
      else '{}'::jsonb end;
  end if;
  return r;
end $$;

create or replace function public.verify_audit_chain(_tenant uuid, _last_n integer default 1000)
returns jsonb
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  r record;
  v_prev text := null;
  v_first_seq bigint := null;
  v_break bigint := null;
  v_checked int := 0;
  v_unhashed bigint;
begin
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and _tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not your audit chain' using errcode = '42501';
  end if;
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
      v_prev := r.prev_hash;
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

alter function public.statutory_rollover_allowed(date) set search_path = '';
alter function public.adm_register_defaults() set search_path = '';

-- ---------------------------------------------------------------------------
-- K9: rollover under lock, and never into an already-rolled period
-- ---------------------------------------------------------------------------
create or replace function public.rollover_funding_period(_period uuid)
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  p public.funding_periods;
  nxt public.funding_periods;
  v_spent numeric := 0; v_commit numeric := 0;
  v_remaining numeric;
begin
  -- FOR UPDATE: two concurrent calls must not both read rolled_over_at IS
  -- NULL and both credit the remainder (double-credit).
  select * into p from public.funding_periods where id = _period for update;
  if p.id is null then
    raise exception 'funding period not found' using errcode = 'P0002';
  end if;
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and p.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'funding period belongs to another organisation' using errcode = '42501';
  end if;
  if v_uid is not null and not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can roll over a funding period' using errcode = '42501';
  end if;
  if not public.statutory_rollover_allowed(current_date) then
    raise exception 'Fund rollover ended on 1 Feb 2027 under Act No. 66 of 2026 — unspent tranche funds no longer carry forward.';
  end if;
  if p.period_end >= current_date then
    raise exception 'this period has not ended yet (ends %) — rollover applies to finished tranches', p.period_end;
  end if;
  if p.rolled_over_at is not null then
    raise exception 'this period was already rolled over on %', p.rolled_over_at::date;
  end if;

  select * into nxt from public.funding_periods
   where care_plan_id = p.care_plan_id and sequence = p.sequence + 1
   for update;
  if nxt.id is null then
    raise exception 'no next period in this plan to roll into — rollover never crosses plans';
  end if;
  if nxt.rolled_over_at is not null then
    raise exception 'the next period has already been rolled over itself — rolling into it would strand the money; resolve manually';
  end if;

  select
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'debit'), 0),
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'commit'), 0)
  into v_spent, v_commit
  from public.budget_ledger bl
  join public.funding_buckets fb on fb.id = bl.funding_bucket_id
  left join public.client_shifts cs on cs.id = bl.shift_id
  where fb.care_plan_id = p.care_plan_id
    and bl.tenant_id = p.tenant_id
    and coalesce(cs.shift_date, bl.created_at::date) between p.period_start and p.period_end;

  v_remaining := (p.released_amount + p.carryover_in) - v_spent - greatest(0, v_commit - v_spent);
  if v_remaining <= 0 then
    update public.funding_periods set rolled_over_at = now()
     where id = p.id and rolled_over_at is null;
    return jsonb_build_object('rolled', 0, 'reason', 'nothing_remaining', 'remaining', v_remaining);
  end if;

  update public.funding_periods set rolled_over_at = now()
   where id = p.id and rolled_over_at is null;
  if not found then
    raise exception 'this period was rolled over concurrently — nothing was double-credited';
  end if;
  update public.funding_periods set carryover_in = carryover_in + v_remaining where id = nxt.id;

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (p.tenant_id, v_uid, 'funding_period_rolled_over', 'funding_periods', p.id,
            jsonb_build_object('amount', v_remaining, 'into_period', nxt.id, 'into_sequence', nxt.sequence));
  exception when others then null;
  end;

  return jsonb_build_object('rolled', v_remaining, 'into_sequence', nxt.sequence);
end $$;

-- ---------------------------------------------------------------------------
-- K10: the anchor is now CHECKED, not just written
-- ---------------------------------------------------------------------------
create or replace function public.verify_and_anchor_audit_chains()
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog' as $$
declare
  rec record; v_res jsonb; v_anchored int := 0; v_breaks int := 0;
  v_last record; v_anchor_ok boolean;
begin
  for rec in
    select tenant_id, max(chain_seq) as head_seq, count(*) as n
      from public.audit_logs where chain_seq is not null group by tenant_id
  loop
    v_res := public.verify_audit_chain(rec.tenant_id, 1000);
    v_anchor_ok := true;

    -- Cross-check the LAST anchor: the row it pinned must still exist with
    -- the same hash, and the chain must not have SHRUNK below it. This is
    -- what catches a table owner who rewrote a full suffix or truncated the
    -- head — the two evasions a tail replay alone cannot see.
    select head_seq, head_hash into v_last
      from public.audit_chain_anchors
     where tenant_id = rec.tenant_id
     order by anchored_at desc limit 1;
    if v_last.head_seq is not null then
      if rec.head_seq < v_last.head_seq then
        v_anchor_ok := false;  -- the chain got SHORTER
      elsif not exists (select 1 from public.audit_logs
                         where tenant_id = rec.tenant_id
                           and chain_seq = v_last.head_seq
                           and entry_hash = v_last.head_hash) then
        v_anchor_ok := false;  -- the anchored row was rewritten
      end if;
    end if;

    insert into public.audit_chain_anchors
      (tenant_id, head_seq, head_hash, hashed_entries, unhashed_entries, verified_ok, first_break_seq)
    select rec.tenant_id, rec.head_seq,
           (select entry_hash from public.audit_logs
             where tenant_id = rec.tenant_id and chain_seq = rec.head_seq),
           rec.n, coalesce((v_res->>'unhashed_after_genesis')::bigint, 0),
           (v_res->>'ok')::boolean and v_anchor_ok,
           nullif(v_res->>'first_break_seq', '')::bigint;
    v_anchored := v_anchored + 1;

    if not ((v_res->>'ok')::boolean and v_anchor_ok) then
      v_breaks := v_breaks + 1;
      perform public.emit_ops_exception(
        rec.tenant_id, 'audit_chain_break', 'statutory',
        case when not v_anchor_ok
             then 'AUDIT CHAIN ANCHOR MISMATCH — the chain shrank or a previously-anchored entry was rewritten. Treat as a security incident.'
             else format('AUDIT CHAIN BREAK at seq %s — the audit log shows signs of tampering or corruption. Treat as a security incident.',
                         v_res->>'first_break_seq') end,
        'audit_logs', rec.tenant_id::text || ':' || coalesce(v_res->>'first_break_seq', 'anchor'),
        '[]'::jsonb, '{}'::jsonb, now(), null,
        jsonb_build_array(jsonb_build_object('key', 'investigate', 'label', 'Open a security incident', 'suggested', true)),
        'AUDIT-CHAIN', 2);
      begin
        -- The variant that works with no auth context (cron).
        perform public._notify_tenant_managers(
          rec.tenant_id,
          'Audit chain integrity failure',
          'The tamper-evidence check on the audit log failed. This is treated as a security incident — contact support immediately.',
          'error', '/ops-inbox');
      exception when others then null;
      end;
    end if;
  end loop;
  return jsonb_build_object('anchored', v_anchored, 'breaks', v_breaks, 'run_at', now());
end $$;

-- ---------------------------------------------------------------------------
-- K12: bookings lifecycle — nags close on confirmation; late outcomes exist
-- ---------------------------------------------------------------------------
create or replace function public.tg_clinical_appt_state()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'UPDATE' and new.state is distinct from old.state then
    if not (
      (old.state = 'draft'         and new.state in ('handed_off','confirmed','expired')) or
      (old.state = 'handed_off'    and new.state in ('confirmed','expired','draft','cancelled_by_clinic')) or
      (old.state = 'expired'       and new.state in ('confirmed')) or   -- a day-8 "actually it was booked"
      (old.state = 'confirmed'     and new.state in ('cancelled_by_clinic','completed'))
    ) then
      raise exception 'illegal appointment transition % -> %', old.state, new.state
        using errcode = '22023';
    end if;
    if new.state = 'handed_off' and new.handed_off_at is null then new.handed_off_at := now(); end if;
    if new.state = 'confirmed' and new.confirmed_at is null then new.confirmed_at := now(); end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

create or replace function public.tg_clinical_appt_close_nag()
returns trigger
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if old.state = 'handed_off' and new.state is distinct from 'handed_off' then
    perform set_config('app.ops_resolution', 'system', true);
    update public.ops_exceptions
       set status = 'superseded',
           resolution_note = format('handoff left the nagging state (now %s)', new.state),
           resolved_at = now(), updated_at = now()
     where tenant_id = new.tenant_id and type = 'handoff_expiring'
       and source_table = 'clinical_appointments' and source_id = new.id::text
       and status = 'open';
    perform set_config('app.ops_resolution', '', true);
  end if;
  return new;
end $$;

drop trigger if exists trg_clinical_appt_close_nag on public.clinical_appointments;
create trigger trg_clinical_appt_close_nag
  after update on public.clinical_appointments
  for each row execute function public.tg_clinical_appt_close_nag();

-- ---------------------------------------------------------------------------
-- K14: atomic failure counting for the webhook circuit breaker. The worker
-- read consecutive_failures once per batch, so 25 failures in one run moved
-- the counter by 1 and the 10-failure breaker took ~10 cron cycles.
-- ---------------------------------------------------------------------------
create or replace function public.bump_webhook_failures(_endpoint uuid)
returns integer
language sql
security definer set search_path to 'public', 'pg_catalog' as $$
  update public.webhook_endpoints
     set consecutive_failures = consecutive_failures + 1
   where id = _endpoint
  returning consecutive_failures;
$$;
revoke all on function public.bump_webhook_failures(uuid) from public, anon, authenticated;
grant execute on function public.bump_webhook_failures(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- K13: BSP clocks follow a CORRECTED engagement date (C3 bug found by the
-- regression re-run). The old body took least(old, computed), so the statutory
-- interim/comprehensive dues could only ever move EARLIER — a corrected
-- engagement date left stale deadlines. Now: any engagement change recomputes
-- outright; manual edits of the due columns may still only TIGHTEN.
-- ---------------------------------------------------------------------------
create or replace function public.tg_bsp_clocks()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_interim date; v_comp date;
begin
  v_interim := (new.engaged_on + interval '1 month')::date;
  v_comp    := (new.engaged_on + interval '6 months')::date;
  if tg_op = 'INSERT' or new.engaged_on is distinct from old.engaged_on then
    -- The engagement date is the statutory anchor: a change RESETS both clocks.
    new.interim_due       := v_interim;
    new.comprehensive_due := v_comp;
  else
    -- A manual due edit can bring a deadline forward, never push it past the
    -- statutory clock.
    new.interim_due       := least(coalesce(new.interim_due, v_interim), v_interim);
    new.comprehensive_due := least(coalesce(new.comprehensive_due, v_comp), v_comp);
  end if;
  new.updated_at := now();
  return new;
end $$;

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
begin
  if exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
              where c.relname in ('webhook_endpoints', 'api_clients')
                and p.polname like '%\_read') then
    raise exception 'K1: the broad read policies are still present';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'sil_reconciliation_lines'
                    and t.tgname = 'trg_sil_recon_lines_freeze'
                    and t.tgtype::int & 4 = 4) then  -- fires on INSERT
    raise exception 'K2: the freeze trigger does not cover INSERT';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'ops_exceptions' and t.tgname = 'trg_ops_exceptions_resolution_floor') then
    raise exception 'K5: the row-level floor trigger is missing';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'resolve_api_token'
                    and pg_get_functiondef(p.oid) like '%revoked_at is null%') then
    raise exception 'K6: resolve_api_token still ignores revocation';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'verify_and_anchor_audit_chains'
                    and pg_get_functiondef(p.oid) like '%the chain got SHORTER%') then
    raise exception 'K10: the anchor cross-check is missing';
  end if;
end $$;
