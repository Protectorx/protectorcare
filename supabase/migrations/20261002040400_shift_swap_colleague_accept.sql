-- Shift swaps, round 2 (owner decisions on PR #44):
--   * "Should the named colleague accept a swap before the manager sees it? Yes."
--   * "Should swap outcomes also go by SMS and push, in-app notice."
--
-- Flow: the worker asks (pending_colleague) → the named colleague accepts or declines on their phone
-- (Work › Roster) → an accepted request goes to the managers (pending_manager) → approved / declined.
-- A colleague's decline (colleague_declined) or the requester's cancel (cancelled) ends it. Managers
-- never see a request the colleague hasn't accepted. Eligibility (both shifts still swappable, leave,
-- clashes, compliance) is re-checked when the colleague accepts and again when the manager approves.
-- The colleague still never sees the requester's client: the phone list carries day and time only.
--
-- Outcomes (colleague accepted / declined, manager approved / declined) reach the workers by:
--   * in-app notice — a notifications row for a worker with an app login, and the phone's Roster list
--     (worker_mobile_get_swaps) for every worker;
--   * SMS — a shift_swap_notices row per worker, sent by the shift-swap-sms edge function through
--     send-sms (Twilio): the tenant's STOP list, rate limit, idempotency and sms_logs all apply. A
--     worker with no mobile number, or who turned swap texts off (notification_preferences
--     shift_swap / sms), gets a 'no_contact' / 'suppressed' row instead, so nothing reads as sent that
--     wasn't. Twilio missing or failing leaves the row 'pending' (retried, at most 3 attempts) then
--     'failed', with the reason, shown to managers on Roster builder.
--   * push — NOT built: the worker app has no push channel (no web-push subscriptions, no service
--     worker — src/main.tsx unregisters any; no native app tokens). Recorded on PR #44.

-- ── statuses ────────────────────────────────────────────────────────────────────────────────────
alter table public.shift_swap_requests drop constraint if exists shift_swap_requests_status_check;
update public.shift_swap_requests set status = 'pending_manager' where status = 'pending';
alter table public.shift_swap_requests
  alter column status set default 'pending_colleague',
  add column if not exists colleague_answered_at timestamptz,
  add column if not exists colleague_reason text;
alter table public.shift_swap_requests add constraint shift_swap_requests_status_check
  check (status in ('pending_colleague', 'pending_manager', 'approved', 'declined', 'colleague_declined', 'cancelled'));

drop index if exists public.shift_swap_one_pending_per_shift;
drop index if exists public.shift_swap_one_pending_per_return;
drop index if exists public.shift_swap_tenant_pending;
create unique index if not exists shift_swap_one_open_per_shift on public.shift_swap_requests (shift_id)
  where status in ('pending_colleague', 'pending_manager');
create unique index if not exists shift_swap_one_open_per_return on public.shift_swap_requests (return_shift_id)
  where status in ('pending_colleague', 'pending_manager') and return_shift_id is not null;
create index if not exists shift_swap_tenant_open on public.shift_swap_requests (tenant_id, created_at desc)
  where status in ('pending_colleague', 'pending_manager');

-- ── outcome notices (in-app + SMS), one row per request, event, worker and channel ──────────────
create table if not exists public.shift_swap_notices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  request_id uuid not null references public.shift_swap_requests(id) on delete cascade,
  event text not null check (event in ('colleague_accepted', 'colleague_declined', 'approved', 'declined')),
  employee_id uuid not null references public.employees(id) on delete cascade,
  user_id uuid,
  channel text not null check (channel in ('in_app', 'sms')),
  recipient text,
  message text not null,
  status text not null check (status in ('sent', 'pending', 'failed', 'suppressed', 'no_contact')),
  detail text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (request_id, event, employee_id, channel)
);
create index if not exists shift_swap_notices_pending on public.shift_swap_notices (created_at) where status = 'pending';
create index if not exists shift_swap_notices_tenant on public.shift_swap_notices (tenant_id, created_at desc);
comment on table public.shift_swap_notices is
  'How each shift-swap outcome reached each worker: in_app (notifications row) and sms (sent by the shift-swap-sms edge function through send-sms). Written only by the swap functions and the edge function (service role). There is no push channel for the worker app.';

alter table public.shift_swap_notices enable row level security;
drop policy if exists shift_swap_notices_staff_read on public.shift_swap_notices;
create policy shift_swap_notices_staff_read on public.shift_swap_notices for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.shift_swap_notices from anon, authenticated;
grant select on public.shift_swap_notices to authenticated;
grant all on public.shift_swap_notices to service_role;

