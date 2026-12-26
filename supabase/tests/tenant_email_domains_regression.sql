-- Tenant sending domains on Amazon SES (20261001030000). CI, rolled back.
--
-- Invariants:
--   D  domain rules: free-mail and platform domains refused; one active domain per tenant; a domain is
--      active for one tenant at a time; only a company admin of the tenant can claim one.
--   R  RLS: a company admin reads only their own tenant's domain; an employee reads none; a platform
--      admin reads all; nobody writes the table directly; held mail is service-role only.
--   S  sender selection (resolve_email_sender): no tenant / platform category / no domain / unverified
--      → platform; verified → tenant From with the tenant's configuration set; paused → CRM held,
--      transactional from the platform; sender settings by admins only.
--   P  reputation guard: below min volume never pauses; bounce rate exactly 5% does not pause, above
--      does; complaint rate above 0.1% pauses; tenant admins + platform admins are notified; SES
--      feedback is attributed by the stored SES MessageId (else the tenant tag) and a redelivery is
--      not double counted; only a platform admin resumes, with a note and a held-mail decision.
--   X  adversarial: public suffixes refused; a domain another tenant verified (or its parent /
--      subdomain) cannot be claimed or verified by anyone else until a platform admin releases it;
--      pending claims do not lock others out; a resumed domain is judged only on mail sent after the
--      review (not re-paused within the hour on the bounces just reviewed) yet pauses again on new
--      bad mail; a held message is held once; a platform admin with no organisation is notified.
--   E  claim expiry (owner decision, PR #48): a new claim expires 7 days after it is added; it cannot
--      be expired before then; a domain that has verified never expires (not even after a later
--      failed check); expiry keeps the row as history (expired_at), discards held mail and notifies
--      the tenant's company admins; one warning a day before; only the tenant's own company admins
--      claim (a platform admin cannot, for any tenant, including its own); re-adding after expiry
--      starts a fresh 7 days.
--   V  hygiene: SECURITY DEFINER search_path pinned, writers VOLATILE, service-only RPCs closed to
--      anon/authenticated, auditor write block attached.

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_a uuid; v_b uuid; v_c uuid; v_p uuid;
  v_admin_a uuid := gen_random_uuid(); v_emp_a uuid := gen_random_uuid(); v_admin_b uuid := gen_random_uuid();
  v_plat uuid := gen_random_uuid(); v_plat2 uuid := gen_random_uuid();
  v_admin_c uuid := gen_random_uuid(); v_admin_d uuid := gen_random_uuid(); v_admin_e uuid := gen_random_uuid();
  v_d uuid; v_e uuid; v_dom_c uuid; v_dom_d uuid; v_dom_e uuid; v_held2 uuid; v_msg text;
  v_dom_a uuid; v_dom_b uuid; v_dom_a2 uuid; v_held uuid;
  v_j jsonb; v_n int; v_s text; v_raised boolean; v_state text;
  v_f uuid; v_g uuid; v_admin_f uuid := gen_random_uuid(); v_admin_g uuid := gen_random_uuid();
  v_dom_f uuid; v_dom_f2 uuid; v_dom_g uuid; v_held_f uuid; v_ts timestamptz;
begin
  -- ─── fixtures ───
  insert into public.tenants (name, slug, plan) values ('TED A', 'ted-a-' || substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('TED B', 'ted-b-' || substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  insert into public.tenants (name, slug, plan) values ('TED C', 'ted-c-' || substr(md5(random()::text),1,8), 'starter') returning id into v_c;
  insert into public.tenants (name, slug, plan) values ('TED Platform', 'ted-p-' || substr(md5(random()::text),1,8), 'starter') returning id into v_p;
  insert into public.tenants (name, slug, plan) values ('TED D', 'ted-d-' || substr(md5(random()::text),1,8), 'starter') returning id into v_d;
  insert into public.tenants (name, slug, plan) values ('TED E', 'ted-e-' || substr(md5(random()::text),1,8), 'starter') returning id into v_e;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ted-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin_a, v_emp_a, v_admin_b, v_plat, v_plat2, v_admin_c, v_admin_d, v_admin_e]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin_a, v_a, 'TED Admin A'), (v_emp_a, v_a, 'TED Worker A'), (v_admin_b, v_b, 'TED Admin B'), (v_plat, v_p, 'TED Platform'),
         (v_admin_c, v_c, 'TED Admin C'), (v_admin_d, v_d, 'TED Admin D'), (v_admin_e, v_e, 'TED Admin E')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin_a, 'company_admin'), (v_emp_a, 'employee'), (v_admin_b, 'company_admin'), (v_plat, 'platform_admin'),
         (v_plat2, 'platform_admin'), (v_admin_c, 'company_admin'), (v_admin_d, 'company_admin'), (v_admin_e, 'company_admin')
  on conflict do nothing;
  -- v_plat2: a platform admin with no organisation of their own (no tenant on the profile).
  update public.profiles set tenant_id = null where id = v_plat2;
  -- Deterministic thresholds for the test (the shipped defaults).
  update public.email_reputation_settings set window_days = 7, min_sends = 200, bounce_rate_threshold = 0.05, complaint_rate_threshold = 0.001 where id = 1;

  -- ============================================================================================
  -- D: domain rules
  -- ============================================================================================
  if public.email_domain_rejection('gmail.com') is null then fails := fails || coalesce('[D1 gmail accepted] ', '[tenant_email_domains_regression.sql:71 failure (message had a NULL part)]'); end if;
  if public.email_domain_rejection('Hotmail.com.au') is null then fails := fails || coalesce('[D2 hotmail.com.au accepted] ', '[tenant_email_domains_regression.sql:72 failure (message had a NULL part)]'); end if;
  if public.email_domain_rejection('notify.prtcas.com.au') is null then fails := fails || coalesce('[D3 platform subdomain accepted] ', '[tenant_email_domains_regression.sql:73 failure (message had a NULL part)]'); end if;
  if public.email_domain_rejection('protectorcare.com.au') is null then fails := fails || coalesce('[D4 platform domain accepted] ', '[tenant_email_domains_regression.sql:74 failure (message had a NULL part)]'); end if;
  if public.email_domain_rejection('https://x.com.au') is null then fails := fails || coalesce('[D5 URL accepted] ', '[tenant_email_domains_regression.sql:75 failure (message had a NULL part)]'); end if;
  if public.email_domain_rejection('sunrise-care.com.au') is not null then fails := fails || coalesce('[D6 valid domain refused] ', '[tenant_email_domains_regression.sql:76 failure (message had a NULL part)]'); end if;

  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'sunrise-care.com.au', v_emp_a);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[D7 an employee claimed a domain] ', '[tenant_email_domains_regression.sql:81 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'sunrise-care.com.au', v_admin_b);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[D8 another tenant''s admin claimed a domain for A] ', '[tenant_email_domains_regression.sql:85 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'gmail.com', v_admin_a);
  exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[D9 free-mail domain claimed] ', '[tenant_email_domains_regression.sql:89 failure (message had a NULL part)]'); end if;

  v_dom_a := public.begin_tenant_email_domain(v_a, ' Sunrise-Care.COM.au ', v_admin_a, 'Care Team', 'hello', null);
  select domain || '|' || mail_from_domain || '|' || configuration_set || '|' || status into v_s from public.tenant_email_domains where id = v_dom_a;
  if v_s is distinct from 'sunrise-care.com.au|mail.sunrise-care.com.au|pc-tenant-' || replace(v_a::text, '-', '') || '|pending' then
    fails := fails || coalesce(format('[D10 claim stored wrong: %s] ', v_s), '[tenant_email_domains_regression.sql:94 failure (message had a NULL part)]');
  end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_a, 'other-care.com.au', v_admin_a);
  exception when unique_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[D11 second active domain for one tenant] ', '[tenant_email_domains_regression.sql:99 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_b, 'sunrise-care.com.au', v_admin_b);
  exception when unique_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[D12 two tenants hold the same active domain] ', '[tenant_email_domains_regression.sql:103 failure (message had a NULL part)]'); end if;
  v_dom_b := public.begin_tenant_email_domain(v_b, 'bluegum-care.com.au', v_admin_b);

  -- ============================================================================================
  -- R: RLS
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_a, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.tenant_email_domains where tenant_id in (v_a, v_b);
  if v_n <> 1 then fails := fails || coalesce(format('[R1 admin A should see only its own domain, saw %s] ', v_n), '[tenant_email_domains_regression.sql:112 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.tenant_email_domains where id = v_dom_b;
  if v_n <> 0 then fails := fails || coalesce('[R2 admin A read tenant B''s domain] ', '[tenant_email_domains_regression.sql:114 failure (message had a NULL part)]'); end if;
  begin
    insert into public.tenant_email_domains (tenant_id, domain, mail_from_domain) values (v_a, 'evil-care.com.au', 'mail.evil-care.com.au');
    fails := fails || coalesce('[R3 admin inserted a domain directly] ', '[tenant_email_domains_regression.sql:117 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.tenant_email_domains set status = 'verified', dkim_status = 'SUCCESS', verified_for_sending = true where id = v_dom_a;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[R4 admin marked its own domain verified directly] ', '[tenant_email_domains_regression.sql:122 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then null; end;
  begin
    update public.tenant_email_domains set paused_at = null where id = v_dom_a;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[R5 admin un-paused directly] ', '[tenant_email_domains_regression.sql:127 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.email_held_messages limit 1;
    fails := fails || coalesce('[R6 admin read held mail] ', '[tenant_email_domains_regression.sql:131 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  v_raised := false;
  begin perform public.resolve_email_sender(v_a, 'crm'); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[R7 a user can call resolve_email_sender] ', '[tenant_email_domains_regression.sql:135 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_a, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.tenant_email_domains where tenant_id = v_a;
  if v_n <> 0 then fails := fails || coalesce('[R8 an employee read the tenant domain] ', '[tenant_email_domains_regression.sql:138 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.tenant_email_domains where tenant_id in (v_a, v_b);
  if v_n <> 2 then fails := fails || coalesce(format('[R9 platform admin should see both domains, saw %s] ', v_n), '[tenant_email_domains_regression.sql:141 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- S: sender selection
  -- ============================================================================================
  v_j := public.resolve_email_sender(null, 'transactional');
  if v_j->>'mode' is distinct from 'platform' then fails := fails || coalesce('[S1 no tenant should use the platform sender] ', '[tenant_email_domains_regression.sql:148 failure (message had a NULL part)]'); end if;
  v_j := public.resolve_email_sender(v_c, 'transactional');
  if v_j->>'mode' is distinct from 'platform' or v_j->>'reason' is distinct from 'no_custom_domain' then fails := fails || coalesce(format('[S2 tenant without a domain: %s] ', v_j), '[tenant_email_domains_regression.sql:150 failure (message had a NULL part)]'); end if;
  v_j := public.resolve_email_sender(v_a, 'transactional');
  if v_j->>'mode' is distinct from 'platform' or v_j->>'reason' is distinct from 'domain_not_verified' then fails := fails || coalesce(format('[S3 pending domain must not send: %s] ', v_j), '[tenant_email_domains_regression.sql:152 failure (message had a NULL part)]'); end if;

  -- SES reports DKIM pending → still pending; DKIM success + verified for sending → verified.
  v_j := public.record_tenant_email_domain_status(v_dom_a, 'PENDING', 'PENDING', false, array['t1','t2','t3'], null);
  if v_j->>'status' is distinct from 'pending' then fails := fails || coalesce(format('[S4 pending recorded as %s] ', v_j->>'status'), '[tenant_email_domains_regression.sql:156 failure (message had a NULL part)]'); end if;
  select array_length(dkim_tokens, 1) into v_n from public.tenant_email_domains where id = v_dom_a;
  if v_n is distinct from 3 then fails := fails || coalesce('[S5 DKIM tokens not stored] ', '[tenant_email_domains_regression.sql:158 failure (message had a NULL part)]'); end if;
  v_j := public.record_tenant_email_domain_status(v_dom_a, 'SUCCESS', 'PENDING', true, null, null);
  if v_j->>'status' is distinct from 'verified' then fails := fails || coalesce(format('[S6 verified recorded as %s] ', v_j->>'status'), '[tenant_email_domains_regression.sql:160 failure (message had a NULL part)]'); end if;
  v_j := public.resolve_email_sender(v_a, 'transactional');
  if v_j->>'mode' is distinct from 'tenant' or v_j->>'from_address' is distinct from 'hello@sunrise-care.com.au' or v_j->>'from_name' is distinct from 'Care Team'
     or v_j->>'configuration_set' is distinct from 'pc-tenant-' || replace(v_a::text, '-', '') then
    fails := fails || coalesce(format('[S7 verified tenant sender wrong: %s] ', v_j), '[tenant_email_domains_regression.sql:164 failure (message had a NULL part)]');
  end if;
  v_j := public.resolve_email_sender(v_a, 'platform');
  if v_j->>'mode' is distinct from 'platform' then fails := fails || coalesce('[S8 platform mail left the platform sender] ', '[tenant_email_domains_regression.sql:167 failure (message had a NULL part)]'); end if;
  v_j := public.record_tenant_email_domain_status(v_dom_b, 'FAILED', 'NOT_STARTED', false, null, null);
  if v_j->>'status' is distinct from 'failed' then fails := fails || coalesce('[S9 failed DKIM not recorded as failed] ', '[tenant_email_domains_regression.sql:169 failure (message had a NULL part)]'); end if;
  if public.resolve_email_sender(v_b, 'crm')->>'mode' is distinct from 'platform' then fails := fails || coalesce('[S10 failed domain used for sending] ', '[tenant_email_domains_regression.sql:170 failure (message had a NULL part)]'); end if;

  -- Sender settings: admin only; blank name falls back to the organisation name.
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_a, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.set_tenant_email_sender('Hacker', 'billing', null); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[S11 an employee changed the sender] ', '[tenant_email_domains_regression.sql:176 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_a, 'role', 'authenticated')::text, true);
  perform public.set_tenant_email_sender('', 'care.team', 'Office@Sunrise-Care.com.au');
  v_j := public.resolve_email_sender(v_a, 'crm');
  if v_j->>'from_name' is distinct from 'TED A' or v_j->>'from_address' is distinct from 'care.team@sunrise-care.com.au' or v_j->>'reply_to' is distinct from 'office@sunrise-care.com.au' then
    fails := fails || coalesce(format('[S12 sender settings not applied: %s] ', v_j), '[tenant_email_domains_regression.sql:181 failure (message had a NULL part)]');
  end if;
  v_raised := false;
  begin perform public.set_tenant_email_sender('X', 'bad local', null); exception when check_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[S13 invalid local part accepted] ', '[tenant_email_domains_regression.sql:185 failure (message had a NULL part)]'); end if;
  -- The page's own view reports the same decision.
  v_j := public.get_tenant_email_domain();
  if v_j->'domain'->>'domain' is distinct from 'sunrise-care.com.au' or v_j->'sender_crm'->>'mode' is distinct from 'tenant' then
    fails := fails || coalesce('[S14 get_tenant_email_domain disagrees with resolve_email_sender] ', '[tenant_email_domains_regression.sql:189 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_a, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.get_tenant_email_domain(); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[S15 an employee read the email domain page data] ', '[tenant_email_domains_regression.sql:194 failure (message had a NULL part)]'); end if;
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
  if coalesce(v_raised, true) then fails := fails || coalesce('[P1 paused below the minimum volume] ', '[tenant_email_domains_regression.sql:207 failure (message had a NULL part)]'); end if;
  select hard_bounces into v_n from public._tenant_email_rates(v_a);
  if v_n is distinct from 11 then fails := fails || coalesce(format('[P2 bounces not attributed by SES MessageId: %s] ', v_n), '[tenant_email_domains_regression.sql:209 failure (message had a NULL part)]'); end if;
  -- A redelivered SNS message does not count twice.
  v_j := public.record_email_feedback('ses-a-1', 'bounce', array['r1@example.test'], '{}'::jsonb, null);
  if (v_j->>'recorded')::int is distinct from 0 then fails := fails || coalesce('[P3 SNS redelivery double counted] ', '[tenant_email_domains_regression.sql:212 failure (message had a NULL part)]'); end if;
  -- The 200th send: 11/200 = 5.5% > 5% → the hourly sweep pauses A and notifies.
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id) values ('ted-a-200', 'x', 'r200@example.test', 'sent', v_a);
  v_n := public.evaluate_all_tenant_email_reputation();
  select paused_at is not null and paused_auto into v_raised from public.tenant_email_domains where id = v_dom_a;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[P4 5.5% bounce rate over 200 sends did not pause] ', '[tenant_email_domains_regression.sql:217 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id in (v_admin_a, v_plat) and title like 'Email domain paused:%sunrise-care%';
  if v_n <> 2 then fails := fails || coalesce(format('[P5 expected tenant admin + platform admin notified, got %s] ', v_n), '[tenant_email_domains_regression.sql:219 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id in (v_emp_a, v_admin_b) and title like 'Email domain paused:%';
  if v_n <> 0 then fails := fails || coalesce('[P6 an employee / other tenant was notified] ', '[tenant_email_domains_regression.sql:221 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_plat2 and tenant_id = v_a and title like 'Email domain paused:%sunrise-care%';
  if v_n <> 1 then fails := fails || coalesce(format('[X16 platform admin without an organisation not notified (%s)] ', v_n), '[tenant_email_domains_regression.sql:223 failure (message had a NULL part)]'); end if;

  -- Paused: CRM held, transactional from the platform.
  v_j := public.resolve_email_sender(v_a, 'crm');
  if v_j->>'mode' is distinct from 'hold' then fails := fails || coalesce(format('[P7 paused CRM not held: %s] ', v_j), '[tenant_email_domains_regression.sql:227 failure (message had a NULL part)]'); end if;
  v_j := public.resolve_email_sender(v_a, 'transactional');
  if v_j->>'mode' is distinct from 'platform' or v_j->>'reason' is distinct from 'domain_paused' then fails := fails || coalesce(format('[P8 paused transactional not on platform: %s] ', v_j), '[tenant_email_domains_regression.sql:229 failure (message had a NULL part)]'); end if;
  v_held := public.hold_tenant_email(v_a, 'transactional_emails',
              jsonb_build_object('message_id', 'ted-held-1', 'to', 'held@example.test', 'label', 'staff-message', 'tenant_id', v_a), v_dom_a);
  select status into v_state from public.email_send_log where message_id = 'ted-held-1' order by created_at desc limit 1;
  if v_state is distinct from 'held' then fails := fails || coalesce('[P9 held message not logged as held] ', '[tenant_email_domains_regression.sql:233 failure (message had a NULL part)]'); end if;

  -- Tenant B (boundary): exactly 10/200 = 5.0% bounces does not pause; one complaint (0.5%) does.
  perform public.record_tenant_email_domain_status(v_dom_b, 'SUCCESS', 'SUCCESS', true, array['b1','b2','b3'], null);
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id)
  select 'ted-b-' || g, 'invoice', 'b' || g || '@example.test', 'sent', v_b, 'ses-b-' || g from generate_series(1, 200) g;
  for v_n in 1..10 loop
    perform public.record_email_feedback('ses-b-' || v_n, 'bounce', array['b' || v_n || '@example.test'], '{}'::jsonb, null);
  end loop;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_b;
  if coalesce(v_raised, true) then fails := fails || coalesce('[P10 exactly 5% bounce rate paused (limit is "over 5%")] ', '[tenant_email_domains_regression.sql:243 failure (message had a NULL part)]'); end if;
  v_j := public.record_email_feedback('ses-b-50', 'complaint', array['b50@example.test'], '{}'::jsonb, null);
  if v_j->>'tenant_id' is distinct from v_b::text then fails := fails || coalesce('[P11 complaint not attributed to B] ', '[tenant_email_domains_regression.sql:245 failure (message had a NULL part)]'); end if;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_b;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[P12 0.5% complaint rate did not pause] ', '[tenant_email_domains_regression.sql:247 failure (message had a NULL part)]'); end if;
  -- Tag fallback: an SES message we have no row for is attributed by its tenant_id tag.
  v_j := public.record_email_feedback('ses-unknown-1', 'bounce', array['tag@example.test'], '{}'::jsonb, v_c::text);
  if v_j->>'tenant_id' is distinct from v_c::text then fails := fails || coalesce('[P13 tenant tag fallback not used] ', '[tenant_email_domains_regression.sql:250 failure (message had a NULL part)]'); end if;
  v_j := public.record_email_feedback('ses-unknown-2', 'bounce', array['tag2@example.test'], '{}'::jsonb, 'not-a-uuid');
  if v_j->>'tenant_id' is not null then fails := fails || coalesce('[P14 garbage tag attributed] ', '[tenant_email_domains_regression.sql:252 failure (message had a NULL part)]'); end if;

  -- Pause / resume permissions.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_a, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.resume_tenant_email_domain(v_dom_a, 'we cleaned the list', true); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[P15 a tenant admin resumed their own auto-pause] ', '[tenant_email_domains_regression.sql:258 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.platform_tenant_email_domains(); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[P16 a tenant admin listed every tenant''s domain] ', '[tenant_email_domains_regression.sql:261 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.platform_tenant_email_domains() where tenant_id in (v_a, v_b) and paused_at is not null;
  if v_n <> 2 then fails := fails || coalesce(format('[P17 platform list should show both paused domains, got %s] ', v_n), '[tenant_email_domains_regression.sql:264 failure (message had a NULL part)]'); end if;
  select held_count into v_n from public.platform_tenant_email_domains() where tenant_id = v_a;
  if v_n is distinct from 1 then fails := fails || coalesce(format('[P18 held count wrong: %s] ', v_n), '[tenant_email_domains_regression.sql:266 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.resume_tenant_email_domain(v_dom_a, '  ', true); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[P19 resumed without a review note] ', '[tenant_email_domains_regression.sql:269 failure (message had a NULL part)]'); end if;
  v_j := public.resume_tenant_email_domain(v_dom_a, 'Bounced list removed; reviewed with tenant', true);
  if (v_j->>'held_released')::int is distinct from 1 then fails := fails || coalesce(format('[P20 held mail not released: %s] ', v_j), '[tenant_email_domains_regression.sql:271 failure (message had a NULL part)]'); end if;
  select released_at is not null into v_raised from public.email_held_messages where id = v_held;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[P21 held row not marked released] ', '[tenant_email_domains_regression.sql:273 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.email_send_log
   where message_id = 'ted-held-1' and status = 'pending' and metadata->>'released' = 'true' and tenant_id = v_a;
  if v_n <> 1 then fails := fails || coalesce('[P22 released mail not re-queued (no pending row)] ', '[tenant_email_domains_regression.sql:276 failure (message had a NULL part)]'); end if;
  if public.resolve_email_sender(v_a, 'crm')->>'mode' is distinct from 'tenant' then fails := fails || coalesce('[P23 resumed domain not used again] ', '[tenant_email_domains_regression.sql:277 failure (message had a NULL part)]'); end if;
  -- A manual pause needs a reason.
  v_raised := false;
  begin perform public.pause_tenant_email_domain(v_dom_a, ''); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[P24 paused without a reason] ', '[tenant_email_domains_regression.sql:281 failure (message had a NULL part)]'); end if;
  perform public.pause_tenant_email_domain(v_dom_a, 'Manual review');
  select paused_at is not null and not paused_auto into v_raised from public.tenant_email_domains where id = v_dom_a;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[P25 manual pause not recorded] ', '[tenant_email_domains_regression.sql:284 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.pause_tenant_email_domain(v_dom_a, 'grief'); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[P26 a tenant admin paused another tenant] ', '[tenant_email_domains_regression.sql:288 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  -- Removal keeps history, discards held mail and frees the tenant to add another domain.
  perform public.hold_tenant_email(v_a, 'transactional_emails', jsonb_build_object('message_id', 'ted-held-2', 'to', 'h2@example.test'), v_dom_a);
  v_raised := false;
  begin perform public.mark_tenant_email_domain_removed(v_dom_a, v_admin_b); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[P27 another tenant''s admin removed A''s domain] ', '[tenant_email_domains_regression.sql:295 failure (message had a NULL part)]'); end if;
  perform public.mark_tenant_email_domain_removed(v_dom_a, v_admin_a);
  select count(*) into v_n from public.email_held_messages where tenant_id = v_a and released_at is null and discarded_at is null;
  if v_n <> 0 then fails := fails || coalesce('[P28 held mail left open after removal] ', '[tenant_email_domains_regression.sql:298 failure (message had a NULL part)]'); end if;
  if public.resolve_email_sender(v_a, 'crm')->>'reason' is distinct from 'no_custom_domain' then fails := fails || coalesce('[P29 removed domain still selected] ', '[tenant_email_domains_regression.sql:299 failure (message had a NULL part)]'); end if;
  v_dom_a2 := public.begin_tenant_email_domain(v_a, 'sunrise-care.com.au', v_admin_a);
  select count(*) into v_n from public.tenant_email_domains where tenant_id = v_a;
  if v_n <> 2 then fails := fails || coalesce('[P30 history not kept on re-add] ', '[tenant_email_domains_regression.sql:302 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- X: adversarial
  -- ============================================================================================
  if public.email_domain_rejection('com.au') is null then fails := fails || coalesce('[X1 public suffix com.au accepted] ', '[tenant_email_domains_regression.sql:307 failure (message had a NULL part)]'); end if;
  if public.email_domain_rejection('co.uk') is null then fails := fails || coalesce('[X1b public suffix co.uk accepted] ', '[tenant_email_domains_regression.sql:308 failure (message had a NULL part)]'); end if;

  -- Resume is judged on mail after the review: C is auto-paused on old mail, resumed, and the hourly
  -- sweep must not pause it again on the same bounces; new bad mail after the resume does pause it.
  v_dom_c := public.begin_tenant_email_domain(v_c, 'wattle-care.com.au', v_admin_c);
  perform public.record_tenant_email_domain_status(v_dom_c, 'SUCCESS', 'SUCCESS', true, array['c1','c2','c3'], null);
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id)
  select 'ted-c-' || g, 'staff-message', 'c' || g || '@example.test', 'sent', v_c, 'ses-c-' || g from generate_series(1, 200) g;
  for v_n in 1..11 loop
    perform public.record_email_feedback('ses-c-' || v_n, 'bounce', array['c' || v_n || '@example.test'], '{}'::jsonb, null);
  end loop;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_c;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[X2 C (11/200 bounces) not auto-paused] ', '[tenant_email_domains_regression.sql:320 failure (message had a NULL part)]'); end if;
  -- Everything so far happened two hours ago (a transaction has one now()).
  update public.email_send_log set created_at = now() - interval '2 hours' where tenant_id = v_c;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  perform public.resume_tenant_email_domain(v_dom_c, 'List cleaned; reviewed', false);
  perform set_config('request.jwt.claims', '', true);
  perform public.evaluate_all_tenant_email_reputation();
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_c;
  if coalesce(v_raised, true) then fails := fails || coalesce('[X3 resumed domain re-paused on the bounces that were just reviewed] ', '[tenant_email_domains_regression.sql:328 failure (message had a NULL part)]'); end if;
  insert into public.email_send_log (message_id, template_name, recipient_email, status, tenant_id, provider_message_id)
  select 'ted-c2-' || g, 'staff-message', 'cc' || g || '@example.test', 'sent', v_c, 'ses-c2-' || g from generate_series(1, 200) g;
  for v_n in 1..11 loop
    perform public.record_email_feedback('ses-c2-' || v_n, 'bounce', array['cc' || v_n || '@example.test'], '{}'::jsonb, null);
  end loop;
  select paused_at is not null into v_raised from public.tenant_email_domains where id = v_dom_c;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[X4 bad mail after a resume did not pause again] ', '[tenant_email_domains_regression.sql:335 failure (message had a NULL part)]'); end if;

  -- A's sunrise-care.com.au was verified (then removed and re-claimed by A): nobody else may claim it,
  -- nor a subdomain of it. C's wattle-care.com.au is verified: its subdomain is refused.
  v_msg := null;
  begin perform public.begin_tenant_email_domain(v_d, 'mail.sunrise-care.com.au', v_admin_d);
  exception when unique_violation then v_msg := sqlerrm; end;
  if v_msg is null then fails := fails || coalesce('[X5 subdomain of another tenant''s verified domain claimed] ', '[tenant_email_domains_regression.sql:342 failure (message had a NULL part)]'); end if;
  v_msg := null;
  begin perform public.begin_tenant_email_domain(v_d, 'shop.wattle-care.com.au', v_admin_d);
  exception when unique_violation then v_msg := sqlerrm; end;
  if v_msg is null or v_msg not like '%overlaps%' then fails := fails || coalesce(format('[X6 subdomain of an active verified domain: %s] ', v_msg), '[tenant_email_domains_regression.sql:346 failure (message had a NULL part)]'); end if;
  -- A pending (unverifiable) claim does not lock others out of its subdomains ...
  v_dom_e := public.begin_tenant_email_domain(v_e, 'pending-parent.com.au', v_admin_e);
  v_dom_d := public.begin_tenant_email_domain(v_d, 'shop.pending-parent.com.au', v_admin_d);
  if v_dom_d is null then fails := fails || coalesce('[X7 pending parent claim blocked a subdomain claim] ', '[tenant_email_domains_regression.sql:350 failure (message had a NULL part)]'); end if;
  -- ... but once one side verifies, the other cannot verify off it.
  perform public.record_tenant_email_domain_status(v_dom_e, 'SUCCESS', 'SUCCESS', true, null, null);
  v_j := public.record_tenant_email_domain_status(v_dom_d, 'SUCCESS', 'SUCCESS', true, null, null);
  if v_j->>'status' is distinct from 'failed' then fails := fails || coalesce(format('[X8 subdomain verified off another tenant''s domain: %s] ', v_j), '[tenant_email_domains_regression.sql:354 failure (message had a NULL part)]'); end if;
  if public.resolve_email_sender(v_d, 'crm')->>'mode' is distinct from 'platform' then fails := fails || coalesce('[X9 overlapping domain used for sending] ', '[tenant_email_domains_regression.sql:355 failure (message had a NULL part)]'); end if;
  select ever_verified into v_raised from public.tenant_email_domains where id = v_dom_d;
  if coalesce(v_raised, true) then fails := fails || coalesce('[X10 overlapping domain marked ever verified] ', '[tenant_email_domains_regression.sql:357 failure (message had a NULL part)]'); end if;

  -- Transfer: B's verified bluegum-care.com.au is removed; D cannot take it until a platform admin releases it.
  perform public.mark_tenant_email_domain_removed(v_dom_b, v_admin_b);
  perform public.mark_tenant_email_domain_removed(v_dom_d, v_admin_d);
  v_msg := null;
  begin perform public.begin_tenant_email_domain(v_d, 'bluegum-care.com.au', v_admin_d);
  exception when unique_violation then v_msg := sqlerrm; end;
  if v_msg is null or v_msg not like 'domain_previously_verified%' then fails := fails || coalesce(format('[X11 previously verified domain taken over: %s] ', v_msg), '[tenant_email_domains_regression.sql:365 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_d, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.release_email_domain_for_transfer('bluegum-care.com.au', 'mine now'); exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[X12 a tenant admin released a domain for transfer] ', '[tenant_email_domains_regression.sql:369 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin perform public.release_email_domain_for_transfer('sunrise-care.com.au', 'x'); exception when unique_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[X13 released a domain that is still active] ', '[tenant_email_domains_regression.sql:373 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.release_email_domain_for_transfer('bluegum-care.com.au', ' '); exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[X14 released without a note] ', '[tenant_email_domains_regression.sql:376 failure (message had a NULL part)]'); end if;
  v_n := public.release_email_domain_for_transfer('BlueGum-Care.com.au', 'New owner confirmed by DNS TXT and ABN');
  if v_n is distinct from 1 then fails := fails || coalesce(format('[X15 release touched %s rows] ', v_n), '[tenant_email_domains_regression.sql:378 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  v_dom_d := public.begin_tenant_email_domain(v_d, 'bluegum-care.com.au', v_admin_d);
  if v_dom_d is null then fails := fails || coalesce('[X17 released domain could not be claimed] ', '[tenant_email_domains_regression.sql:381 failure (message had a NULL part)]'); end if;

  -- A queue message re-read after its delete failed is held once.
  v_held := public.hold_tenant_email(v_c, 'transactional_emails', jsonb_build_object('message_id', 'ted-held-dup', 'to', 'd@example.test'), v_dom_c);
  v_held2 := public.hold_tenant_email(v_c, 'transactional_emails', jsonb_build_object('message_id', 'ted-held-dup', 'to', 'd@example.test'), v_dom_c);
  select count(*) into v_n from public.email_held_messages where message_id = 'ted-held-dup';
  if v_held2 is distinct from v_held or v_n <> 1 then fails := fails || coalesce(format('[X18 message held twice (%s rows)] ', v_n), '[tenant_email_domains_regression.sql:387 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- E: claim expiry
  -- ============================================================================================
  insert into public.tenants (name, slug, plan) values ('TED F', 'ted-f-' || substr(md5(random()::text),1,8), 'starter') returning id into v_f;
  insert into public.tenants (name, slug, plan) values ('TED G', 'ted-g-' || substr(md5(random()::text),1,8), 'starter') returning id into v_g;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ted-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin_f, v_admin_g]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin_f, v_f, 'TED Admin F'), (v_admin_g, v_g, 'TED Admin G')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_admin_f, 'company_admin'), (v_admin_g, 'company_admin') on conflict do nothing;

  -- Only the tenant's own company admins claim.
  if coalesce(public._is_tenant_company_admin(v_plat, v_p), true) then fails := fails || coalesce('[E1 platform admin counted as a company admin of its own tenant] ', '[tenant_email_domains_regression.sql:402 failure (message had a NULL part)]'); end if;
  if not coalesce(public._is_tenant_company_admin(v_admin_f, v_f), false) then fails := fails || coalesce('[E2 company admin of F not recognised] ', '[tenant_email_domains_regression.sql:403 failure (message had a NULL part)]'); end if;
  if coalesce(public._is_tenant_company_admin(v_admin_f, v_g), true) then fails := fails || coalesce('[E3 company admin of F recognised for G] ', '[tenant_email_domains_regression.sql:404 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_p, 'platform-own-care.com.au', v_plat);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E4 a platform admin claimed a domain for its own tenant] ', '[tenant_email_domains_regression.sql:408 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_f, 'fern-care.com.au', v_plat);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E5 a platform admin claimed a domain for another tenant] ', '[tenant_email_domains_regression.sql:412 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_f, 'fern-care.com.au', v_plat2);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E6 a platform admin with no organisation claimed a domain] ', '[tenant_email_domains_regression.sql:416 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  select (public.get_tenant_email_domain()->>'can_claim')::boolean into v_raised;
  if coalesce(v_raised, true) then fails := fails || coalesce('[E7 page data offers a platform admin the add form] ', '[tenant_email_domains_regression.sql:419 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_f, 'role', 'authenticated')::text, true);
  select (public.get_tenant_email_domain()->>'can_claim')::boolean into v_raised;
  if not coalesce(v_raised, false) then fails := fails || coalesce('[E8 page data denies the company admin the add form] ', '[tenant_email_domains_regression.sql:422 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', null, true);

  -- A new claim expires 7 days after it is added.
  v_dom_f := public.begin_tenant_email_domain(v_f, 'fern-care.com.au', v_admin_f);
  select claim_expires_at into v_ts from public.tenant_email_domains where id = v_dom_f;
  if v_ts is null or v_ts < now() + interval '7 days' - interval '1 minute' or v_ts > now() + interval '7 days' + interval '1 minute' then
    fails := fails || coalesce(format('[E9 new claim should expire in 7 days, expires %s] ', v_ts), '[tenant_email_domains_regression.sql:429 failure (message had a NULL part)]');
  end if;
  -- A claim cannot be made non-expiring without verifying.
  v_raised := false;
  begin update public.tenant_email_domains set claim_expires_at = null where id = v_dom_f;
  exception when check_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E10 unverified claim made non-expiring] ', '[tenant_email_domains_regression.sql:435 failure (message had a NULL part)]'); end if;

  -- Day 6 + 23h59m: not expired, not due; the one-day warning goes out once.
  update public.tenant_email_domains
     set created_at = now() - interval '6 days 23 hours 59 minutes',
         claim_expires_at = now() - interval '6 days 23 hours 59 minutes' + interval '7 days'
   where id = v_dom_f;
  if exists (select 1 from public.tenant_email_domains_due_for_expiry() where id = v_dom_f) then
    fails := fails || coalesce('[E11 claim due before 7 days] ', '[tenant_email_domains_regression.sql:443 failure (message had a NULL part)]');
  end if;
  v_raised := false;
  begin perform public.expire_tenant_email_domain(v_dom_f);
  exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E12 claim expired before 7 days] ', '[tenant_email_domains_regression.sql:448 failure (message had a NULL part)]'); end if;
  if (select removed_at from public.tenant_email_domains where id = v_dom_f) is not null then fails := fails || coalesce('[E13 early expiry removed the row] ', '[tenant_email_domains_regression.sql:449 failure (message had a NULL part)]'); end if;
  perform public.warn_expiring_tenant_email_domains();
  perform public.warn_expiring_tenant_email_domains();
  select count(*) into v_n from public.notifications where user_id = v_admin_f and title = 'Email domain claim expires soon: fern-care.com.au';
  if v_n <> 1 then fails := fails || coalesce(format('[E14 expected one expiry warning to the company admin, got %s] ', v_n), '[tenant_email_domains_regression.sql:453 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id in (v_plat, v_plat2, v_admin_a) and title like 'Email domain claim expires soon:%fern-care%';
  if v_n <> 0 then fails := fails || coalesce(format('[E15 expiry warning sent outside the tenant''s company admins (%s)] ', v_n), '[tenant_email_domains_regression.sql:455 failure (message had a NULL part)]'); end if;

  -- Held mail for the claim (e.g. a platform admin paused it) is discarded on expiry, as on removal.
  v_held_f := public.hold_tenant_email(v_f, 'transactional_emails',
                jsonb_build_object('message_id', 'ted-f-held-1', 'to', 'f@example.test', 'label', 'crm'), v_dom_f);

  -- Exactly 7 days: due and expirable.
  update public.tenant_email_domains set created_at = now() - interval '7 days', claim_expires_at = now() where id = v_dom_f;
  if not exists (select 1 from public.tenant_email_domains_due_for_expiry() where id = v_dom_f) then
    fails := fails || coalesce('[E16 claim not due at 7 days] ', '[tenant_email_domains_regression.sql:464 failure (message had a NULL part)]');
  end if;
  v_j := public.expire_tenant_email_domain(v_dom_f);
  if not coalesce((v_j->>'expired')::boolean, false) then fails := fails || coalesce(format('[E17 expiry did not report expired: %s] ', v_j), '[tenant_email_domains_regression.sql:467 failure (message had a NULL part)]'); end if;
  select status || '|' || (removed_at is not null)::text || '|' || (expired_at is not null)::text || '|' || coalesce(removed_by::text, 'null')
    into v_s from public.tenant_email_domains where id = v_dom_f;
  if v_s is distinct from 'removed|true|true|null' then fails := fails || coalesce(format('[E18 expired row not kept as expired history: %s] ', v_s), '[tenant_email_domains_regression.sql:470 failure (message had a NULL part)]'); end if;
  if (select discarded_at from public.email_held_messages where id = v_held_f) is null then fails := fails || coalesce('[E19 held mail not discarded on expiry] ', '[tenant_email_domains_regression.sql:471 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_admin_f and title = 'Email domain claim expired: fern-care.com.au';
  if v_n <> 1 then fails := fails || coalesce(format('[E20 company admin not notified of expiry (%s)] ', v_n), '[tenant_email_domains_regression.sql:473 failure (message had a NULL part)]'); end if;
  if public.resolve_email_sender(v_f, 'crm')->>'reason' is distinct from 'no_custom_domain' then fails := fails || coalesce('[E21 expired claim still selected as sender] ', '[tenant_email_domains_regression.sql:474 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public.expire_tenant_email_domain(v_dom_f);
  exception when sqlstate 'PT404' then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E22 an expired claim expired twice] ', '[tenant_email_domains_regression.sql:478 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_f, 'role', 'authenticated')::text, true);
  select count(*) into v_n from jsonb_array_elements(public.get_tenant_email_domain()->'history') h where h->>'expired_at' is not null;
  if v_n <> 1 then fails := fails || coalesce('[E23 expiry missing from the history the page shows] ', '[tenant_email_domains_regression.sql:481 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', null, true);

  -- Re-adding after expiry: only the company admin, with a fresh 7 days.
  v_raised := false;
  begin perform public.begin_tenant_email_domain(v_f, 'fern-care.com.au', v_plat);
  exception when insufficient_privilege then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E24 a platform admin renewed an expired claim] ', '[tenant_email_domains_regression.sql:488 failure (message had a NULL part)]'); end if;
  v_dom_f2 := public.begin_tenant_email_domain(v_f, 'fern-care.com.au', v_admin_f);
  if coalesce((select claim_expires_at from public.tenant_email_domains where id = v_dom_f2), '-infinity') < now() + interval '6 days 23 hours' then
    fails := fails || coalesce('[E25 re-added claim did not get a fresh 7 days] ', '[tenant_email_domains_regression.sql:491 failure (message had a NULL part)]');
  end if;

  -- A verified domain never expires, even after a later failed check.
  v_dom_g := public.begin_tenant_email_domain(v_g, 'gumleaf-care.com.au', v_admin_g);
  update public.tenant_email_domains set created_at = now() - interval '6 days', claim_expires_at = now() + interval '1 day' where id = v_dom_g;
  perform public.record_tenant_email_domain_status(v_dom_g, 'SUCCESS', 'SUCCESS', true, array['g1','g2','g3'], null);
  select claim_expires_at into v_ts from public.tenant_email_domains where id = v_dom_g;
  if v_ts is not null then fails := fails || coalesce('[E26 verified domain still has an expiry] ', '[tenant_email_domains_regression.sql:499 failure (message had a NULL part)]'); end if;
  update public.tenant_email_domains set created_at = now() - interval '60 days' where id = v_dom_g;
  perform public.record_tenant_email_domain_status(v_dom_g, 'FAILED', 'NOT_STARTED', false, null, 'records removed');
  select claim_expires_at into v_ts from public.tenant_email_domains where id = v_dom_g;
  if v_ts is not null then fails := fails || coalesce('[E27 a failed re-check gave a verified domain an expiry] ', '[tenant_email_domains_regression.sql:503 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.tenant_email_domains_due_for_expiry() where id = v_dom_g) then
    fails := fails || coalesce('[E28 verified domain listed as due for expiry] ', '[tenant_email_domains_regression.sql:505 failure (message had a NULL part)]');
  end if;
  v_raised := false;
  begin perform public.expire_tenant_email_domain(v_dom_g);
  exception when invalid_parameter_value then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[E29 a verified domain was expired] ', '[tenant_email_domains_regression.sql:510 failure (message had a NULL part)]'); end if;
  perform public.warn_expiring_tenant_email_domains();
  select count(*) into v_n from public.notifications where user_id = v_admin_g and title like 'Email domain claim expires soon:%';
  if v_n <> 0 then fails := fails || coalesce('[E30 expiry warning for a verified domain] ', '[tenant_email_domains_regression.sql:513 failure (message had a NULL part)]'); end if;
  -- A claim more than a day from expiry is not warned.
  select count(*) into v_n from public.notifications where user_id = v_admin_f and title = 'Email domain claim expires soon: fern-care.com.au';
  if v_n <> 1 then fails := fails || coalesce(format('[E31 fresh claim warned early (%s warnings)] ', v_n), '[tenant_email_domains_regression.sql:516 failure (message had a NULL part)]'); end if;
  -- The services expose nothing new to users.
  v_raised := false;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_f, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin perform public.expire_tenant_email_domain(v_dom_f2); exception when insufficient_privilege then v_raised := true; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', null, true);
  if not v_raised then fails := fails || coalesce('[E32 a user can call expire_tenant_email_domain] ', '[tenant_email_domains_regression.sql:524 failure (message had a NULL part)]'); end if;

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
                       '_tenant_email_rates', '_is_tenant_email_admin', 'release_email_domain_for_transfer',
                       '_is_tenant_company_admin', '_notify_tenant_company_admins', 'tenant_email_domains_due_for_expiry',
                       'expire_tenant_email_domain', 'warn_expiring_tenant_email_domains')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%');
  if v_s is not null then fails := fails || coalesce('[V1 search_path not pinned: ' || v_s || '] ', '[tenant_email_domains_regression.sql:540 failure (message had a NULL part)]'); end if;
  select string_agg(p.proname, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('hold_tenant_email', 'begin_tenant_email_domain', 'record_tenant_email_domain_status',
                       'mark_tenant_email_domain_removed', '_decide_held_email', 'set_tenant_email_sender',
                       'evaluate_tenant_email_reputation', 'evaluate_all_tenant_email_reputation', 'record_email_feedback',
                       'pause_tenant_email_domain', 'resume_tenant_email_domain', 'release_email_domain_for_transfer',
                       '_notify_tenant_company_admins', 'expire_tenant_email_domain', 'warn_expiring_tenant_email_domains');
  if v_s is not null then fails := fails || coalesce('[V2 writer not VOLATILE: ' || v_s || '] ', '[tenant_email_domains_regression.sql:549 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('resolve_email_sender', 'hold_tenant_email', 'begin_tenant_email_domain', 'record_tenant_email_domain_status',
                       'mark_tenant_email_domain_removed', '_decide_held_email', 'evaluate_tenant_email_reputation',
                       'evaluate_all_tenant_email_reputation', 'record_email_feedback', '_tenant_email_rates', '_is_tenant_email_admin',
                       '_is_tenant_company_admin', '_notify_tenant_company_admins', 'tenant_email_domains_due_for_expiry',
                       'expire_tenant_email_domain', 'warn_expiring_tenant_email_domains')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_s is not null then fails := fails || coalesce('[V3 service-only RPC callable by users: ' || v_s || '] ', '[tenant_email_domains_regression.sql:559 failure (message had a NULL part)]'); end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_s
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('set_tenant_email_sender', 'get_tenant_email_domain', 'platform_tenant_email_domains',
                       'pause_tenant_email_domain', 'resume_tenant_email_domain', 'release_email_domain_for_transfer')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_s is not null then fails := fails || coalesce('[V4 anon can execute: ' || v_s || '] ', '[tenant_email_domains_regression.sql:566 failure (message had a NULL part)]'); end if;
  select string_agg(t, ', ') into v_s
    from unnest(array['tenant_email_domains', 'email_held_messages', 'email_reputation_settings']) t
   where not exists (select 1 from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only');
  if v_s is not null then fails := fails || coalesce('[V5 missing auditor write block: ' || v_s || '] ', '[tenant_email_domains_regression.sql:570 failure (message had a NULL part)]'); end if;
  begin
    insert into public.email_send_log (message_id, template_name, recipient_email, status) values ('ted-held-x', 'x', 'x@example.test', 'held');
  exception when check_violation then fails := fails || coalesce('[V6 held is not a legal email_send_log status] ', '[tenant_email_domains_regression.sql:573 failure (message had a NULL part)]'); end;

  if fails is distinct from '' then
    raise exception 'TENANT EMAIL DOMAINS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'tenant email domains regression: all checks passed';
end $$;

rollback;
