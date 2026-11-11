-- Public API substrate + webhooks + ADM register (Phase H1). CI, rolled back.
--
-- The invariants: secrets are hashed at rest and never guessable via error
-- shape; tokens resolve to the right tenant/scopes and die on revocation;
-- webhook fan-out hits only subscribed ACTIVE endpoints; the claim.rejected
-- trigger enqueues at the row; redelivery re-arms; the ADM paragraph reflects
-- exactly the ACTIVE register (defaults merged with overrides).

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_admin uuid; v_client jsonb; v_tok jsonb; v_ctx jsonb;
  v_ep1 uuid; v_ep2 uuid; v_c uuid; v_claim uuid; v_del uuid;
  v_n int; v_para text;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('API Co', 'api-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now());
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'API Participant', 'ndis', 'active') returning id into v_c;
  v_admin := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_admin, 'api-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_t, 'API Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin') on conflict do nothing;

  -- ---- H1a: client-credentials round trip --------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_client := public.create_api_client('regression test', '{roster:read,claims:read}', false);
  perform set_config('request.jwt.claims', null, true);
  if coalesce(v_client->>'client_secret' not like 'sk_%', true) then
    fails := fails || coalesce('[H1a no secret returned at creation] ', '[api_webhooks_regression.sql:38 failure (message had a NULL part)]');
  end if;
  -- Only the HASH is stored.
  if exists (select 1 from public.api_clients
              where client_id = v_client->>'client_id'
                and secret_hash = v_client->>'client_secret') then
    fails := fails || coalesce('[H1a the secret was stored in PLAINTEXT] ', '[api_webhooks_regression.sql:44 failure (message had a NULL part)]');
  end if;

  v_tok := public.issue_api_token(v_client->>'client_id', 'WRONG-SECRET');
  if v_tok->>'error' is distinct from 'invalid_client' then
    fails := fails || coalesce('[H1b a wrong secret was accepted] ', '[api_webhooks_regression.sql:49 failure (message had a NULL part)]');
  end if;
  v_tok := public.issue_api_token(v_client->>'client_id', v_client->>'client_secret');
  if v_tok->>'access_token' is null then
    fails := fails || coalesce('[H1b the right secret was refused] ', '[api_webhooks_regression.sql:53 failure (message had a NULL part)]');
  end if;

  v_ctx := public.resolve_api_token(v_tok->>'access_token');
  if (v_ctx->>'tenant_id')::uuid is distinct from v_t then
    fails := fails || coalesce('[H1c the token resolved to the wrong tenant] ', '[api_webhooks_regression.sql:58 failure (message had a NULL part)]');
  end if;
  if public.resolve_api_token('pat_not_a_real_token') is not null then
    fails := fails || coalesce('[H1c a fabricated token resolved] ', '[api_webhooks_regression.sql:61 failure (message had a NULL part)]');
  end if;

  -- Revocation kills the CLIENT immediately (tokens die within the hour;
  -- the client can never mint another).
  update public.api_clients set revoked_at = now() where client_id = v_client->>'client_id';
  v_tok := public.issue_api_token(v_client->>'client_id', v_client->>'client_secret');
  if v_tok->>'error' is distinct from 'invalid_client' then
    fails := fails || coalesce('[H1d a revoked client minted a token] ', '[api_webhooks_regression.sql:69 failure (message had a NULL part)]');
  end if;

  -- ---- H1e: webhook fan-out is subscription- and activity-scoped ---------
  insert into public.webhook_endpoints (tenant_id, url, events, is_active)
  values (v_t, 'https://example.test/hook-a', '{claim.rejected}', true) returning id into v_ep1;
  insert into public.webhook_endpoints (tenant_id, url, events, is_active)
  values (v_t, 'https://example.test/hook-b', '{shift.completed}', true) returning id into v_ep2;
  insert into public.webhook_endpoints (tenant_id, url, events, is_active)
  values (v_t, 'https://example.test/hook-dead', '{claim.rejected}', false);

  v_n := public.enqueue_webhook_event(v_t, 'claim.rejected', '{"claim_id": "x"}'::jsonb);
  if v_n is distinct from 1 then
    fails := fails || coalesce(format('[H1e expected fan-out to exactly 1 endpoint, got %s] ', v_n), '[api_webhooks_regression.sql:82 failure (message had a NULL part)]');
  end if;

  -- The row-level trigger enqueues on the status flip, whatever path flips it.
  insert into public.ndis_claims
    (tenant_id, client_id, support_item_number, quantity, unit_price, total,
     claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code, status)
  values (v_t, v_c, '01_011_0107_1_1', 1, 70, 70,
          current_date, current_date, current_date, 1, 'P2', 'draft')
  returning id into v_claim;
  update public.ndis_claims set status = 'rejected', reject_reason = 'test rejection' where id = v_claim;
  if not exists (select 1 from public.webhook_deliveries
                  where tenant_id = v_t and endpoint_id = v_ep1 and event_type = 'claim.rejected'
                    and payload->>'claim_id' = v_claim::text) then
    fails := fails || coalesce('[H1f the claim.rejected trigger did not enqueue a delivery] ', '[api_webhooks_regression.sql:96 failure (message had a NULL part)]');
  end if;

  -- ---- H1g: redelivery re-arms a dead delivery and a tripped breaker -----
  select id into v_del from public.webhook_deliveries
   where tenant_id = v_t and endpoint_id = v_ep1 limit 1;
  update public.webhook_deliveries set status = 'dead', last_error = 'HTTP 500' where id = v_del;
  update public.webhook_endpoints set is_active = false, consecutive_failures = 10,
         disabled_reason = 'circuit breaker' where id = v_ep1;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform public.redeliver_webhook(v_del);
  perform set_config('request.jwt.claims', null, true);
  if (select status from public.webhook_deliveries where id = v_del) is distinct from 'pending' then
    fails := fails || coalesce('[H1g the dead delivery did not requeue] ', '[api_webhooks_regression.sql:109 failure (message had a NULL part)]');
  end if;
  if not coalesce((select is_active from public.webhook_endpoints where id = v_ep1), false) then
    fails := fails || coalesce('[H1g the breaker did not re-arm on redelivery] ', '[api_webhooks_regression.sql:112 failure (message had a NULL part)]');
  end if;

  -- ---- H1h: the ADM paragraph reflects the ACTIVE register ---------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_para := public.adm_privacy_paragraph(v_t);
  if coalesce(v_para not ilike '%matching%', true) then
    fails := fails || coalesce('[H1h the default paragraph is missing worker matching] ', '[api_webhooks_regression.sql:119 failure (message had a NULL part)]');
  end if;
  if v_para ilike '%tolerance auto-approval%' then
    fails := fails || coalesce('[H1h the OPT-IN auto-approval appeared while inactive] ', '[api_webhooks_regression.sql:122 failure (message had a NULL part)]');
  end if;
  insert into public.adm_register (tenant_id, feature_key, feature_label, decision_kind, personal_information, active)
  values (v_t, 'timesheet_auto_approval', 'Timesheet tolerance auto-approval (rule TS-01)',
          'AUTOMATED APPROVAL within an operator-set tolerance; reversible per record',
          'worked hours, roster times, attendance locations', true);
  v_para := public.adm_privacy_paragraph(v_t);
  if coalesce(v_para not ilike '%tolerance auto-approval%', true) then
    fails := fails || coalesce('[H1h activating a feature did not surface it in the paragraph] ', '[api_webhooks_regression.sql:130 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', null, true);

  if fails is distinct from '' then
    raise exception 'API/WEBHOOKS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'api/webhooks regression: all checks passed';
end $$;

rollback;