select public._attach_auditor_write_block();

-- Tell one worker about an outcome: in-app notice and a queued SMS, each recorded truthfully.
create or replace function public._swap_notify(_request uuid, _event text, _employee uuid, _title text, _msg text, _type text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r public.shift_swap_requests; e record; v_tenant_name text; v_sms text; v_status text; v_detail text;
begin
  select * into r from public.shift_swap_requests where id = _request;
  select id, user_id, nullif(btrim(phone), '') as phone into e from public.employees where id = _employee;
  if r.id is null or e.id is null then return; end if;

  if e.user_id is not null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (r.tenant_id, e.user_id, _title, _msg, _type, null);
    v_status := 'sent'; v_detail := null;
  else
    v_status := 'no_contact'; v_detail := 'no app login — shown on the phone roster only';
  end if;
  insert into public.shift_swap_notices (tenant_id, request_id, event, employee_id, user_id, channel, message, status, detail)
  values (r.tenant_id, r.id, _event, e.id, e.user_id, 'in_app', _msg, v_status, v_detail)
  on conflict (request_id, event, employee_id, channel) do nothing;

  select name into v_tenant_name from public.tenants where id = r.tenant_id;
  v_sms := left(coalesce(v_tenant_name, 'ProtectorCare') || ': ' || _msg || ' Reply STOP to opt out.', 480);
  if e.user_id is not null and exists (select 1 from public.notification_preferences p where p.user_id = e.user_id
                                        and p.event_type = 'shift_swap' and p.channel = 'sms' and not p.is_enabled) then
    v_status := 'suppressed'; v_detail := 'worker turned shift-swap texts off';
  elsif e.phone is null then
    v_status := 'no_contact'; v_detail := 'no mobile number on the worker''s file';
  else
    -- send-sms re-checks the tenant's STOP list (sms_suppression) at send time.
    v_status := 'pending'; v_detail := null;
  end if;
  insert into public.shift_swap_notices (tenant_id, request_id, event, employee_id, user_id, channel, recipient, message, status, detail)
  values (r.tenant_id, r.id, _event, e.id, e.user_id, 'sms', e.phone, v_sms, v_status, v_detail)
  on conflict (request_id, event, employee_id, channel) do nothing;
end $$;
revoke all on function public._swap_notify(uuid, text, uuid, text, text, text) from public, anon, authenticated;

-- Hand pending texts to the edge function now (best effort; the cron below retries). Only when the
-- vault holds the project URL and service key — never a guessed URL.
create or replace function public._kick_shift_swap_sms()
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_url text; v_key text;
begin
  if not exists (select 1 from public.shift_swap_notices where channel = 'sms' and status = 'pending' and attempts < 3) then return; end if;
  if not exists (select 1 from pg_namespace where nspname = 'net') then return; end if;
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url' limit 1;
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key' limit 1;
    if v_url is null or v_key is null then return; end if;
    perform net.http_post(url := v_url || '/functions/v1/shift-swap-sms',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := jsonb_build_object('source', 'swap'), timeout_milliseconds := 60000);
  exception when others then
    raise warning '[_kick_shift_swap_sms] could not call shift-swap-sms: %', sqlerrm;
  end;
end $$;
revoke all on function public._kick_shift_swap_sms() from public, anon, authenticated;
grant execute on function public._kick_shift_swap_sms() to service_role;

-- The edge function's side: claim pending texts, then record each outcome.
create or replace function public.shift_swap_pending_sms(_limit integer default 50)
returns table (id uuid, tenant_id uuid, recipient text, message text, attempts integer)
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  return query
  update public.shift_swap_notices n
     set attempts = n.attempts + 1, updated_at = now()
   where n.id in (select n2.id from public.shift_swap_notices n2
                   where n2.channel = 'sms' and n2.status = 'pending' and n2.attempts < 3
                   order by n2.created_at limit greatest(1, least(coalesce(_limit, 50), 200))
                   for update skip locked)
  returning n.id, n.tenant_id, n.recipient, n.message, n.attempts;
end $$;
revoke all on function public.shift_swap_pending_sms(integer) from public, anon, authenticated;
grant execute on function public.shift_swap_pending_sms(integer) to service_role;

create or replace function public.record_shift_swap_sms(_id uuid, _status text, _detail text default null)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if _status not in ('sent', 'failed', 'suppressed', 'pending') then
    raise exception 'record_shift_swap_sms: invalid status %', _status using errcode = '22023';
  end if;
  update public.shift_swap_notices
     set status = case when _status = 'pending' and attempts >= 3 then 'failed' else _status end,
         detail = left(_detail, 500), updated_at = now()
   where id = _id and channel = 'sms';
  if not found then raise exception 'record_shift_swap_sms: notice % not found', _id using errcode = 'P0002'; end if;
end $$;
revoke all on function public.record_shift_swap_sms(uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_shift_swap_sms(uuid, text, text) to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'shift-swap-sms') then perform cron.unschedule('shift-swap-sms'); end if;
    perform cron.schedule('shift-swap-sms', '*/10 * * * *', 'select public._kick_shift_swap_sms();');
  end if;
end $$;

-- ── request: goes to the colleague first ────────────────────────────────────────────────────────
create or replace function public.worker_mobile_request_swap(
  _session_token text, _shift_id uuid, _target_employee_id uuid, _return_shift_id uuid default null, _note text default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_req text; v_tgt_user uuid; v_block text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not public._swap_shift_ok(_session.employee_id, _shift_id, _session.tenant_id) then raise exception 'shift_not_swappable'; end if;
  if _target_employee_id is null or _target_employee_id = _session.employee_id
     or not exists (select 1 from public.employees e where e.id = _target_employee_id and e.tenant_id = _session.tenant_id
                     and coalesce(e.is_active, true) and e.deleted_at is null) then
    raise exception 'colleague_not_found';
  end if;
  if _return_shift_id is not null and not public._swap_shift_ok(_target_employee_id, _return_shift_id, _session.tenant_id) then
    raise exception 'return_shift_not_swappable';
  end if;
  if length(coalesce(_note, '')) > 500 then raise exception 'note_too_long'; end if;
  if exists (select 1 from public.shift_swap_requests r where r.status in ('pending_colleague', 'pending_manager')
              and (r.shift_id in (_shift_id, _return_shift_id) or r.return_shift_id in (_shift_id, _return_shift_id))) then
    raise exception 'swap_already_pending';
  end if;
  -- Refuse up front what acceptance or approval would refuse anyway.
  if public._swap_blocker(_target_employee_id, _shift_id, _return_shift_id) is not null then
    raise exception 'swap_blocked: that colleague isn''t available for this shift';
  end if;
  if _return_shift_id is not null then
    v_block := public._swap_blocker(_session.employee_id, _return_shift_id, _shift_id);
    if v_block is not null then raise exception 'swap_blocked: %', v_block; end if;
  end if;

  insert into public.shift_swap_requests (tenant_id, shift_id, requester_employee_id, target_employee_id, return_shift_id, note, status)
  values (_session.tenant_id, _shift_id, _session.employee_id, _target_employee_id, _return_shift_id, nullif(btrim(_note), ''), 'pending_colleague')
  returning id into v_id;

  select full_name into v_req from public.employees where id = _session.employee_id;
  select user_id into v_tgt_user from public.employees where id = _target_employee_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'shift_swap_requested',
          'shift_swap_request', v_id, jsonb_build_object('shift_id', _shift_id, 'target_employee_id', _target_employee_id,
          'return_shift_id', _return_shift_id, 'via', 'worker_mobile'));
  -- The colleague answers first; managers hear about it only once they accept.
  if v_tgt_user is not null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (_session.tenant_id, v_tgt_user, 'Shift swap request',
            coalesce(v_req, 'A colleague') || ' asked you to take ' || public._swap_shift_label(_shift_id)
              || coalesce(' in exchange for your ' || public._swap_shift_label(_return_shift_id), '')
              || '. Accept or decline in the worker app (Work › Roster).', 'info', null);
  end if;
  return v_id;
end $$;
revoke all on function public.worker_mobile_request_swap(text, uuid, uuid, uuid, text) from public;
grant execute on function public.worker_mobile_request_swap(text, uuid, uuid, uuid, text) to anon, authenticated;

-- ── the colleague answers ───────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_answer_swap(_session_token text, _request_id uuid, _accept boolean, _reason text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; r public.shift_swap_requests; v_block text; v_me text; v_label text; v_ret text; v_req_first text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _accept is null then raise exception 'answer_required'; end if;
  select * into r from public.shift_swap_requests where id = _request_id for update;
  if r.id is null or r.tenant_id <> _session.tenant_id or r.target_employee_id <> _session.employee_id then raise exception 'swap_not_found'; end if;
  if r.status <> 'pending_colleague' then raise exception 'swap_not_pending'; end if;
  if length(coalesce(_reason, '')) > 300 then raise exception 'reason_too_long'; end if;

  select full_name into v_me from public.employees where id = r.target_employee_id;
  select split_part(full_name, ' ', 1) into v_req_first from public.employees where id = r.requester_employee_id;
  v_label := public._swap_shift_label(r.shift_id);
  v_ret := public._swap_shift_label(r.return_shift_id);

  if _accept then
    -- Re-check now. The colleague learns only about their own side; why the requester can't take the
    -- return shift (their leave, compliance) is not theirs to know.
    perform 1 from public.client_shifts where id in (r.shift_id, r.return_shift_id) for update;
    if not public._swap_shift_ok(r.requester_employee_id, r.shift_id, r.tenant_id) then
      raise exception 'swap_blocked: the shift has changed since the request';
    end if;
    if r.return_shift_id is not null and not public._swap_shift_ok(r.target_employee_id, r.return_shift_id, r.tenant_id) then
      raise exception 'swap_blocked: your shift in return has changed since the request';
    end if;
    v_block := public._swap_blocker(r.target_employee_id, r.shift_id, r.return_shift_id);
    if v_block is not null then raise exception 'swap_blocked: %', v_block; end if;
    if r.return_shift_id is not null and public._swap_blocker(r.requester_employee_id, r.return_shift_id, r.shift_id) is not null then
      raise exception 'swap_blocked: % can no longer take your shift in return', coalesce(v_req_first, 'your colleague');
    end if;

    update public.shift_swap_requests set status = 'pending_manager', colleague_answered_at = now(),
           colleague_reason = nullif(btrim(_reason), ''), updated_at = now() where id = r.id;
    perform public._notify_tenant_managers(r.tenant_id, 'Shift swap to approve',
      (select full_name from public.employees where id = r.requester_employee_id) || ' and ' || coalesce(v_me, 'a colleague')
        || ' agreed that ' || coalesce(v_me, 'the colleague') || ' takes ' || v_label
        || coalesce(' in exchange for ' || v_ret, '') || ' — approve or decline on Roster builder.',
      'info', '/ops/roster');
    perform public._swap_notify(r.id, 'colleague_accepted', r.requester_employee_id, 'Shift swap accepted',
      coalesce(v_me, 'Your colleague') || ' accepted your swap for ' || v_label || coalesce(' (you take ' || v_ret || ')', '')
        || '. Your manager decides next — you keep the shift until then.', 'info');
  else
    update public.shift_swap_requests set status = 'colleague_declined', colleague_answered_at = now(),
           colleague_reason = nullif(btrim(_reason), ''), updated_at = now() where id = r.id;
    perform public._swap_notify(r.id, 'colleague_declined', r.requester_employee_id, 'Shift swap declined',
      coalesce(v_me, 'Your colleague') || ' can''t take ' || v_label
        || coalesce(' — ' || nullif(btrim(_reason), ''), '') || '. You keep the shift.', 'warning');
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, (select user_id from public.employees where id = r.target_employee_id),
          case when _accept then 'shift_swap_colleague_accepted' else 'shift_swap_colleague_declined' end,
          'shift_swap_request', r.id, jsonb_build_object('reason', nullif(btrim(_reason), ''), 'via', 'worker_mobile'));
  perform public._kick_shift_swap_sms();
  return jsonb_build_object('id', r.id, 'status', case when _accept then 'pending_manager' else 'colleague_declined' end);
end $$;
revoke all on function public.worker_mobile_answer_swap(text, uuid, boolean, text) from public;
grant execute on function public.worker_mobile_answer_swap(text, uuid, boolean, text) to anon, authenticated;

-- ── the requester withdraws (before the colleague answers, or before the manager decides) ───────
create or replace function public.worker_mobile_cancel_swap(_session_token text, _request_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; r public.shift_swap_requests; v_tgt_user uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select * into r from public.shift_swap_requests where id = _request_id for update;
  if r.id is null or r.requester_employee_id <> _session.employee_id then raise exception 'swap_not_found'; end if;
  if r.status not in ('pending_colleague', 'pending_manager') then raise exception 'swap_not_pending'; end if;
  update public.shift_swap_requests set status = 'cancelled', updated_at = now() where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, (select user_id from public.employees where id = r.requester_employee_id), 'shift_swap_cancelled',
          'shift_swap_request', r.id, jsonb_build_object('was', r.status));
  select user_id into v_tgt_user from public.employees where id = r.target_employee_id;
  if v_tgt_user is not null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (r.tenant_id, v_tgt_user, 'Shift swap withdrawn',
            coalesce((select full_name from public.employees where id = r.requester_employee_id), 'Your colleague')
              || ' withdrew the swap request for ' || public._swap_shift_label(r.shift_id) || '.', 'info', null);
  end if;
end $$;
revoke all on function public.worker_mobile_cancel_swap(text, uuid) from public;
grant execute on function public.worker_mobile_cancel_swap(text, uuid) to anon, authenticated;

-- ── the phone's list: requests I made and requests that name me (day and time only — no client) ──
create or replace function public.worker_mobile_get_swaps(_session_token text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'status', r.status, 'mine', r.requester_employee_id = _session.employee_id,
      'can_answer', r.target_employee_id = _session.employee_id and r.status = 'pending_colleague',
      'shift_id', r.shift_id, 'return_shift_id', r.return_shift_id,
      'shift', public._swap_shift_label(r.shift_id),
      'return_shift', public._swap_shift_label(r.return_shift_id),
      'other_name', case when r.requester_employee_id = _session.employee_id then t.full_name else q.full_name end,
      'note', r.note, 'colleague_reason', r.colleague_reason, 'decision_reason', r.decision_reason,
      'created_at', r.created_at, 'decided_at', r.decided_at)
      order by r.created_at desc)
    from (select * from public.shift_swap_requests x
           where x.tenant_id = _session.tenant_id
             and (x.requester_employee_id = _session.employee_id or x.target_employee_id = _session.employee_id)
             and (x.status in ('pending_colleague', 'pending_manager') or x.updated_at > now() - interval '30 days')
           order by x.created_at desc limit 50) r
    join public.employees q on q.id = r.requester_employee_id
    join public.employees t on t.id = r.target_employee_id), '[]'::jsonb);
