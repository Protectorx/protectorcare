-- Public site & sales gaps, 2 Oct 2026 (20261002010000_sales_enquiries, 20261002010100_submission_payments,
-- 20261002010200_knowledge_hub_metrics). Runs in CI against a database built from migrations; rolled back.
--
-- Pins:
--   G1 a demo request / Contact-sales enquiry becomes a lead in the PRTCAS platform tenant and every PRTCAS
--      operator (platform_admin, platform-tenant company_admin) is notified — nobody else; with no platform
--      tenant the insert fails (no silent drop); the PRTCAS Sales enquiries RPCs list and move enquiries
--      (note + audit row) and refuse everyone else
--   G3 'paid' is reachable only through form_submission_mark_paid: company admin (finance) only, from
--      queued_for_payment only, amount/date/reference validated; it writes the payment, marks the
--      submission (and reimbursement) paid, logs an event and an audit row, and notifies the submitter
--      (email queued, in-app when linked to a participant login); paid is final; tenant-isolated;
--      payments readable by the tenant's staff only, never writable directly
--   G12 the anon view beacon counts published public articles only, rate-limited per IP per article;
--      knowledge_hub_metrics is PRTCAS-only and reports views, organic views and article referrals
--   V  hygiene: new SECURITY DEFINER functions pin search_path; writers VOLATILE; the only new anon
--      function is the beacon; new tables have RLS + the auditor write block

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_a uuid; v_made_plat boolean := false;
  v_padmin uuid; v_pca uuid; v_pmgr uuid; v_a_admin uuid; v_a_mgr uuid; v_a_aud uuid; v_part uuid; v_b_admin uuid;
  v_d uuid; v_lead uuid; v_cl uuid; v_s1 uuid; v_s2 uuid; v_s3 uuid; v_art uuid; v_draft uuid; v_slug text; v_slug2 text;
  v_j jsonb; v_n int; v_b boolean; v_txt text; v_email_queue boolean;
  fails text := '';
