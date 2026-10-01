-- Tenant sending domains on Amazon SES (20261001030000). CI, rolled back.
--
-- Invariants:
--   D  domain rules: free-mail and platform domains refused; one active domain per tenant; a domain is
--      active for one tenant at a time; only a company/platform admin of the tenant can claim one.
--   R  RLS: a company admin reads only their own tenant's domain; an employee reads none; a platform
--      admin reads all; nobody writes the table directly; held mail is service-role only.
--   S  sender selection (resolve_email_sender): no tenant / platform category / no domain / unverified
--      → platform; verified → tenant From with the tenant's configuration set; paused → CRM held,
--      transactional from the platform; sender settings by admins only.
--   P  reputation guard: below min volume never pauses; bounce rate exactly 5% does not pause, above
--      does; complaint rate above 0.1% pauses; tenant admins + platform admins are notified; SES
--      feedback is attributed by the stored SES MessageId (else the tenant tag) and a redelivery is
--      not double counted; only a platform admin resumes, with a note and a held-mail decision.
--   V  hygiene: SECURITY DEFINER search_path pinned, writers VOLATILE, service-only RPCs closed to
--      anon/authenticated, auditor write block attached.

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_a uuid; v_b uuid; v_c uuid; v_p uuid;
  v_admin_a uuid := gen_random_uuid(); v_emp_a uuid := gen_random_uuid(); v_admin_b uuid := gen_random_uuid();
  v_plat uuid := gen_random_uuid();
  v_dom_a uuid; v_dom_b uuid; v_dom_a2 uuid; v_held uuid;
  v_j jsonb; v_n int; v_s text; v_raised boolean; v_state text;