end $$;
revoke all on function public.worker_mobile_get_swaps(text) from public;
grant execute on function public.worker_mobile_get_swaps(text) to anon, authenticated;

-- ── manager's list: accepted requests awaiting a decision ('pending'), or the last 14 days' outcomes
-- ('recent') with how each worker was told ─────────────────────────────────────────────────────
drop function if exists public.list_shift_swap_requests(text);
create or replace function public.list_shift_swap_requests(_status text default 'pending')
returns table(id uuid, status text, created_at timestamptz, requester text, target text,
              shift_id uuid, shift_label text, client_name text, return_shift_id uuid, return_label text, return_client text,
              note text, decision_reason text, blocker text, decided_at timestamptz, notices jsonb)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not allowed' using errcode = '42501'; end if;
  if _status is not null and _status not in ('pending', 'pending_manager', 'recent') then raise exception 'invalid_status'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return query
  select r.id, r.status, r.created_at, q.full_name, t.full_name,
         r.shift_id, public._swap_shift_label(r.shift_id), c1.name,
         r.return_shift_id, public._swap_shift_label(r.return_shift_id), c2.name,
         r.note, r.decision_reason,
         case when r.status = 'pending_manager' then coalesce(
           case when not public._swap_shift_ok(r.requester_employee_id, r.shift_id, r.tenant_id) then 'The shift has changed since the request' end,
           case when r.return_shift_id is not null and not public._swap_shift_ok(r.target_employee_id, r.return_shift_id, r.tenant_id) then 'The return shift has changed since the request' end,
           public._swap_blocker(r.target_employee_id, r.shift_id, r.return_shift_id),
           case when r.return_shift_id is not null then public._swap_blocker(r.requester_employee_id, r.return_shift_id, r.shift_id) end) end,
         r.decided_at,
         coalesce((select jsonb_agg(jsonb_build_object('event', n.event, 'worker', e.full_name, 'channel', n.channel,
                                                       'status', n.status, 'detail', n.detail, 'at', n.updated_at)
                                    order by n.created_at, e.full_name, n.channel)
                     from public.shift_swap_notices n join public.employees e on e.id = n.employee_id
                    where n.request_id = r.id), '[]'::jsonb)
    from public.shift_swap_requests r
    join public.employees q on q.id = r.requester_employee_id
    join public.employees t on t.id = r.target_employee_id
    join public.client_shifts s1 on s1.id = r.shift_id
    left join public.clients c1 on c1.id = s1.client_id
    left join public.client_shifts s2 on s2.id = r.return_shift_id
    left join public.clients c2 on c2.id = s2.client_id
   where r.tenant_id = v_tenant
     and case when _status = 'recent' then r.status in ('approved', 'declined') and r.decided_at > now() - interval '14 days'
              -- everything the colleague accepted (requests they haven't answered or declined never reach managers)
              when _status is null then r.colleague_answered_at is not null and r.status <> 'colleague_declined'
              else r.status = 'pending_manager' end
   order by coalesce(r.decided_at, r.created_at) desc
   limit 200;
end $$;
revoke all on function public.list_shift_swap_requests(text) from public, anon;
grant execute on function public.list_shift_swap_requests(text) to authenticated;

-- ── manager decides an accepted request ─────────────────────────────────────────────────────────
create or replace function public.decide_shift_swap(_request_id uuid, _approve boolean, _reason text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.shift_swap_requests; v_block text; v_label text; v_ret text; v_msg text; v_sms int;
begin
  select * into r from public.shift_swap_requests where id = _request_id for update;
  if r.id is null or v_uid is null or not public.is_tenant_staff(v_uid) or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- Only a request the colleague accepted is the manager's to decide.
  if r.status <> 'pending_manager' then raise exception 'swap_not_pending'; end if;
  if not _approve and length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'reason_required'; end if;

  v_label := public._swap_shift_label(r.shift_id);
  v_ret := public._swap_shift_label(r.return_shift_id);

  if _approve then
    -- Lock both shifts, then re-check: nothing moves unless all of it can.
    perform 1 from public.client_shifts where id in (r.shift_id, r.return_shift_id) for update;
    if not public._swap_shift_ok(r.requester_employee_id, r.shift_id, r.tenant_id) then raise exception 'swap_blocked: the shift has changed since the request'; end if;
    if r.return_shift_id is not null and not public._swap_shift_ok(r.target_employee_id, r.return_shift_id, r.tenant_id) then
      raise exception 'swap_blocked: the return shift has changed since the request';
    end if;
    v_block := coalesce(public._swap_blocker(r.target_employee_id, r.shift_id, r.return_shift_id),
                        case when r.return_shift_id is not null then public._swap_blocker(r.requester_employee_id, r.return_shift_id, r.shift_id) end);
    if v_block is not null then raise exception 'swap_blocked: %', v_block; end if;

    update public.client_shifts set employee_id = r.target_employee_id, updated_at = now() where id = r.shift_id;
    if r.return_shift_id is not null then
      update public.client_shifts set employee_id = r.requester_employee_id, updated_at = now() where id = r.return_shift_id;
    end if;
    update public.shift_swap_requests set status = 'approved', decided_by = v_uid, decided_at = now(),
           decision_reason = nullif(btrim(_reason), ''), updated_at = now() where id = r.id;
    v_msg := 'Shift swap approved: ' || (select full_name from public.employees where id = r.target_employee_id) || ' now has ' || v_label
             || coalesce(' and ' || (select full_name from public.employees where id = r.requester_employee_id) || ' has ' || v_ret, '') || '.';
  else
    update public.shift_swap_requests set status = 'declined', decided_by = v_uid, decided_at = now(),
           decision_reason = btrim(_reason), updated_at = now() where id = r.id;
    v_msg := 'Shift swap declined: the swap for ' || v_label || ' was not approved — ' || btrim(_reason) || '. The roster is unchanged.';
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, case when _approve then 'shift_swap_approved' else 'shift_swap_declined' end, 'shift_swap_request', r.id,
          jsonb_build_object('shift_id', r.shift_id, 'return_shift_id', r.return_shift_id,
                             'from_employee_id', r.requester_employee_id, 'to_employee_id', r.target_employee_id, 'reason', _reason));
  perform public._swap_notify(r.id, case when _approve then 'approved' else 'declined' end, x,
                              case when _approve then 'Shift swap approved' else 'Shift swap declined' end, v_msg,
                              case when _approve then 'success' else 'warning' end)
     from unnest(array[r.requester_employee_id, r.target_employee_id]) x;
  perform public._kick_shift_swap_sms();
  select count(*) into v_sms from public.shift_swap_notices n
   where n.request_id = r.id and n.channel = 'sms' and n.status = 'pending'
     and n.event = case when _approve then 'approved' else 'declined' end;
  return jsonb_build_object('id', r.id, 'status', case when _approve then 'approved' else 'declined' end, 'sms_queued', v_sms);
end $$;
revoke all on function public.decide_shift_swap(uuid, boolean, text) from public, anon;
grant execute on function public.decide_shift_swap(uuid, boolean, text) to authenticated;
