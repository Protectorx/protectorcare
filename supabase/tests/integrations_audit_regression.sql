-- Audit batch 2 (integrations + webhooks) regression. CI, rolled back.
--
-- Invariants:
--   * Stripe events: an event id is processed once; a retried failed event is processed again; a
--     concurrent delivery is told to retry; an older snapshot of an object that already has a newer
--     event applied is skipped (no late downgrade).
--   * A compliance-document payment grants its entitlements through the real unique index, is
--     idempotent on retry, and raises (so the webhook 500s and Stripe retries) when it cannot.
--   * email_send_log carries idempotency_key; one 'sent' row per key; 'rate_limited' is a legal status.
--   * The windowed rate limit counts and refuses at the limit.
--   * Webhook endpoint URLs must be public https (constraint + function).
--   * The provider register swap never leaves the register empty/truncated on a short load.
--   * SMS status callbacks only move forward; STOP/START maintain sms_suppression (per tenant since 20260929070000).
--   * /v1/participants pages through every row with a cursor.
--   * New internal RPCs are service_role-only, writers are VOLATILE, SECURITY DEFINER pins search_path.

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_t uuid; v_t2 uuid; v_doc1 uuid; v_doc2 uuid;
  v text; v_n int; v_ok boolean; v_run uuid;
  v_ids uuid[] := '{}'; v_page record; v_after_name text; v_after_id uuid; v_seen int := 0;
  v_raised boolean;
  v_log uuid;
