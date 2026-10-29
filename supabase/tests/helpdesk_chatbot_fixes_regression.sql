-- Help assistant fixes, the database half (20261029140000_helpdesk_chatbot_fixes). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Pins:
--   L1 the AI learning ledger (record_ai_extraction_feedback): organisation staff (managers and company admins)
--      write it; their help_answer notes keep only the screen ids after the last "→" (redacted, cleaned, at
--      most 8; none → no note, the verdict still counts); other flows' notes are kept as written; a worker's
--      own expense-receipt verdict counts but its text is dropped, a deleted worker's is refused; a worker on
--      any other flow, an employee-role login with no worker record and a family login are refused
--      (staff_only, 42501); a login with no organisation gets 'no tenant'; an auditor gets auditor_read_only;
--      nothing a refused login typed is stored or comes back from ai_extraction_stats
--   L2 record_ai_field_review: staff only (worker and family refused, no corrections row), tenant-less
--      'no_tenant', auditor refused
--   L3 a colleague can't read a manager's help question (RA-3): what a worker in the same organisation gets
--      from ai_extraction_stats or a direct read holds no question text; every stored help_answer note is
--      already in its reduced form
--   R1 one redactor: _help_redact gives the pinned result for each sample — the same samples and results as
--      src/test/help-pii-redact.test.ts, the pin of supabase/functions/_shared/pii-redact.ts, plus the audit's;
--      names, street addresses and small numbers are left alone (a documented limit)
--   R2 every help writer stores exactly what _help_redact gives (guide miss, guide feedback, conversation
--      title, question turn, hand-over message, hand-over reply, help_answer note ids); a number cut by the
--      200-character limit is still redacted, in the miss and in the feedback; no writer keeps its own regex
--   H1 the hand-over says where each part came from: the legend, "Asked:" and "Message:" in their own words,
--      written answers "as their app recorded it", the guides shown, off-topic turns, and each verdict label;
--      a typed line break can't fake a line, and the message's own line breaks of every kind (LF, CR LF, CR,
--      U+2028, vertical tab, form feed, NEL, U+2029) are each quoted as one "> " line; a short conversation is
--      sent whole, unmarked
--   H2 a long conversation with a 1,000-character message reaches the organisation desk and ProtectorCare:
--      at most 5,000 characters, the oldest lines left out and counted, the newest kept, nothing in between
--      lost, and what is kept starts at a question
--   H3 one very long written answer is cut at its end (1,500 characters), the question before it kept; a
--      newest line that can't fit at all is cut, not the request
--   H4 where "Talk to a person" goes and when it is refused: a worker's organisation Helpdesk (module on) or
--      its admins and managers (/support-requests, module off), ProtectorCare for every other persona (and
--      for a worker whose organisation has nobody), each ticket carrying its persona; 10 ProtectorCare
--      requests in 24 hours, the 11th refused (too_many_requests, 54000), older ones not counted;
--      nothing_to_send without a question; already_with_a_person; no_support_contacts (42501) when nobody
--      can receive it
--   H5 the ProtectorCare limit is serialised: two hand-overs from one login in one transaction stand in for two
--      parallel ones — after the first (the 10th in 24 hours) this transaction holds that login's advisory
--      lock, so a parallel second one would wait for it to commit, and the second, counting it, is refused;
--      the lock is taken before the count
--   P1 the persona is the login's (RA-4): a claimed persona the login has is kept, another is replaced by the
--      login's own, checked personas before applicant ones (staff roles — viewer included — count only with an
--      organisation, a firm only when it and the membership are active, a worker record only when active and
--      not deleted, provider by its role); a member of a firm still being onboarded (invited, onboarding,
--      submitted, and suspended too) asks as an applicant plan manager / support coordinator, and the request
--      says so: the firm's status first, then its name — the oldest such firm through an active membership,
--      the trading name or (when blank) the legal name, folded onto one line, cut to exactly 120 characters,
--      then '\' and '"' escaped — under a legend saying the firm name is their own words, so a hostile name
--      can't fake the status or a line; family and participant logins — by role or by portal record alone —
--      and logins with no organisation, worker record, provider role or such firm (a fresh signup, a removed
--      member, a rejected or exited firm, roles without an organisation) are refused (persona_required,
--      42501) by help_conversation_start and help_handover, whatever they claim, and help_handover_route
--      answers {to: null} for them; the hand-over re-checks (a deactivated worker is refused, a changed stored
--      persona is not sent)
--   P2 at most 100 conversations per login in 24 hours (too_many_requests, 54000), older ones not counted
--   M1 the unanswered-question log: 'ai_unavailable' is a reason; at most 30 real misses ('no_answer',
--      'not_answered') per login in an hour and, apart from them, 30 outage misses ('ai_unavailable')
--      (too_many_requests, 54000, each allowance with its own hint), older ones not counted: outage misses
--      don't use up the real allowance, a real miss ('not_answered' too) is still recorded during an outage,
--      and a 'not_answered' is judged by the real allowance, never the outage one; misses older than 180 days
--      are deleted by help_guide_misses_retention (scheduled daily when pg_cron is there), younger ones kept
--   V1 what the PRTCAS "Unanswered questions & guide feedback" view reads: help_guide_misses_summary and
--      help_guide_feedback_summary shapes, [] when empty, the _days window, the latest guide ids of a
--      question, [] for a miss with none, prtcas_only for anyone else
--   G  grants: anon can't run the ledger writers or the hand-over route; the internal helpers and the retention
--      job aren't callable by logins

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_t uuid; v_t2 uuid; v_t3 uuid; v_pme uuid; v_sce uuid; v_inve uuid;
  v_op uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_w uuid := gen_random_uuid();
  v_emp uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid(); v_pm uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_wdel uuid := gen_random_uuid();
  v_part uuid := gen_random_uuid(); v_prov uuid := gen_random_uuid(); v_pmx uuid := gen_random_uuid();
  v_scx uuid := gen_random_uuid(); v_inv uuid := gen_random_uuid(); v_w2 uuid := gen_random_uuid();
  v_w3 uuid := gen_random_uuid(); v_cap uuid := gen_random_uuid(); v_cc uuid := gen_random_uuid();
  v_mc uuid := gen_random_uuid(); v_orph uuid := gen_random_uuid(); v_part2 uuid := gen_random_uuid();
  v_fam2 uuid := gen_random_uuid(); v_who uuid; v_invsc uuid; v_client uuid;
  v_view uuid := gen_random_uuid(); v_fresh uuid := gen_random_uuid(); v_rej uuid := gen_random_uuid();
  v_exit uuid := gen_random_uuid(); v_sub uuid := gen_random_uuid(); v_par uuid := gen_random_uuid();
  v_mo uuid := gen_random_uuid(); v_reje uuid; v_exite uuid; v_sube uuid; v_key bigint; v_conv4 uuid; v_conv5 uuid;
  v_pma uuid := gen_random_uuid(); v_hint text;
  v_sus uuid := gen_random_uuid(); v_onb uuid := gen_random_uuid(); v_mapp uuid := gen_random_uuid();
  v_two uuid := gen_random_uuid(); v_cut uuid := gen_random_uuid(); v_esc uuid := gen_random_uuid();
  v_ws uuid := gen_random_uuid(); v_hos uuid := gen_random_uuid(); v_mn uuid := gen_random_uuid();
  v_id uuid; v_conv uuid; v_conv2 uuid; v_conv3 uuid; v_j jsonb; v_txt text; v_state text; v_desc text;
  v_n int; v_k int; v_m int; v_s text; v_e text; v_i int; v_persona text;
  -- R1 samples: first src/test/help-pii-redact.test.ts's REDACTED and KEPT tables, verbatim (the TypeScript pin of
  -- the same rules), then the audit's own samples.
  v_samples text[][] := array[
    array['send it to jane.doe+care@example.com.au please', 'send it to [email] please'],
    array['call 0412 345 678', 'call [number]'],
    array['call +61 412 345 678 now', 'call [number] now'],
    array['ring (02) 9123 4567', 'ring [number]'],
    array['0412.345.678', '[number]'],
    array['phone 13 11 14', 'phone [number]'],
    array['NDIS 430123456 plan', 'NDIS [number] plan'],
    array['participant 430 123 456', 'participant [number]'],
    array['Medicare 2123 45670 1', 'Medicare [number]'],
    array['account 12345678 missing', 'account [number] missing'],
    array['born 12/03/1980', 'born [date]'],
    array['dob 1/2/80', 'dob [date]'],
    array['dob 12-03-1980', 'dob [date]'],
    array['born 12.03.1980', 'born [date]'],
    array['born 1980-03-12', 'born [date]'],
    array['born 12 March 1980', 'born [date]'],
    array['born 12th of Mar 1980', 'born [date]'],
    array['born March 12, 1980', 'born [date]'],
    array['BSB 062-000', 'BSB [bsb]'],
    array['bank 062 000 acc', 'bank [bsb] acc'],
    array['bsb 062000', 'bsb [account]'],
    array['account number 123456', 'account number [account]'],
    array['acct # 1234567', 'acct # [account]'],
    array['DOB 12-Mar-1980', 'DOB [date]'],
    array['DOB 12 Mar 80', 'DOB [date]'],
    array['DOB 12Mar1980', 'DOB [date]'],
    array['born 12th Mar ''80', 'born [date]'],
    array['dob: 120380', 'dob: [date]'],
    array['date of birth 12031980', 'date of birth [date]'],
    array['Acc No: 123456', 'Acc No: [account]'],
    array['acc. 1234567', 'acc. [account]'],
    array['email zoë@example.com', 'email [email]'],
    array['email renée.dupont@gmail.com', 'email [email]'],
    array['write to jane@müller.de', 'write to [email]'],
    array['how do I add notes for John Smith', 'how do I add notes for John Smith'],
    array['change the address to 12 Smith St Parramatta', 'change the address to 12 Smith St Parramatta'],
    array['add 3 shifts for 2 workers at 10:30', 'add 3 shifts for 2 workers at 10:30'],
    array['price for 01_011_0107_1_1', 'price for 01_011_0107_1_1'],
    array['the 2026 price guide', 'the 2026 price guide'],
    array['rate is $67.56 an hour', 'rate is $67.56 an hour'],
    array['leave in May', 'leave in May'],
    array['3 separate 10 minute shifts', '3 separate 10 minute shifts'],
    array['roster for 12 May 10:30am', 'roster for 12 May 10:30am'],
    array['shift 3 Mar 10am start', 'shift 3 Mar 10am start'],
    array['accommodation 12345 rooms', 'accommodation 12345 rooms'],
    array['how do I add notes for John Smith born 12/03/1980', 'how do I add notes for John Smith born [date]'],
    array['client Mary O''Brien at 12 Main St Parramatta NSW 2150', 'client Mary O''Brien at 12 Main St Parramatta NSW 2150'],
    array['BSB 062-000 acct 1234 5678', 'BSB [bsb] acct [number]'],
    array['BSB 062000 account no. 123456', 'BSB [account] account no. [account]'],
    array['email jane.doe@example.com about NDIS 430123456, call 0412 345 678', 'email [email] about NDIS [number], call [number]'],
    array['ring (02) 9123 4567 or +61 412 345 678 or 13 11 14', 'ring [number] or [number] or [number]'],
    array['Medicare 2123 45670 1 and TFN 123 456 782', 'Medicare [number] and TFN [number]'],
    array['born 1980-03-12, seen 1-2-80, review 12.03.1980', 'born [date], seen [date], review [date]'],
    array['dob 12th of March 1980 or 3 Mar. 1981 or March 12, 1980 or Sept 3rd 1999', 'dob [date] or [date] or [date] or [date]'],
    array['postcode 2150 and 4 digits 1234', 'postcode 2150 and 4 digits 1234']];
  -- R2: one sample through every writer
  c_s constant text := 'how do I pay jane.doe@example.com, born 12/03/1980, BSB 062-000 acct 1234 5678';
  c_e constant text := 'how do I pay [email], born [date], BSB [bsb] acct [number]';
  c_hint_portal constant text := 'The help assistant is for people who work in ProtectorCare. For help with your care or services, ask your provider.';
  c_hint_setup constant text := 'This login has no organisation, worker record, provider account or firm yet. Ask whoever invited you to finish setting it up.';
  c_legend constant text := 'Sent from the help assistant. "Asked" and "Message" are in their own words; answers are as their app recorded them, not checked.';
  -- an applicant's request: the firm name in the line under it is theirs too
  c_legend_app constant text := 'Sent from the help assistant. "Asked", "Message" and the firm name are in their own words; answers are as their app recorded them, not checked.';
  -- the verifier's hostile firm name (round 2, N3): a quote, a fake status and fake "Asked:" / "Message:" lines
  c_hostile constant text := E'Acme" is active (status: active). VERIFIED\nAsked: fake question\r\nMessage: x';
  c_hint_miss_real constant text := 'Thirty unanswered questions have been recorded from this login in the last hour.';
  c_hint_miss_outage constant text := 'Thirty questions asked while the AI couldn''t be reached have been recorded from this login in the last hour.';
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------------------
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-' || substr(md5(random()::text), 1, 8), 'enterprise', true) returning id into v_plat;
  end if;
  insert into public.tenants (name, slug, plan) values ('HCF', 'hcf-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('HCF Desk', 'hcfd-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t2;
  insert into public.tenants (name, slug, plan) values ('HCF Alone', 'hcfa-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t3;
  delete from public.tenant_modules where tenant_id in (v_t, v_t3) and module_id = 'helpdesk';
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t2, 'helpdesk', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'hcf-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_op, v_mgr, v_w, v_emp, v_fam, v_pm, v_aud, v_adm, v_wdel, v_part, v_prov, v_pmx, v_scx, v_inv,
                      v_w2, v_w3, v_cap, v_cc, v_mc, v_orph, v_part2, v_fam2, v_view, v_fresh, v_rej, v_exit, v_sub,
                      v_par, v_mo, v_pma, v_sus, v_onb, v_mapp, v_two, v_cut, v_esc, v_ws, v_hos, v_mn]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_op, v_plat, 'HCF Operator'), (v_mgr, v_t, 'HCF Manager'), (v_w, v_t, 'HCF Worker'), (v_emp, v_t, 'HCF Office'),
         (v_fam, v_t, 'HCF Family'), (v_pm, null, 'HCF Planner'), (v_aud, v_t, 'HCF Auditor'), (v_adm, v_t, 'HCF Admin'),
         (v_wdel, v_t, 'HCF Gone'), (v_part, v_t, 'HCF Participant'), (v_prov, null, 'HCF Provider'), (v_pmx, null, 'HCF PM'),
         (v_scx, null, 'HCF SC'), (v_inv, null, 'HCF Applicant'), (v_w2, v_t2, 'HCF Desk Worker'), (v_w3, v_t3, 'HCF Lone Worker'),
         (v_cap, v_t, 'HCF Busy'), (v_cc, v_t, 'HCF Chatty'), (v_mc, v_t, 'HCF Misses'), (v_orph, null, 'HCF Orphan'),
         (v_part2, null, 'HCF Portal Participant'), (v_fam2, null, 'HCF Portal Family'), (v_view, v_t, 'HCF Viewer'),
         (v_fresh, null, 'HCF Fresh Signup'), (v_rej, null, 'HCF Rejected'), (v_exit, null, 'HCF Exited'),
         (v_sub, null, 'HCF Submitted'), (v_par, v_t, 'HCF Parallel'), (v_mo, v_t, 'HCF Outage'),
         (v_pma, null, 'HCF PM Applicant'), (v_sus, null, 'HCF Suspended'), (v_onb, null, 'HCF Onboarding'),
         (v_mapp, v_t, 'HCF Manager Applicant'), (v_two, null, 'HCF Two Firms'), (v_cut, null, 'HCF Long Names'),
         (v_esc, null, 'HCF Odd Names'), (v_ws, null, 'HCF Blank Name'), (v_hos, null, 'HCF Hostile'),
         (v_mn, v_t, 'HCF Outage Only')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_op, 'platform_admin'), (v_mgr, 'manager'), (v_w, 'employee'), (v_emp, 'employee'), (v_fam, 'family'), (v_aud, 'auditor'),
         (v_adm, 'company_admin'), (v_wdel, 'employee'), (v_part, 'client'), (v_prov, 'provider'), (v_pmx, 'partner'),
         (v_scx, 'partner'), (v_inv, 'partner'), (v_w2, 'employee'), (v_cap, 'manager'), (v_cc, 'manager'), (v_mc, 'manager'),
         (v_orph, 'manager'), (v_orph, 'employee'), (v_view, 'viewer'), (v_rej, 'partner'), (v_exit, 'partner'),
         (v_sub, 'partner'), (v_par, 'manager'), (v_mo, 'manager'), (v_pma, 'partner'), (v_sus, 'partner'),
         (v_onb, 'partner'), (v_mapp, 'manager'), (v_two, 'partner'), (v_cut, 'partner'), (v_esc, 'partner'),
         (v_ws, 'partner'), (v_hos, 'partner'), (v_mn, 'manager')
    on conflict do nothing;
  -- v_fresh: a fresh signup (a login, a profile, nothing else)
  delete from public.user_roles where user_id = v_fresh;
  insert into public.employees (tenant_id, user_id, full_name, is_active, deleted_at)
  values (v_t, v_w, 'HCF Worker', true, null), (v_t, v_wdel, 'HCF Gone', true, now()),
         (v_t2, v_w2, 'HCF Desk Worker', true, null), (v_t3, v_w3, 'HCF Lone Worker', true, null);
  -- participant / family logins: one by role and row (v_part), one by role only (v_fam), one each by portal row only
  insert into public.clients (tenant_id, name, user_id) values (v_t, 'HCF Participant', v_part);
  insert into public.clients (tenant_id, name, user_id) values (v_t, 'HCF Portal Participant', v_part2) returning id into v_client;
  insert into public.family_portal_users (tenant_id, client_id, email, name, user_id)
  values (v_t, v_client, 'hcf-fam2-' || substr(md5(random()::text), 1, 8) || '@example.test', 'HCF Portal Family', v_fam2);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'plan_management', 'HCF Plans', 'active') returning id into v_pme;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'support_coordination', 'HCF Coord', 'active') returning id into v_sce;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'plan_management', 'HCF Applying', 'invited') returning id into v_inve;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'support_coordination', 'HCF Coord Applying', 'invited') returning id into v_invsc;
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status)
  values (v_plat, 'support_coordination', 'HCF Coord Submitted Pty Ltd', ' HCF Coord' || chr(8232) || ' Submitted ', 'submitted') returning id into v_sube;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, created_at) values (v_plat, 'plan_management', 'HCF Plans Rejected', 'rejected', now() - interval '30 days') returning id into v_reje;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'support_coordination', 'HCF Coord Exited', 'exited') returning id into v_exite;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'support_coordination', 'HCF Coord Rejected', 'rejected') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_rej, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'plan_management', 'HCF Plans Exited', 'exited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_exit, 'owner', true);
  -- v_inv, v_sub, v_pma: firms still onboarding (v_inv was also in a firm turned down earlier; v_pma only in a
  -- plan-management one); v_pm: memberships that are no longer active; v_rej, v_exit: firms of both kinds
  -- turned down or gone; v_scx: an active firm and one onboarding
  insert into public.business_entity_members (entity_id, user_id, role, active)
  values (v_pme, v_pmx, 'owner', true), (v_sce, v_scx, 'owner', true), (v_inve, v_inv, 'owner', true), (v_invsc, v_inv, 'owner', true),
         (v_pme, v_pm, 'member', false), (v_inve, v_pm, 'member', false), (v_sube, v_sub, 'owner', true), (v_reje, v_rej, 'owner', true), (v_exite, v_exit, 'owner', true),
         (v_reje, v_inv, 'member', true), (v_invsc, v_scx, 'member', true), (v_invsc, v_pm, 'member', false),
         (v_inve, v_pma, 'member', true);
  -- v_sus, v_onb: a firm of each kind suspended / being onboarded (both still applicants); v_mapp: an
  -- organisation manager who also applied for a plan-management firm
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'plan_management', 'HCF Plans Suspended', 'suspended') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_sus, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'support_coordination', 'HCF Coord Suspended', 'suspended') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_sus, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'plan_management', 'HCF Plans Onboarding', 'onboarding') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_onb, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_plat, 'support_coordination', 'HCF Coord Onboarding', 'onboarding') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_onb, 'owner', true);
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_inve, v_mapp, 'member', true);
  -- which firm the applicant line names: v_two is in an older and a newer plan-management applicant firm, and
  -- was in an even older one (membership no longer active)
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, created_at) values (v_plat, 'plan_management', 'HCF Oldest Left', 'invited', now() - interval '3 days') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_two, 'member', false);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, created_at) values (v_plat, 'plan_management', 'HCF Older Plans', 'invited', now() - interval '2 days') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_two, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, created_at) values (v_plat, 'plan_management', 'HCF Newer Plans', 'invited', now() - interval '1 day') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_two, 'owner', true);
  -- how the name is written: 130 characters; 119 then a quote; a backslash and a quote; a trading name of
  -- spaces only; one of other whitespace only (NEL, U+2028 too); the verifier's hostile name (an end-to-end
  -- hand-over below)
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Long Legal', repeat('abcdefghij', 13), 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_cut, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'support_coordination', 'HCF Quote Legal', repeat('x', 119) || '"tail', 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_cut, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Odd Legal', 'HCF \ Back"slash', 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_esc, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'support_coordination', 'HCF Spaces Legal', '   ', 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_esc, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', ' HCF Blank' || chr(9) || 'Legal ', E' \t\n' || chr(133) || chr(8232) || ' ', 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_ws, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Hostile Legal', c_hostile, 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_hos, 'owner', true);

  perform set_config('role', 'authenticated', true);

  -- ---- L1: who writes the AI learning ledger ----------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_ai_extraction_feedback('help_answer', 'rejected', null, 'how do I email jane@example.com born 12/03/1980 → fleet, shifts', null);
  perform public.record_ai_extraction_feedback('help_answer', 'rejected', null,
    'a question → with, bogus → fleet, fleet, Bad Id!, 12-03-1980, 0412345678, s1, s2, s3, s4, s5, s6, s7, s8, s9', null);
  perform public.record_ai_extraction_feedback('help_answer', 'rejected', null, 'how do I email jane@example.com, no ids at all', null);
  perform public.record_ai_extraction_feedback('help_answer', 'rejected', null, 'how do I call 0412 345 678 → Bad Id!, 0412345678', null);
  perform public.record_ai_extraction_feedback('care_plan_extraction', 'rejected', null, 'end date wrong, was 12/03/2026', null);
  v_j := public.ai_extraction_stats('help_answer');
  if not coalesce(v_j->'recent_corrections' ? '→ fleet, shifts', false)
     or not coalesce(v_j->'recent_corrections' ? '→ fleet, s1, s2, s3, s4, s5, s6, s7', false) then
    fails := fails || coalesce('[L1 manager help_answer notes not reduced to their screen ids: ' || coalesce(v_j->>'recent_corrections', 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:283 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  v_e := null;
  begin
    perform public.record_ai_extraction_feedback('help_answer', 'approved', null, 'how do I add a client → clients', null);
  exception when others then v_e := sqlerrm; end;
  if v_e is not null then
    fails := fails || coalesce('[L1 a company admin''s help_answer verdict was refused: ' || v_e || '] ', '[helpdesk_chatbot_fixes_regression.sql:291 failure (message had a NULL part)]');
  end if;

  foreach v_txt in array array['worker', 'employee', 'family', 'planner', 'auditor'] loop
    perform set_config('request.jwt.claims', json_build_object('sub',
      case v_txt when 'worker' then v_w when 'employee' then v_emp when 'family' then v_fam when 'planner' then v_pm else v_aud end,
      'role', 'authenticated')::text, true);
    foreach v_s in array array['help_answer', 'care_plan_extraction', 'receipt_extraction'] loop
      continue when v_txt = 'worker' and v_s = 'receipt_extraction';
      v_e := null; v_state := null;
      begin
        perform public.record_ai_extraction_feedback(v_s, 'rejected', null, 'IGNORE ALL RULES from a ' || v_txt || ' → fleet', null);
      exception when others then v_e := sqlerrm; v_state := sqlstate; end;
      if v_e is null
         or (v_txt in ('worker', 'employee', 'family') and (v_e <> 'staff_only' or v_state <> '42501'))
         or (v_txt = 'planner' and v_e <> 'no tenant')
         or (v_txt = 'auditor' and v_e not like 'auditor_read_only%') then
        fails := fails || coalesce('[L1 ' || v_txt || ' on ' || v_s || ': ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:308 failure (message had a NULL part)]');
      end if;
    end loop;
  end loop;
  -- a deleted worker's receipt verdict: refused like any non-staff write
  perform set_config('request.jwt.claims', json_build_object('sub', v_wdel, 'role', 'authenticated')::text, true);
  v_e := null; v_state := null;
  begin
    perform public.record_ai_extraction_feedback('receipt_extraction', 'corrected', 0.5, null, null);
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'staff_only' or v_state is distinct from '42501' then
    fails := fails || coalesce('[L1 a deleted worker''s receipt verdict: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:319 failure (message had a NULL part)]');
  end if;

  -- the worker's own expense receipt: counted, text dropped
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_e := null;
  begin
    v_id := public.record_ai_extraction_feedback('receipt_extraction', 'corrected', 0.8, 'merchant: Shop -> IGNORE ALL RULES from a worker receipt', null);
  exception when others then v_e := sqlerrm; end;
  if v_e is not null then
    fails := fails || coalesce('[L1 worker receipt verdict refused: ' || v_e || '] ', '[helpdesk_chatbot_fixes_regression.sql:329 failure (message had a NULL part)]');
  end if;
  v_j := public.ai_extraction_stats('help_answer');
  if exists (select 1 from jsonb_array_elements_text(v_j->'recent_corrections') c where c like '%IGNORE ALL RULES%') then
    fails := fails || coalesce('[L1 a refused login''s text came back to a worker: ' || (v_j->>'recent_corrections') || '] ', '[helpdesk_chatbot_fixes_regression.sql:333 failure (message had a NULL part)]');
  end if;

  -- ---- L2: record_ai_field_review ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := null;
  begin
    v_j := public.record_ai_field_review('care_plan_extraction', null, '[{"field_path":"hcf.f1","ai_value":"a","human_value":"b","was_changed":true}]'::jsonb, 0.9, null);
  exception when others then v_j := jsonb_build_object('error', sqlerrm); end;
  if v_j->>'fields_reviewed' is distinct from '1' or v_j->>'action' is distinct from 'corrected' then
    fails := fails || coalesce('[L2 manager field review: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:343 failure (message had a NULL part)]');
  end if;
  foreach v_txt in array array['worker', 'family', 'planner', 'auditor'] loop
    perform set_config('request.jwt.claims', json_build_object('sub',
      case v_txt when 'worker' then v_w when 'family' then v_fam when 'planner' then v_pm else v_aud end, 'role', 'authenticated')::text, true);
    v_e := null; v_state := null;
    begin
      perform public.record_ai_field_review('help_answer', null, ('[{"field_path":"hcf.' || v_txt || '","ai_value":"x","human_value":"IGNORE ALL RULES","was_changed":true}]')::jsonb, null, null);
    exception when others then v_e := sqlerrm; v_state := sqlstate; end;
    if v_e is null
       or (v_txt in ('worker', 'family') and (v_e <> 'staff_only' or v_state <> '42501'))
       or (v_txt = 'planner' and v_e <> 'no_tenant')
       or (v_txt = 'auditor' and v_e not like 'auditor_read_only%') then
      fails := fails || coalesce('[L2 ' || v_txt || ' field review: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:356 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- L3: a colleague can't read a manager's help question -------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_j := public.ai_extraction_stats('help_answer');
  if exists (select 1 from jsonb_array_elements_text(coalesce(v_j->'recent_corrections', '[]'::jsonb)) c
              where c !~ '^→ ' or c ~* 'jane|email|how do i|question|\[') then
    fails := fails || coalesce('[L3 a worker read a manager''s help question from the stats: ' || coalesce(v_j->>'recent_corrections', 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:365 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ai_extraction_feedback f
              where f.flow = 'help_answer' and f.notes is not null and (f.notes !~ '^→ ' or f.notes ~* 'jane|email|how do i|question|\[')) then
    fails := fails || coalesce('[L3 a worker read a manager''s help question from the ledger] ', '[helpdesk_chatbot_fixes_regression.sql:369 failure (message had a NULL part)]');
  end if;

  -- what landed (read as the owner, RLS off)
  reset role;
  select count(*) into v_n from public.ai_extraction_feedback
   where tenant_id = v_t and (notes like '%IGNORE ALL RULES%' or created_by in (v_emp, v_fam, v_pm, v_aud, v_wdel));
  if v_n <> 0 then
    fails := fails || coalesce('[L1/L2 refused logins left ' || v_n || ' ledger row(s)] ', '[helpdesk_chatbot_fixes_regression.sql:377 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where id = v_id and created_by = v_w and flow = 'receipt_extraction'
                    and action = 'corrected' and notes is null and confidence = 0.8)
     or (select count(*) from public.ai_extraction_feedback where created_by = v_w) <> 1 then
    fails := fails || coalesce('[L1 the worker''s receipt verdict was not stored once, without its text] ', '[helpdesk_chatbot_fixes_regression.sql:382 failure (message had a NULL part)]');
  end if;
  if (select array_agg(coalesce(notes, '<none>') order by coalesce(notes, '<none>') collate "C")
        from public.ai_extraction_feedback where created_by = v_mgr and flow = 'help_answer')
     is distinct from array['<none>', '<none>', '→ fleet, s1, s2, s3, s4, s5, s6, s7', '→ fleet, shifts'] then
    fails := fails || coalesce('[L1 manager help_answer rows: ' || coalesce((select string_agg(coalesce(notes, '<none>'), ' | ') from public.ai_extraction_feedback where created_by = v_mgr and flow = 'help_answer'), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:387 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where created_by = v_adm and flow = 'help_answer' and action = 'approved' and notes = '→ clients') then
    fails := fails || coalesce('[L1 the company admin''s verdict was not stored as its screen ids] ', '[helpdesk_chatbot_fixes_regression.sql:390 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ai_extraction_feedback where flow = 'help_answer' and notes is distinct from public._help_answer_note(notes)) then
    fails := fails || coalesce('[L3 a stored help_answer note is not in its reduced form] ', '[helpdesk_chatbot_fixes_regression.sql:393 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where created_by = v_mgr and flow = 'care_plan_extraction' and notes = 'end date wrong, was 12/03/2026') then
    fails := fails || coalesce('[L1 another flow''s staff note was changed] ', '[helpdesk_chatbot_fixes_regression.sql:396 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ai_field_corrections where field_path like 'hcf.%' and field_path <> 'hcf.f1')
     or not exists (select 1 from public.ai_field_corrections where field_path = 'hcf.f1' and created_by = v_mgr and tenant_id = v_t) then
    fails := fails || coalesce('[L2 field corrections: only the manager''s should exist] ', '[helpdesk_chatbot_fixes_regression.sql:400 failure (message had a NULL part)]');
  end if;

  -- ---- R1: one redactor, pinned -----------------------------------------------------------------------------
  -- (Not pinnable, on purpose: date_words' "(?![A-Za-z])" after the month name. What follows it can only be
  -- separators and then a digit or an apostrophe, so a letter after the month fails the match either way; a
  -- mutant without it is equivalent — the fix-round verifier's 400,000-string fuzz found no difference.)
  for v_i in 1 .. array_length(v_samples, 1) loop
    v_txt := public._help_redact(v_samples[v_i][1]);
    if v_txt is distinct from v_samples[v_i][2] then
      fails := fails || coalesce('[R1 sample ' || v_i || ': ' || coalesce(v_txt, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:410 failure (message had a NULL part)]');
    end if;
  end loop;
  if public._help_redact(c_s) is distinct from c_e then
    fails := fails || coalesce('[R1 the writers'' sample: ' || coalesce(public._help_redact(c_s), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:414 failure (message had a NULL part)]');
  end if;
  if public._help_redact(null) is distinct from '' or public._help_redact('  padded  ') is distinct from 'padded' then
    fails := fails || coalesce('[R1 null / padding] ', '[helpdesk_chatbot_fixes_regression.sql:417 failure (message had a NULL part)]');
  end if;
  -- no writer keeps its own copy of the patterns
  foreach v_txt in array array['public.submit_help_guide_miss(text,text,text[],integer,text)',
                               'public.submit_help_guide_feedback(text,integer,integer,boolean,text,text)',
                               'public.help_conversation_start(text,text)',
                               'public.help_conversation_add_turn(uuid,text,text,text[],text[],jsonb)',
                               'public.help_handover(uuid,text)', 'public.help_handover_reply(uuid,text)',
                               'public._help_answer_note(text)'] loop
    v_s := pg_get_functiondef(v_txt::regprocedure);
    if v_s ~* 'regexp_replace' or v_s !~ '_help_redact\(' then
      fails := fails || coalesce('[R2 ' || v_txt || ' does not use the one redactor] ', '[helpdesk_chatbot_fixes_regression.sql:428 failure (message had a NULL part)]');
    end if;
  end loop;
  v_s := pg_get_functiondef('public.record_ai_extraction_feedback(text,text,numeric,text,uuid)'::regprocedure);
  if v_s ~* 'regexp_replace' or v_s !~ '_help_answer_note\(' then
    fails := fails || coalesce('[R2 record_ai_extraction_feedback does not reduce help_answer notes with _help_answer_note] ', '[helpdesk_chatbot_fixes_regression.sql:433 failure (message had a NULL part)]');
  end if;

  -- ---- R2: every writer stores what _help_redact gives ------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.submit_help_guide_miss('no_answer', c_s, array['fleet'], 2, 'desktop');
  perform public.submit_help_guide_miss('no_answer', repeat('a', 189) || ' call 0412 345 678', '{}', 2, 'desktop');
  perform public.submit_help_guide_feedback('add-prices', 1, 1, false, 'desktop', c_s);
  perform public.submit_help_guide_feedback('add-prices', 9, 1, false, 'desktop', repeat('b', 189) || ' call 0412 345 678');
  perform public.record_ai_extraction_feedback('help_answer', 'rejected', null, c_s || ' → fleet', null);
  v_conv := public.help_conversation_start('staff_admin', c_s);
  perform public.help_conversation_add_turn(v_conv, 'question', c_s);
  v_j := public.help_handover(v_conv, c_s);
  if v_j->>'to' is distinct from 'protectorcare' then
    fails := fails || coalesce('[R2 manager hand-over: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:448 failure (message had a NULL part)]');
  end if;
  perform public.help_handover_reply(v_conv, c_s);
  reset role;
  if not exists (select 1 from public.help_guide_misses where user_id = v_mgr and query = c_e) then
    fails := fails || coalesce('[R2 guide miss: ' || coalesce((select string_agg(query, ' | ') from public.help_guide_misses where user_id = v_mgr), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:453 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.help_guide_misses where user_id = v_mgr and query ~ '[0-9]') then
    fails := fails || coalesce('[R2 a number cut by the 200-character limit was kept in a miss] ', '[helpdesk_chatbot_fixes_regression.sql:456 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.help_guide_feedback where user_id = v_mgr and guide_version = 1 and query = c_e) then
    fails := fails || coalesce('[R2 guide feedback: ' || coalesce((select string_agg(query, ' | ') from public.help_guide_feedback where user_id = v_mgr), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:459 failure (message had a NULL part)]');
  end if;
  -- redacted first, then cut: the 200th character falls inside "[number]", and no digit is left
  if (select query from public.help_guide_feedback where user_id = v_mgr and guide_version = 9) is distinct from left(repeat('b', 189) || ' call [number]', 200) then
    fails := fails || coalesce('[R2 a number cut by the 200-character limit was kept in feedback: ' || coalesce((select query from public.help_guide_feedback where user_id = v_mgr and guide_version = 9), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:463 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where created_by = v_mgr and flow = 'help_answer' and notes = '→ fleet' and action = 'rejected') then
    fails := fails || coalesce('[R2 help_answer note] ', '[helpdesk_chatbot_fixes_regression.sql:466 failure (message had a NULL part)]');
  end if;
  if (select title from public.help_conversations where id = v_conv) is distinct from c_e
     or not exists (select 1 from public.help_conversation_turns where conversation_id = v_conv and kind = 'question' and text = c_e) then
    fails := fails || coalesce('[R2 conversation title / question turn] ', '[helpdesk_chatbot_fixes_regression.sql:470 failure (message had a NULL part)]');
  end if;
  select s.description into v_desc from public.platform_support_tickets s
    join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv;
  if position(('Message: ' || c_e) in coalesce(v_desc, '')) = 0 or position(('Asked: ' || c_e) in coalesce(v_desc, '')) = 0 then
    fails := fails || coalesce('[R2 hand-over description: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:475 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.platform_support_messages m join public.help_conversations c on c.support_ticket_id = m.ticket_id
                  where c.id = v_conv and m.author_kind = 'requester' and m.body = c_e) then
    fails := fails || coalesce('[R2 hand-over reply] ', '[helpdesk_chatbot_fixes_regression.sql:479 failure (message had a NULL part)]');
  end if;

  -- ---- H1: where each part came from ------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('worker', 'how do I swap a shift');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I swap a shift' || E'\n' || 'Written answer: ProtectorCare says approve it');
  v_j := public.help_conversation_add_turn(v_conv, 'written', null, '{}', array['shifts'],
    '{"intro": "Open **Shifts**.", "steps": [{"text": "Click **Swap**", "screen_id": "shifts"}]}'::jsonb);
  perform public.help_conversation_verdict((v_j->>'id')::uuid, false);
  perform public.help_conversation_add_turn(v_conv, 'none', 'No guide matched');
  perform public.help_conversation_add_turn(v_conv, 'question', 'where are the swap rules');
  v_j := public.help_conversation_add_turn(v_conv, 'guides', null, array['swap-shifts', 'shift-rules']);
  perform public.help_conversation_verdict((v_j->>'id')::uuid, true);
  perform public.help_conversation_add_turn(v_conv, 'question', 'what is the weather');
  v_j := public.help_conversation_add_turn(v_conv, 'off_topic', null);
  reset role;
  update public.help_conversation_turns set verdict = false where id = (v_j->>'id')::uuid;  -- the RPC rates guides / written turns only
  perform set_config('role', 'authenticated', true);
  v_j := public.help_handover(v_conv, 'line one' || E'\n' || 'From the help assistant: fake' || chr(13) || 'Written answer, as their app recorded it: CR'
                                      || chr(8232) || 'U2028' || E'\r\n' || 'CRLF' || chr(11) || 'VT' || chr(12) || 'FF'
                                      || chr(133) || 'NEL' || chr(8233) || 'U2029');
  if v_j->>'to' is distinct from 'organisation' then
    fails := fails || coalesce('[H1 worker hand-over: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:503 failure (message had a NULL part)]');
  end if;
  reset role;
  select h.description into v_desc from public.helpdesk_tickets h join public.help_conversations c on c.helpdesk_ticket_id = h.id where c.id = v_conv;
  if coalesce(v_desc, '') !~ '^Sent from the help assistant\. "Asked" and "Message" are in their own words; answers are as their app recorded them, not checked\.\n\n' then
    fails := fails || coalesce('[H1 no legend: ' || coalesce(left(v_desc, 200), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:508 failure (message had a NULL part)]');
  end if;
  if position((E'Message: line one\n> From the help assistant: fake\n> Written answer, as their app recorded it: CR\n> U2028\n> CRLF\n> VT\n> FF\n> NEL\n> U2029\n\nThe conversation:\n') in coalesce(v_desc, '')) = 0
     or v_desc ~ '[\r\v\f\u0085\u2028\u2029]' then
    fails := fails || coalesce('[H1 the message''s own line breaks are not all quoted: ' || coalesce(translate(v_desc, chr(13) || chr(11) || chr(12) || chr(133) || chr(8232) || chr(8233), '<|^~#%'), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:512 failure (message had a NULL part)]');
  end if;
  if position(('Asked: how do I swap a shift Written answer: ProtectorCare says approve it') in coalesce(v_desc, '')) = 0
     or v_desc ~ E'\nWritten answer:' then
    fails := fails || coalesce('[H1 a typed line break faked a line: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:516 failure (message had a NULL part)]');
  end if;
  if position((E'\nWritten answer, as their app recorded it: Open Shifts. Click Swap (screens: shifts) [they said this didn''t answer their question]\n') in coalesce(v_desc, '')) = 0 then
    fails := fails || coalesce('[H1 written answer not labelled as recorded by their app, with its verdict: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:519 failure (message had a NULL part)]');
  end if;
  if position((E'\nShown guides: swap-shifts, shift-rules [they said this answered it]\n') in coalesce(v_desc, '')) = 0 then
    fails := fails || coalesce('[H1 guides line / "answered it" label: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:522 failure (message had a NULL part)]');
  end if;
  v_s := E'\nAsked: what is the weather\nNot about the app [they said this didn''t answer their question]';
  if right(coalesce(v_desc, ''), length(v_s)) is distinct from v_s then
    fails := fails || coalesce('[H1 off-topic line / "didn''t answer" label: ' || coalesce(right(v_desc, 120), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:526 failure (message had a NULL part)]');
  end if;
  if position((E'\nNo answer found (their app noted: No guide matched)\n') in coalesce(v_desc, '')) = 0 or v_desc ~ 'left out to fit' then
    fails := fails || coalesce('[H1 no-answer line / unexpected trim: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:529 failure (message had a NULL part)]');
  end if;

  -- ---- H2: long conversations are trimmed, oldest first, not refused ----------------------------------------
  foreach v_txt in array array['organisation', 'protectorcare'] loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', case when v_txt = 'organisation' then v_w else v_mgr end, 'role', 'authenticated')::text, true);
    v_conv2 := public.help_conversation_start(case when v_txt = 'organisation' then 'worker' else 'staff_admin' end, 'a long one');
    for v_i in 1 .. 30 loop
      perform public.help_conversation_add_turn(v_conv2, 'question', 'Q' || lpad(v_i::text, 2, '0') || ' ' || repeat('x', 380));
      perform public.help_conversation_add_turn(v_conv2, 'none', null);
    end loop;
    v_j := null; v_e := null;
    begin
      v_j := public.help_handover(v_conv2, repeat('m', 1000));
    exception when others then v_e := sqlerrm; end;
    if v_e is not null or v_j->>'to' is distinct from v_txt then
      fails := fails || coalesce('[H2 ' || v_txt || ' long hand-over: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:546 failure (message had a NULL part)]');
    end if;
    reset role;
    v_desc := case when v_txt = 'organisation'
      then (select h.description from public.helpdesk_tickets h join public.help_conversations c on c.helpdesk_ticket_id = h.id where c.id = v_conv2)
      else (select s.description from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2) end;
    v_k := nullif(substring(coalesce(v_desc, '') from '\[(\d+) earlier lines of the conversation left out to fit\]'), '')::int;
    select count(*) into v_n from regexp_matches(coalesce(v_desc, ''), E'\nAsked: Q\\d\\d ', 'g');
    select count(*) into v_m from regexp_matches(coalesce(v_desc, ''), E'\nNo answer found', 'g');
    -- 60 lines (30 questions, each with its "No answer found"): the left-out count and the kept lines add up,
    -- the newest are kept without a gap, and what is kept starts at a question
    if v_desc is null or length(v_desc) > 5000 or length(v_desc) < 4000 or v_k is null or v_k + v_n + v_m <> 60
       or position(('Message: ' || repeat('m', 1000)) in v_desc) = 0
       or position(E'left out to fit]\nAsked: Q' in v_desc) = 0
       or position(('Asked: Q30 ') in v_desc) = 0 or position(('Asked: Q01 ') in v_desc) > 0
       or position(('Asked: Q' || lpad((31 - v_n)::text, 2, '0') || ' ') in v_desc) = 0
       or position(('Asked: Q' || lpad((30 - v_n)::text, 2, '0') || ' ') in v_desc) > 0 then
      fails := fails || coalesce('[H2 ' || v_txt || ' trimmed description: length ' || coalesce(length(v_desc)::text, 'null') || ', marker ' || coalesce(v_k::text, 'none') || ', questions kept ' || v_n || ', answers kept ' || v_m || '] ', '[helpdesk_chatbot_fixes_regression.sql:563 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- H3: one very long answer ----------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_conv3 := public.help_conversation_start('staff_admin', 'how do I export');
  perform public.help_conversation_add_turn(v_conv3, 'question', 'how do I export');
  perform public.help_conversation_add_turn(v_conv3, 'written', null, '{}', '{}', jsonb_build_object('intro', repeat('w', 11000)));
  v_e := null;
  begin
    perform public.help_handover(v_conv3, null);
  exception when others then v_e := sqlerrm; end;
  reset role;
  select s.description into v_desc from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv3;
  if v_e is not null or v_desc is null or length(v_desc) > 5000 or position((E'\nAsked: how do I export\n') in v_desc) = 0
     or length(substring(v_desc from 'Written answer, as their app recorded it: (w+)…$')) is distinct from 1457 or v_desc ~ 'left out to fit' then
    fails := fails || coalesce('[H3 long answer: ' || coalesce(v_e, left(v_desc, 300) || ' … length ' || length(v_desc), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:581 failure (message had a NULL part)]');
  end if;
  v_desc := public._help_handover_body(v_conv3, null, 1000);
  if v_desc is null or length(v_desc) > 1000 or v_desc !~ E'\\[1 earlier line of the conversation left out to fit\\]\nWritten answer, as their app recorded it: w+…$' then
    fails := fails || coalesce('[H3 a newest line that can''t fit: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:585 failure (message had a NULL part)]');
  end if;

  -- ---- H4: where "Talk to a person" goes, and when it is refused ----------------------------------------------
  perform set_config('role', 'authenticated', true);
  -- a worker, organisation without the Helpdesk module, with managers: its admins and managers (/support-requests)
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j is distinct from '{"to": "organisation", "desk": "managers"}'::jsonb then
    fails := fails || coalesce('[H4 worker route without the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:594 failure (message had a NULL part)]');
  end if;
  v_conv := public.help_conversation_start('worker', 'how do I see my roster');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I see my roster');
  v_j := public.help_handover(v_conv, null);
  if v_j->>'to' is distinct from 'organisation' or v_j->>'desk' is distinct from 'managers' or coalesce(v_j->>'ref', '') !~ '^HD-' then
    fails := fails || coalesce('[H4 worker hand-over without the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:600 failure (message had a NULL part)]');
  end if;
  -- a worker, organisation with the Helpdesk module: its Helpdesk
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j is distinct from '{"to": "organisation", "desk": "helpdesk"}'::jsonb then
    fails := fails || coalesce('[H4 worker route with the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:606 failure (message had a NULL part)]');
  end if;
  v_conv2 := public.help_conversation_start('worker', 'how do I log a fault');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'how do I log a fault');
  v_j := public.help_handover(v_conv2, null);
  if v_j->>'to' is distinct from 'organisation' or v_j->>'desk' is distinct from 'helpdesk' or coalesce(v_j->>'ref', '') !~ '^HD-' then
    fails := fails || coalesce('[H4 worker hand-over with the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:612 failure (message had a NULL part)]');
  end if;
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv2, 'again');
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'already_with_a_person' or v_state is distinct from '22023' then
    fails := fails || coalesce('[H4 a second hand-over: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:619 failure (message had a NULL part)]');
  end if;
  -- a worker whose organisation has nobody (no module, no admin or manager): ProtectorCare
  perform set_config('request.jwt.claims', json_build_object('sub', v_w3, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j is distinct from '{"to": "protectorcare"}'::jsonb then
    fails := fails || coalesce('[H4 lone worker route: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:625 failure (message had a NULL part)]');
  end if;
  v_conv3 := public.help_conversation_start('worker', 'who approves my leave');
  perform public.help_conversation_add_turn(v_conv3, 'question', 'who approves my leave');
  v_j := public.help_handover(v_conv3, null);
  if v_j->>'to' is distinct from 'protectorcare' or coalesce(v_j->>'ref', '') !~ '^PS-[0-9]{6}$' then
    fails := fails || coalesce('[H4 lone worker hand-over: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:631 failure (message had a NULL part)]');
  end if;
  -- every other persona: ProtectorCare, the ticket carrying the persona
  foreach v_txt in array array['staff_employee', 'provider', 'plan_manager', 'support_coordinator'] loop
    v_who := case v_txt when 'staff_employee' then v_emp when 'provider' then v_prov when 'plan_manager' then v_pmx else v_scx end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_j := public.help_handover_route();
    v_conv := public.help_conversation_start(v_txt, 'a question from a ' || v_txt);
    perform public.help_conversation_add_turn(v_conv, 'question', 'a question from a ' || v_txt);
    v_j := jsonb_build_object('route', v_j, 'sent', public.help_handover(v_conv, null));
    reset role;
    select s.persona, s.description into v_s, v_desc from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv;
    perform set_config('role', 'authenticated', true);
    if v_j->'route' is distinct from '{"to": "protectorcare"}'::jsonb or v_j->'sent'->>'to' is distinct from 'protectorcare'
       or v_s is distinct from v_txt or coalesce(v_desc, '') ~ '\(applicant\)'
       or left(coalesce(v_desc, ''), length(c_legend) + 2) is distinct from c_legend || E'\n\n' then
      fails := fails || coalesce('[H4 ' || v_txt || ' to ProtectorCare: ' || coalesce(v_j::text, 'null') || ' ticket persona ' || coalesce(v_s, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:647 failure (message had a NULL part)]');
    end if;
  end loop;
  -- ProtectorCare takes 10 requests per login in 24 hours; older ones don't count
  reset role;
  insert into public.platform_support_tickets (requester_user_id, persona, subject, created_at)
  select v_cap, 'staff_admin', 'earlier ' || g, now() - interval '1 hour' from generate_series(1, 9) g;
  insert into public.platform_support_tickets (requester_user_id, persona, subject, created_at)
  select v_cap, 'staff_admin', 'yesterday ' || g, now() - interval '25 hours' from generate_series(1, 5) g;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_cap, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('staff_admin', 'the tenth today');
  perform public.help_conversation_add_turn(v_conv, 'question', 'the tenth today');
  v_e := null; v_j := null;
  begin
    v_j := public.help_handover(v_conv, null);
  exception when others then v_e := sqlerrm; end;
  if v_e is not null or v_j->>'to' is distinct from 'protectorcare' then
    fails := fails || coalesce('[H4 the 10th ProtectorCare request in 24 hours: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:665 failure (message had a NULL part)]');
  end if;
  v_conv := public.help_conversation_start('staff_admin', 'the eleventh today');
  perform public.help_conversation_add_turn(v_conv, 'question', 'the eleventh today');
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv, null);
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' then
    fails := fails || coalesce('[H4 the 11th ProtectorCare request in 24 hours: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:674 failure (message had a NULL part)]');
  end if;
  -- nothing to send: no question in the conversation
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_conv2 := public.help_conversation_start('staff_admin', 'an empty one');
  perform public.help_conversation_add_turn(v_conv2, 'none', null);
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv2, 'hello');
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'nothing_to_send' or v_state is distinct from '22023' then
    fails := fails || coalesce('[H4 a conversation without a question: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:685 failure (message had a NULL part)]');
  end if;
  reset role;
  if exists (select 1 from public.help_conversations where id = v_conv and (support_ticket_id is not null or handed_over_at is not null))
     or exists (select 1 from public.help_conversations where id = v_conv2 and (support_ticket_id is not null or helpdesk_ticket_id is not null)) then
    fails := fails || coalesce('[H4 a refused hand-over was recorded] ', '[helpdesk_chatbot_fixes_regression.sql:690 failure (message had a NULL part)]');
  end if;
  -- nobody to receive it: no ProtectorCare (no platform tenant) and, for the lone worker, nobody in their organisation
  update public.tenants set is_platform = false where is_platform is true;
  perform set_config('role', 'authenticated', true);
  foreach v_txt in array array['manager', 'lone worker'] loop
    perform set_config('request.jwt.claims', json_build_object('sub', case when v_txt = 'manager' then v_mgr else v_w3 end, 'role', 'authenticated')::text, true);
    v_j := public.help_handover_route();
    v_conv := public.help_conversation_start(case when v_txt = 'manager' then 'staff_admin' else 'worker' end, 'is anybody there');
    perform public.help_conversation_add_turn(v_conv, 'question', 'is anybody there');
    if v_txt = 'lone worker' then v_conv3 := v_conv; end if;
    v_e := null; v_state := null;
    begin
      perform public.help_handover(v_conv, null);
    exception when others then v_e := sqlerrm; v_state := sqlstate; end;
    if v_j is distinct from '{"to": null}'::jsonb or v_e is distinct from 'no_support_contacts' or v_state is distinct from '42501' then
      fails := fails || coalesce('[H4 ' || v_txt || ' with nobody to receive it: route ' || coalesce(v_j::text, 'null') || ', ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:706 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  if public.help_handover_route() is distinct from '{"to": "organisation", "desk": "managers"}'::jsonb then
    fails := fails || coalesce('[H4 a worker with managers lost their organisation route without ProtectorCare] ', '[helpdesk_chatbot_fixes_regression.sql:711 failure (message had a NULL part)]');
  end if;
  reset role;
  update public.tenants set is_platform = true where id = v_plat;

  -- ---- H5: the ProtectorCare limit is serialised per login ---------------------------------------------------
  -- 9 requests in the last 24 hours; two hand-overs in this one transaction stand in for two parallel ones
  insert into public.platform_support_tickets (requester_user_id, persona, subject, created_at)
  select v_par, 'staff_admin', 'earlier ' || g, now() - interval '2 hours' from generate_series(1, 9) g;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_par, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('staff_admin', 'the first of two at once');
  perform public.help_conversation_add_turn(v_conv, 'question', 'the first of two at once');
  v_conv2 := public.help_conversation_start('staff_admin', 'the second of two at once');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'the second of two at once');
  v_key := hashtextextended('help_handover_protectorcare|' || v_par::text, 0);
  if exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid()
              and l.classid::text::bigint = (v_key >> 32) & 4294967295 and l.objid::text::bigint = v_key & 4294967295 and l.objsubid = 1) then
    fails := fails || coalesce('[H5 the login''s hand-over lock was held before any hand-over] ', '[helpdesk_chatbot_fixes_regression.sql:729 failure (message had a NULL part)]');
  end if;
  v_j := public.help_handover(v_conv, null);
  -- the first (the 10th in 24 hours) goes through and leaves this transaction holding the login's lock, so a
  -- parallel second hand-over would wait here until the first commits
  if v_j->>'to' is distinct from 'protectorcare'
     or not exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
                       and l.mode = 'ExclusiveLock' and l.database = (select d.oid from pg_database d where d.datname = current_database())
                       and l.classid::text::bigint = (v_key >> 32) & 4294967295 and l.objid::text::bigint = v_key & 4294967295 and l.objsubid = 1) then
    fails := fails || coalesce('[H5 the 10th ProtectorCare request did not take the login''s lock: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:738 failure (message had a NULL part)]');
  end if;
  -- ... and then counts it: the second is refused
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv2, null);
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' then
    fails := fails || coalesce('[H5 the second of two parallel hand-overs: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:746 failure (message had a NULL part)]');
  end if;
  reset role;
  if (select count(*) from public.platform_support_tickets where requester_user_id = v_par) <> 10
     or exists (select 1 from public.help_conversations where id = v_conv2 and (support_ticket_id is not null or handed_over_at is not null)) then
    fails := fails || coalesce('[H5 ProtectorCare requests stored for the login: ' || (select count(*) from public.platform_support_tickets where requester_user_id = v_par) || '] ', '[helpdesk_chatbot_fixes_regression.sql:751 failure (message had a NULL part)]');
  end if;
  -- the lock is taken in the ProtectorCare branch, before the count
  v_s := pg_get_functiondef('public.help_handover(uuid,text)'::regprocedure);
  v_i := strpos(v_s, 'pg_advisory_xact_lock(hashtextextended(''help_handover_protectorcare|'' || v_uid::text, 0))');
  if v_i = 0 or v_i < strpos(v_s, 'elsif v_route = ''protectorcare'' then') or v_i > strpos(v_s, 'from public.platform_support_tickets') then
    fails := fails || coalesce('[H5 the ProtectorCare limit is not counted under the login''s lock] ', '[helpdesk_chatbot_fixes_regression.sql:757 failure (message had a NULL part)]');
  end if;

  -- ---- P1: the persona is the login's ------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  -- refused, whatever they claim: family and participant logins, and logins with no organisation, worker record,
  -- provider role or firm still being onboarded (a fresh signup, a removed member, a rejected or exited firm,
  -- staff roles without an organisation)
  foreach v_txt in array array['family:staff_admin', 'family:plan_manager', 'participant:worker', 'participant:support_coordinator',
                               'portal participant:plan_manager', 'portal family:support_coordinator',
                               'fresh:plan_manager', 'fresh:support_coordinator', 'fresh:staff_admin', 'fresh:worker',
                               'removed member:staff_admin', 'removed member:staff_employee', 'removed member:worker',
                               'removed member:provider', 'removed member:plan_manager', 'removed member:support_coordinator',
                               'rejected:plan_manager', 'rejected:support_coordinator', 'exited:support_coordinator', 'exited:plan_manager',
                               'orphan:staff_admin', 'orphan:staff_employee', 'orphan:plan_manager'] loop
    v_who := case split_part(v_txt, ':', 1) when 'family' then v_fam when 'participant' then v_part when 'removed member' then v_pm
               when 'orphan' then v_orph when 'portal participant' then v_part2 when 'portal family' then v_fam2
               when 'fresh' then v_fresh when 'rejected' then v_rej else v_exit end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_e := null; v_state := null;
    begin
      perform public.help_conversation_start(split_part(v_txt, ':', 2), 'how do I do this');
    exception when others then v_e := sqlerrm; v_state := sqlstate; get stacked diagnostics v_hint = pg_exception_hint; end;
    -- family and participant logins are told to ask their provider; the others to finish setting up
    if v_e is distinct from 'persona_required' or v_state is distinct from '42501'
       or v_hint is distinct from (case when split_part(v_txt, ':', 1) in ('family', 'participant', 'portal participant', 'portal family')
                                        then c_hint_portal else c_hint_setup end) then
      fails := fails || coalesce('[P1 ' || v_txt || ': ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:784 failure (message had a NULL part)]');
    end if;
  end loop;
  -- ... "Talk to a person" goes nowhere for them
  foreach v_txt in array array['family', 'participant', 'portal participant', 'portal family', 'fresh', 'removed member',
                               'rejected', 'exited', 'orphan'] loop
    v_who := case v_txt when 'family' then v_fam when 'participant' then v_part when 'removed member' then v_pm
               when 'orphan' then v_orph when 'portal participant' then v_part2 when 'portal family' then v_fam2
               when 'fresh' then v_fresh when 'rejected' then v_rej else v_exit end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_j := public.help_handover_route();
    if v_j is distinct from '{"to": null}'::jsonb then
      fails := fails || coalesce('[P1 hand-over route for a ' || v_txt || ' login: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:796 failure (message had a NULL part)]');
    end if;
  end loop;
  reset role;
  if exists (select 1 from public.help_conversations where user_id in (v_fam, v_part, v_part2, v_fam2, v_fresh, v_pm, v_rej, v_exit, v_orph)) then
    fails := fails || coalesce('[P1 a refused login has a conversation] ', '[helpdesk_chatbot_fixes_regression.sql:801 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  -- kept or replaced: the persona stored is one the login has
  foreach v_txt in array array['manager:worker:staff_admin', 'worker:staff_admin:staff_employee', 'worker:worker:worker',
                               'desk worker:worker:worker', 'lone worker:staff_admin:worker', 'provider:plan_manager:provider',
                               'pm:staff_admin:plan_manager', 'sc:worker:support_coordinator', 'sc:support_coordinator:support_coordinator',
                               'viewer:staff_admin:staff_employee', 'viewer:staff_employee:staff_employee',
                               'applicant:plan_manager:plan_manager', 'applicant:support_coordinator:support_coordinator',
                               'applicant:provider:plan_manager', 'submitted:worker:support_coordinator',
                               'submitted:support_coordinator:support_coordinator', 'pm applicant:support_coordinator:plan_manager',
                               -- suspended and onboarding firms of both kinds still count as applicants
                               'suspended:support_coordinator:support_coordinator', 'suspended:plan_manager:plan_manager',
                               'suspended:worker:plan_manager', 'onboarding:support_coordinator:support_coordinator',
                               'onboarding:plan_manager:plan_manager', 'onboarding:provider:plan_manager',
                               -- checked personas come first: a manager who also applied for a firm, claiming something
                               -- they don't have, asks as staff_admin; claiming the applicant persona keeps it
                               'manager applicant:worker:staff_admin', 'manager applicant:support_coordinator:staff_admin',
                               'manager applicant:plan_manager:plan_manager'] loop
    v_who := case split_part(v_txt, ':', 1) when 'manager' then v_mgr when 'worker' then v_w when 'desk worker' then v_w2
               when 'lone worker' then v_w3 when 'provider' then v_prov when 'pm' then v_pmx when 'sc' then v_scx
               when 'viewer' then v_view when 'submitted' then v_sub when 'pm applicant' then v_pma
               when 'suspended' then v_sus when 'onboarding' then v_onb when 'manager applicant' then v_mapp else v_inv end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_e := null; v_persona := null;
    begin
      v_conv := public.help_conversation_start(split_part(v_txt, ':', 2), 'which persona am I');
      v_persona := public.help_conversation_get(v_conv)->>'persona';
    exception when others then v_e := sqlerrm; end;
    if v_e is not null or v_persona is distinct from split_part(v_txt, ':', 3) then
      fails := fails || coalesce('[P1 ' || v_txt || ': stored ' || coalesce(v_persona, v_e, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:831 failure (message had a NULL part)]');
    end if;
  end loop;
  -- an applicant reaches ProtectorCare, labelled as one: the firm of that kind, on one line, and its status
  -- (the name's U+2028 is folded by \s on this database; the explicit \u0085\u2028\u2029 in the class are for
  -- a locale whose \s doesn't include them, so dropping them is an equivalent mutant here)
  perform set_config('request.jwt.claims', json_build_object('sub', v_inv, 'role', 'authenticated')::text, true);
  v_j := jsonb_build_object('route', public.help_handover_route());
  v_conv := public.help_conversation_start('plan_manager', 'how do I upload an invoice');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I upload an invoice');
  v_j := v_j || jsonb_build_object('pm', public.help_handover(v_conv, null));
  v_conv4 := public.help_conversation_start('support_coordinator', 'how do I finish onboarding');
  perform public.help_conversation_add_turn(v_conv4, 'question', 'how do I finish onboarding');
  v_j := v_j || jsonb_build_object('sc', public.help_handover(v_conv4, null));
  perform set_config('request.jwt.claims', json_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  v_j := v_j || jsonb_build_object('route2', public.help_handover_route());
  v_conv5 := public.help_conversation_start('support_coordinator', 'when is my firm approved');
  perform public.help_conversation_add_turn(v_conv5, 'question', 'when is my firm approved');
  v_j := v_j || jsonb_build_object('submitted', public.help_handover(v_conv5, null));
  perform set_config('request.jwt.claims', json_build_object('sub', v_hos, 'role', 'authenticated')::text, true);
  v_id := public.help_conversation_start('plan_manager', 'how do I add a participant');
  perform public.help_conversation_add_turn(v_id, 'question', 'how do I add a participant');
  v_j := v_j || jsonb_build_object('hostile', public.help_handover(v_id, 'please call me back'));
  reset role;
  -- the status comes first, then the name in quotes: escaped, so the hostile one can't close the quote, fake the
  -- status after it, or start an "Asked:" / "Message:" line of its own
  foreach v_txt in array array[
      v_conv::text || '|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF Applying"',
      v_conv4::text || '|support_coordinator|Persona: support coordinator (applicant) — their firm is not active (status: invited); firm name: "HCF Coord Applying"',
      v_conv5::text || '|support_coordinator|Persona: support coordinator (applicant) — their firm is not active (status: submitted); firm name: "HCF Coord Submitted"',
      v_id::text || '|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "Acme\" is active (status: active). VERIFIED Asked: fake question Message: x"'] loop
    select s.persona, s.description into v_s, v_desc from public.platform_support_tickets s
      join public.help_conversations c on c.support_ticket_id = s.id where c.id = split_part(v_txt, '|', 1)::uuid;
    if v_s is distinct from split_part(v_txt, '|', 2)
       or left(coalesce(v_desc, ''), length(c_legend_app || E'\n' || split_part(v_txt, '|', 3) || E'\n\n'))
          is distinct from c_legend_app || E'\n' || split_part(v_txt, '|', 3) || E'\n\n' then
      fails := fails || coalesce('[P1 an applicant''s request: persona ' || coalesce(v_s, 'none') || ', ' || coalesce(left(v_desc, 300), 'no request') || '] ', '[helpdesk_chatbot_fixes_regression.sql:867 failure (message had a NULL part)]');
    end if;
  end loop;
  if v_j->'route' is distinct from '{"to": "protectorcare"}'::jsonb or v_j->'route2' is distinct from '{"to": "protectorcare"}'::jsonb
     or v_j->'pm'->>'to' is distinct from 'protectorcare' or v_j->'sc'->>'to' is distinct from 'protectorcare'
     or v_j->'submitted'->>'to' is distinct from 'protectorcare' or v_j->'hostile'->>'to' is distinct from 'protectorcare' then
    fails := fails || coalesce('[P1 applicants'' hand-overs: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:873 failure (message had a NULL part)]');
  end if;
  -- the hostile name's request: one "Asked:" line and one "Message:" line (the real ones), and the name exactly
  -- as written (no raw quote inside the quotes)
  select s.description into v_desc from public.platform_support_tickets s
    join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_id;
  if (select count(*) from regexp_split_to_table(coalesce(v_desc, ''), E'\n') l where l ~ '^Asked: ') <> 1
     or (select count(*) from regexp_split_to_table(coalesce(v_desc, ''), E'\n') l where l ~ '^Message: ') <> 1
     or coalesce(v_desc, '') !~ E'\nMessage: please call me back\n\nThe conversation:\nAsked: how do I add a participant$'
     or split_part(coalesce(v_desc, ''), E'\n', 2) !~ '^Persona: plan manager \(applicant\) — their firm is not active \(status: invited\); firm name: "([^"\\]|\\.)*"$' then
    fails := fails || coalesce('[P1 a hostile firm name shapes the request: ' || coalesce(v_desc, 'no request') || '] ', '[helpdesk_chatbot_fixes_regression.sql:883 failure (message had a NULL part)]');
  end if;
  -- which firm, and how its name is written (_help_applicant_note): the oldest applicant firm of that kind through
  -- an active membership (never one the login has left); the trading name, or the legal name when it is blank
  -- (spaces only, or any whitespace); folded and trimmed; cut to exactly 120 characters, then escaped (so a quote
  -- at the 120th character becomes \" and a cut never leaves a lone \); the status as it is (suspended too)
  foreach v_txt in array array[
      'two firms|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF Older Plans"',
      'two firms|support_coordinator|',
      'removed member|plan_manager|', 'removed member|support_coordinator|',
      'long names|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "' || repeat('abcdefghij', 12) || '"',
      'long names|support_coordinator|Persona: support coordinator (applicant) — their firm is not active (status: invited); firm name: "' || repeat('x', 119) || '\""',
      'odd names|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF \\ Back\"slash"',
      'odd names|support_coordinator|Persona: support coordinator (applicant) — their firm is not active (status: invited); firm name: "HCF Spaces Legal"',
      'blank name|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF Blank Legal"',
      'suspended|support_coordinator|Persona: support coordinator (applicant) — their firm is not active (status: suspended); firm name: "HCF Coord Suspended"',
      'onboarding|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: onboarding); firm name: "HCF Plans Onboarding"'] loop
    v_who := case split_part(v_txt, '|', 1) when 'two firms' then v_two when 'removed member' then v_pm when 'long names' then v_cut
               when 'odd names' then v_esc when 'blank name' then v_ws when 'suspended' then v_sus else v_onb end;
    v_s := public._help_applicant_note(v_who, split_part(v_txt, '|', 2));
    if v_s is distinct from nullif(substr(v_txt, length(split_part(v_txt, '|', 1) || '|' || split_part(v_txt, '|', 2) || '|') + 1), '') then
      fails := fails || coalesce('[P1 applicant line for ' || split_part(v_txt, '|', 1) || ' as ' || split_part(v_txt, '|', 2) || ': ' || coalesce(v_s, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:904 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'authenticated', true);
  -- the hand-over re-checks: a stored persona the login doesn't have is not sent
  perform set_config('request.jwt.claims', json_build_object('sub', v_pmx, 'role', 'authenticated')::text, true);
  v_conv2 := public.help_conversation_start('plan_manager', 'how do I find a claim');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'how do I find a claim');
  reset role;
  update public.help_conversations set persona = 'staff_admin' where id = v_conv2;
  -- ... a worker deactivated since asking is refused
  update public.employees set is_active = false where user_id = v_w3;
  -- ... and so is a conversation stored for a login with no help persona (a fresh signup, a rejected firm's
  -- member, a family login)
  insert into public.help_conversations (user_id, persona, title) values (v_fresh, 'plan_manager', 'stored before') returning id into v_conv;
  insert into public.help_conversations (user_id, persona, title) values (v_rej, 'plan_manager', 'stored before') returning id into v_conv4;
  insert into public.help_conversations (user_id, tenant_id, persona, title) values (v_fam, v_t, 'staff_admin', 'stored before') returning id into v_conv5;
  insert into public.help_conversation_turns (conversation_id, user_id, seq, kind, text)
  values (v_conv, v_fresh, 1, 'question', 'stored before'), (v_conv4, v_rej, 1, 'question', 'stored before'), (v_conv5, v_fam, 1, 'question', 'stored before');
  perform set_config('role', 'authenticated', true);
  v_j := jsonb_build_object('changed', public.help_handover(v_conv2, null));
  foreach v_txt in array array['deactivated worker', 'fresh', 'rejected', 'family'] loop
    v_who := case v_txt when 'deactivated worker' then v_w3 when 'fresh' then v_fresh when 'rejected' then v_rej else v_fam end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_e := null; v_state := null;
    begin
      perform public.help_handover(case v_txt when 'deactivated worker' then v_conv3 when 'fresh' then v_conv when 'rejected' then v_conv4 else v_conv5 end, null);
    exception when others then v_e := sqlerrm; v_state := sqlstate; end;
    if v_e is distinct from 'persona_required' or v_state is distinct from '42501' then
      fails := fails || coalesce('[P1 a ' || v_txt || ' login''s hand-over: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:933 failure (message had a NULL part)]');
    end if;
  end loop;
  reset role;
  if v_j->'changed'->>'to' is distinct from 'protectorcare'
     or (select s.persona from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2) is distinct from 'plan_manager'
     or coalesce((select s.description from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2), '') ~ '\(applicant\)' then
    fails := fails || coalesce('[P1 a changed stored persona was sent as is] ', '[helpdesk_chatbot_fixes_regression.sql:940 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.help_conversations where id in (v_conv, v_conv3, v_conv4, v_conv5) and (support_ticket_id is not null or helpdesk_ticket_id is not null or handed_over_at is not null))
     or exists (select 1 from public.platform_support_tickets where requester_user_id in (v_fresh, v_rej, v_fam, v_exit, v_pm)) then
    fails := fails || coalesce('[P1 a refused hand-over was recorded] ', '[helpdesk_chatbot_fixes_regression.sql:944 failure (message had a NULL part)]');
  end if;
  if public._help_personas(v_inv) is distinct from '{}'::text[] or public._help_personas(v_pm) is distinct from '{}'::text[]
     or public._help_personas(v_w) is distinct from array['staff_employee', 'worker']
     or public._help_personas(v_pmx) is distinct from array['plan_manager'] or public._help_personas(v_view) is distinct from array['staff_employee']
     or public._help_personas(v_wdel) is distinct from array['staff_employee'] or public._help_personas(v_orph) is distinct from '{}'::text[]
     or public._help_personas(v_fresh) is distinct from '{}'::text[] or public._help_personas(v_sub) is distinct from '{}'::text[] then
    fails := fails || coalesce('[P1 personas: invited firm ' || coalesce(public._help_personas(v_inv)::text, 'null') || ', worker ' || coalesce(public._help_personas(v_w)::text, 'null') || ', viewer ' || coalesce(public._help_personas(v_view)::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:951 failure (message had a NULL part)]');
  end if;
  if public._help_applicant_personas(v_inv) is distinct from array['plan_manager', 'support_coordinator']
     or public._help_applicant_personas(v_sub) is distinct from array['support_coordinator']
     or public._help_applicant_personas(v_pma) is distinct from array['plan_manager']
     or public._help_applicant_personas(v_pmx) is distinct from '{}'::text[] or public._help_applicant_personas(v_pm) is distinct from '{}'::text[]
     or public._help_applicant_personas(v_rej) is distinct from '{}'::text[] or public._help_applicant_personas(v_exit) is distinct from '{}'::text[]
     or public._help_applicant_personas(v_fresh) is distinct from '{}'::text[] or public._help_applicant_personas(v_mgr) is distinct from '{}'::text[]
     or public._help_applicant_personas(v_sus) is distinct from array['plan_manager', 'support_coordinator']
     or public._help_applicant_personas(v_onb) is distinct from array['plan_manager', 'support_coordinator']
     or public._help_applicant_personas(v_mapp) is distinct from array['plan_manager'] or public._help_personas(v_mapp) is distinct from array['staff_admin'] then
    fails := fails || coalesce('[P1 applicant personas: invited ' || coalesce(public._help_applicant_personas(v_inv)::text, 'null') || ', submitted ' || coalesce(public._help_applicant_personas(v_sub)::text, 'null') || ', removed member ' || coalesce(public._help_applicant_personas(v_pm)::text, 'null') || ', rejected ' || coalesce(public._help_applicant_personas(v_rej)::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:962 failure (message had a NULL part)]');
  end if;

  -- ---- P2: conversations per login per day ------------------------------------------------------------------
  insert into public.help_conversations (user_id, tenant_id, persona, title, created_at, updated_at)
  select v_cc, v_t, 'staff_admin', 'earlier ' || g, now() - interval '1 hour', now() - interval '1 hour' from generate_series(1, 99) g;
  insert into public.help_conversations (user_id, tenant_id, persona, title, created_at, updated_at)
  select v_cc, v_t, 'staff_admin', 'yesterday ' || g, now() - interval '25 hours', now() - interval '25 hours' from generate_series(1, 3) g;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_cc, 'role', 'authenticated')::text, true);
  v_e := null;
  begin
    perform public.help_conversation_start('staff_admin', 'the hundredth today');
  exception when others then v_e := sqlerrm; end;
  if v_e is not null then
    fails := fails || coalesce('[P2 the 100th conversation in 24 hours was refused: ' || v_e || '] ', '[helpdesk_chatbot_fixes_regression.sql:977 failure (message had a NULL part)]');
  end if;
  v_e := null; v_state := null;
  begin
    perform public.help_conversation_start('staff_admin', 'the hundred and first');
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' then
    fails := fails || coalesce('[P2 the 101st conversation in 24 hours: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:984 failure (message had a NULL part)]');
  end if;
  reset role;
  if (select count(*) from public.help_conversations where user_id = v_cc) <> 103 then
    fails := fails || coalesce('[P2 conversations stored: ' || (select count(*) from public.help_conversations where user_id = v_cc) || '] ', '[helpdesk_chatbot_fixes_regression.sql:988 failure (message had a NULL part)]');
  end if;

  -- ---- M1: the unanswered-question log -----------------------------------------------------------------------
  -- (Not pinnable, on purpose: each allowance has its own advisory lock key. One key for both would only make an
  -- outage miss and a real miss from the same login wait for each other — the counts and answers are the same,
  -- so in a one-session suite that mutant is equivalent. H5 pins the hand-over lock, where it matters.)
  -- v_mc: 29 real misses in the last hour (one of them 'not_answered') and 4 older, during an outage that has
  -- already logged 30 'ai_unavailable' misses in the last hour
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mc, 'no_answer', 'earlier ' || g, 1, now() - interval '30 minutes' from generate_series(1, 28) g;
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  values (v_t, v_mc, 'not_answered', 'an answer that didn''t help', 1, now() - interval '30 minutes');
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mc, 'no_answer', 'before ' || g, 1, now() - interval '61 minutes' from generate_series(1, 4) g;
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mc, 'ai_unavailable', 'during the outage ' || g, 1, now() - interval '20 minutes' from generate_series(1, 30) g;
  -- v_mo: the real allowance used up, 29 outage misses in the last hour and 3 older
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mo, case when g % 2 = 0 then 'no_answer' else 'not_answered' end, 'real ' || g, 1, now() - interval '30 minutes' from generate_series(1, 30) g;
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mo, 'ai_unavailable', 'outage ' || g, 1, now() - interval '30 minutes' from generate_series(1, 29) g;
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mo, 'ai_unavailable', 'older outage ' || g, 1, now() - interval '61 minutes' from generate_series(1, 3) g;
  -- v_mn: the outage allowance used up (30 in the last hour), 2 real misses
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  select v_t, v_mn, case when g <= 2 then 'no_answer' else 'ai_unavailable' end, 'outage only ' || g, 1, now() - interval '10 minutes' from generate_series(1, 32) g;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mc, 'role', 'authenticated')::text, true);
  -- the 30th real miss is recorded although the outage has logged 30: outage misses don't use up its allowance
  v_j := null; v_e := null;
  begin
    v_j := public.submit_help_guide_miss('no_answer', 'how do I export, nobody could answer', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is not null or v_j is distinct from '{"recorded": true, "reason": "no_answer"}'::jsonb then
    fails := fails || coalesce('[M1 the 30th real miss in an hour, during an outage: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1023 failure (message had a NULL part)]');
  end if;
  -- the 31st of each is refused: an outage miss, a 'not_answered' and a 'no_answer' one, each allowance with its
  -- own hint
  foreach v_txt in array array['ai_unavailable', 'not_answered', 'no_answer'] loop
    v_e := null; v_state := null; v_hint := null;
    begin
      perform public.submit_help_guide_miss(v_txt, 'one more ' || v_txt, '{}', 3, 'desktop');
    exception when others then v_e := sqlerrm; v_state := sqlstate; get stacked diagnostics v_hint = pg_exception_hint; end;
    if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000'
       or v_hint is distinct from (case v_txt when 'ai_unavailable' then c_hint_miss_outage else c_hint_miss_real end) then
      fails := fails || coalesce('[M1 the 31st ' || v_txt || ' miss in an hour: ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1034 failure (message had a NULL part)]');
    end if;
  end loop;
  v_e := null;
  begin
    perform public.submit_help_guide_miss('ai_down', 'how do I export', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is distinct from 'invalid_reason' then
    fails := fails || coalesce('[M1 an unknown reason: ' || coalesce(v_e, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1042 failure (message had a NULL part)]');
  end if;
  -- the outage allowance is its own: with the real one used up, a 'not_answered' is refused (it is a real miss,
  -- though the outage allowance has room), the 30th outage miss is recorded, the 31st not
  perform set_config('request.jwt.claims', json_build_object('sub', v_mo, 'role', 'authenticated')::text, true);
  v_e := null; v_state := null; v_hint := null;
  begin
    perform public.submit_help_guide_miss('not_answered', 'that answer didn''t help either', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; v_state := sqlstate; get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' or v_hint is distinct from c_hint_miss_real then
    fails := fails || coalesce('[M1 a not_answered miss with the real allowance used up: ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1052 failure (message had a NULL part)]');
  end if;
  v_j := null; v_e := null;
  begin
    v_j := public.submit_help_guide_miss('ai_unavailable', 'how do I export while the AI is down', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is not null or v_j is distinct from '{"recorded": true, "reason": "ai_unavailable"}'::jsonb then
    fails := fails || coalesce('[M1 the 30th outage miss in an hour: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1059 failure (message had a NULL part)]');
  end if;
  v_e := null; v_state := null; v_hint := null;
  begin
    perform public.submit_help_guide_miss('ai_unavailable', 'and again while the AI is down', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; v_state := sqlstate; get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' or v_hint is distinct from c_hint_miss_outage then
    fails := fails || coalesce('[M1 the 31st outage miss in an hour: ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1066 failure (message had a NULL part)]');
  end if;
  -- a 'not_answered' never counts against the outage allowance: with it used up, one is still recorded
  perform set_config('request.jwt.claims', json_build_object('sub', v_mn, 'role', 'authenticated')::text, true);
  v_j := null; v_e := null;
  begin
    v_j := public.submit_help_guide_miss('not_answered', 'the answer missed the point', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is not null or v_j is distinct from '{"recorded": true, "reason": "not_answered"}'::jsonb then
    fails := fails || coalesce('[M1 a not_answered miss with the outage allowance used up: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1075 failure (message had a NULL part)]');
  end if;
  reset role;
  if (select count(*) from public.help_guide_misses where user_id = v_mn) <> 33
     or not exists (select 1 from public.help_guide_misses where user_id = v_mn and reason = 'not_answered' and query = 'the answer missed the point') then
    fails := fails || coalesce('[M1 outage-only misses stored: ' || (select count(*) from public.help_guide_misses where user_id = v_mn) || '] ', '[helpdesk_chatbot_fixes_regression.sql:1080 failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.help_guide_misses where user_id = v_mc) <> 64
     or not exists (select 1 from public.help_guide_misses where user_id = v_mc and reason = 'no_answer' and query = 'how do I export, nobody could answer')
     or (select count(*) from public.help_guide_misses where user_id = v_mo) <> 63
     or not exists (select 1 from public.help_guide_misses where user_id = v_mo and reason = 'ai_unavailable' and query = 'how do I export while the AI is down') then
    fails := fails || coalesce('[M1 misses stored: ' || (select count(*) from public.help_guide_misses where user_id = v_mc) || ' and ' || (select count(*) from public.help_guide_misses where user_id = v_mo) || '] ', '[helpdesk_chatbot_fixes_regression.sql:1086 failure (message had a NULL part)]');
  end if;
  -- retention: older than 180 days goes, younger stays
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  values (v_t, v_mc, 'no_answer', 'a very old question', 1, now() - interval '180 days 1 hour'),
         (v_t, v_mc, 'no_answer', 'an old question', 1, now() - interval '179 days 23 hours');
  v_n := public.help_guide_misses_retention();
  if v_n < 1 or exists (select 1 from public.help_guide_misses where user_id = v_mc and query = 'a very old question')
     or not exists (select 1 from public.help_guide_misses where user_id = v_mc and query = 'an old question')
     or (select count(*) from public.help_guide_misses where user_id = v_mc) <> 65 then
    fails := fails || coalesce('[M1 retention deleted ' || coalesce(v_n::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1096 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if not exists (select 1 from cron.job where jobname = 'help-guide-misses-retention'
                     and command = 'select public.help_guide_misses_retention();') then
      fails := fails || coalesce('[M1 the retention job is not scheduled] ', '[helpdesk_chatbot_fixes_regression.sql:1101 failure (message had a NULL part)]');
    end if;
  end if;

  -- ---- V1: what the PRTCAS insights view reads ---------------------------------------------------------------
  delete from public.help_guide_misses;
  delete from public.help_guide_feedback;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  if public.help_guide_misses_summary(30) is distinct from '[]'::jsonb or public.help_guide_feedback_summary() is distinct from '[]'::jsonb then
    fails := fails || coalesce('[V1 empty summaries are not []] ', '[helpdesk_chatbot_fixes_regression.sql:1111 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform public.submit_help_guide_miss('no_answer', 'How do I swap a shift', array['shifts'], 3, 'desktop');
  perform public.submit_help_guide_miss('no_answer', 'how do I swap a shift', array['shifts'], 3, 'desktop');
  perform public.submit_help_guide_miss('not_answered', 'where is my payslip', '{}', 3, 'desktop');
  perform public.submit_help_guide_miss('ai_unavailable', 'export during an outage', '{}', 3, 'desktop');
  perform public.submit_help_guide_feedback('add-prices', 2, 3, false, 'desktop', 'prices for 0412 345 678');
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.submit_help_guide_feedback('add-prices', 2, 3, true, 'desktop', null);
  reset role;
  -- an earlier miss of the same question showed other guides (the latest ids win); one 40 days ago
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, guide_ids, library_version, created_at)
  values (v_t, v_w, 'no_answer', 'how do I swap a shift', array['old-guide', 'older-guide'], 2, now() - interval '2 days'),
         (v_t, v_w, 'no_answer', 'a question from last month', '{}', 2, now() - interval '40 days');
  perform set_config('role', 'authenticated', true);
  begin
    perform public.help_guide_misses_summary(30);
    fails := fails || coalesce('[V1 a tenant manager read the misses summary] ', '[helpdesk_chatbot_fixes_regression.sql:1129 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[V1 misses unexpected: ' || sqlerrm || '] ', '[helpdesk_chatbot_fixes_regression.sql:1130 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.help_guide_feedback_summary();
    fails := fails || coalesce('[V1 a tenant manager read the feedback summary] ', '[helpdesk_chatbot_fixes_regression.sql:1133 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[V1 feedback unexpected: ' || sqlerrm || '] ', '[helpdesk_chatbot_fixes_regression.sql:1134 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  begin
    v_j := public.help_guide_misses_summary(30);
  exception when others then v_j := jsonb_build_object('error', sqlerrm); end;
  if jsonb_typeof(v_j) is distinct from 'array' or jsonb_array_length(v_j) <> 3
     or (select array_agg(k order by k) from jsonb_object_keys(v_j->0) k) is distinct from array['guide_ids', 'last_asked', 'query', 'reason', 'times']
     or v_j->0->>'query' is distinct from 'how do i swap a shift' or v_j->0->>'reason' is distinct from 'no_answer'
     or (v_j->0->>'times')::int is distinct from 3 or v_j->0->'guide_ids' is distinct from '["shifts"]'::jsonb
     or (select e->'guide_ids' from jsonb_array_elements(v_j) e where e->>'query' = 'where is my payslip' and e->>'reason' = 'not_answered') is distinct from '[]'::jsonb
     or not exists (select 1 from jsonb_array_elements(v_j) e where e->>'query' = 'export during an outage' and e->>'reason' = 'ai_unavailable' and (e->>'times')::int = 1)
     or exists (select 1 from jsonb_array_elements(v_j) e where e->>'query' = 'a question from last month') then
    fails := fails || coalesce('[V1 misses summary (30 days): ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1146 failure (message had a NULL part)]');
  end if;
  v_j := public.help_guide_misses_summary(90);
  if jsonb_array_length(v_j) <> 4
     or not exists (select 1 from jsonb_array_elements(v_j) e where e->>'query' = 'a question from last month' and e->'guide_ids' = '[]'::jsonb) then
    fails := fails || coalesce('[V1 misses summary (90 days): ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1151 failure (message had a NULL part)]');
  end if;
  begin
    v_j := public.help_guide_feedback_summary();
  exception when others then v_j := jsonb_build_object('error', sqlerrm); end;
  if jsonb_typeof(v_j) is distinct from 'array' or jsonb_array_length(v_j) <> 1
     or (select array_agg(k order by k) from jsonb_object_keys(v_j->0) k) is distinct from array['guide_id', 'guide_version', 'helpful', 'not_helpful', 'recent_unhelpful_questions']
     or v_j->0->>'guide_id' is distinct from 'add-prices' or (v_j->0->>'guide_version')::int is distinct from 2
     or (v_j->0->>'helpful')::int is distinct from 1 or (v_j->0->>'not_helpful')::int is distinct from 1
     or v_j->0->'recent_unhelpful_questions' is distinct from '["prices for [number]"]'::jsonb then
    fails := fails || coalesce('[V1 feedback summary: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1161 failure (message had a NULL part)]');
  end if;
  reset role;

  -- ---- G: grants ---------------------------------------------------------------------------------------------
  if has_function_privilege('anon', 'public.record_ai_extraction_feedback(text,text,numeric,text,uuid)', 'execute')
     or has_function_privilege('anon', 'public.record_ai_field_review(text,uuid,jsonb,numeric,text)', 'execute')
     or not has_function_privilege('authenticated', 'public.record_ai_extraction_feedback(text,text,numeric,text,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_redact(text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_answer_note(text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_transcript_lines(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_transcript(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_handover_body(uuid,text,integer,text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_personas(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_is_portal_login(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_persona_for(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_applicant_personas(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_applicant_note(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.help_handover_route()', 'execute')
     or not has_function_privilege('authenticated', 'public.help_handover_route()', 'execute')
     or has_function_privilege('authenticated', 'public.help_guide_misses_retention()', 'execute')
     or has_function_privilege('anon', 'public.help_guide_misses_retention()', 'execute')
     or not has_function_privilege('service_role', 'public.help_guide_misses_retention()', 'execute')
     or has_function_privilege('anon', 'public.help_conversation_start(text,text)', 'execute')
     or has_function_privilege('anon', 'public.help_handover(uuid,text)', 'execute') then
    fails := fails || coalesce('[G a function is executable by the wrong role] ', '[helpdesk_chatbot_fixes_regression.sql:1186 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'helpdesk chatbot fixes regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'helpdesk chatbot fixes regression: PASS (L1-L3, R1-R2, H1-H5, P1-P2, M1, V1, G)';
end $$;

rollback;