begin
  -- ─── fixtures ───
  insert into public.tenants (name, slug, plan) values ('TED A', 'ted-a-' || substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('TED B', 'ted-b-' || substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  insert into public.tenants (name, slug, plan) values ('TED C', 'ted-c-' || substr(md5(random()::text),1,8), 'starter') returning id into v_c;
  insert into public.tenants (name, slug, plan) values ('TED Platform', 'ted-p-' || substr(md5(random()::text),1,8), 'starter') returning id into v_p;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ted-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin_a, v_emp_a, v_admin_b, v_plat]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin_a, v_a, 'TED Admin A'), (v_emp_a, v_a, 'TED Worker A'), (v_admin_b, v_b, 'TED Admin B'), (v_plat, v_p, 'TED Platform')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin_a, 'company_admin'), (v_emp_a, 'employee'), (v_admin_b, 'company_admin'), (v_plat, 'platform_admin')
  on conflict do nothing;
  -- Deterministic thresholds for the test (the shipped defaults).
  update public.email_reputation_settings set window_days = 7, min_sends = 200, bounce_rate_threshold = 0.05, complaint_rate_threshold = 0.001 where id = 1;

  -- ============================================================================================
  -- D: domain rules
  -- ============================================================================================
  if public.email_domain_rejection('gmail.com') is null then fails := fails || '[D1 gmail accepted] '; end if;
  if public.email_domain_rejection('Hotmail.com.au') is null then fails := fails || '[D2 hotmail.com.au accepted] '; end if;
  if public.email_domain_rejection('notify.prtcas.com.au') is null then fails := fails || '[D3 platform subdomain accepted] '; end if;
  if public.email_domain_rejection('protectorcare.com.au') is null then fails := fails || '[D4 platform domain accepted] '; end if;
  if public.email_domain_rejection('https://x.com.au') is null then fails := fails || '[D5 URL accepted] '; end if;
  if public.email_domain_rejection('sunrise-care.com.au') is not null then fails := fails || '[D6 valid domain refused] '; end if;

  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'sunrise-care.com.au', v_emp_a);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[D7 an employee claimed a domain] '; end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'sunrise-care.com.au', v_admin_b);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[D8 another tenant''s admin claimed a domain for A] '; end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'gmail.com', v_admin_a);
  exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[D9 free-mail domain claimed] '; end if;

  v_dom_a := public.begin_tenant_email_domain(v_a, ' Sunrise-Care.COM.au ', v_admin_a, 'Care Team', 'hello', null);
  select domain || '|' || mail_from_domain || '|' || configuration_set || '|' || status into v_s from public.tenant_email_domains where id = v_dom_a;
  if v_s is distinct from 'sunrise-care.com.au|mail.sunrise-care.com.au|pc-tenant-' || replace(v_a::text, '-', '') || '|pending' then
    fails := fails || format('[D10 claim stored wrong: %s] ', v_s);
  end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'other-care.com.au', v_admin_a);
  exception when unique_violation then v_raised := true; end;
  if not v_raised then fails := fails || '[D11 second active domain for one tenant] '; end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_b, 'sunrise-care.com.au', v_admin_b);
  exception when unique_violation then v_raised := true; end;
  if not v_raised then fails := fails || '[D12 two tenants hold the same active domain] '; end if;
  v_dom_b := public.begin_tenant_email_domain(v_b, 'bluegum-care.com.au', v_admin_b);

  -- ============================================================================================
  -- R: RLS
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_a, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.tenant_email_domains where tenant_id in (v_a, v_b);
  if v_n <> 1 then fails := fails || format('[R1 admin A should see only its own domain, saw %s] ', v_n); end if;
  select count(*) into v_n from public.tenant_email_domains where id = v_dom_b;
  if v_n <> 0 then fails := fails || '[R2 admin A read tenant B''s domain] '; end if;
  begin
    insert into public.tenant_email_domains (tenant_id, domain, mail_from_domain) values (v_a, 'evil-care.com.au', 'mail.evil-care.com.au');
    fails := fails || '[R3 admin inserted a domain directly] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.tenant_email_domains set status = 'verified', dkim_status = 'SUCCESS', verified_for_sending = true where id = v_dom_a;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[R4 admin marked its own domain verified directly] '; end if;
  exception when insufficient_privilege then null; end;
  begin
    update public.tenant_email_domains set paused_at = null where id = v_dom_a;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[R5 admin un-paused directly] '; end if;
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.email_held_messages limit 1;
    fails := fails || '[R6 admin read held mail] ';
  exception when insufficient_privilege then null; end;
  v_raised := false;
  begin perform public.resolve_email_sender(v_a, 'crm'); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[R7 a user can call resolve_email_sender] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_a, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.tenant_email_domains where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[R8 an employee read the tenant domain] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.tenant_email_domains where tenant_id in (v_a, v_b);
  if v_n <> 2 then fails := fails || format('[R9 platform admin should see both domains, saw %s] ', v_n); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- S: sender selection
  -- ============================================================================================
  v_j := public.resolve_email_sender(null, 'transactional');
  if v_j->>'mode' <> 'platform' then fails := fails || '[S1 no tenant should use the platform sender] '; end if;
  v_j := public.resolve_email_sender(v_c, 'transactional');
  if v_j->>'mode' <> 'platform' or v_j->>'reason' <> 'no_custom_domain' then fails := fails || format('[S2 tenant without a domain: %s] ', v_j); end if;
  v_j := public.resolve_email_sender(v_a, 'transactional');
  if v_j->>'mode' <> 'platform' or v_j->>'reason' <> 'domain_not_verified' then fails := fails || format('[S3 pending domain must not send: %s] ', v_j); end if;

  -- SES reports DKIM pending → still pending; DKIM success + verified for sending → verified.
  v_j := public.record_tenant_email_domain_status(v_dom_a, 'PENDING', 'PENDING', false, array['t1','t2','t3'], null);
  if v_j->>'status' <> 'pending' then fails := fails || format('[S4 pending recorded as %s] ', v_j->>'status'); end if;
  select array_length(dkim_tokens, 1) into v_n from public.tenant_email_domains where id = v_dom_a;
  if v_n is distinct from 3 then fails := fails || '[S5 DKIM tokens not stored] '; end if;
  v_j := public.record_tenant_email_domain_status(v_dom_a, 'SUCCESS', 'PENDING', true, null, null);
  if v_j->>'status' <> 'verified' then fails := fails || format('[S6 verified recorded as %s] ', v_j->>'status'); end if;
  v_j := public.resolve_email_sender(v_a, 'transactional');
  if v_j->>'mode' <> 'tenant' or v_j->>'from_address' <> 'hello@sunrise-care.com.au' or v_j->>'from_name' <> 'Care Team'
     or v_j->>'configuration_set' <> 'pc-tenant-' || replace(v_a::text, '-', '') then
    fails := fails || format('[S7 verified tenant sender wrong: %s] ', v_j);
  end if;
  v_j := public.resolve_email_sender(v_a, 'platform');
  if v_j->>'mode' <> 'platform' then fails := fails || '[S8 platform mail left the platform sender] '; end if;
  v_j := public.record_tenant_email_domain_status(v_dom_b, 'FAILED', 'NOT_STARTED', false, null, null);
  if v_j->>'status' <> 'failed' then fails := fails || '[S9 failed DKIM not recorded as failed] '; end if;
  if public.resolve_email_sender(v_b, 'crm')->>'mode' <> 'platform' then fails := fails || '[S10 failed domain used for sending] '; end if;

  -- Sender settings: admin only; blank name falls back to the organisation name.
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_a, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.set_tenant_email_sender('Hacker', 'billing', null); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[S11 an employee changed the sender] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_a, 'role', 'authenticated')::text, true);
  perform public.set_tenant_email_sender('', 'care.team', 'Office@Sunrise-Care.com.au');
  v_j := public.resolve_email_sender(v_a, 'crm');
  if v_j->>'from_name' <> 'TED A' or v_j->>'from_address' <> 'care.team@sunrise-care.com.au' or v_j->>'reply_to' <> 'office@sunrise-care.com.au' then
    fails := fails || format('[S12 sender settings not applied: %s] ', v_j);
  end if;
  v_raised := false;
  begin perform public.set_tenant_email_sender('X', 'bad local', null); exception when check_violation then v_raised := true; end;
  if not v_raised then fails := fails || '[S13 invalid local part accepted] '; end if;
  -- The page's own view reports the same decision.
  v_j := public.get_tenant_email_domain();
  if v_j->'domain'->>'domain' <> 'sunrise-care.com.au' or v_j->'sender_crm'->>'mode' <> 'tenant' then
    fails := fails || '[S14 get_tenant_email_domain disagrees with resolve_email_sender] ';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_a, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.get_tenant_email_domain(); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[S15 an employee read the email domain page data] '; end if;
  perform set_config('request.jwt.claims', '', true);

  -- ============================================================================================
  -- P: reputation guard
  -- ============================================================================================
  -- Tenant A: 199 sent, 11 hard bounces (5.5%) — under the 200 minimum, so no pause.
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id, sender_kind)
  select 'ted-a-' || g, 'staff-message', 'r' || g || '@example.test', 'sent', v_a, 'ses-a-' || g, 'tenant' from generate_series(1, 199) g;
  for v_n in 1..11 loop
    perform public.record_email_feedback('ses-a-' || v_n, 'bounce', array['r' || v_n || '@example.test'], '{}'::jsonb, null);
  end loop;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_a;
  if v_raised then fails := fails || '[P1 paused below the minimum volume] '; end if;
  select hard_bounces into v_n from public._tenant_email_rates(v_a);
  if v_n <> 11 then fails := fails || format('[P2 bounces not attributed by SES MessageId: %s] ', v_n); end if;
  -- A redelivered SNS message does not count twice.
  v_j := public.record_email_feedback('ses-a-1', 'bounce', array['r1@example.test'], '{}'::jsonb, null);
  if (v_j->>'recorded')::int <> 0 then fails := fails || '[P3 SNS redelivery double counted] '; end if;
  -- The 200th send: 11/200 = 5.5% > 5% → the hourly sweep pauses A and notifies.
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id) values ('ted-a-200', 'x', 'r200@example.test', 'sent', v_a);
  v_n := public.evaluate_all_tenant_email_reputation();
  select paused_at is not null and paused_auto into v_raised from public.tenant_email_domains where id = v_dom_a;
  if not coalesce(v_raised, false) then fails := fails || '[P4 5.5% bounce rate over 200 sends did not pause] '; end if;
  select count(*) into v_n from public.notifications where user_id in (v_admin_a, v_plat) and title like 'Email domain paused:%sunrise-care%';
  if v_n <> 2 then fails := fails || format('[P5 expected tenant admin + platform admin notified, got %s] ', v_n); end if;
  select count(*) into v_n from public.notifications where user_id in (v_emp_a, v_admin_b) and title like 'Email domain paused:%';
  if v_n <> 0 then fails := fails || '[P6 an employee / other tenant was notified] '; end if;

  -- Paused: CRM held, transactional from the platform.
  v_j := public.resolve_email_sender(v_a, 'crm');
  if v_j->>'mode' <> 'hold' then fails := fails || format('[P7 paused CRM not held: %s] ', v_j); end if;
  v_j := public.resolve_email_sender(v_a, 'transactional');
  if v_j->>'mode' <> 'platform' or v_j->>'reason' <> 'domain_paused' then fails := fails || format('[P8 paused transactional not on platform: %s] ', v_j); end if;
  v_held := public.hold_tenant_email(v_a, 'transactional_emails',
              jsonb_build_object('message_id', 'ted-held-1', 'to', 'held@example.test', 'label', 'staff-message', 'tenant_id', v_a), v_dom_a);
  select status into v_state from public.email_send_log where message_id = 'ted-held-1' order by created_at desc limit 1;
  if v_state is distinct from 'held' then fails := fails || '[P9 held message not logged as held] '; end if;

  -- Tenant B (boundary): exactly 10/200 = 5.0% bounces does not pause; one complaint (0.5%) does.
  perform public.record_tenant_email_domain_status(v_dom_b, 'SUCCESS', 'SUCCESS', true, array['b1','b2','b3'], null);
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id)
  select 'ted-b-' || g, 'invoice', 'b' || g || '@example.test', 'sent', v_b, 'ses-b-' || g from generate_series(1, 200) g;
  for v_n in 1..10 loop
    perform public.record_email_feedback('ses-b-' || v_n, 'bounce', array['b' || v_n || '@example.test'], '{}'::jsonb, null);
  end loop;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_b;
  if v_raised then fails := fails || '[P10 exactly 5% bounce rate paused (limit is "over 5%")] '; end if;
  v_j := public.record_email_feedback('ses-b-50', 'complaint', array['b50@example.test'], '{}'::jsonb, null);
  if v_j->>'tenant_id' <> v_b::text then fails := fails || '[P11 complaint not attributed to B] '; end if;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_b;
  if not v_raised then fails := fails || '[P12 0.5% complaint rate did not pause] '; end if;
  -- Tag fallback: an SES message we have no row for is attributed by its tenant_id tag.
  v_j := public.record_email_feedback('ses-unknown-1', 'bounce', array['tag@example.test'], '{}'::jsonb, v_c::text);
  if v_j->>'tenant_id' is distinct from v_c::text then fails := fails || '[P13 tenant tag fallback not used] '; end if;
  v_j := public.record_email_feedback('ses-unknown-2', 'bounce', array['tag2@example.test'], '{}'::jsonb, 'not-a-uuid');
  if v_j->>'tenant_id' is not null then fails := fails || '[P14 garbage tag attributed] '; end if;

  -- Pause / resume permissions.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_a, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.resume_tenant_email_domain(v_dom_a, 'we cleaned the list', true); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[P15 a tenant admin resumed their own auto-pause] '; end if;
  v_raised := false;
  begin perform public.platform_tenant_email_domains(); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[P16 a tenant admin listed every tenant''s domain] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.platform_tenant_email_domains() where tenant_id in (v_a, v_b) and paused_at is not null;
  if v_n <> 2 then fails := fails || format('[P17 platform list should show both paused domains, got %s] ', v_n); end if;
  select held_count into v_n from public.platform_tenant_email_domains() where tenant_id = v_a;
  if v_n <> 1 then fails := fails || format('[P18 held count wrong: %s] ', v_n); end if;
  v_raised := false;
  begin perform public.resume_tenant_email_domain(v_dom_a, '  ', true); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[P19 resumed without a review note] '; end if;
  v_j := public.resume_tenant_email_domain(v_dom_a, 'Bounced list removed; reviewed with tenant', true);
  if (v_j->>'held_released')::int <> 1 then fails := fails || format('[P20 held mail not released: %s] ', v_j); end if;
  select released_at is not null into v_raised from public.email_held_messages where id = v_held;
  if not v_raised then fails := fails || '[P21 held row not marked released] '; end if;
  select count(*) into v_n from public.email_send_log
   where message_id = 'ted-held-1' and status = 'pending' and metadata->>'released' = 'true' and tenant_id = v_a;
  if v_n <> 1 then fails := fails || '[P22 released mail not re-queued (no pending row)] '; end if;
  if public.resolve_email_sender(v_a, 'crm')->>'mode' <> 'tenant' then fails := fails || '[P23 resumed domain not used again] '; end if;
  -- A manual pause needs a reason.
  v_raised := false;
  begin perform public.pause_tenant_email_domain(v_dom_a, ''); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || '[P24 paused without a reason] '; end if;
  perform public.pause_tenant_email_domain(v_dom_a, 'Manual review');
  select paused_at is not null and not paused_auto into v_raised from public.tenant_email_domains where id = v_dom_a;
  if not coalesce(v_raised, false) then fails := fails || '[P25 manual pause not recorded] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.pause_tenant_email_domain(v_dom_a, 'grief'); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[P26 a tenant admin paused another tenant] '; end if;
  perform set_config('request.jwt.claims', '', true);

  -- Removal keeps history, discards held mail and frees the tenant to add another domain.
  perform public.hold_tenant_email(v_a, 'transactional_emails', jsonb_build_object('message_id', 'ted-held-2', 'to', 'h2@example.test'), v_dom_a);
  v_raised := false;
  begin perform public.mark_tenant_email_domain_removed(v_dom_a, v_admin_b); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || '[P27 another tenant''s admin removed A''s domain] '; end if;
  perform public.mark_tenant_email_domain_removed(v_dom_a, v_admin_a);
  select count(*) into v_n from public.email_held_messages where tenant_id = v_a and released_at is null and discarded_at is null;
  if v_n <> 0 then fails := fails || '[P28 held mail left open after removal] '; end if;
  if public.resolve_email_sender(v_a, 'crm')->>'reason' <> 'no_custom_domain' then fails := fails || '[P29 removed domain still selected] '; end if;
  v_dom_a2 := public.begin_tenant_email_domain(v_a, 'sunrise-care.com.au', v_admin_a);
  select count(*) into v_n from public.tenant_email_domains where tenant_id = v_a;
  if v_n <> 2 then fails := fails || '[P30 history not kept on re-add] '; end if;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and p.proname in ('resolve_email_sender', 'hold_tenant_email', 'begin_tenant_email_domain', 'record_tenant_email_domain_status',
                       'mark_tenant_email_domain_removed', '_decide_held_email', 'set_tenant_email_sender', 'get_tenant_email_domain',
                       'evaluate_tenant_email_reputation', 'evaluate_all_tenant_email_reputation', 'record_email_feedback',
                       'platform_tenant_email_domains', 'pause_tenant_email_domain', 'resume_tenant_email_domain',
                       '_tenant_email_rates', '_is_tenant_email_admin')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%');
  if v_s is not null then fails := fails || '[V1 search_path not pinned: ' || v_s || '] '; end if;
  select string_agg(p.proname, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('hold_tenant_email', 'begin_tenant_email_domain', 'record_tenant_email_domain_status',
                       'mark_tenant_email_domain_removed', '_decide_held_email', 'set_tenant_email_sender',
                       'evaluate_tenant_email_reputation', 'evaluate_all_tenant_email_reputation', 'record_email_feedback',
                       'pause_tenant_email_domain', 'resume_tenant_email_domain');
  if v_s is not null then fails := fails || '[V2 writer not VOLATILE: ' || v_s || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('resolve_email_sender', 'hold_tenant_email', 'begin_tenant_email_domain', 'record_tenant_email_domain_status',
                       'mark_tenant_email_domain_removed', '_decide_held_email', 'evaluate_tenant_email_reputation',
                       'evaluate_all_tenant_email_reputation', 'record_email_feedback', '_tenant_email_rates', '_is_tenant_email_admin')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_s is not null then fails := fails || '[V3 service-only RPC callable by users: ' || v_s || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('set_tenant_email_sender', 'get_tenant_email_domain', 'platform_tenant_email_domains',
                       'pause_tenant_email_domain', 'resume_tenant_email_domain')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_s is not null then fails := fails || '[V4 anon can execute: ' || v_s || '] '; end if;
  select string_agg(t, ', ') into v_s
    from unnest(array['tenant_email_domains', 'email_held_messages', 'email_reputation_settings']) t
   where not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only');
  if v_s is not null then fails := fails || '[V5 missing auditor write block: ' || v_s || '] '; end if;
  begin
    insert into public.email_send_log (message_id, template_name, recipient_email, status) values ('ted-held-x', 'x', 'x@example.test', 'held');
  exception when check_violation then fails := fails || '[V6 held is not a legal email_send_log status] '; end;

  if fails <> '' then
    raise exception 'TENANT EMAIL DOMAINS REGRESSION FAILED: %', fails;
  end if;
  raise notice 'tenant email domains regression: all checks passed';
end $$;

rollback;