begin
  -- ─── fixtures ───
  insert into public.tenants (name, slug, plan)
  values ('Integrations Co', 'int-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t;
  insert into public.tenants (name, slug, plan)
  values ('Integrations Two', 'int2-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t2;

  -- ─── Stripe event dedupe / ordering ───
  v := public.stripe_webhook_event_begin('evt_A', 'customer.subscription.updated', 'sub_1', '2026-09-01T10:00:00Z');
  if v is distinct from 'process' then fails := fails || coalesce(format('[S1 first delivery should process, got %s] ', v), '[integrations_audit_regression.sql:37 failure (message had a NULL part)]'); end if;
  v := public.stripe_webhook_event_begin('evt_A', 'customer.subscription.updated', 'sub_1', '2026-09-01T10:00:00Z');
  if v is distinct from 'in_progress' then fails := fails || coalesce(format('[S2 concurrent delivery should be in_progress, got %s] ', v), '[integrations_audit_regression.sql:39 failure (message had a NULL part)]'); end if;
  perform public.stripe_webhook_event_finish('evt_A', false, 'boom');
  v := public.stripe_webhook_event_begin('evt_A', 'customer.subscription.updated', 'sub_1', '2026-09-01T10:00:00Z');
  if v is distinct from 'process' then fails := fails || coalesce(format('[S3 a failed event must be retried, got %s] ', v), '[integrations_audit_regression.sql:42 failure (message had a NULL part)]'); end if;
  if (select attempts from public.stripe_webhook_events where event_id = 'evt_A') is distinct from 2 then
    fails := fails || coalesce('[S3 attempts not counted] ', '[integrations_audit_regression.sql:44 failure (message had a NULL part)]');
  end if;
  perform public.stripe_webhook_event_finish('evt_A', true);
  v := public.stripe_webhook_event_begin('evt_A', 'customer.subscription.updated', 'sub_1', '2026-09-01T10:00:00Z');
  if v is distinct from 'duplicate' then fails := fails || coalesce(format('[S4 a processed event must be a duplicate, got %s] ', v), '[integrations_audit_regression.sql:48 failure (message had a NULL part)]'); end if;
  -- An OLDER event for the same subscription arriving late is stale.
  v := public.stripe_webhook_event_begin('evt_OLD', 'customer.subscription.created', 'sub_1', '2026-09-01T09:00:00Z');
  if v is distinct from 'stale' then fails := fails || coalesce(format('[S5 late older snapshot should be stale, got %s] ', v), '[integrations_audit_regression.sql:51 failure (message had a NULL part)]'); end if;
  if (select status from public.stripe_webhook_events where event_id = 'evt_OLD') is distinct from 'skipped_stale' then
    fails := fails || coalesce('[S5 stale event not recorded as skipped_stale] ', '[integrations_audit_regression.sql:53 failure (message had a NULL part)]');
  end if;
  -- A NEWER event for it, and any event for another object, still process.
  v := public.stripe_webhook_event_begin('evt_NEW', 'customer.subscription.updated', 'sub_1', '2026-09-01T11:00:00Z');
  if v is distinct from 'process' then fails := fails || coalesce(format('[S6 newer event should process, got %s] ', v), '[integrations_audit_regression.sql:57 failure (message had a NULL part)]'); end if;
  v := public.stripe_webhook_event_begin('evt_OTHER', 'customer.subscription.created', 'sub_2', '2026-09-01T08:00:00Z');
  if v is distinct from 'process' then fails := fails || coalesce(format('[S7 other object should process, got %s] ', v), '[integrations_audit_regression.sql:59 failure (message had a NULL part)]'); end if;

  -- ─── compliance document entitlements ───
  insert into public.compliance_documents (title) values ('Reg doc 1') returning id into v_doc1;
  insert into public.compliance_documents (title) values ('Reg doc 2') returning id into v_doc2;
  v_n := public.stripe_grant_doc_entitlements(
    jsonb_build_object('email', 'buyer@example.test', 'paddle_transaction_id', 'pi_reg_1', 'amount_paid', 49,
                       'currency', 'AUD', 'environment', 'live', 'prefill', true),
    'document', array[v_doc1, v_doc2]);
  if v_n is distinct from 2 then fails := fails || coalesce(format('[E1 expected 2 entitlements, got %s] ', v_n), '[integrations_audit_regression.sql:68 failure (message had a NULL part)]'); end if;
  -- Stripe retry: idempotent, no duplicates.
  v_n := public.stripe_grant_doc_entitlements(
    jsonb_build_object('email', 'buyer@example.test', 'paddle_transaction_id', 'pi_reg_1', 'environment', 'live'),
    'document', array[v_doc1, v_doc2]);
  if (select count(*) from public.compliance_doc_entitlements where paddle_transaction_id = 'pi_reg_1') <> 2 then
    fails := fails || coalesce('[E2 retry duplicated entitlements] ', '[integrations_audit_regression.sql:74 failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.compliance_doc_entitlements
       where paddle_transaction_id = 'pi_reg_1' and environment = 'live' and status = 'active'
         and payment_provider = 'stripe' and prefill) <> 2 then
    fails := fails || coalesce('[E3 entitlement fields not stored as granted] ', '[integrations_audit_regression.sql:79 failure (message had a NULL part)]');
  end if;
  -- Bundle scope (document_id null) is idempotent too.
  perform public.stripe_grant_doc_entitlements(
    jsonb_build_object('email', 'bundle@example.test', 'paddle_transaction_id', 'pi_reg_2'), 'bundle_core', null);
  perform public.stripe_grant_doc_entitlements(
    jsonb_build_object('email', 'bundle@example.test', 'paddle_transaction_id', 'pi_reg_2'), 'bundle_core', null);
  if (select count(*) from public.compliance_doc_entitlements where paddle_transaction_id = 'pi_reg_2') <> 1 then
    fails := fails || coalesce('[E4 bundle entitlement not exactly once] ', '[integrations_audit_regression.sql:87 failure (message had a NULL part)]');
  end if;
  -- A document purchase with no ids, or an unknown document, raises (webhook answers 500).
  v_raised := false;
  begin
    perform public.stripe_grant_doc_entitlements(
      jsonb_build_object('email', 'x@example.test', 'paddle_transaction_id', 'pi_reg_3'), 'document', '{}'::uuid[]);
  exception when others then v_raised := true;
  end;
  if not v_raised then fails := fails || coalesce('[E5 empty document purchase did not raise] ', '[integrations_audit_regression.sql:96 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin
    perform public.stripe_grant_doc_entitlements(
      jsonb_build_object('email', 'x@example.test', 'paddle_transaction_id', 'pi_reg_4'), 'document', array[gen_random_uuid()]);
  exception when others then v_raised := true;
  end;
  if not v_raised then fails := fails || coalesce('[E6 unknown document did not raise] ', '[integrations_audit_regression.sql:103 failure (message had a NULL part)]'); end if;

  -- ─── email idempotency ───
  insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
  values ('m-1', 'reg', 'a@example.test', 'sent', 'key-reg-1');
  v_raised := false;
  begin
    insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
    values ('m-2', 'reg', 'a@example.test', 'sent', 'key-reg-1');
  exception when unique_violation then v_raised := true;
  end;
  if not v_raised then fails := fails || coalesce('[M1 two sent rows for one idempotency key] ', '[integrations_audit_regression.sql:114 failure (message had a NULL part)]'); end if;
  insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key)
  values ('m-3', 'reg', 'a@example.test', 'pending', 'key-reg-1'),
         ('m-4', 'reg', 'a@example.test', 'rate_limited', 'key-reg-1');

  -- ─── windowed rate limit ───
  for i in 1..3 loop
    if not coalesce(public.check_rate_limit_window('reg-ip', 'reg:test', 3, 3600), false) then
      fails := fails || coalesce(format('[R1 hit %s refused under the limit] ', i), '[integrations_audit_regression.sql:122 failure (message had a NULL part)]');
    end if;
  end loop;
  if coalesce(public.check_rate_limit_window('reg-ip', 'reg:test', 3, 3600), true) then
    fails := fails || coalesce('[R2 hit over the limit allowed] ', '[integrations_audit_regression.sql:126 failure (message had a NULL part)]');
  end if;
  if not coalesce(public.check_rate_limit_window('other-ip', 'reg:test', 3, 3600), false) then
    fails := fails || coalesce('[R3 limit leaked across identifiers] ', '[integrations_audit_regression.sql:129 failure (message had a NULL part)]');
  end if;
  -- check_public_rate_limit no longer prunes hour-window history.
  insert into public.rate_limit_log (identifier, endpoint, hit_at) values ('old-ip', 'reg:test', now() - interval '30 minutes');
  perform public.check_public_rate_limit('x', 'reg:minute', 30);
  if not exists (select 1 from public.rate_limit_log where identifier = 'old-ip') then
    fails := fails || coalesce('[R4 check_public_rate_limit pruned a 30-minute-old hit] ', '[integrations_audit_regression.sql:135 failure (message had a NULL part)]');
  end if;

  -- ─── webhook URL guard ───
  foreach v in array array['https://hooks.example.com/x', 'https://example.test/hook-a', 'https://8.8.8.8/h',
                           'https://example.com:8443/p?q=1'] loop
    if not coalesce(public.is_safe_webhook_url(v), false) then fails := fails || coalesce(format('[W1 %s refused] ', v), '[integrations_audit_regression.sql:141 failure (message had a NULL part)]'); end if;
  end loop;
  foreach v in array array['http://hooks.example.com/x', 'https://localhost/x', 'https://127.0.0.1/x',
                           'https://169.254.169.254/latest', 'https://10.0.0.1/', 'https://192.168.1.1',
                           'https://172.16.5.5', 'https://100.64.1.1', 'https://[::1]/x', 'https://u:p@example.com',
                           'https://a@127.0.0.1', 'https://metadata.google.internal/', 'https://svc.internal/',
                           'https://printer.local/', 'https://0x7f.0.0.1/', 'https://2130706433/', 'https://intranet/'] loop
    if coalesce(public.is_safe_webhook_url(v), true) then fails := fails || coalesce(format('[W2 %s accepted] ', v), '[integrations_audit_regression.sql:148 failure (message had a NULL part)]'); end if;
  end loop;
  v_raised := false;
  begin
    insert into public.webhook_endpoints (tenant_id, url, events) values (v_t, 'https://169.254.169.254/', '{claim.rejected}');
  exception when check_violation then v_raised := true;
  end;
  if not v_raised then fails := fails || coalesce('[W3 metadata endpoint stored] ', '[integrations_audit_regression.sql:155 failure (message had a NULL part)]'); end if;

  -- ─── provider register staged swap ───
  insert into public.provider_register (program, registration_number, legal_name, source, source_version)
  values ('ndis', '4-050-0001', 'Old A', 'reg-src', 'v0'), ('ndis', '4-050-0002', 'Old B', 'reg-src', 'v0');
  v_run := gen_random_uuid();
  insert into public.provider_register_staging (run_id, program, source, registration_number, legal_name)
  values (v_run, 'ndis', 'reg-src', '4-050-0003', 'New C');
  v_raised := false;
  begin
    perform public.provider_register_swap(v_run, 'ndis', 'reg-src', 2);  -- one chunk "missing"
  exception when others then v_raised := true;
  end;
  if not v_raised then fails := fails || coalesce('[P1 short staged load was swapped in] ', '[integrations_audit_regression.sql:168 failure (message had a NULL part)]'); end if;
  if (select count(*) from public.provider_register where source = 'reg-src') <> 2 then
    fails := fails || coalesce('[P1 live register changed by a refused swap] ', '[integrations_audit_regression.sql:170 failure (message had a NULL part)]');
  end if;
  v_run := gen_random_uuid();
  insert into public.provider_register_staging (run_id, program, source, registration_number, legal_name)
  values (v_run, 'ndis', 'reg-src', '4-050-0003', 'New C'), (v_run, 'ndis', 'reg-src', '4-050-0004', 'New D');
  v_n := public.provider_register_swap(v_run, 'ndis', 'reg-src', 2);
  if v_n is distinct from 2 or (select string_agg(legal_name, ',' order by legal_name) from public.provider_register where source = 'reg-src') is distinct from 'New C,New D' then
    fails := fails || coalesce('[P2 swap did not replace the source rows] ', '[integrations_audit_regression.sql:177 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.provider_register_staging where run_id = v_run) then
    fails := fails || coalesce('[P2 staging not cleared] ', '[integrations_audit_regression.sql:180 failure (message had a NULL part)]');
  end if;

  -- ─── SMS status + opt-out ───
  insert into public.sms_logs (tenant_id, phone_number, message, status, provider_sid)
  values (v_t, '+61412345678', 'hi', 'queued', 'SMreg1'), (v_t2, '0412 345 678', 'hi', 'queued', 'SMreg2');
  perform public.sms_apply_status_callback('SMreg1', 'sent', null);
  perform public.sms_apply_status_callback('SMreg1', 'delivered', null);
  perform public.sms_apply_status_callback('SMreg1', 'sent', null);   -- late, out of order
  if (select status from public.sms_logs where provider_sid = 'SMreg1') is distinct from 'delivered' then
    fails := fails || coalesce('[T1 a late callback moved delivered backwards] ', '[integrations_audit_regression.sql:190 failure (message had a NULL part)]');
  end if;
  perform public.sms_apply_status_callback('SMreg2', 'undelivered', '30003');
  if (select status || '|' || error_message from public.sms_logs where provider_sid = 'SMreg2') is distinct from 'undelivered|twilio_error_30003' then
    fails := fails || coalesce('[T2 undelivered not recorded with its error code] ', '[integrations_audit_regression.sql:194 failure (message had a NULL part)]');
  end if;
  -- Per-tenant opt-out (20260929070000): a STOP applies only to the tenant whose message most
  -- recently REACHED the phone, not to every tenant that ever messaged it. v_t2's message is newer
  -- but undelivered, so it cannot capture the STOP: v_t's delivered one decides. Full coverage in
  -- resend_sms_trial_regression.sql.
  update public.sms_logs set created_at = now() - interval '2 hours' where provider_sid = 'SMreg1';
  v_n := public.sms_record_opt_keyword('+61412345678', 'STOP');
  if v_n is distinct from 1 or (select count(*) from public.sms_suppression where phone_number = '+61412345678') <> 1
     or not exists (select 1 from public.sms_suppression where phone_number = '+61412345678' and tenant_id = v_t) then
    fails := fails || coalesce(format('[T3 STOP should suppress only the tenant whose message last reached the phone, got %s] ', v_n), '[integrations_audit_regression.sql:204 failure (message had a NULL part)]');
  end if;
  perform public.sms_record_opt_keyword('0412345678', 'START');
  if exists (select 1 from public.sms_suppression where phone_number = '+61412345678') then
    fails := fails || coalesce('[T4 START did not lift the opt-out] ', '[integrations_audit_regression.sql:208 failure (message had a NULL part)]');
  end if;
  -- A manual (non-STOP) suppression is not lifted by START.
  insert into public.sms_suppression (tenant_id, phone_number, reason) values (v_t, '+61412345678', 'tenant: wrong number');
  perform public.sms_record_opt_keyword('+61412345678', 'START');
  if not exists (select 1 from public.sms_suppression where phone_number = '+61412345678' and reason = 'tenant: wrong number') then
    fails := fails || coalesce('[T4b START removed a suppression that did not come from a STOP reply] ', '[integrations_audit_regression.sql:214 failure (message had a NULL part)]');
  end if;
  -- A callback that arrives before send-sms stored the SID finds the row by its log id and stores the SID.
  insert into public.sms_logs (tenant_id, phone_number, message, status)
  values (v_t, '+61400000001', 'early', 'sending') returning id into v_log;
  v_n := public.sms_apply_status_callback('SMearly', 'sent', null, v_log);
  if v_n is distinct from 1 or (select status || '|' || provider_sid from public.sms_logs where id = v_log) is distinct from 'sent|SMearly' then
    fails := fails || coalesce('[T6 an early status callback was dropped instead of matched by log id] ', '[integrations_audit_regression.sql:221 failure (message had a NULL part)]');
  end if;
  -- The log id cannot be used to overwrite a row that already belongs to another message.
  v_n := public.sms_apply_status_callback('SMother', 'delivered', null, v_log);
  if v_n is distinct from 0 or (select provider_sid from public.sms_logs where id = v_log) is distinct from 'SMearly' then
    fails := fails || coalesce('[T7 a callback for another SID updated a row via its log id] ', '[integrations_audit_regression.sql:226 failure (message had a NULL part)]');
  end if;
  if public.normalize_au_phone('(02) 9876 5432') is distinct from '+61298765432' then
    fails := fails || coalesce('[T5 normalize_au_phone] ', '[integrations_audit_regression.sql:229 failure (message had a NULL part)]');
  end if;

  -- ─── /v1/participants keyset pagination ───
  for i in 1..7 loop
    insert into public.clients (tenant_id, name, segment, status)
    values (v_t, case when i in (3, 4) then 'Same Name' else 'Participant ' || i end, 'ndis', 'active');
  end loop;
  v_after_name := null; v_after_id := null;
  loop
    v_n := 0;
    for v_page in select * from public.api_list_participants(v_t, v_after_name, v_after_id, 3) loop
      v_n := v_n + 1; v_seen := v_seen + 1;
      if v_page.id = any(v_ids) then fails := fails || coalesce('[A1 a participant appeared on two pages] ', '[integrations_audit_regression.sql:242 failure (message had a NULL part)]'); end if;
      v_ids := v_ids || v_page.id;
      v_after_name := coalesce(v_page.name, ''); v_after_id := v_page.id;
    end loop;
    exit when v_n < 3;
  end loop;
  if v_seen <> 7 then fails := fails || coalesce(format('[A2 pagination returned %s of 7 participants] ', v_seen), '[integrations_audit_regression.sql:248 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.api_list_participants(v_t2, null, null, 100)) then
    fails := fails || coalesce('[A3 another tenant''s participants leaked] ', '[integrations_audit_regression.sql:250 failure (message had a NULL part)]');
  end if;

  -- ─── grants / volatility / search_path ───
  foreach v in array array['public._internal_service_jwt()',
                           'public.stripe_webhook_event_begin(text,text,text,timestamptz)',
                           'public.stripe_webhook_event_finish(text,boolean,text)',
                           'public.stripe_grant_doc_entitlements(jsonb,text,uuid[])',
                           'public.check_rate_limit_window(text,text,integer,integer)',
                           'public.provider_register_swap(uuid,text,text,integer)',
                           'public.provider_register_discard_run(uuid)',
                           'public.sms_apply_status_callback(text,text,text,uuid)',
                           'public.sms_record_opt_keyword(text,text)',
                           'public.api_list_participants(uuid,text,uuid,integer)'] loop
    if has_function_privilege('anon', v, 'execute') or has_function_privilege('authenticated', v, 'execute') then
      fails := fails || coalesce(format('[G1 %s is executable by anon/authenticated] ', v), '[integrations_audit_regression.sql:265 failure (message had a NULL part)]');
    end if;
    if not has_function_privilege('service_role', v, 'execute') then
      fails := fails || coalesce(format('[G2 %s is not executable by service_role] ', v), '[integrations_audit_regression.sql:268 failure (message had a NULL part)]');
    end if;
    if not exists (select 1 from pg_proc where oid = v::regprocedure and prosecdef
                    and exists (select 1 from unnest(proconfig) c where c like 'search_path=%')) then
      fails := fails || coalesce(format('[G3 %s: SECURITY DEFINER without a pinned search_path] ', v), '[integrations_audit_regression.sql:272 failure (message had a NULL part)]');
    end if;
  end loop;
  foreach v in array array['public.stripe_webhook_event_begin(text,text,text,timestamptz)',
                           'public.stripe_webhook_event_finish(text,boolean,text)',
                           'public.stripe_grant_doc_entitlements(jsonb,text,uuid[])',
                           'public.check_rate_limit_window(text,text,integer,integer)',
                           'public.provider_register_swap(uuid,text,text,integer)',
                           'public.sms_apply_status_callback(text,text,text,uuid)',
                           'public.sms_record_opt_keyword(text,text)'] loop
    if (select provolatile from pg_proc where oid = v::regprocedure) is distinct from 'v' then
      fails := fails || coalesce(format('[G4 %s writes but is not VOLATILE] ', v), '[integrations_audit_regression.sql:283 failure (message had a NULL part)]');
    end if;
  end loop;
  if exists (select 1 from pg_policy where polrelid in ('public.provider_register_staging'::regclass)) then
    fails := fails || coalesce('[G5 provider_register_staging should be deny-all] ', '[integrations_audit_regression.sql:287 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'integrations audit regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'integrations audit regression: PASS';
end $$;

rollback;