begin
  -- ── setup ───────────────────────────────────────────────────────────────────────────────────
  select id into v_plat from public.tenants where is_platform;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PS Platform', 'ps-p-' || substr(md5(random()::text),1,8), 'business', true)
    returning id into v_plat;
    v_made_plat := true;
  end if;
  insert into public.tenants (name, slug, plan) values ('PS A', 'ps-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;

  v_padmin := gen_random_uuid(); v_pca := gen_random_uuid(); v_pmgr := gen_random_uuid(); v_a_admin := gen_random_uuid();
  v_a_mgr := gen_random_uuid(); v_a_aud := gen_random_uuid(); v_part := gen_random_uuid(); v_b_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ps-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_padmin, v_pca, v_pmgr, v_a_admin, v_a_mgr, v_a_aud, v_part, v_b_admin]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_padmin, v_a, 'PS Platform Admin'), (v_pca, v_plat, 'PS PRTCAS Admin'), (v_pmgr, v_plat, 'PS PRTCAS Manager'),
         (v_a_admin, v_a, 'PS A Admin'), (v_a_mgr, v_a, 'PS A Manager'), (v_a_aud, v_a, 'PS A Auditor'), (v_part, v_a, 'PS Participant'),
         (v_b_admin, v_plat, 'PS other admin placeholder')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  -- v_b_admin: an admin of a THIRD tenant (moved below once that tenant exists)
  insert into public.user_roles (user_id, role)
  values (v_padmin, 'platform_admin'), (v_pca, 'company_admin'), (v_pmgr, 'manager'), (v_a_admin, 'company_admin'),
         (v_a_mgr, 'manager'), (v_a_aud, 'auditor'), (v_part, 'client'), (v_b_admin, 'company_admin')
  on conflict do nothing;
  declare v_tb uuid; begin
    insert into public.tenants (name, slug, plan) values ('PS B', 'ps-b-' || substr(md5(random()::text),1,8), 'business') returning id into v_tb;
    update public.profiles set tenant_id = v_tb where id = v_b_admin;
  end;
  insert into public.clients (tenant_id, name, segment, status, user_id) values (v_a, 'PS Client', 'ndis', 'active', v_part) returning id into v_cl;

  -- ============================================================================================
  -- G1: demo requests → PRTCAS leads
  -- ============================================================================================
  insert into public.demo_requests (name, email, phone, company, message, source, plan_interest)
  values ('Ada Buyer', 'ps-ada-' || substr(md5(random()::text),1,6) || '@example.test', '0400 000 000', 'Big Group', '40 sites', 'contact_sales', 'enterprise')
  returning id into v_d;
  select lead_id into v_lead from public.demo_requests where id = v_d;
  select count(*) into v_n from public.leads where id = v_lead and tenant_id = v_plat and demo_request_id = v_d
     and source = 'website_contact_sales' and plan_interest = 'enterprise' and status = 'new' and message = '40 sites';
  if v_n <> 1 then fails := fails || '[G1a no PRTCAS lead] '; end if;
  -- notified: the platform_admin and the PRTCAS company_admin; not the PRTCAS manager, not other tenants' admins
  select count(*) into v_n from public.notifications where tenant_id = v_plat and link = '/admin/sales-enquiries?lead=' || v_lead and user_id in (v_padmin, v_pca);
  if v_n <> 2 then fails := fails || '[G1b operators not notified: ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where link = '/admin/sales-enquiries?lead=' || v_lead and user_id in (v_pmgr, v_a_admin, v_b_admin);
  if v_n <> 0 then fails := fails || '[G1c non-operators notified] '; end if;
  if (select notified_admins from public.demo_requests where id = v_d) < 2 then fails := fails || '[G1d notified_admins not recorded] '; end if;
  -- plain demo request defaults to source demo
  insert into public.demo_requests (name, email, phone, company)
  values ('Bob Demo', 'ps-bob-' || substr(md5(random()::text),1,6) || '@example.test', '0400 000 001', 'Small Co') returning id into v_d;
  if (select l.source from public.leads l join public.demo_requests d on d.lead_id = l.id where d.id = v_d) <> 'website_demo' then
    fails := fails || '[G1e demo source wrong] ';
  end if;
  -- bad source / plan refused
  begin
    insert into public.demo_requests (name, email, phone, company, source) values ('Xavier', 'ps-x-' || substr(md5(random()::text),1,6) || '@example.test', '0400', 'X', 'spam');
    fails := fails || '[G1f bad source accepted] ';
  exception when check_violation then null; end;
  -- no platform tenant → the insert fails, nothing stored
  update public.tenants set is_platform = false where id = v_plat;
  begin
    insert into public.demo_requests (name, email, phone, company) values ('Lost', 'ps-lost-' || substr(md5(random()::text),1,6) || '@example.test', '0400 000 002', 'Lost Co');
    fails := fails || '[G1g stored with no platform tenant] ';
  exception when others then if sqlerrm <> 'no_platform_tenant' then fails := fails || '[G1g unexpected: ' || sqlerrm || '] '; end if; end;
  update public.tenants set is_platform = true where id = v_plat;

  -- Sales enquiries RPCs
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pca, 'role', 'authenticated')::text, true);
  v_j := public.prtcas_sales_enquiries('open');
  if not exists (select 1 from jsonb_array_elements(v_j->'enquiries') e where (e->>'id')::uuid = v_lead) then fails := fails || '[G1h lead not listed] '; end if;
  if (v_j->'counts'->>'new')::int < 2 then fails := fails || '[G1i counts wrong] '; end if;
  v_j := public.prtcas_set_enquiry_status(v_lead, 'contacted', 'Called, demo Tuesday');
  if v_j->>'previous' <> 'new' then fails := fails || '[G1j status not moved] '; end if;
  begin
    perform public.prtcas_set_enquiry_status(v_lead, 'bogus', null);
    fails := fails || '[G1k bad status accepted] ';
  exception when others then if sqlerrm <> 'invalid_status' then fails := fails || '[G1k unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.admin_nav_badges();
  if not (v_j ? 'sales_enquiries') then fails := fails || '[G1l no badge] '; end if;
  -- other tenants' admins and PRTCAS managers can't
  foreach v_txt in array array[v_a_admin::text, v_b_admin::text, v_pmgr::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_txt, 'role', 'authenticated')::text, true);
    begin
      perform public.prtcas_sales_enquiries('all');
      fails := fails || '[G1m ' || v_txt || ' listed enquiries] ';
    exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[G1m unexpected: ' || sqlerrm || '] '; end if; end;
    begin
      perform public.prtcas_set_enquiry_status(v_lead, 'lost', null);
      fails := fails || '[G1n ' || v_txt || ' moved an enquiry] ';
    exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[G1n unexpected: ' || sqlerrm || '] '; end if; end;
  end loop;
  perform set_config('role', 'postgres', true); reset role;
  select status into v_txt from public.leads where id = v_lead;
  if v_txt <> 'contacted' then fails := fails || '[G1o status is ' || v_txt || '] '; end if;
  if not exists (select 1 from public.notes where entity_type = 'lead' and entity_id = v_lead and body = 'Called, demo Tuesday') then fails := fails || '[G1p note lost] '; end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_lead and action = 'sales_enquiry_status') then fails := fails || '[G1q no audit row] '; end if;

  -- ============================================================================================
  -- G3: payment step
  -- ============================================================================================
  select exists (select 1 from pg_namespace where nspname = 'pgmq') into v_email_queue;
  insert into public.form_submissions (tenant_id, form_type, submitted_by_email, payload, status, submitted_at)
  values (v_a, 'provider_invoice', 'acc@acme.example.test', '{"invoice_number":"INV-1001","amount":"265.68","notes":"OT"}'::jsonb, 'approved', now() - interval '2 days')
  returning id into v_s1;
  insert into public.form_submissions (tenant_id, form_type, participant_id, submitted_by_email, payload, status, submitted_at)
  values (v_a, 'reimbursement', v_cl, null, '{"description":"taxi"}'::jsonb, 'queued_for_payment', now() - interval '1 day')
  returning id into v_s2;
  insert into public.reimbursements (tenant_id, participant_id, submission_id, claimable_amount_cents, status) values (v_a, v_cl, v_s2, 4200, 'queued_for_payment');
  insert into public.form_submissions (tenant_id, form_type, payload, status) values (v_a, 'enquiry', '{"message":"hi"}'::jsonb, 'approved') returning id into v_s3;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_a_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.form_submission_transition(v_s1, 'paid', null);
    fails := fails || '[G3a paid via transition] ';
  exception when others then if sqlerrm <> 'use_mark_paid' then fails := fails || '[G3a unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.form_submission_transition(v_s3, 'queued_for_payment', null);
    fails := fails || '[G3b enquiry queued for payment] ';
  exception when others then if sqlerrm <> 'not_payable' then fails := fails || '[G3b unexpected: ' || sqlerrm || '] '; end if; end;
  -- manager can't record payments (finance = company admin)
  begin
    perform public.form_submission_mark_paid(v_s2, 4200, current_date, 'EFT-1', null);
    fails := fails || '[G3c manager marked paid] ';
  exception when others then if sqlerrm <> 'finance_only' then fails := fails || '[G3c unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.form_submission_mark_paid(v_s2, 4200, current_date, 'EFT-1', null);
    fails := fails || '[G3d auditor marked paid] ';
  exception when others then if sqlerrm <> 'finance_only' then fails := fails || '[G3d unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_b_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.form_submission_mark_paid(v_s2, 4200, current_date, 'EFT-1', null);
    fails := fails || '[G3e other tenant marked paid] ';
  exception when others then if sqlerrm <> 'not found' then fails := fails || '[G3e unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_a_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.form_submission_mark_paid(v_s1, 26568, current_date, 'EFT-1', null);
    fails := fails || '[G3g paid before queued] ';
  exception when others then if sqlerrm <> 'not_queued' then fails := fails || '[G3g unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.form_submission_transition(v_s1, 'queued_for_payment', 'approved invoice');
  begin
    perform public.form_submission_mark_paid(v_s1, 26568, current_date + 3, 'EFT-1', null);
    fails := fails || '[G3h future date accepted] ';
  exception when others then if sqlerrm <> 'invalid_paid_on' then fails := fails || '[G3h unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.form_submission_mark_paid(v_s1, 0, current_date, 'EFT-1', null);
    fails := fails || '[G3i zero amount accepted] ';
  exception when others then if sqlerrm <> 'invalid_amount' then fails := fails || '[G3i unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.form_submission_mark_paid(v_s1, 26568, current_date, '   ', null);
    fails := fails || '[G3j blank reference accepted] ';
  exception when others then if sqlerrm <> 'reference_required' then fails := fails || '[G3j unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.form_submission_mark_paid(v_s1, 26568, current_date - 30, 'EFT-1', null);
    fails := fails || '[G3k paid before submitted accepted] ';
  exception when others then if sqlerrm <> 'paid_before_submitted' then fails := fails || '[G3k unexpected: ' || sqlerrm || '] '; end if; end;

  v_j := public.form_submission_mark_paid(v_s1, 26568, (now() at time zone 'Australia/Sydney')::date, 'EFT-20261002-1', 'paid from ops account');
  if not (v_j->>'ok')::boolean then fails := fails || '[G3l not ok] '; end if;
  if v_email_queue and v_j->>'notify_email' <> 'queued' then fails := fails || '[G3m email not queued: ' || coalesce(v_j->>'notify_email','null') || '] '; end if;
  if not v_email_queue and v_j->>'notify_email' <> 'failed' then fails := fails || '[G3m no queue but not failed] '; end if;
  if (v_j->>'notify_in_app')::boolean then fails := fails || '[G3n in-app for an anonymous submitter] '; end if;
  -- staff of the tenant read the payment; a direct write is refused
  select count(*) into v_n from public.submission_payments where submission_id = v_s1 and amount_cents = 26568 and reference = 'EFT-20261002-1';
  if v_n <> 1 then fails := fails || '[G3o admin cannot read the payment] '; end if;
  begin
    insert into public.submission_payments (tenant_id, submission_id, amount_cents, paid_on, reference, paid_by) values (v_a, v_s2, 1, current_date, 'x', v_a_admin);
    fails := fails || '[G3p direct insert allowed] ';
  exception when insufficient_privilege then null; end;
  -- paid is final
  begin
    perform public.form_submission_mark_paid(v_s1, 26568, current_date, 'EFT-2', null);
    fails := fails || '[G3q paid twice] ';
  exception when others then if sqlerrm <> 'already_paid' then fails := fails || '[G3q unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.form_submission_transition(v_s1, 'in_review', null);
    fails := fails || '[G3r reopened a paid submission] ';
  exception when others then if sqlerrm <> 'already_paid' then fails := fails || '[G3r unexpected: ' || sqlerrm || '] '; end if; end;
  -- reimbursement linked to a participant login: in-app notice, reimbursement row paid, no email on file
  v_j := public.form_submission_mark_paid(v_s2, 4200, (now() at time zone 'Australia/Sydney')::date, 'EFT-2', null);
  if v_j->>'notify_email' <> 'no_email' or not (v_j->>'notify_in_app')::boolean then fails := fails || '[G3s notify outcome wrong: ' || v_j::text || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.submission_payments where tenant_id = v_a;
  if v_n <> 2 then fails := fails || '[G3t manager cannot read payments: ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_b_admin, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.submission_payments where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[G3f other tenant reads payments] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.form_submissions where id = v_s1) <> 'paid' then fails := fails || '[G3u submission not paid] '; end if;
  if (select status from public.reimbursements where submission_id = v_s2) <> 'paid' then fails := fails || '[G3v reimbursement not paid] '; end if;
  if not exists (select 1 from public.submission_events where submission_id = v_s1 and event_type = 'paid' and detail->>'reference' = 'EFT-20261002-1') then fails := fails || '[G3w no paid event] '; end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_s1 and action = 'submission_marked_paid' and user_id = v_a_admin) then fails := fails || '[G3x no audit row] '; end if;
  if not exists (select 1 from public.notifications where user_id = v_part and title = 'Payment made') then fails := fails || '[G3y participant not notified] '; end if;

  -- ============================================================================================
  -- G12: Knowledge Hub metrics
  -- ============================================================================================
  v_slug := 'ps-article-' || substr(md5(random()::text),1,8);
  v_slug2 := 'ps-draft-' || substr(md5(random()::text),1,8);
  insert into public.knowledge_articles (tenant_id, title, slug, is_public, is_published, published_at) values (v_plat, 'PS Article', v_slug, true, true, now()) returning id into v_art;
  insert into public.knowledge_articles (tenant_id, title, slug, is_public, is_published) values (v_plat, 'PS Draft', v_slug2, true, false) returning id into v_draft;

  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('request.headers', json_build_object('x-forwarded-for', '203.0.113.7, 10.0.0.1')::text, true);
  if not public.knowledge_article_record_view(v_slug, true) then fails := fails || '[K1 first view not counted] '; end if;
  if public.knowledge_article_record_view(v_slug, false) then fails := fails || '[K2 repeat view from same IP counted] '; end if;
  if public.knowledge_article_record_view(v_slug2, false) then fails := fails || '[K3 draft counted] '; end if;
  if public.knowledge_article_record_view('../etc', false) then fails := fails || '[K4 bad slug counted] '; end if;
  perform set_config('request.headers', json_build_object('x-forwarded-for', '198.51.100.9')::text, true);
  if not public.knowledge_article_record_view(v_slug, false) then fails := fails || '[K5 second IP not counted] '; end if;
  begin
    perform public.knowledge_hub_metrics();
    fails := fails || '[K6 anon read metrics] ';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.knowledge_article_views;
    fails := fails || '[K7 anon read the views table] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select views, organic_views into v_n, v_b from (select views, organic_views > 0 as organic_views from public.knowledge_article_views where article_id = v_art) x;
  if v_n <> 2 or not v_b then fails := fails || '[K8 counts wrong: ' || coalesce(v_n, -1) || '] '; end if;

  -- referral attribution
  insert into public.form_submissions (tenant_id, form_type, payload, status, source_article_slug) values (v_plat, 'participant_referral', '{"message":"ref"}'::jsonb, 'received', v_slug);
  begin
    insert into public.form_submissions (tenant_id, form_type, payload, status, source_article_slug) values (v_plat, 'enquiry', '{}'::jsonb, 'received', 'Bad Slug!');
    fails := fails || '[K9 bad attribution slug stored] ';
  exception when check_violation then null; end;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pca, 'role', 'authenticated')::text, true);
  v_j := public.knowledge_hub_metrics();
  if (v_j->>'views_30d')::int < 2 or (v_j->>'organic_30d')::int < 1 or (v_j->>'referrals_month')::int < 1 then fails := fails || '[K10 totals wrong: ' || v_j::text || '] '; end if;
  select count(*) into v_n from jsonb_array_elements(v_j->'articles') e where (e->>'id')::uuid = v_art and (e->>'views_30d')::int = 2 and (e->>'referrals_30d')::int = 1;
  if v_n <> 1 then fails := fails || '[K11 per-article wrong] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_a_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.knowledge_hub_metrics();
    fails := fails || '[K12 tenant admin read hub metrics] ';
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || '[K12 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_txt from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('tg_demo_request_to_lead','prtcas_set_enquiry_status','form_submission_transition','form_submission_mark_paid','knowledge_article_record_view')
     and (p.provolatile <> 'v' or not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_txt is not null then fails := fails || '[V1 writer not volatile/definer/search_path: ' || v_txt || '] '; end if;
  select string_agg(p.proname, ', ') into v_txt from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('_prtcas_operator_ids','prtcas_sales_enquiries','knowledge_hub_metrics','admin_nav_badges')
     and (not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_txt is not null then fails := fails || '[V2 reader without pinned search_path: ' || v_txt || '] '; end if;
  select string_agg(p.proname, ', ') into v_txt from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('tg_demo_request_to_lead','_prtcas_operator_ids','prtcas_sales_enquiries','prtcas_set_enquiry_status','form_submission_transition','form_submission_mark_paid','knowledge_hub_metrics')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_txt is not null then fails := fails || '[V3 anon-executable: ' || v_txt || '] '; end if;
  if not has_function_privilege('anon', 'public.knowledge_article_record_view(text, boolean)', 'execute') then fails := fails || '[V4 beacon not anon-callable] '; end if;
  if has_function_privilege('authenticated', 'public.tg_demo_request_to_lead()', 'execute') or has_function_privilege('authenticated', 'public._prtcas_operator_ids()', 'execute') then
    fails := fails || '[V5 internal helpers client-executable] ';
  end if;
  select string_agg(c.relname, ', ') into v_txt from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relname in ('submission_payments','knowledge_article_views')
     and (not c.relrowsecurity or not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_auditor_read_only'));
  if v_txt is not null then fails := fails || '[V6 table without RLS / auditor block: ' || v_txt || '] '; end if;

  if fails <> '' then raise exception 'public_sales_regression FAIL: %', fails; end if;
  raise notice 'public_sales_regression PASS';
end $$;

rollback;
