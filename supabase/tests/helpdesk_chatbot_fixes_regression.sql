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
--   R3 the shared case list (src/test/fixtures/pii-cases.json, inline between the "pii-cases" marker lines,
--      which src/test/help-pii-redact.test.ts checks are exactly that file's cases): phone, date of birth,
--      BSB, account, Medicare and NDIS numbers in fullwidth, Arabic-Indic, Extended Arabic-Indic and
--      Devanagari digits, fullwidth e-mail addresses, a number in every decimal digit set, and precomposed
--      letters (Latin, Hangul, Vietnamese) next to a number, which stay composed (NFKC, not NFKD) — each gives
--      exactly what pii-redact.ts gives (N4: the two engines agree on what they match, not just on rule text)
--   R4 what the rules see: every digit of every decimal digit set (this suite's own list, Unicode 17.0) is
--      its own ASCII digit, and every digit this database's \d knows is mapped; the rules' \s is JavaScript's
--      (NEL and U+001C-U+001F are not whitespace to them, U+FEFF is), each result what pii-redact.ts gives,
--      and the characters the swap borrows can't survive in the text
--   R5 a written answer is redacted by the rules alone (help_conversation_add_turn): its labels are stored
--      character for character ("More…" stays), a fullwidth quote can't reshape its JSON, a combining mark
--      after a line break doesn't get it refused, and a phone number in its text is still redacted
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
--      can receive it, and the route then says why: {to: null, reason: 'no_operators'} (a route that goes
--      somewhere has no reason)
--   H6 what reaches the operators (N5): an applicant's request carries requester_org = the firm its applicant
--      line names, on one line, quoted and escaped, is marked requester_applicant (also in the support inbox's
--      ticket JSON), and the operators' notification is one line, "<name> (applicant) · "<firm>": <question>";
--      anyone else's requester_org is their organisation or else their oldest ACTIVE firm (never one still
--      being onboarded; of two, the older, whatever their names or ids), on one line, unquoted, cut to exactly
--      120 characters, and the notification is "<name> (<organisation>): <question>" (no organisation:
--      "<name>: …"; no name: "Someone"; a question of only line breaks: nothing after ": "). Every name and
--      title put on one line (_help_one_line) loses its C0 / C1 / DEL controls and bidirectional controls
--      (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069) after the whitespace fold, the spaces that leaves
--      folded again, and keeps ZWJ, ZWNJ and variation selectors (emoji survive) — in the applicant line,
--      requester_org and the notification. An applicant's firm is read once: approved mid-hand-over (after
--      that read) the request, its applicant line and the notification still all name it as an applicant;
--      approved just before that read, the request goes as a non-applicant, all naming the now-active firm
--      unquoted; approved right after it, nothing re-reads it. The notification has a message even when a part
--      of it is NULL (_help_quoted giving NULL), and no hand-over in this suite, whatever its persona or route,
--      leaves a notification without a message. The firm is read for the persona the hand-over runs as, not the one
--      the conversation was started as: a login applying for a plan-management and a support-coordination firm
--      starts as a support coordinator, the support-coordination firm is turned down, and the hand-over goes as the
--      plan-management applicant (persona plan_manager, marked, requester_org, the applicant line and the
--      notification all naming that firm).
--   H5 the ProtectorCare limit is serialised: two hand-overs from one login in one transaction stand in for two
--      parallel ones — after the first (the 10th in 24 hours) this transaction holds that login's advisory
--      lock, so a parallel second one would wait for it to commit, and the second, counting it, is refused;
--      the lock is taken before the count
--   H7 control and bidirectional characters reach no one: a name and a question with a right-to-left override, an
--      ESC sequence, a DEL, a BEL, a line break and an emoji ZWJ sequence, handed over by a worker to the
--      organisation's admins and managers (no module) and to its Helpdesk (module on) and by a manager to
--      ProtectorCare, and a manager's own request raised on the Helpdesk (helpdesk_raise): the subject, the
--      requester_name (cut to 120 characters) and the notification (name, kind and subject or question title, each
--      on one line, the subject cut to 120) hold none of them and keep the emoji; a question title of 116
--      characters on one line gives a subject of 132, kept whole; the "Asked:" line keeps the whole question as
--      typed without them, the line break still separating its words and the description's own lines intact; a
--      name of controls only gives no requester_name and "Someone" in the notification; the subject is checked
--      once on one line, not cut (controls only, or two letters once they are gone: subject_required; 201
--      characters, or 200 and a space before more: subject_too_long; over 200 only with its controls: accepted,
--      stored without them);
--      _help_no_controls removes exactly what _help_one_line removes (U+0001-U+2FFF) and leaves whitespace and line
--      breaks as they are; and no notification, subject, requester_name or "Asked:" line that any hand-over or
--      raise in this suite left holds such a character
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
--      answers {to: null, reason: 'no_route'} for them; the hand-over re-checks (a deactivated worker is
--      refused, a changed stored persona is not sent); the name is cut after the trim (a name with leading
--      whitespace still keeps 120 characters) and of two firms created at the same moment the one with the
--      smaller id is named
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
--   G  grants: anon can't run the ledger writers, the hand-over route or helpdesk_raise; the internal helpers and
--      the retention job aren't callable by logins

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
  v_lead uuid := gen_random_uuid(); v_tie uuid := gen_random_uuid(); v_mix uuid := gen_random_uuid();
  v_mixw uuid := gen_random_uuid(); v_blank uuid := gen_random_uuid();
  v_t4 uuid; v_lorg uuid := gen_random_uuid(); v_bidi uuid := gen_random_uuid(); v_ctl uuid := gen_random_uuid();
  v_emo uuid := gen_random_uuid(); v_race uuid := gen_random_uuid(); v_race2 uuid := gen_random_uuid();
  v_race3 uuid := gen_random_uuid(); v_racee3 uuid; v_nulq uuid := gen_random_uuid();
  v_racee uuid; v_racee2 uuid; v_ida uuid := gen_random_uuid(); v_idb uuid := gen_random_uuid();
  v_flag boolean; v_line text; v_msg text;
  v_tie1 uuid := gen_random_uuid(); v_tie2 uuid := gen_random_uuid(); v_zero int; v_bool boolean; v_tid uuid;
  v_id uuid; v_conv uuid; v_conv2 uuid; v_conv3 uuid; v_j jsonb; v_txt text; v_state text; v_desc text;
  v_n int; v_k int; v_m int; v_s text; v_e text; v_i int; v_persona text;
  v_drift uuid := gen_random_uuid(); v_driftsc uuid; v_cw uuid := gen_random_uuid(); v_cw2 uuid := gen_random_uuid();
  v_cm uuid := gen_random_uuid(); v_cm2 uuid := gen_random_uuid(); v_j2 jsonb;
  v_hroute text; v_hsubj text; v_hname text; v_hnote text;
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
  -- R4: the rules' \s is JavaScript's — [input, what pii-redact.ts's redactPii gives]
  v_ws_cases text[][] := array[
    array['call 0412' || chr(133) || '345 678', 'call 0412' || chr(133) || '[bsb]'],
    array['call 0412' || chr(133) || '345' || chr(133) || '678', 'call 0412' || chr(133) || '345' || chr(133) || '678'],
    array['call 0412' || chr(28) || '345' || chr(29) || '678', 'call 0412' || chr(28) || '345' || chr(29) || '678'],
    array['call 0412' || chr(30) || '345' || chr(31) || '678', 'call 0412' || chr(30) || '345' || chr(31) || '678'],
    array['call 0412' || chr(65279) || '345' || chr(65279) || '678', 'call [number]'],
    array['dob' || chr(65279) || '120380', 'dob' || chr(65279) || '[date]'],
    array['dob' || chr(133) || '120380', 'dob' || chr(133) || '120380'],
    array['12' || chr(133) || 'Mar 1980', '12' || chr(133) || 'Mar 1980'],
    array['acc' || chr(133) || '123456', 'acc' || chr(133) || '123456'],
    array['acc' || chr(65279) || '123456', 'acc' || chr(65279) || '[account]'],
    array[chr(133) || 'call 0412 345 678' || chr(133), chr(133) || 'call [number]' || chr(133)],
    array['ring' || chr(65279) || '0412 345 678' || chr(65279), 'ring' || chr(65279) || '[number]' || chr(65279)],
    array[chr(64256) || ' 0412 345 678 ' || chr(8192) || ' x', 'ff [number]   x'],
    array[chr(64257) || chr(64258) || chr(64259) || chr(64260) || ' ' || chr(8192) || 'x', 'fiflffiffl  x'],
    array['call ' || chr(65296) || chr(65300) || chr(65297) || chr(65298) || chr(133) || chr(65299) || chr(65300) || chr(65301) || ' ' || chr(65302) || chr(65303) || chr(65304), 'call 0412' || chr(133) || '[bsb]']];
  -- R4: the decimal digit sets, by the code point of their zero (Unicode 17.0; ASCII left out) — this suite's own
  -- copy, so a wrong zero in the migration's list fails here
  c_zeros constant text := '0660,06F0,07C0,0966,09E6,0A66,0AE6,0B66,0BE6,0C66,0CE6,0D66,0DE6,0E50,0ED0,0F20,1040,1090,17E0,1810,1946,19D0,1A80,1A90,1B50,1BB0,1C40,1C50,A620,A8D0,A900,A9D0,A9F0,AA50,ABF0,FF10,104A0,10D30,10D40,11066,110F0,11136,111D0,112F0,11450,114D0,11650,116C0,116D0,116DA,11730,118E0,11950,11BF0,11C50,11D50,11DA0,11DE0,11F50,16130,16A60,16AC0,16B50,16D70,1CCF0,1D7CE,1D7D8,1D7E2,1D7EC,1D7F6,1E140,1E2F0,1E4F0,1E5F1,1E950,1FBF0';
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
  -- H6: an organisation name of 152 characters once folded (a right-to-left override and a line break in it)
  c_long_org constant text := 'HCF' || chr(8238) || E' Long\nOrganisation ' || repeat('abcdefghij', 13);
  -- ... what requester_org and the notification show: the override gone, folded, cut to exactly 120 characters
  c_long_org_shown constant text := 'HCF Long Organisation ' || left(repeat('abcdefghij', 13), 98);
  -- H6: the round-3 probe's firm names 6 (a right-to-left override) and 9 (ESC sequences and DEL), and one in
  -- emoji: a ZWJ sequence, a variation selector of each kind and a ZWNJ, all kept
  c_bidi_firm constant text := 'Bidi ' || chr(8238) || ')evitca :sutats( txet';
  c_ctl_firm constant text := 'Ctl ' || chr(27) || '[31mRED' || chr(27) || '[0m and DEL ' || chr(127);
  c_emo_firm constant text := chr(128105) || chr(8205) || chr(128187) || ' Team ' || chr(10084) || chr(65039) || ' Plan' || chr(8204) || 'ners ' || chr(9786) || chr(65038);
  -- H7: an emoji ZWJ sequence (a family); a name and a question with a right-to-left override, an ESC sequence, a
  -- DEL, a BEL, a line break and that emoji, and what one line of each shows (the name cut to exactly 120
  -- characters); a manager's own request subject with the same, longer than 120 characters on one line
  c_family constant text := chr(128104) || chr(8205) || chr(128105) || chr(8205) || chr(128103);
  c_ctl_name constant text := 'HCF ' || chr(8238) || 'Ctl' || chr(27) || E'[1m\nName' || chr(127) || chr(7) || ' ' || c_family || ' ' || repeat('n', 120);
  c_ctl_name_shown constant text := 'HCF Ctl[1m Name ' || c_family || ' ' || repeat('n', 98);
  c_ctl_q constant text := 'how do I ' || chr(8238) || 'fix' || chr(27) || '[0m a' || chr(7) || E'\n' || 'roster' || chr(127) || ' ' || c_family;
  c_ctl_q_shown constant text := 'how do I fix[0m a roster ' || c_family;
  -- the same question, long: its title (the first 120 characters as typed) is 116 on one line, so the request's
  -- subject ("Help assistant: " and the title) is 132, and the "Asked:" line holds all of it
  c_ctl_q2 constant text := c_ctl_q || ' ' || repeat('q', 100);
  c_ctl_q2_title constant text := c_ctl_q_shown || ' ' || repeat('q', 85);
  c_ctl_q2_shown constant text := c_ctl_q_shown || ' ' || repeat('q', 100);
  c_ctl_subj constant text := 'Printer ' || chr(8238) || 'jam' || chr(27) || '[2J' || chr(7) || E'\n' || 'again' || chr(127) || ' ' || c_family || ' ' || repeat('p', 140);
  c_ctl_subj_shown constant text := 'Printer jam[2J again ' || c_family || ' ' || repeat('p', 140);
  -- every character _help_one_line removes, and the line breaks it folds: a one-line text holds none of them
  c_ctl_re constant text := '[' || chr(1) || '-' || chr(31) || chr(127) || '-' || chr(159) || chr(1564) || chr(8206) || chr(8207)
                            || chr(8232) || chr(8233) || chr(8234) || '-' || chr(8238) || chr(8294) || '-' || chr(8297) || ']';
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
  insert into public.tenants (name, slug, plan) values (c_long_org, 'hcfl-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t4;
  delete from public.tenant_modules where tenant_id in (v_t, v_t3) and module_id = 'helpdesk';
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t2, 'helpdesk', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'hcf-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_op, v_mgr, v_w, v_emp, v_fam, v_pm, v_aud, v_adm, v_wdel, v_part, v_prov, v_pmx, v_scx, v_inv,
                      v_w2, v_w3, v_cap, v_cc, v_mc, v_orph, v_part2, v_fam2, v_view, v_fresh, v_rej, v_exit, v_sub,
                      v_par, v_mo, v_pma, v_sus, v_onb, v_mapp, v_two, v_cut, v_esc, v_ws, v_hos, v_mn,
                      v_lead, v_tie, v_mix, v_mixw, v_blank, v_lorg, v_bidi, v_ctl, v_emo, v_race, v_race2, v_race3, v_nulq,
                      v_drift, v_cw, v_cw2, v_cm, v_cm2]) u;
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
         (v_mn, v_t, 'HCF Outage Only'), (v_lead, null, 'HCF Leading Space'), (v_tie, null, 'HCF Tie'),
         (v_mix, null, E'HCF\nMixed' || chr(133) || ' Asker'), (v_mixw, null, 'HCF Mixed Whitespace'), (v_blank, v_t, E'  \n '),
         (v_lorg, v_t4, 'HCF ' || chr(8238) || 'Long' || chr(27) || ' Org Asker'), (v_bidi, null, 'HCF Bidi'), (v_ctl, null, 'HCF Ctl'),
         (v_emo, null, chr(128104) || chr(8205) || chr(128105) || chr(8205) || chr(128103) || ' HCF Emoji'), (v_race, null, 'HCF Racer'),
         (v_race2, null, 'HCF Racer Two'), (v_race3, null, 'HCF Racer Three'),
         (v_nulq, null, 'HCF Null Quote'), (v_drift, null, 'HCF Drifter'),
         (v_cw, v_t, c_ctl_name), (v_cw2, v_t2, c_ctl_name), (v_cm, v_t, c_ctl_name), (v_cm2, v_t2, c_ctl_name)
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_op, 'platform_admin'), (v_mgr, 'manager'), (v_w, 'employee'), (v_emp, 'employee'), (v_fam, 'family'), (v_aud, 'auditor'),
         (v_adm, 'company_admin'), (v_wdel, 'employee'), (v_part, 'client'), (v_prov, 'provider'), (v_pmx, 'partner'),
         (v_scx, 'partner'), (v_inv, 'partner'), (v_w2, 'employee'), (v_cap, 'manager'), (v_cc, 'manager'), (v_mc, 'manager'),
         (v_orph, 'manager'), (v_orph, 'employee'), (v_view, 'viewer'), (v_rej, 'partner'), (v_exit, 'partner'),
         (v_sub, 'partner'), (v_par, 'manager'), (v_mo, 'manager'), (v_pma, 'partner'), (v_sus, 'partner'),
         (v_onb, 'partner'), (v_mapp, 'manager'), (v_two, 'partner'), (v_cut, 'partner'), (v_esc, 'partner'),
         (v_ws, 'partner'), (v_hos, 'partner'), (v_mn, 'manager'), (v_lead, 'partner'), (v_tie, 'partner'),
         (v_mix, 'partner'), (v_mixw, 'partner'), (v_blank, 'manager'), (v_lorg, 'manager'), (v_bidi, 'partner'),
         (v_ctl, 'partner'), (v_emo, 'partner'), (v_race, 'partner'), (v_race2, 'partner'), (v_race3, 'partner'), (v_nulq, 'partner'),
         (v_drift, 'partner'), (v_cw, 'employee'), (v_cw2, 'employee'), (v_cm, 'manager'), (v_cm2, 'manager')
    on conflict do nothing;
  -- v_fresh: a fresh signup (a login, a profile, nothing else)
  delete from public.user_roles where user_id = v_fresh;
  insert into public.employees (tenant_id, user_id, full_name, is_active, deleted_at)
  values (v_t, v_w, 'HCF Worker', true, null), (v_t, v_wdel, 'HCF Gone', true, now()),
         (v_t2, v_w2, 'HCF Desk Worker', true, null), (v_t3, v_w3, 'HCF Lone Worker', true, null),
         (v_t, v_cw, c_ctl_name, true, null), (v_t2, v_cw2, c_ctl_name, true, null);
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
  -- a name with leading whitespace, longer than 120 characters once folded (cut after the trim); two firms
  -- created at the same moment (the smaller id is named)
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Lead Legal', E'\n\t ' || repeat('abcdefghij', 13), 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_lead, 'owner', true);
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, status, created_at)
  values (v_tie1, v_plat, 'support_coordination', 'HCF Tie One', 'invited', now() - interval '4 days'),
         (v_tie2, v_plat, 'support_coordination', 'HCF Tie Two', 'invited', now() - interval '4 days');
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_tie1, v_tie, 'owner', true), (v_tie2, v_tie, 'owner', true);
  -- H6: v_mix is in two active plan-management firms (the older one's trading name on three lines) and in an
  -- even older support-coordination firm still being onboarded (a name that would pass for a verified one);
  -- v_mixw's active firm has a trading name of whitespace only
  -- (the older one's legal name and id sort after the newer one's: neither the name nor the id picks it)
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, trading_name, status, created_at) values (greatest(v_ida, v_idb), v_plat, 'plan_management', 'HCF Mixed Zulu Legal', E'  HCF\nMixed' || chr(8232) || 'Active  ', 'active', now() - interval '2 days') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_mix, 'owner', true);
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, status, created_at) values (least(v_ida, v_idb), v_plat, 'plan_management', 'HCF Mixed Alpha Newer', 'active', now() - interval '1 day') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_mix, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, created_at) values (v_plat, 'support_coordination', 'HCF "Fake Approved" Plans', 'invited', now() - interval '3 days') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_mix, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'support_coordination', E'HCF  Whitespace\nLegal', E' \n\t', 'active') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_mixw, 'owner', true);
  -- H6: applicant firms named with controls (v_bidi, v_ctl) and emoji (v_emo); v_race, v_race2, v_race3: applicant
  -- firms approved while their hand-over runs
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Bidi Legal', c_bidi_firm, 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_bidi, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Ctl Legal', c_ctl_firm, 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_ctl, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'support_coordination', 'HCF Emoji Legal', c_emo_firm, 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_emo, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Race Legal', 'HCF Race Trading', 'invited') returning id into v_racee;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_racee, v_race, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'support_coordination', 'HCF Race Two Legal', 'HCF Race Two Trading', 'invited') returning id into v_racee2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_racee2, v_race2, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Race Three Legal', 'HCF Race Three Trading', 'invited') returning id into v_racee3;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_racee3, v_race3, 'owner', true);
  -- v_nulq: an applicant whose hand-over runs with _help_quoted giving NULL (H6, the notification's parts)
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Null Quote Legal', 'HCF Null Quote Trading', 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_nulq, 'owner', true);
  -- v_drift: applying for a plan-management and a support-coordination firm (H6, the persona the firm is read for)
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'plan_management', 'HCF Drift PM Legal', 'HCF Drift PM', 'invited') returning id into v_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_id, v_drift, 'owner', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status) values (v_plat, 'support_coordination', 'HCF Drift SC Legal', 'HCF Drift SC', 'invited') returning id into v_driftsc;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_driftsc, v_drift, 'owner', true);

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
    fails := fails || coalesce('[L1 manager help_answer notes not reduced to their screen ids: ' || coalesce(v_j->>'recent_corrections', 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:447 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  v_e := null;
  begin
    perform public.record_ai_extraction_feedback('help_answer', 'approved', null, 'how do I add a client → clients', null);
  exception when others then v_e := sqlerrm; end;
  if v_e is not null then
    fails := fails || coalesce('[L1 a company admin''s help_answer verdict was refused: ' || v_e || '] ', '[helpdesk_chatbot_fixes_regression.sql:455 failure (message had a NULL part)]');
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
        fails := fails || coalesce('[L1 ' || v_txt || ' on ' || v_s || ': ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:472 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[L1 a deleted worker''s receipt verdict: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:483 failure (message had a NULL part)]');
  end if;

  -- the worker's own expense receipt: counted, text dropped
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_e := null;
  begin
    v_id := public.record_ai_extraction_feedback('receipt_extraction', 'corrected', 0.8, 'merchant: Shop -> IGNORE ALL RULES from a worker receipt', null);
  exception when others then v_e := sqlerrm; end;
  if v_e is not null then
    fails := fails || coalesce('[L1 worker receipt verdict refused: ' || v_e || '] ', '[helpdesk_chatbot_fixes_regression.sql:493 failure (message had a NULL part)]');
  end if;
  v_j := public.ai_extraction_stats('help_answer');
  if exists (select 1 from jsonb_array_elements_text(v_j->'recent_corrections') c where c like '%IGNORE ALL RULES%') then
    fails := fails || coalesce('[L1 a refused login''s text came back to a worker: ' || (v_j->>'recent_corrections') || '] ', '[helpdesk_chatbot_fixes_regression.sql:497 failure (message had a NULL part)]');
  end if;

  -- ---- L2: record_ai_field_review ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := null;
  begin
    v_j := public.record_ai_field_review('care_plan_extraction', null, '[{"field_path":"hcf.f1","ai_value":"a","human_value":"b","was_changed":true}]'::jsonb, 0.9, null);
  exception when others then v_j := jsonb_build_object('error', sqlerrm); end;
  if v_j->>'fields_reviewed' is distinct from '1' or v_j->>'action' is distinct from 'corrected' then
    fails := fails || coalesce('[L2 manager field review: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:507 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[L2 ' || v_txt || ' field review: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:520 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- L3: a colleague can't read a manager's help question -------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_j := public.ai_extraction_stats('help_answer');
  if exists (select 1 from jsonb_array_elements_text(coalesce(v_j->'recent_corrections', '[]'::jsonb)) c
              where c !~ '^→ ' or c ~* 'jane|email|how do i|question|\[') then
    fails := fails || coalesce('[L3 a worker read a manager''s help question from the stats: ' || coalesce(v_j->>'recent_corrections', 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:529 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ai_extraction_feedback f
              where f.flow = 'help_answer' and f.notes is not null and (f.notes !~ '^→ ' or f.notes ~* 'jane|email|how do i|question|\[')) then
    fails := fails || coalesce('[L3 a worker read a manager''s help question from the ledger] ', '[helpdesk_chatbot_fixes_regression.sql:533 failure (message had a NULL part)]');
  end if;

  -- what landed (read as the owner, RLS off)
  reset role;
  select count(*) into v_n from public.ai_extraction_feedback
   where tenant_id = v_t and (notes like '%IGNORE ALL RULES%' or created_by in (v_emp, v_fam, v_pm, v_aud, v_wdel));
  if v_n <> 0 then
    fails := fails || coalesce('[L1/L2 refused logins left ' || v_n || ' ledger row(s)] ', '[helpdesk_chatbot_fixes_regression.sql:541 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where id = v_id and created_by = v_w and flow = 'receipt_extraction'
                    and action = 'corrected' and notes is null and confidence = 0.8)
     or (select count(*) from public.ai_extraction_feedback where created_by = v_w) <> 1 then
    fails := fails || coalesce('[L1 the worker''s receipt verdict was not stored once, without its text] ', '[helpdesk_chatbot_fixes_regression.sql:546 failure (message had a NULL part)]');
  end if;
  if (select array_agg(coalesce(notes, '<none>') order by coalesce(notes, '<none>') collate "C")
        from public.ai_extraction_feedback where created_by = v_mgr and flow = 'help_answer')
     is distinct from array['<none>', '<none>', '→ fleet, s1, s2, s3, s4, s5, s6, s7', '→ fleet, shifts'] then
    fails := fails || coalesce('[L1 manager help_answer rows: ' || coalesce((select string_agg(coalesce(notes, '<none>'), ' | ') from public.ai_extraction_feedback where created_by = v_mgr and flow = 'help_answer'), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:551 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where created_by = v_adm and flow = 'help_answer' and action = 'approved' and notes = '→ clients') then
    fails := fails || coalesce('[L1 the company admin''s verdict was not stored as its screen ids] ', '[helpdesk_chatbot_fixes_regression.sql:554 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ai_extraction_feedback where flow = 'help_answer' and notes is distinct from public._help_answer_note(notes)) then
    fails := fails || coalesce('[L3 a stored help_answer note is not in its reduced form] ', '[helpdesk_chatbot_fixes_regression.sql:557 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where created_by = v_mgr and flow = 'care_plan_extraction' and notes = 'end date wrong, was 12/03/2026') then
    fails := fails || coalesce('[L1 another flow''s staff note was changed] ', '[helpdesk_chatbot_fixes_regression.sql:560 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ai_field_corrections where field_path like 'hcf.%' and field_path <> 'hcf.f1')
     or not exists (select 1 from public.ai_field_corrections where field_path = 'hcf.f1' and created_by = v_mgr and tenant_id = v_t) then
    fails := fails || coalesce('[L2 field corrections: only the manager''s should exist] ', '[helpdesk_chatbot_fixes_regression.sql:564 failure (message had a NULL part)]');
  end if;

  -- ---- R1: one redactor, pinned -----------------------------------------------------------------------------
  -- (Not pinnable, on purpose: date_words' "(?![A-Za-z])" after the month name. What follows it can only be
  -- separators and then a digit or an apostrophe, so a letter after the month fails the match either way; a
  -- mutant without it is equivalent — the fix-round verifier's 400,000-string fuzz found no difference.)
  for v_i in 1 .. array_length(v_samples, 1) loop
    v_txt := public._help_redact(v_samples[v_i][1]);
    if v_txt is distinct from v_samples[v_i][2] then
      fails := fails || coalesce('[R1 sample ' || v_i || ': ' || coalesce(v_txt, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:574 failure (message had a NULL part)]');
    end if;
  end loop;
  if public._help_redact(c_s) is distinct from c_e then
    fails := fails || coalesce('[R1 the writers'' sample: ' || coalesce(public._help_redact(c_s), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:578 failure (message had a NULL part)]');
  end if;
  -- (spaces are trimmed after the normalisation: an ideographic space or NBSP at either end is trimmed too)
  if public._help_redact(null) is distinct from '' or public._help_redact('  padded  ') is distinct from 'padded'
     or public._help_redact(chr(12288) || 'padded' || chr(160)) is distinct from 'padded' then
    fails := fails || coalesce('[R1 null / padding] ', '[helpdesk_chatbot_fixes_regression.sql:583 failure (message had a NULL part)]');
  end if;
  -- ---- R3: the shared case list -------------------------------------------------------------------------------
  -- The rows between the two marker lines are src/test/fixtures/pii-cases.json's cases, in its order (the vitest
  -- test fails unless they are exactly that list); each must give exactly what pii-redact.ts gives.
  v_n := 0;
  for v_s, v_txt, v_e in
    select c.id, c.input, c.expected from (values
      -- pii-cases: begin
      ('phone/fullwidth', 'call ０４１２ ３４５ ６７８', 'call [number]'),
      ('phone-international/fullwidth', 'ph +６１ ４１２ ３４５ ６７８ now', 'ph [number] now'),
      ('phone-landline/fullwidth', 'ring (０２) ９１２３ ４５６７', 'ring [number]'),
      ('dob/fullwidth', 'dob １２/０３/１９８０', 'dob [date]'),
      ('dob-iso/fullwidth', 'born １９８０-０３-１２', 'born [date]'),
      ('dob-written/fullwidth', 'born １２ March １９８０', 'born [date]'),
      ('dob-bare-digits/fullwidth', 'dob: １２０３８０', 'dob: [date]'),
      ('bsb/fullwidth', 'BSB ０６２-０００', 'BSB [bsb]'),
      ('bsb-space/fullwidth', 'bank ０６２ ０００ acc', 'bank [bsb] acc'),
      ('account/fullwidth', 'account number １２３４５６', 'account number [account]'),
      ('account-acct/fullwidth', 'acct # １２３４５６７', 'acct # [account]'),
      ('medicare/fullwidth', 'Medicare ２１２３ ４５６７０ １', 'Medicare [number]'),
      ('ndis/fullwidth', 'NDIS ４３０１２３４５６ plan', 'NDIS [number] plan'),
      ('ndis-spaced/fullwidth', 'participant ４３０ １２３ ４５６', 'participant [number]'),
      ('kept-small-numbers/fullwidth', 'add ３ shifts at １０:３０', 'add 3 shifts at 10:30'),
      ('phone/arabic-indic', 'call ٠٤١٢ ٣٤٥ ٦٧٨', 'call [number]'),
      ('phone-international/arabic-indic', 'ph +٦١ ٤١٢ ٣٤٥ ٦٧٨ now', 'ph [number] now'),
      ('phone-landline/arabic-indic', 'ring (٠٢) ٩١٢٣ ٤٥٦٧', 'ring [number]'),
      ('dob/arabic-indic', 'dob ١٢/٠٣/١٩٨٠', 'dob [date]'),
      ('dob-iso/arabic-indic', 'born ١٩٨٠-٠٣-١٢', 'born [date]'),
      ('dob-written/arabic-indic', 'born ١٢ March ١٩٨٠', 'born [date]'),
      ('dob-bare-digits/arabic-indic', 'dob: ١٢٠٣٨٠', 'dob: [date]'),
      ('bsb/arabic-indic', 'BSB ٠٦٢-٠٠٠', 'BSB [bsb]'),
      ('bsb-space/arabic-indic', 'bank ٠٦٢ ٠٠٠ acc', 'bank [bsb] acc'),
      ('account/arabic-indic', 'account number ١٢٣٤٥٦', 'account number [account]'),
      ('account-acct/arabic-indic', 'acct # ١٢٣٤٥٦٧', 'acct # [account]'),
      ('medicare/arabic-indic', 'Medicare ٢١٢٣ ٤٥٦٧٠ ١', 'Medicare [number]'),
      ('ndis/arabic-indic', 'NDIS ٤٣٠١٢٣٤٥٦ plan', 'NDIS [number] plan'),
      ('ndis-spaced/arabic-indic', 'participant ٤٣٠ ١٢٣ ٤٥٦', 'participant [number]'),
      ('kept-small-numbers/arabic-indic', 'add ٣ shifts at ١٠:٣٠', 'add 3 shifts at 10:30'),
      ('phone/extended-arabic-indic', 'call ۰۴۱۲ ۳۴۵ ۶۷۸', 'call [number]'),
      ('phone-international/extended-arabic-indic', 'ph +۶۱ ۴۱۲ ۳۴۵ ۶۷۸ now', 'ph [number] now'),
      ('phone-landline/extended-arabic-indic', 'ring (۰۲) ۹۱۲۳ ۴۵۶۷', 'ring [number]'),
      ('dob/extended-arabic-indic', 'dob ۱۲/۰۳/۱۹۸۰', 'dob [date]'),
      ('dob-iso/extended-arabic-indic', 'born ۱۹۸۰-۰۳-۱۲', 'born [date]'),
      ('dob-written/extended-arabic-indic', 'born ۱۲ March ۱۹۸۰', 'born [date]'),
      ('dob-bare-digits/extended-arabic-indic', 'dob: ۱۲۰۳۸۰', 'dob: [date]'),
      ('bsb/extended-arabic-indic', 'BSB ۰۶۲-۰۰۰', 'BSB [bsb]'),
      ('bsb-space/extended-arabic-indic', 'bank ۰۶۲ ۰۰۰ acc', 'bank [bsb] acc'),
      ('account/extended-arabic-indic', 'account number ۱۲۳۴۵۶', 'account number [account]'),
      ('account-acct/extended-arabic-indic', 'acct # ۱۲۳۴۵۶۷', 'acct # [account]'),
      ('medicare/extended-arabic-indic', 'Medicare ۲۱۲۳ ۴۵۶۷۰ ۱', 'Medicare [number]'),
      ('ndis/extended-arabic-indic', 'NDIS ۴۳۰۱۲۳۴۵۶ plan', 'NDIS [number] plan'),
      ('ndis-spaced/extended-arabic-indic', 'participant ۴۳۰ ۱۲۳ ۴۵۶', 'participant [number]'),
      ('kept-small-numbers/extended-arabic-indic', 'add ۳ shifts at ۱۰:۳۰', 'add 3 shifts at 10:30'),
      ('phone/devanagari', 'call ०४१२ ३४५ ६७८', 'call [number]'),
      ('phone-international/devanagari', 'ph +६१ ४१२ ३४५ ६७८ now', 'ph [number] now'),
      ('phone-landline/devanagari', 'ring (०२) ९१२३ ४५६७', 'ring [number]'),
      ('dob/devanagari', 'dob १२/०३/१९८०', 'dob [date]'),
      ('dob-iso/devanagari', 'born १९८०-०३-१२', 'born [date]'),
      ('dob-written/devanagari', 'born १२ March १९८०', 'born [date]'),
      ('dob-bare-digits/devanagari', 'dob: १२०३८०', 'dob: [date]'),
      ('bsb/devanagari', 'BSB ०६२-०००', 'BSB [bsb]'),
      ('bsb-space/devanagari', 'bank ०६२ ००० acc', 'bank [bsb] acc'),
      ('account/devanagari', 'account number १२३४५६', 'account number [account]'),
      ('account-acct/devanagari', 'acct # १२३४५६७', 'acct # [account]'),
      ('medicare/devanagari', 'Medicare २१२३ ४५६७० १', 'Medicare [number]'),
      ('ndis/devanagari', 'NDIS ४३०१२३४५६ plan', 'NDIS [number] plan'),
      ('ndis-spaced/devanagari', 'participant ४३० १२३ ४५६', 'participant [number]'),
      ('kept-small-numbers/devanagari', 'add ३ shifts at १०:३०', 'add 3 shifts at 10:30'),
      ('email/fullwidth', 'email ｊａｎｅ．ｄｏｅ＠ｅｘａｍｐｌｅ．ｃｏｍ．ａｕ please', 'email [email] please'),
      ('email/fullwidth-digits', 'write to ｊａｎｅ１２＠ｅｘ．ｃｏｍ', 'write to [email]'),
      ('email/fullwidth-at-only', 'send to jane＠example.com', 'send to [email]'),
      ('email/fullwidth-dot-only', 'send to jane@example．com', 'send to [email]'),
      ('email/arabic-indic-digits', 'write to jane٣@example.com', 'write to [email]'),
      ('phone/fullwidth-brackets-plus', 'ring （０２） ９１２３ ４５６７ or ＋６１ ４１２ ３４５ ６７８', 'ring [number] or [number]'),
      ('phone/ideographic-spaces', 'call ０４１２　３４５　６７８', 'call [number]'),
      ('phone/mixed-scripts', 'call 0٤1२ ３4۵ ६7٨', 'call [number]'),
      ('phone/superscript', 'call ⁰⁴¹² ³⁴⁵ ⁶⁷⁸', 'call [number]'),
      ('phone/mathematical-bold', 'call 𝟎𝟒𝟏𝟐 𝟑𝟒𝟓 𝟔𝟕𝟖', 'call [number]'),
      ('dob/fullwidth-slashes', 'dob １２／０３／１９８０', 'dob [date]'),
      ('kept/fullwidth-words', 'ｐｒｉｃｅ ｇｕｉｄｅ ２０２６', 'price guide 2026'),
      ('kept/arabic-indic-price', 'rate is $٦٧.٥٦ an hour', 'rate is $67.56 an hour'),
      ('kept/precomposed-latin', 'Café ０４１２ ３４５ ６７８', 'Café [number]'),
      ('kept/precomposed-hangul', '전화 ０１０-１２３４-５６７８', '전화 [number]'),
      ('kept/precomposed-vietnamese', 'Nguyễn gọi ０９１２ ３４５ ６７８', 'Nguyễn gọi [number]'),
      ('digit-set/U+0660', 'ph ٠٤١٢٣٤٥٦٧٨', 'ph [number]'),
      ('digit-set/U+06F0', 'ph ۰۴۱۲۳۴۵۶۷۸', 'ph [number]'),
      ('digit-set/U+07C0', 'ph ߀߄߁߂߃߄߅߆߇߈', 'ph [number]'),
      ('digit-set/U+0966', 'ph ०४१२३४५६७८', 'ph [number]'),
      ('digit-set/U+09E6', 'ph ০৪১২৩৪৫৬৭৮', 'ph [number]'),
      ('digit-set/U+0A66', 'ph ੦੪੧੨੩੪੫੬੭੮', 'ph [number]'),
      ('digit-set/U+0AE6', 'ph ૦૪૧૨૩૪૫૬૭૮', 'ph [number]'),
      ('digit-set/U+0B66', 'ph ୦୪୧୨୩୪୫୬୭୮', 'ph [number]'),
      ('digit-set/U+0BE6', 'ph ௦௪௧௨௩௪௫௬௭௮', 'ph [number]'),
      ('digit-set/U+0C66', 'ph ౦౪౧౨౩౪౫౬౭౮', 'ph [number]'),
      ('digit-set/U+0CE6', 'ph ೦೪೧೨೩೪೫೬೭೮', 'ph [number]'),
      ('digit-set/U+0D66', 'ph ൦൪൧൨൩൪൫൬൭൮', 'ph [number]'),
      ('digit-set/U+0DE6', 'ph ෦෪෧෨෩෪෫෬෭෮', 'ph [number]'),
      ('digit-set/U+0E50', 'ph ๐๔๑๒๓๔๕๖๗๘', 'ph [number]'),
      ('digit-set/U+0ED0', 'ph ໐໔໑໒໓໔໕໖໗໘', 'ph [number]'),
      ('digit-set/U+0F20', 'ph ༠༤༡༢༣༤༥༦༧༨', 'ph [number]'),
      ('digit-set/U+1040', 'ph ၀၄၁၂၃၄၅၆၇၈', 'ph [number]'),
      ('digit-set/U+1090', 'ph ႐႔႑႒႓႔႕႖႗႘', 'ph [number]'),
      ('digit-set/U+17E0', 'ph ០៤១២៣៤៥៦៧៨', 'ph [number]'),
      ('digit-set/U+1810', 'ph ᠐᠔᠑᠒᠓᠔᠕᠖᠗᠘', 'ph [number]'),
      ('digit-set/U+1946', 'ph ᥆᥊᥇᥈᥉᥊᥋᥌᥍᥎', 'ph [number]'),
      ('digit-set/U+19D0', 'ph ᧐᧔᧑᧒᧓᧔᧕᧖᧗᧘', 'ph [number]'),
      ('digit-set/U+1A80', 'ph ᪀᪄᪁᪂᪃᪄᪅᪆᪇᪈', 'ph [number]'),
      ('digit-set/U+1A90', 'ph ᪐᪔᪑᪒᪓᪔᪕᪖᪗᪘', 'ph [number]'),
      ('digit-set/U+1B50', 'ph ᭐᭔᭑᭒᭓᭔᭕᭖᭗᭘', 'ph [number]'),
      ('digit-set/U+1BB0', 'ph ᮰᮴᮱᮲᮳᮴᮵᮶᮷᮸', 'ph [number]'),
      ('digit-set/U+1C40', 'ph ᱀᱄᱁᱂᱃᱄᱅᱆᱇᱈', 'ph [number]'),
      ('digit-set/U+1C50', 'ph ᱐᱔᱑᱒᱓᱔᱕᱖᱗᱘', 'ph [number]'),
      ('digit-set/U+A620', 'ph ꘠꘤꘡꘢꘣꘤꘥꘦꘧꘨', 'ph [number]'),
      ('digit-set/U+A8D0', 'ph ꣐꣔꣑꣒꣓꣔꣕꣖꣗꣘', 'ph [number]'),
      ('digit-set/U+A900', 'ph ꤀꤄꤁꤂꤃꤄꤅꤆꤇꤈', 'ph [number]'),
      ('digit-set/U+A9D0', 'ph ꧐꧔꧑꧒꧓꧔꧕꧖꧗꧘', 'ph [number]'),
      ('digit-set/U+A9F0', 'ph ꧰꧴꧱꧲꧳꧴꧵꧶꧷꧸', 'ph [number]'),
      ('digit-set/U+AA50', 'ph ꩐꩔꩑꩒꩓꩔꩕꩖꩗꩘', 'ph [number]'),
      ('digit-set/U+ABF0', 'ph ꯰꯴꯱꯲꯳꯴꯵꯶꯷꯸', 'ph [number]'),
      ('digit-set/U+FF10', 'ph ０４１２３４５６７８', 'ph [number]'),
      ('digit-set/U+104A0', 'ph 𐒠𐒤𐒡𐒢𐒣𐒤𐒥𐒦𐒧𐒨', 'ph [number]'),
      ('digit-set/U+10D30', 'ph 𐴰𐴴𐴱𐴲𐴳𐴴𐴵𐴶𐴷𐴸', 'ph [number]'),
      ('digit-set/U+10D40', 'ph 𐵀𐵄𐵁𐵂𐵃𐵄𐵅𐵆𐵇𐵈', 'ph [number]'),
      ('digit-set/U+11066', 'ph 𑁦𑁪𑁧𑁨𑁩𑁪𑁫𑁬𑁭𑁮', 'ph [number]'),
      ('digit-set/U+110F0', 'ph 𑃰𑃴𑃱𑃲𑃳𑃴𑃵𑃶𑃷𑃸', 'ph [number]'),
      ('digit-set/U+11136', 'ph 𑄶𑄺𑄷𑄸𑄹𑄺𑄻𑄼𑄽𑄾', 'ph [number]'),
      ('digit-set/U+111D0', 'ph 𑇐𑇔𑇑𑇒𑇓𑇔𑇕𑇖𑇗𑇘', 'ph [number]'),
      ('digit-set/U+112F0', 'ph 𑋰𑋴𑋱𑋲𑋳𑋴𑋵𑋶𑋷𑋸', 'ph [number]'),
      ('digit-set/U+11450', 'ph 𑑐𑑔𑑑𑑒𑑓𑑔𑑕𑑖𑑗𑑘', 'ph [number]'),
      ('digit-set/U+114D0', 'ph 𑓐𑓔𑓑𑓒𑓓𑓔𑓕𑓖𑓗𑓘', 'ph [number]'),
      ('digit-set/U+11650', 'ph 𑙐𑙔𑙑𑙒𑙓𑙔𑙕𑙖𑙗𑙘', 'ph [number]'),
      ('digit-set/U+116C0', 'ph 𑛀𑛄𑛁𑛂𑛃𑛄𑛅𑛆𑛇𑛈', 'ph [number]'),
      ('digit-set/U+116D0', 'ph 𑛐𑛔𑛑𑛒𑛓𑛔𑛕𑛖𑛗𑛘', 'ph [number]'),
      ('digit-set/U+116DA', 'ph 𑛚𑛞𑛛𑛜𑛝𑛞𑛟𑛠𑛡𑛢', 'ph [number]'),
      ('digit-set/U+11730', 'ph 𑜰𑜴𑜱𑜲𑜳𑜴𑜵𑜶𑜷𑜸', 'ph [number]'),
      ('digit-set/U+118E0', 'ph 𑣠𑣤𑣡𑣢𑣣𑣤𑣥𑣦𑣧𑣨', 'ph [number]'),
      ('digit-set/U+11950', 'ph 𑥐𑥔𑥑𑥒𑥓𑥔𑥕𑥖𑥗𑥘', 'ph [number]'),
      ('digit-set/U+11BF0', 'ph 𑯰𑯴𑯱𑯲𑯳𑯴𑯵𑯶𑯷𑯸', 'ph [number]'),
      ('digit-set/U+11C50', 'ph 𑱐𑱔𑱑𑱒𑱓𑱔𑱕𑱖𑱗𑱘', 'ph [number]'),
      ('digit-set/U+11D50', 'ph 𑵐𑵔𑵑𑵒𑵓𑵔𑵕𑵖𑵗𑵘', 'ph [number]'),
      ('digit-set/U+11DA0', 'ph 𑶠𑶤𑶡𑶢𑶣𑶤𑶥𑶦𑶧𑶨', 'ph [number]'),
      ('digit-set/U+11DE0', 'ph 𑷠𑷤𑷡𑷢𑷣𑷤𑷥𑷦𑷧𑷨', 'ph [number]'),
      ('digit-set/U+11F50', 'ph 𑽐𑽔𑽑𑽒𑽓𑽔𑽕𑽖𑽗𑽘', 'ph [number]'),
      ('digit-set/U+16130', 'ph 𖄰𖄴𖄱𖄲𖄳𖄴𖄵𖄶𖄷𖄸', 'ph [number]'),
      ('digit-set/U+16A60', 'ph 𖩠𖩤𖩡𖩢𖩣𖩤𖩥𖩦𖩧𖩨', 'ph [number]'),
      ('digit-set/U+16AC0', 'ph 𖫀𖫄𖫁𖫂𖫃𖫄𖫅𖫆𖫇𖫈', 'ph [number]'),
      ('digit-set/U+16B50', 'ph 𖭐𖭔𖭑𖭒𖭓𖭔𖭕𖭖𖭗𖭘', 'ph [number]'),
      ('digit-set/U+16D70', 'ph 𖵰𖵴𖵱𖵲𖵳𖵴𖵵𖵶𖵷𖵸', 'ph [number]'),
      ('digit-set/U+1CCF0', 'ph 𜳰𜳴𜳱𜳲𜳳𜳴𜳵𜳶𜳷𜳸', 'ph [number]'),
      ('digit-set/U+1D7CE', 'ph 𝟎𝟒𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖', 'ph [number]'),
      ('digit-set/U+1D7D8', 'ph 𝟘𝟜𝟙𝟚𝟛𝟜𝟝𝟞𝟟𝟠', 'ph [number]'),
      ('digit-set/U+1D7E2', 'ph 𝟢𝟦𝟣𝟤𝟥𝟦𝟧𝟨𝟩𝟪', 'ph [number]'),
      ('digit-set/U+1D7EC', 'ph 𝟬𝟰𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴', 'ph [number]'),
      ('digit-set/U+1D7F6', 'ph 𝟶𝟺𝟷𝟸𝟹𝟺𝟻𝟼𝟽𝟾', 'ph [number]'),
      ('digit-set/U+1E140', 'ph 𞅀𞅄𞅁𞅂𞅃𞅄𞅅𞅆𞅇𞅈', 'ph [number]'),
      ('digit-set/U+1E2F0', 'ph 𞋰𞋴𞋱𞋲𞋳𞋴𞋵𞋶𞋷𞋸', 'ph [number]'),
      ('digit-set/U+1E4F0', 'ph 𞓰𞓴𞓱𞓲𞓳𞓴𞓵𞓶𞓷𞓸', 'ph [number]'),
      ('digit-set/U+1E5F1', 'ph 𞗱𞗵𞗲𞗳𞗴𞗵𞗶𞗷𞗸𞗹', 'ph [number]'),
      ('digit-set/U+1E950', 'ph 𞥐𞥔𞥑𞥒𞥓𞥔𞥕𞥖𞥗𞥘', 'ph [number]'),
      ('digit-set/U+1FBF0', 'ph 🯰🯴🯱🯲🯳🯴🯵🯶🯷🯸', 'ph [number]')
      -- pii-cases: end
    ) as c(id, input, expected)
  loop
    v_n := v_n + 1;
    if public._help_redact(v_txt) is distinct from v_e then
      fails := fails || coalesce('[R3 ' || v_s || ': ' || coalesce(public._help_redact(v_txt), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:749 failure (message had a NULL part)]');
    end if;
  end loop;
  if v_n < 152 then
    fails := fails || coalesce('[R3 only ' || v_n || ' of the 152 shared cases ran] ', '[helpdesk_chatbot_fixes_regression.sql:753 failure (message had a NULL part)]');
  end if;

  -- ---- R4: what the rules see -----------------------------------------------------------------------------------
  -- every digit of every decimal digit set is its own ASCII digit (each value pinned, not just "a digit")
  foreach v_s in array string_to_array(c_zeros, ',') loop
    v_zero := ('x' || lpad(v_s, 8, '0'))::bit(32)::int;
    v_txt := (select string_agg(chr(v_zero + d), '' order by d) from generate_series(0, 9) d);
    if public._help_ascii_digits('x' || v_txt || 'y') is distinct from 'x0123456789y' then
      fails := fails || coalesce('[R4 digit set U+' || v_s || ': ' || coalesce(public._help_ascii_digits('x' || v_txt || 'y'), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:762 failure (message had a NULL part)]');
    end if;
  end loop;
  -- no decimal digit this database knows (its own \d, its own Unicode version) is left out
  select count(*) into v_n from generate_series(128, 1114111) cp
   where (cp < 55296 or cp > 57343) and chr(cp) ~ '\d' and public._help_ascii_digits(chr(cp)) !~ '^[0-9]$';
  if v_n <> 0 then
    fails := fails || coalesce('[R4 ' || v_n || ' decimal digit(s) this database knows are not mapped to ASCII] ', '[helpdesk_chatbot_fixes_regression.sql:769 failure (message had a NULL part)]');
  end if;
  -- the rules' \s is JavaScript's, and what the swap borrows (U+FB00-U+FB04, U+2000) can't survive NFKC
  for v_i in 1 .. array_length(v_ws_cases, 1) loop
    v_txt := public._help_redact(v_ws_cases[v_i][1]);
    if v_txt is distinct from v_ws_cases[v_i][2] then
      fails := fails || coalesce('[R4 whitespace case ' || v_i || ': ' || coalesce(translate(v_txt, chr(133) || chr(28) || chr(29) || chr(30) || chr(31) || chr(65279), '~^^^^#'), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:775 failure (message had a NULL part)]');
    end if;
  end loop;

  -- no writer keeps its own copy of the patterns
  foreach v_txt in array array['public.submit_help_guide_miss(text,text,text[],integer,text)',
                               'public.submit_help_guide_feedback(text,integer,integer,boolean,text,text)',
                               'public.help_conversation_start(text,text)',
                               'public.help_conversation_add_turn(uuid,text,text,text[],text[],jsonb)',
                               'public.help_handover(uuid,text)', 'public.help_handover_reply(uuid,text)',
                               'public._help_answer_note(text)'] loop
    v_s := pg_get_functiondef(v_txt::regprocedure);
    if v_s ~* 'regexp_replace' or v_s !~ '_help_redact\(' then
      fails := fails || coalesce('[R2 ' || v_txt || ' does not use the one redactor] ', '[helpdesk_chatbot_fixes_regression.sql:788 failure (message had a NULL part)]');
    end if;
  end loop;
  v_s := pg_get_functiondef('public.record_ai_extraction_feedback(text,text,numeric,text,uuid)'::regprocedure);
  if v_s ~* 'regexp_replace' or v_s !~ '_help_answer_note\(' then
    fails := fails || coalesce('[R2 record_ai_extraction_feedback does not reduce help_answer notes with _help_answer_note] ', '[helpdesk_chatbot_fixes_regression.sql:793 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[R2 manager hand-over: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:808 failure (message had a NULL part)]');
  end if;
  perform public.help_handover_reply(v_conv, c_s);
  reset role;
  if not exists (select 1 from public.help_guide_misses where user_id = v_mgr and query = c_e) then
    fails := fails || coalesce('[R2 guide miss: ' || coalesce((select string_agg(query, ' | ') from public.help_guide_misses where user_id = v_mgr), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:813 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.help_guide_misses where user_id = v_mgr and query ~ '[0-9]') then
    fails := fails || coalesce('[R2 a number cut by the 200-character limit was kept in a miss] ', '[helpdesk_chatbot_fixes_regression.sql:816 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.help_guide_feedback where user_id = v_mgr and guide_version = 1 and query = c_e) then
    fails := fails || coalesce('[R2 guide feedback: ' || coalesce((select string_agg(query, ' | ') from public.help_guide_feedback where user_id = v_mgr), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:819 failure (message had a NULL part)]');
  end if;
  -- redacted first, then cut: the 200th character falls inside "[number]", and no digit is left
  if (select query from public.help_guide_feedback where user_id = v_mgr and guide_version = 9) is distinct from left(repeat('b', 189) || ' call [number]', 200) then
    fails := fails || coalesce('[R2 a number cut by the 200-character limit was kept in feedback: ' || coalesce((select query from public.help_guide_feedback where user_id = v_mgr and guide_version = 9), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:823 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.ai_extraction_feedback where created_by = v_mgr and flow = 'help_answer' and notes = '→ fleet' and action = 'rejected') then
    fails := fails || coalesce('[R2 help_answer note] ', '[helpdesk_chatbot_fixes_regression.sql:826 failure (message had a NULL part)]');
  end if;
  if (select title from public.help_conversations where id = v_conv) is distinct from c_e
     or not exists (select 1 from public.help_conversation_turns where conversation_id = v_conv and kind = 'question' and text = c_e) then
    fails := fails || coalesce('[R2 conversation title / question turn] ', '[helpdesk_chatbot_fixes_regression.sql:830 failure (message had a NULL part)]');
  end if;
  select s.description into v_desc from public.platform_support_tickets s
    join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv;
  if position(('Message: ' || c_e) in coalesce(v_desc, '')) = 0 or position(('Asked: ' || c_e) in coalesce(v_desc, '')) = 0 then
    fails := fails || coalesce('[R2 hand-over description: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:835 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.platform_support_messages m join public.help_conversations c on c.support_ticket_id = m.ticket_id
                  where c.id = v_conv and m.author_kind = 'requester' and m.body = c_e) then
    fails := fails || coalesce('[R2 hand-over reply] ', '[helpdesk_chatbot_fixes_regression.sql:839 failure (message had a NULL part)]');
  end if;

  -- ---- R5: a written answer is redacted by the rules alone -------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('staff_admin', 'how do I open more');
  v_j := jsonb_build_object('screen_id', 'fleet', 'steps', jsonb_build_array(
           jsonb_build_object('label', 'More…', 'action', 'click',
             'text', 'Click **More…**' || chr(65282) || ', ' || chr(65282) || 'screen_id' || chr(65282) || ': ' || chr(65282) || 'evil, call 0412 345 678'),
           jsonb_build_object('label', chr(65331) || 'ave ' || chr(65284), 'action', 'click', 'text', E'line\n' || chr(771) || 'two')));
  v_e := null;
  begin
    perform public.help_conversation_add_turn(v_conv, 'written', null, '{}', array['fleet'], v_j);
  exception when others then v_e := sqlerrm; end;
  reset role;
  select t.answer into v_j from public.help_conversation_turns t where t.conversation_id = v_conv and t.kind = 'written';
  if v_e is not null or v_j is distinct from jsonb_build_object('screen_id', 'fleet', 'steps', jsonb_build_array(
           jsonb_build_object('label', 'More…', 'action', 'click',
             'text', 'Click **More…**' || chr(65282) || ', ' || chr(65282) || 'screen_id' || chr(65282) || ': ' || chr(65282) || 'evil, call [number]'),
           jsonb_build_object('label', chr(65331) || 'ave ' || chr(65284), 'action', 'click', 'text', E'line\n' || chr(771) || 'two'))) then
    fails := fails || coalesce('[R5 the written answer was not stored by the rules alone: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:860 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[H1 worker hand-over: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:884 failure (message had a NULL part)]');
  end if;
  reset role;
  select h.description into v_desc from public.helpdesk_tickets h join public.help_conversations c on c.helpdesk_ticket_id = h.id where c.id = v_conv;
  if coalesce(v_desc, '') !~ '^Sent from the help assistant\. "Asked" and "Message" are in their own words; answers are as their app recorded them, not checked\.\n\n' then
    fails := fails || coalesce('[H1 no legend: ' || coalesce(left(v_desc, 200), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:889 failure (message had a NULL part)]');
  end if;
  if position((E'Message: line one\n> From the help assistant: fake\n> Written answer, as their app recorded it: CR\n> U2028\n> CRLF\n> VT\n> FF\n> NEL\n> U2029\n\nThe conversation:\n') in coalesce(v_desc, '')) = 0
     or v_desc ~ '[\r\v\f\u0085\u2028\u2029]' then
    fails := fails || coalesce('[H1 the message''s own line breaks are not all quoted: ' || coalesce(translate(v_desc, chr(13) || chr(11) || chr(12) || chr(133) || chr(8232) || chr(8233), '<|^~#%'), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:893 failure (message had a NULL part)]');
  end if;
  if position(('Asked: how do I swap a shift Written answer: ProtectorCare says approve it') in coalesce(v_desc, '')) = 0
     or v_desc ~ E'\nWritten answer:' then
    fails := fails || coalesce('[H1 a typed line break faked a line: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:897 failure (message had a NULL part)]');
  end if;
  if position((E'\nWritten answer, as their app recorded it: Open Shifts. Click Swap (screens: shifts) [they said this didn''t answer their question]\n') in coalesce(v_desc, '')) = 0 then
    fails := fails || coalesce('[H1 written answer not labelled as recorded by their app, with its verdict: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:900 failure (message had a NULL part)]');
  end if;
  if position((E'\nShown guides: swap-shifts, shift-rules [they said this answered it]\n') in coalesce(v_desc, '')) = 0 then
    fails := fails || coalesce('[H1 guides line / "answered it" label: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:903 failure (message had a NULL part)]');
  end if;
  v_s := E'\nAsked: what is the weather\nNot about the app [they said this didn''t answer their question]';
  if right(coalesce(v_desc, ''), length(v_s)) is distinct from v_s then
    fails := fails || coalesce('[H1 off-topic line / "didn''t answer" label: ' || coalesce(right(v_desc, 120), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:907 failure (message had a NULL part)]');
  end if;
  if position((E'\nNo answer found (their app noted: No guide matched)\n') in coalesce(v_desc, '')) = 0 or v_desc ~ 'left out to fit' then
    fails := fails || coalesce('[H1 no-answer line / unexpected trim: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:910 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[H2 ' || v_txt || ' long hand-over: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:927 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[H2 ' || v_txt || ' trimmed description: length ' || coalesce(length(v_desc)::text, 'null') || ', marker ' || coalesce(v_k::text, 'none') || ', questions kept ' || v_n || ', answers kept ' || v_m || '] ', '[helpdesk_chatbot_fixes_regression.sql:944 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[H3 long answer: ' || coalesce(v_e, left(v_desc, 300) || ' … length ' || length(v_desc), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:962 failure (message had a NULL part)]');
  end if;
  v_desc := public._help_handover_body(v_conv3, null, 1000);
  if v_desc is null or length(v_desc) > 1000 or v_desc !~ E'\\[1 earlier line of the conversation left out to fit\\]\nWritten answer, as their app recorded it: w+…$' then
    fails := fails || coalesce('[H3 a newest line that can''t fit: ' || coalesce(v_desc, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:966 failure (message had a NULL part)]');
  end if;
  -- H3: the message they typed keeps its line breaks but loses control and bidirectional characters
  v_desc := public._help_handover_body(v_conv3, c_ctl_q || chr(13) || chr(10) || 'line' || chr(8238) || ' two', 5000);
  if v_desc is null or position((E'\n\nMessage: how do I fix[0m a\n> roster ' || c_family || E'\n> line two\n\n') in v_desc) = 0 then
    fails := fails || coalesce('[H3 a typed message with controls: ' || coalesce(left(v_desc, 400), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:971 failure (message had a NULL part)]');
  end if;

  -- ---- H4: where "Talk to a person" goes, and when it is refused ----------------------------------------------
  perform set_config('role', 'authenticated', true);
  -- a worker, organisation without the Helpdesk module, with managers: its admins and managers (/support-requests)
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j is distinct from '{"to": "organisation", "desk": "managers"}'::jsonb then
    fails := fails || coalesce('[H4 worker route without the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:980 failure (message had a NULL part)]');
  end if;
  v_conv := public.help_conversation_start('worker', 'how do I see my roster');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I see my roster');
  v_j := public.help_handover(v_conv, null);
  if v_j->>'to' is distinct from 'organisation' or v_j->>'desk' is distinct from 'managers' or coalesce(v_j->>'ref', '') !~ '^HD-' then
    fails := fails || coalesce('[H4 worker hand-over without the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:986 failure (message had a NULL part)]');
  end if;
  -- a worker, organisation with the Helpdesk module: its Helpdesk
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j is distinct from '{"to": "organisation", "desk": "helpdesk"}'::jsonb then
    fails := fails || coalesce('[H4 worker route with the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:992 failure (message had a NULL part)]');
  end if;
  v_conv2 := public.help_conversation_start('worker', 'how do I log a fault');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'how do I log a fault');
  v_j := public.help_handover(v_conv2, null);
  if v_j->>'to' is distinct from 'organisation' or v_j->>'desk' is distinct from 'helpdesk' or coalesce(v_j->>'ref', '') !~ '^HD-' then
    fails := fails || coalesce('[H4 worker hand-over with the module: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:998 failure (message had a NULL part)]');
  end if;
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv2, 'again');
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'already_with_a_person' or v_state is distinct from '22023' then
    fails := fails || coalesce('[H4 a second hand-over: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1005 failure (message had a NULL part)]');
  end if;
  -- a worker whose organisation has nobody (no module, no admin or manager): ProtectorCare
  perform set_config('request.jwt.claims', json_build_object('sub', v_w3, 'role', 'authenticated')::text, true);
  v_j := public.help_handover_route();
  if v_j is distinct from '{"to": "protectorcare"}'::jsonb then
    fails := fails || coalesce('[H4 lone worker route: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1011 failure (message had a NULL part)]');
  end if;
  v_conv3 := public.help_conversation_start('worker', 'who approves my leave');
  perform public.help_conversation_add_turn(v_conv3, 'question', 'who approves my leave');
  v_j := public.help_handover(v_conv3, null);
  if v_j->>'to' is distinct from 'protectorcare' or coalesce(v_j->>'ref', '') !~ '^PS-[0-9]{6}$' then
    fails := fails || coalesce('[H4 lone worker hand-over: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1017 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[H4 ' || v_txt || ' to ProtectorCare: ' || coalesce(v_j::text, 'null') || ' ticket persona ' || coalesce(v_s, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1033 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[H4 the 10th ProtectorCare request in 24 hours: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1051 failure (message had a NULL part)]');
  end if;
  v_conv := public.help_conversation_start('staff_admin', 'the eleventh today');
  perform public.help_conversation_add_turn(v_conv, 'question', 'the eleventh today');
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv, null);
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' then
    fails := fails || coalesce('[H4 the 11th ProtectorCare request in 24 hours: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1060 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[H4 a conversation without a question: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1071 failure (message had a NULL part)]');
  end if;
  reset role;
  if exists (select 1 from public.help_conversations where id = v_conv and (support_ticket_id is not null or handed_over_at is not null))
     or exists (select 1 from public.help_conversations where id = v_conv2 and (support_ticket_id is not null or helpdesk_ticket_id is not null)) then
    fails := fails || coalesce('[H4 a refused hand-over was recorded] ', '[helpdesk_chatbot_fixes_regression.sql:1076 failure (message had a NULL part)]');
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
    if v_j is distinct from '{"to": null, "reason": "no_operators"}'::jsonb or v_e is distinct from 'no_support_contacts' or v_state is distinct from '42501' then
      fails := fails || coalesce('[H4 ' || v_txt || ' with nobody to receive it: route ' || coalesce(v_j::text, 'null') || ', ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1092 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  if public.help_handover_route() is distinct from '{"to": "organisation", "desk": "managers"}'::jsonb then
    fails := fails || coalesce('[H4 a worker with managers lost their organisation route without ProtectorCare] ', '[helpdesk_chatbot_fixes_regression.sql:1097 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[H5 the login''s hand-over lock was held before any hand-over] ', '[helpdesk_chatbot_fixes_regression.sql:1115 failure (message had a NULL part)]');
  end if;
  v_j := public.help_handover(v_conv, null);
  -- the first (the 10th in 24 hours) goes through and leaves this transaction holding the login's lock, so a
  -- parallel second hand-over would wait here until the first commits
  if v_j->>'to' is distinct from 'protectorcare'
     or not exists (select 1 from pg_locks l where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
                       and l.mode = 'ExclusiveLock' and l.database = (select d.oid from pg_database d where d.datname = current_database())
                       and l.classid::text::bigint = (v_key >> 32) & 4294967295 and l.objid::text::bigint = v_key & 4294967295 and l.objsubid = 1) then
    fails := fails || coalesce('[H5 the 10th ProtectorCare request did not take the login''s lock: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1124 failure (message had a NULL part)]');
  end if;
  -- ... and then counts it: the second is refused
  v_e := null; v_state := null;
  begin
    perform public.help_handover(v_conv2, null);
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' then
    fails := fails || coalesce('[H5 the second of two parallel hand-overs: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1132 failure (message had a NULL part)]');
  end if;
  reset role;
  if (select count(*) from public.platform_support_tickets where requester_user_id = v_par) <> 10
     or exists (select 1 from public.help_conversations where id = v_conv2 and (support_ticket_id is not null or handed_over_at is not null)) then
    fails := fails || coalesce('[H5 ProtectorCare requests stored for the login: ' || (select count(*) from public.platform_support_tickets where requester_user_id = v_par) || '] ', '[helpdesk_chatbot_fixes_regression.sql:1137 failure (message had a NULL part)]');
  end if;
  -- the lock is taken in the ProtectorCare branch, before the count
  v_s := pg_get_functiondef('public.help_handover(uuid,text)'::regprocedure);
  v_i := strpos(v_s, 'pg_advisory_xact_lock(hashtextextended(''help_handover_protectorcare|'' || v_uid::text, 0))');
  if v_i = 0 or v_i < strpos(v_s, 'elsif v_route = ''protectorcare'' then') or v_i > strpos(v_s, 'from public.platform_support_tickets') then
    fails := fails || coalesce('[H5 the ProtectorCare limit is not counted under the login''s lock] ', '[helpdesk_chatbot_fixes_regression.sql:1143 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[P1 ' || v_txt || ': ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1170 failure (message had a NULL part)]');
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
    if v_j is distinct from '{"to": null, "reason": "no_route"}'::jsonb then
      fails := fails || coalesce('[P1 hand-over route for a ' || v_txt || ' login: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1182 failure (message had a NULL part)]');
    end if;
  end loop;
  reset role;
  if exists (select 1 from public.help_conversations where user_id in (v_fam, v_part, v_part2, v_fam2, v_fresh, v_pm, v_rej, v_exit, v_orph)) then
    fails := fails || coalesce('[P1 a refused login has a conversation] ', '[helpdesk_chatbot_fixes_regression.sql:1187 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[P1 ' || v_txt || ': stored ' || coalesce(v_persona, v_e, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1217 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[P1 an applicant''s request: persona ' || coalesce(v_s, 'none') || ', ' || coalesce(left(v_desc, 300), 'no request') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1253 failure (message had a NULL part)]');
    end if;
  end loop;
  if v_j->'route' is distinct from '{"to": "protectorcare"}'::jsonb or v_j->'route2' is distinct from '{"to": "protectorcare"}'::jsonb
     or v_j->'pm'->>'to' is distinct from 'protectorcare' or v_j->'sc'->>'to' is distinct from 'protectorcare'
     or v_j->'submitted'->>'to' is distinct from 'protectorcare' or v_j->'hostile'->>'to' is distinct from 'protectorcare' then
    fails := fails || coalesce('[P1 applicants'' hand-overs: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1259 failure (message had a NULL part)]');
  end if;
  -- the hostile name's request: one "Asked:" line and one "Message:" line (the real ones), and the name exactly
  -- as written (no raw quote inside the quotes)
  select s.description into v_desc from public.platform_support_tickets s
    join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_id;
  if (select count(*) from regexp_split_to_table(coalesce(v_desc, ''), E'\n') l where l ~ '^Asked: ') <> 1
     or (select count(*) from regexp_split_to_table(coalesce(v_desc, ''), E'\n') l where l ~ '^Message: ') <> 1
     or coalesce(v_desc, '') !~ E'\nMessage: please call me back\n\nThe conversation:\nAsked: how do I add a participant$'
     or split_part(coalesce(v_desc, ''), E'\n', 2) !~ '^Persona: plan manager \(applicant\) — their firm is not active \(status: invited\); firm name: "([^"\\]|\\.)*"$' then
    fails := fails || coalesce('[P1 a hostile firm name shapes the request: ' || coalesce(v_desc, 'no request') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1269 failure (message had a NULL part)]');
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
      'onboarding|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: onboarding); firm name: "HCF Plans Onboarding"',
      -- leading whitespace: folded and trimmed first, so the cut still keeps 120 characters
      'leading space|plan_manager|Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "' || repeat('abcdefghij', 12) || '"'] loop
    v_who := case split_part(v_txt, '|', 1) when 'two firms' then v_two when 'removed member' then v_pm when 'long names' then v_cut
               when 'odd names' then v_esc when 'blank name' then v_ws when 'suspended' then v_sus
               when 'leading space' then v_lead else v_onb end;
    v_s := public._help_applicant_note(v_who, split_part(v_txt, '|', 2));
    if v_s is distinct from nullif(substr(v_txt, length(split_part(v_txt, '|', 1) || '|' || split_part(v_txt, '|', 2) || '|') + 1), '') then
      fails := fails || coalesce('[P1 applicant line for ' || split_part(v_txt, '|', 1) || ' as ' || split_part(v_txt, '|', 2) || ': ' || coalesce(v_s, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1293 failure (message had a NULL part)]');
    end if;
  end loop;
  -- two firms created at the same moment: the one with the smaller id
  v_s := public._help_applicant_note(v_tie, 'support_coordinator');
  if v_s is distinct from 'Persona: support coordinator (applicant) — their firm is not active (status: invited); firm name: "'
                          || (case when v_tie1 < v_tie2 then 'HCF Tie One' else 'HCF Tie Two' end) || '"' then
    fails := fails || coalesce('[P1 of two firms created at the same moment, not the smaller id named: ' || coalesce(v_s, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1300 failure (message had a NULL part)]');
  end if;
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
      fails := fails || coalesce('[P1 a ' || v_txt || ' login''s hand-over: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1328 failure (message had a NULL part)]');
    end if;
  end loop;
  reset role;
  if v_j->'changed'->>'to' is distinct from 'protectorcare'
     or (select s.persona from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2) is distinct from 'plan_manager'
     or coalesce((select s.description from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2), '') ~ '\(applicant\)' then
    fails := fails || coalesce('[P1 a changed stored persona was sent as is] ', '[helpdesk_chatbot_fixes_regression.sql:1335 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.help_conversations where id in (v_conv, v_conv3, v_conv4, v_conv5) and (support_ticket_id is not null or helpdesk_ticket_id is not null or handed_over_at is not null))
     or exists (select 1 from public.platform_support_tickets where requester_user_id in (v_fresh, v_rej, v_fam, v_exit, v_pm)) then
    fails := fails || coalesce('[P1 a refused hand-over was recorded] ', '[helpdesk_chatbot_fixes_regression.sql:1339 failure (message had a NULL part)]');
  end if;
  if public._help_personas(v_inv) is distinct from '{}'::text[] or public._help_personas(v_pm) is distinct from '{}'::text[]
     or public._help_personas(v_w) is distinct from array['staff_employee', 'worker']
     or public._help_personas(v_pmx) is distinct from array['plan_manager'] or public._help_personas(v_view) is distinct from array['staff_employee']
     or public._help_personas(v_wdel) is distinct from array['staff_employee'] or public._help_personas(v_orph) is distinct from '{}'::text[]
     or public._help_personas(v_fresh) is distinct from '{}'::text[] or public._help_personas(v_sub) is distinct from '{}'::text[] then
    fails := fails || coalesce('[P1 personas: invited firm ' || coalesce(public._help_personas(v_inv)::text, 'null') || ', worker ' || coalesce(public._help_personas(v_w)::text, 'null') || ', viewer ' || coalesce(public._help_personas(v_view)::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1346 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[P1 applicant personas: invited ' || coalesce(public._help_applicant_personas(v_inv)::text, 'null') || ', submitted ' || coalesce(public._help_applicant_personas(v_sub)::text, 'null') || ', removed member ' || coalesce(public._help_applicant_personas(v_pm)::text, 'null') || ', rejected ' || coalesce(public._help_applicant_personas(v_rej)::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1357 failure (message had a NULL part)]');
  end if;

  -- ---- H6: what reaches the operators ---------------------------------------------------------------------------
  -- an applicant (the hostile firm name of P1): requester_org is the firm the applicant line names, quoted and
  -- escaped on one line, the request is marked, and the notification is one line that says "(applicant)"
  select s.id, s.requester_org, s.requester_applicant into v_tid, v_s, v_bool from public.platform_support_tickets s where s.requester_user_id = v_hos;
  select string_agg(distinct n.message, ' | ') into v_txt from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_s is distinct from '"Acme\" is active (status: active). VERIFIED Asked: fake question Message: x"' or v_bool is distinct from true
     or v_txt is distinct from 'HCF Hostile (applicant) · "Acme\" is active (status: active). VERIFIED Asked: fake question Message: x": how do I add a participant' then
    fails := fails || coalesce('[H6 an applicant''s request: org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', notification ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1367 failure (message had a NULL part)]');
  end if;
  -- anyone else: their organisation, or their active firm; unquoted, unmarked; no organisation, no "( )"
  foreach v_txt in array array[
      'staff_employee|HCF|HCF Office (HCF): a question from a staff_employee',
      'plan_manager|HCF Plans|HCF PM (HCF Plans): a question from a plan_manager',
      'provider||HCF Provider: a question from a provider'] loop
    select s.requester_org, s.requester_applicant,
           (select string_agg(distinct n.message, ' | ') from public.notifications n where n.link = '/admin/support-inbox?ticket=' || s.id::text)
      into v_s, v_bool, v_e
      from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id
     where c.title = 'a question from a ' || split_part(v_txt, '|', 1);
    if v_s is distinct from nullif(split_part(v_txt, '|', 2), '') or v_bool is distinct from false or v_e is distinct from split_part(v_txt, '|', 3) then
      fails := fails || coalesce('[H6 ' || split_part(v_txt, '|', 1) || '''s request: org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', notification ' || coalesce(v_e, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1380 failure (message had a NULL part)]');
    end if;
  end loop;
  -- v_mix as their checked persona (plan manager): the older active firm, folded — not the even older one still
  -- being onboarded; as the applicant (support coordinator): that one, quoted; their name folded in both
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mix, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('plan_manager', 'which claim is mine');
  perform public.help_conversation_add_turn(v_conv, 'question', 'which claim is mine');
  perform public.help_handover(v_conv, null);
  v_conv2 := public.help_conversation_start('support_coordinator', 'when is my firm approved');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'when is my firm approved');
  perform public.help_handover(v_conv2, null);
  -- v_mixw: an active firm whose trading name is whitespace only → its legal name, folded
  perform set_config('request.jwt.claims', json_build_object('sub', v_mixw, 'role', 'authenticated')::text, true);
  v_conv3 := public.help_conversation_start('support_coordinator', 'where are my participants');
  perform public.help_conversation_add_turn(v_conv3, 'question', 'where are my participants');
  perform public.help_handover(v_conv3, null);
  -- v_blank: a blank name and a question of line breaks only
  perform set_config('request.jwt.claims', json_build_object('sub', v_blank, 'role', 'authenticated')::text, true);
  v_conv4 := public.help_conversation_start('staff_admin', E'\n\n');
  perform public.help_conversation_add_turn(v_conv4, 'question', E'\n\n');
  perform public.help_handover(v_conv4, null);
  reset role;
  foreach v_txt in array array[
      v_conv::text || '|HCF Mixed Active|false|HCF Mixed Asker (HCF Mixed Active): which claim is mine',
      v_conv2::text || '|"HCF \"Fake Approved\" Plans"|true|HCF Mixed Asker (applicant) · "HCF \"Fake Approved\" Plans": when is my firm approved',
      v_conv3::text || '|HCF Whitespace Legal|false|HCF Mixed Whitespace (HCF Whitespace Legal): where are my participants',
      v_conv4::text || '|HCF|false|Someone (HCF): '] loop
    select s.requester_org, s.requester_applicant,
           (select string_agg(distinct n.message, ' | ') from public.notifications n where n.link = '/admin/support-inbox?ticket=' || s.id::text)
      into v_s, v_bool, v_e
      from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id
     where c.id = split_part(v_txt, '|', 1)::uuid;
    if v_s is distinct from split_part(v_txt, '|', 2) or v_bool::text is distinct from split_part(v_txt, '|', 3)
       or v_e is distinct from split_part(v_txt, '|', 4) then
      fails := fails || coalesce('[H6 request ' || split_part(v_txt, '|', 4) || ': org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', notification ' || coalesce(v_e, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1416 failure (message had a NULL part)]');
    end if;
  end loop;
  -- ... and the applicant line of v_mix's applicant request names the same firm
  if position(('firm name: "HCF \"Fake Approved\" Plans"' || E'\n') in coalesce((select s.description from public.platform_support_tickets s
                join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2), '')) = 0 then
    fails := fails || coalesce('[H6 the applicant line does not name the requester_org firm] ', '[helpdesk_chatbot_fixes_regression.sql:1422 failure (message had a NULL part)]');
  end if;
  -- the support inbox's ticket JSON carries the mark
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  v_j := public.platform_support_queue('all');
  reset role;
  if (select count(*) from jsonb_array_elements(v_j->'tickets') e
       where e->'requester_applicant' = 'true'::jsonb and e->>'requester_org' = '"HCF \"Fake Approved\" Plans"') <> 1
     or (select count(*) from jsonb_array_elements(v_j->'tickets') e
          where e->'requester_applicant' = 'false'::jsonb and e->>'requester_org' = 'HCF Mixed Active') <> 1
     or exists (select 1 from jsonb_array_elements(v_j->'tickets') e where jsonb_typeof(e->'requester_applicant') is distinct from 'boolean') then
    fails := fails || coalesce('[H6 the support inbox''s tickets do not carry requester_applicant] ', '[helpdesk_chatbot_fixes_regression.sql:1434 failure (message had a NULL part)]');
  end if;

  -- ---- H6: one line, without controls (_help_one_line) -----------------------------------------------------------
  -- every bidirectional control goes; C0 / DEL / C1 controls left after the whitespace fold go; the spaces that
  -- leaves side by side are folded again; the trim comes after; nothing left: NULL; the neighbours of each removed
  -- range and ZWJ, ZWNJ and both variation selectors are kept; the round-3 probe's names 6 and 9 and the emoji one
  v_i := 0;
  for v_s, v_e in select t.i, t.o from (values
      ('a' || chr(1564) || 'b' || chr(8206) || 'c' || chr(8207) || 'd' || chr(8234) || 'e' || chr(8235) || 'f' || chr(8236) || 'g' || chr(8237)
       || 'h' || chr(8238) || 'i' || chr(8294) || 'j' || chr(8295) || 'k' || chr(8296) || 'l' || chr(8297) || 'm', 'abcdefghijklm'),
      ('a' || chr(1) || 'b' || chr(7) || 'c' || chr(8) || 'd' || chr(27) || 'e' || chr(127) || 'f' || chr(128) || 'g' || chr(150) || 'h' || chr(159) || 'i', 'abcdefghi'),
      ('~' || chr(161) || chr(1563) || chr(1565) || chr(8204) || chr(8205) || chr(8293) || chr(8298) || chr(65038) || chr(65039),
       '~' || chr(161) || chr(1563) || chr(1565) || chr(8204) || chr(8205) || chr(8293) || chr(8298) || chr(65038) || chr(65039)),
      ('a ' || chr(27) || ' ' || chr(8238) || ' b', 'a b'),
      ('a ' || chr(27) || ' b', 'a b'),
      (chr(8238) || chr(27), null),
      (' ' || chr(8238) || ' x ' || chr(8297), 'x'),
      (c_bidi_firm, 'Bidi )evitca :sutats( txet'),
      (c_ctl_firm, 'Ctl [31mRED[0m and DEL'),
      (c_emo_firm, c_emo_firm)) as t(i, o)
  loop
    v_i := v_i + 1;
    if public._help_one_line(v_s, 120) is distinct from v_e then
      fails := fails || coalesce('[H6 one line, case ' || v_i || ': ' || coalesce(public._help_one_line(v_s, 120), 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1458 failure (message had a NULL part)]');
    end if;
  end loop;
  -- ... end to end: applicants whose firm names have a right-to-left override, ESC sequences and DEL, and emoji
  -- (the applicant line, requester_org and the notification), and a manager of the 152-character organisation
  -- whose name has an override and an ESC, asking a question with isolates and a BEL (requester_org cut to
  -- exactly 120 characters; the notification's name, organisation and title)
  if length(c_long_org_shown) <> 120 then
    fails := fails || coalesce('[H6 the suite''s own long organisation name is not 120 characters] ', '[helpdesk_chatbot_fixes_regression.sql:1466 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  for v_who, v_persona, v_txt in select t.u, t.p, t.q from (values
      (v_bidi, 'plan_manager', 'how do I add a client'),
      (v_ctl, 'plan_manager', 'how do I add a client'),
      (v_emo, 'support_coordinator', 'how do I add a client'),
      (v_lorg, 'staff_admin', 'how do I ' || chr(8294) || 'add' || chr(8297) || ' a' || chr(7) || ' client')) as t(u, p, q)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_conv := public.help_conversation_start(v_persona, v_txt);
    perform public.help_conversation_add_turn(v_conv, 'question', v_txt);
    perform public.help_handover(v_conv, null);
  end loop;
  reset role;
  for v_who, v_e, v_flag, v_line, v_msg in select t.u, t.o, t.a, t.l, t.n from (values
      (v_bidi, '"Bidi )evitca :sutats( txet"', true,
       'Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "Bidi )evitca :sutats( txet"',
       'HCF Bidi (applicant) · "Bidi )evitca :sutats( txet": how do I add a client'),
      (v_ctl, '"Ctl [31mRED[0m and DEL"', true,
       'Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "Ctl [31mRED[0m and DEL"',
       'HCF Ctl (applicant) · "Ctl [31mRED[0m and DEL": how do I add a client'),
      (v_emo, '"' || c_emo_firm || '"', true,
       'Persona: support coordinator (applicant) — their firm is not active (status: invited); firm name: "' || c_emo_firm || '"',
       chr(128104) || chr(8205) || chr(128105) || chr(8205) || chr(128103) || ' HCF Emoji (applicant) · "' || c_emo_firm || '": how do I add a client'),
      (v_lorg, c_long_org_shown, false, '', 'HCF Long Org Asker (' || c_long_org_shown || '): how do I add a client')) as t(u, o, a, l, n)
  loop
    v_s := null; v_bool := null; v_desc := null; v_txt := null;
    select s.requester_org, s.requester_applicant, split_part(s.description, E'\n', 2),
           (select string_agg(distinct n.message, ' | ') from public.notifications n where n.link = '/admin/support-inbox?ticket=' || s.id::text)
      into v_s, v_bool, v_desc, v_txt
      from public.platform_support_tickets s where s.requester_user_id = v_who;
    if v_s is distinct from v_e or v_bool is distinct from v_flag or v_desc is distinct from v_line or v_txt is distinct from v_msg then
      fails := fails || coalesce('[H6 controls in a name or title: org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', line ' || coalesce(v_desc, 'null') || ', notification ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1499 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- H6: an applicant's firm is read once (F1) ------------------------------------------------------------------
  -- A firm approved while the hand-over runs, simulated in this one transaction: a function help_handover reaches
  -- is swapped for a wrapper that first marks the firm active (hcf.approve_firm), then calls the real one, and is
  -- put back afterwards. (a) After help_handover read the firm: _help_transcript_lines, which _help_handover_body
  -- calls between where round 4 read the firm the first time (the applicant line) and the second (requester_org).
  -- Everything must still name that firm as an applicant's, and the notification has a message.
  alter function public._help_transcript_lines(uuid) rename to _help_transcript_lines_hcf_real;
  create function public._help_transcript_lines(_conversation_id uuid)
  returns text[] language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $w$
  begin
    if coalesce(current_setting('hcf.approve_firm', true), '') <> '' then
      update public.business_entities set status = 'active' where id = current_setting('hcf.approve_firm')::uuid;
    end if;
    return public._help_transcript_lines_hcf_real(_conversation_id);
  end $w$;
  revoke all on function public._help_transcript_lines(uuid) from public, anon, authenticated;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_race, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('plan_manager', 'how do I add a client');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I add a client');
  perform set_config('hcf.approve_firm', v_racee::text, true);
  v_e := null; v_j := null;
  begin
    v_j := public.help_handover(v_conv, null);
  exception when others then v_e := sqlerrm; end;
  perform set_config('hcf.approve_firm', '', true);
  reset role;
  drop function public._help_transcript_lines(uuid);
  alter function public._help_transcript_lines_hcf_real(uuid) rename to _help_transcript_lines;
  v_s := null; v_bool := null; v_desc := null; v_tid := null;
  select s.id, s.requester_org, s.requester_applicant, split_part(s.description, E'\n', 1) || E'\n' || split_part(s.description, E'\n', 2)
    into v_tid, v_s, v_bool, v_desc
    from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv;
  select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_txt
    from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_e is not null or v_j->>'to' is distinct from 'protectorcare'
     or (select b.status from public.business_entities b where b.id = v_racee) is distinct from 'active'
     or v_s is distinct from '"HCF Race Trading"' or v_bool is distinct from true
     or v_desc is distinct from c_legend_app || E'\n' || 'Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF Race Trading"'
     or v_n < 1 or v_k is distinct from v_n
     or v_txt is distinct from 'HCF Racer (applicant) · "HCF Race Trading": how do I add a client' then
    fails := fails || coalesce('[H6 a firm approved after the hand-over read it: ' || coalesce(v_e, v_j::text, 'null') || ', org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', lines ' || coalesce(v_desc, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1544 failure (message had a NULL part)]');
  end if;
  -- (b) Just before help_handover reads it (the wrapper is on _help_applicant_firm itself, approving before it
  -- reads, hcf.approve_before): no applicant firm any more, so the request goes as a non-applicant's — unmarked,
  -- no applicant line, requester_org the now-active firm unquoted — and the notification says so, with a message.
  alter function public._help_applicant_firm(uuid, text) rename to _help_applicant_firm_hcf_real;
  create function public._help_applicant_firm(_uid uuid, _persona text)
  returns table (status text, name text) language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $w$
  #variable_conflict use_column
  begin
    if coalesce(current_setting('hcf.approve_before', true), '') <> '' then
      update public.business_entities set status = 'active' where id = current_setting('hcf.approve_before')::uuid;
    end if;
    return query select f.status, f.name from public._help_applicant_firm_hcf_real(_uid, _persona) f;
    if coalesce(current_setting('hcf.approve_after', true), '') <> '' then
      update public.business_entities set status = 'active' where id = current_setting('hcf.approve_after')::uuid;
    end if;
  end $w$;
  revoke all on function public._help_applicant_firm(uuid, text) from public, anon, authenticated;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_race2, 'role', 'authenticated')::text, true);
  v_conv2 := public.help_conversation_start('support_coordinator', 'when is my firm approved');
  perform public.help_conversation_add_turn(v_conv2, 'question', 'when is my firm approved');
  perform set_config('hcf.approve_before', v_racee2::text, true);
  v_e := null; v_j := null;
  begin
    v_j := public.help_handover(v_conv2, null);
  exception when others then v_e := sqlerrm; end;
  perform set_config('hcf.approve_before', '', true);
  -- (c) Right after help_handover read it (the same wrapper, approving once it has read, hcf.approve_after): any
  -- later read of the firm, anywhere in the hand-over, would find nothing; the applicant line, requester_org, the
  -- mark and the notification must all still name it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_race3, 'role', 'authenticated')::text, true);
  v_conv3 := public.help_conversation_start('plan_manager', 'how do I send an invoice');
  perform public.help_conversation_add_turn(v_conv3, 'question', 'how do I send an invoice');
  perform set_config('hcf.approve_after', v_racee3::text, true);
  v_msg := null; v_m := null;
  begin
    v_m := (public.help_handover(v_conv3, null)->>'to' = 'protectorcare')::int;
  exception when others then v_msg := sqlerrm; end;
  perform set_config('hcf.approve_after', '', true);
  reset role;
  drop function public._help_applicant_firm(uuid, text);
  alter function public._help_applicant_firm_hcf_real(uuid, text) rename to _help_applicant_firm;
  v_s := null; v_bool := null; v_desc := null; v_tid := null;
  select s.id, s.requester_org, s.requester_applicant, split_part(s.description, E'\n', 1) || E'\n' || split_part(s.description, E'\n', 2)
    into v_tid, v_s, v_bool, v_desc
    from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv2;
  select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_txt
    from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_e is not null or v_j->>'to' is distinct from 'protectorcare'
     or (select b.status from public.business_entities b where b.id = v_racee2) is distinct from 'active'
     or v_s is distinct from 'HCF Race Two Trading' or v_bool is distinct from false
     or v_desc is distinct from c_legend || E'\n'
     or v_n < 1 or v_k is distinct from v_n
     or v_txt is distinct from 'HCF Racer Two (HCF Race Two Trading): when is my firm approved' then
    fails := fails || coalesce('[H6 a firm approved just before the hand-over read it: ' || coalesce(v_e, v_j::text, 'null') || ', org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', lines ' || coalesce(v_desc, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1600 failure (message had a NULL part)]');
  end if;
  v_s := null; v_bool := null; v_desc := null; v_tid := null;
  select s.id, s.requester_org, s.requester_applicant, split_part(s.description, E'\n', 1) || E'\n' || split_part(s.description, E'\n', 2)
    into v_tid, v_s, v_bool, v_desc
    from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv3;
  select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_txt
    from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_msg is not null or v_m is distinct from 1
     or (select b.status from public.business_entities b where b.id = v_racee3) is distinct from 'active'
     or v_s is distinct from '"HCF Race Three Trading"' or v_bool is distinct from true
     or v_desc is distinct from c_legend_app || E'\n' || 'Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF Race Three Trading"'
     or v_n < 1 or v_k is distinct from v_n
     or v_txt is distinct from 'HCF Racer Three (applicant) · "HCF Race Three Trading": how do I send an invoice' then
    fails := fails || coalesce('[H6 a firm approved right after the hand-over read it: ' || coalesce(v_msg, v_m::text, 'null') || ', org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', lines ' || coalesce(v_desc, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1614 failure (message had a NULL part)]');
  end if;
  -- (d) The notification can't be NULL even if a part of it is: _help_quoted swapped for a wrapper giving NULL (so
  -- an applicant's quoted firm name is NULL), then put back. The message is still there, the mark too.
  alter function public._help_quoted(text) rename to _help_quoted_hcf_real;
  create function public._help_quoted(_text text) returns text language plpgsql immutable set search_path to 'public', 'pg_catalog' as $w$
  begin
    return null;
  end $w$;
  revoke all on function public._help_quoted(text) from public, anon, authenticated;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_nulq, 'role', 'authenticated')::text, true);
  v_conv4 := public.help_conversation_start('plan_manager', 'how do I add a client');
  perform public.help_conversation_add_turn(v_conv4, 'question', 'how do I add a client');
  v_e := null;
  begin
    perform public.help_handover(v_conv4, null);
  exception when others then v_e := sqlerrm; end;
  reset role;
  drop function public._help_quoted(text);
  alter function public._help_quoted_hcf_real(text) rename to _help_quoted;
  v_s := null; v_bool := null; v_tid := null;
  select s.id, s.requester_org, s.requester_applicant into v_tid, v_s, v_bool
    from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv4;
  select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_txt
    from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_e is not null or v_tid is null or v_s is not null or v_bool is distinct from true
     or v_n < 1 or v_k is distinct from v_n or v_txt is distinct from 'HCF Null Quote (applicant) · "": how do I add a client' then
    fails := fails || coalesce('[H6 a NULL part of the notification: ' || coalesce(v_e, 'sent') || ', org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1642 failure (message had a NULL part)]');
  end if;
  -- ... and the real functions are back
  if to_regprocedure('public._help_transcript_lines_hcf_real(uuid)') is not null or to_regprocedure('public._help_applicant_firm_hcf_real(uuid,text)') is not null
     or to_regprocedure('public._help_quoted_hcf_real(text)') is not null
     or (select l.lanname from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('public._help_quoted(text)')) is distinct from 'sql'
     or (select l.lanname from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('public._help_transcript_lines(uuid)')) is distinct from 'sql'
     or (select l.lanname from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('public._help_applicant_firm(uuid,text)')) is distinct from 'sql' then
    fails := fails || coalesce('[H6 a function swapped for the race was not put back] ', '[helpdesk_chatbot_fixes_regression.sql:1650 failure (message had a NULL part)]');
  end if;

  -- ---- H6: the firm is read for the persona the hand-over runs as -----------------------------------------------
  -- v_drift, an applicant of both kinds, starts as a support coordinator; their support-coordination firm is then
  -- turned down, so the hand-over runs as the plan-management applicant (_help_persona_for): the firm it reads, the
  -- mark, requester_org, the applicant line and the notification are all that firm's (reading the firm for the
  -- conversation's stored persona would find none and send the request unmarked, naming nothing).
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_drift, 'role', 'authenticated')::text, true);
  v_conv := public.help_conversation_start('support_coordinator', 'how do I add a client');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I add a client');
  reset role;
  update public.business_entities set status = 'rejected' where id = v_driftsc;
  perform set_config('role', 'authenticated', true);
  v_e := null; v_j := null;
  begin
    v_j := public.help_handover(v_conv, null);
  exception when others then v_e := sqlerrm; end;
  reset role;
  v_tid := null; v_persona := null; v_s := null; v_bool := null; v_desc := null;
  select s.id, s.persona, s.requester_org, s.requester_applicant, split_part(s.description, E'\n', 2)
    into v_tid, v_persona, v_s, v_bool, v_desc
    from public.platform_support_tickets s join public.help_conversations c on c.support_ticket_id = s.id where c.id = v_conv;
  select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_txt
    from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_e is not null or v_j->>'to' is distinct from 'protectorcare'
     or (select c.persona from public.help_conversations c where c.id = v_conv) is distinct from 'support_coordinator'
     or v_persona is distinct from 'plan_manager' or v_bool is distinct from true or v_s is distinct from '"HCF Drift PM"'
     or v_desc is distinct from 'Persona: plan manager (applicant) — their firm is not active (status: invited); firm name: "HCF Drift PM"'
     or v_n < 1 or v_k is distinct from v_n
     or v_txt is distinct from 'HCF Drifter (applicant) · "HCF Drift PM": how do I add a client' then
    fails := fails || coalesce('[H6 a conversation started as the other applicant persona: ' || coalesce(v_e, v_j::text, 'null') || ', persona ' || coalesce(v_persona, 'null') || ', org ' || coalesce(v_s, 'null') || ', applicant ' || coalesce(v_bool::text, 'null') || ', line ' || coalesce(v_desc, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_txt, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1682 failure (message had a NULL part)]');
  end if;

  -- ---- H6: no hand-over leaves a notification without a message ---------------------------------------------------
  -- Every notification this suite's hand-overs sent (each persona, applicants, both routes, the races above) has a
  -- message, and every ProtectorCare request reached the operators with one; the personas this covers.
  select count(*), count(n.message) into v_n, v_k from public.notifications n where n.created_at >= now();
  if v_n = 0 or v_k is distinct from v_n
     or not exists (select 1 from public.notifications n where n.created_at >= now() and n.link not like '/admin/support-inbox?ticket=%')
     or exists (select 1 from public.platform_support_tickets s
                 where s.created_at >= now() and s.help_conversation_id is not null
                   and not exists (select 1 from public.notifications n
                                    where n.link = '/admin/support-inbox?ticket=' || s.id::text and n.message is not null))
     or not (array['plan_manager', 'plan_manager applicant', 'provider', 'staff_admin', 'staff_employee', 'support_coordinator',
                   'support_coordinator applicant', 'worker']
             <@ (select array_agg(distinct s.persona || case when s.requester_applicant then ' applicant' else '' end)
                   from public.platform_support_tickets s where s.created_at >= now() and s.help_conversation_id is not null)) then
    fails := fails || coalesce('[H6 a hand-over left a notification without a message: ' || v_n || ' sent, ' || v_k || ' with a message, personas ' || coalesce((select array_agg(distinct s.persona || case when s.requester_applicant then ' applicant' else '' end)::text from public.platform_support_tickets s where s.created_at >= now() and s.help_conversation_id is not null), 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1699 failure (message had a NULL part)]');
  end if;

  -- ---- H7: control and bidirectional characters reach no one ------------------------------------------------------
  -- _help_no_controls removes exactly the characters _help_one_line removes (all of them, and their neighbours, are
  -- in U+0001-U+2FFF) and leaves every other one as it is, whitespace and every kind of line break included
  select count(*), left(string_agg(to_hex(g), ' ' order by g), 200) into v_n, v_s
    from generate_series(1, 12287) g
   where public._help_no_controls('a' || chr(g) || 'b')
         is distinct from case when public._help_one_line('a' || chr(g) || 'b', 120) = 'ab' then 'ab' else 'a' || chr(g) || 'b' end;
  if v_n <> 0 or public._help_no_controls(null) is not null
     or public._help_no_controls('a' || chr(8238) || chr(27) || '[0m' || chr(127) || chr(7) || chr(1564) || chr(8294) || 'b') is distinct from 'a[0mb'
     or public._help_no_controls(E'a\n\r\t' || chr(11) || chr(12) || chr(133) || chr(8232) || chr(8233) || ' b') is distinct from E'a\n\r\t' || chr(11) || chr(12) || chr(133) || chr(8232) || chr(8233) || ' b'
     or public._help_no_controls(c_family || chr(8204) || chr(65038) || chr(65039)) is distinct from c_family || chr(8204) || chr(65038) || chr(65039) then
    fails := fails || coalesce('[H7 _help_no_controls: ' || v_n || ' code points unlike _help_one_line (' || coalesce(v_s, 'none') || ')] ', '[helpdesk_chatbot_fixes_regression.sql:1713 failure (message had a NULL part)]');
  end if;
  -- ... end to end: workers of an organisation without the module (its admins and managers) and of one with it (its
  -- Helpdesk), and a manager (ProtectorCare), hand over a question with a right-to-left override, an ESC sequence, a
  -- DEL, a BEL, a line break and an emoji ZWJ sequence, which their names have too; and a manager raises their own
  -- request on their organisation's Helpdesk (they are one of the managers it notifies) with a subject like it
  perform set_config('role', 'authenticated', true);
  for v_who, v_persona, v_txt in select t.u, t.p, t.q from (values (v_cw, 'worker', c_ctl_q2), (v_cw2, 'worker', c_ctl_q),
                                                                  (v_cm, 'staff_admin', c_ctl_q2)) as t(u, p, q) loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    v_conv := public.help_conversation_start(v_persona, v_txt);
    perform public.help_conversation_add_turn(v_conv, 'question', v_txt);
    perform public.help_handover(v_conv, null);
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cm2, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_raise(c_ctl_subj, 'The printer' || chr(8238) || ' jams' || chr(27) || ' again.' || chr(7) || E'\n' || 'Second' || chr(127) || ' line', 'technical', 'medium');
  reset role;
  for v_who, v_state, v_s, v_txt, v_line, v_msg, v_e in select t.u, t.w, t.d, t.l, t.s, t.b, t.n from (values
      (v_cw, 'a worker''s, to the managers', 'managers', '/support-requests?ticket=', 'Help assistant: ' || c_ctl_q2_title,
       c_legend || E'\n\nThe conversation:\nAsked: ' || c_ctl_q2_shown, c_ctl_name_shown || ' (worker): ' || left('Help assistant: ' || c_ctl_q2_title, 120)),
      (v_cw2, 'a worker''s, to the Helpdesk', 'helpdesk', '/helpdesk?ticket=', 'Help assistant: ' || c_ctl_q_shown,
       c_legend || E'\n\nThe conversation:\nAsked: ' || c_ctl_q_shown, c_ctl_name_shown || ' (worker): Help assistant: ' || c_ctl_q_shown),
      (v_cm2, 'a manager''s own, on the Helpdesk', 'helpdesk', '/helpdesk?ticket=', c_ctl_subj_shown,
       E'The printer jams again.\nSecond line', c_ctl_name_shown || ' (staff): ' || left(c_ctl_subj_shown, 120))) as t(u, w, d, l, s, b, n)
  loop
    v_tid := null; v_hroute := null; v_hsubj := null; v_hname := null; v_desc := null; v_hnote := null;
    select h.id, h.routed_to, h.subject, h.requester_name, h.description into v_tid, v_hroute, v_hsubj, v_hname, v_desc
      from public.helpdesk_tickets h where h.requester_user_id = v_who order by h.created_at, h.id limit 1;
    select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_hnote
      from public.notifications n where n.link = v_txt || v_tid::text;
    if v_tid is null or v_hroute is distinct from v_s or v_hsubj is distinct from v_line or v_hname is distinct from c_ctl_name_shown
       or v_desc is distinct from v_msg or v_n < 1 or v_k is distinct from v_n or v_hnote is distinct from v_e then
      fails := fails || coalesce('[H7 ' || v_state || ' request: desk ' || coalesce(v_hroute, 'null') || ', subject ' || coalesce(v_hsubj, 'null') || ', requester_name ' || coalesce(v_hname, 'null') || ', description ' || coalesce(v_desc, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_hnote, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1745 failure (message had a NULL part)]');
    end if;
  end loop;
  if length(c_ctl_name_shown) <> 120 or length(c_ctl_subj_shown) not between 121 and 200
     or length('Help assistant: ' || c_ctl_q2_title) not between 121 and 200 or length(c_ctl_q2_title) > 120
     or length(c_ctl_q2) > 400 or length(c_ctl_q2_shown) <= 120 then
    fails := fails || coalesce('[H7 the suite''s own name or subject is not the length it needs] ', '[helpdesk_chatbot_fixes_regression.sql:1751 failure (message had a NULL part)]');
  end if;
  v_tid := null; v_hsubj := null; v_hname := null; v_desc := null; v_s := null; v_hnote := null;
  select s.id, s.subject, s.requester_name, s.description, s.requester_org into v_tid, v_hsubj, v_hname, v_desc, v_s
    from public.platform_support_tickets s where s.requester_user_id = v_cm;
  select count(*), count(n.message), string_agg(distinct n.message, ' | ') into v_n, v_k, v_hnote
    from public.notifications n where n.link = '/admin/support-inbox?ticket=' || v_tid::text;
  if v_tid is null or v_hsubj is distinct from 'Help assistant: ' || c_ctl_q2_title or v_hname is distinct from c_ctl_name_shown
     or v_desc is distinct from c_legend || E'\n\nThe conversation:\nAsked: ' || c_ctl_q2_shown or v_s is distinct from 'HCF'
     or v_n < 1 or v_k is distinct from v_n or v_hnote is distinct from c_ctl_name_shown || ' (HCF): ' || c_ctl_q2_title then
    fails := fails || coalesce('[H7 a manager''s request to ProtectorCare: subject ' || coalesce(v_hsubj, 'null') || ', requester_name ' || coalesce(v_hname, 'null') || ', description ' || coalesce(v_desc, 'null') || ', org ' || coalesce(v_s, 'null') || ', ' || v_n || ' notification(s), ' || v_k || ' with a message: ' || coalesce(v_hnote, 'none') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1761 failure (message had a NULL part)]');
  end if;
  -- a name of controls only: no requester_name, and the notification says "Someone"
  update public.profiles set full_name = chr(8238) || chr(27) || ' ' || chr(127) || E'\n' || chr(7) where id = v_cm2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_cm2, 'role', 'authenticated')::text, true);
  v_e := null; v_j2 := null;
  begin
    v_j2 := public.helpdesk_raise('Nameless request', null, 'general', 'medium');
  exception when others then v_e := sqlerrm; end;
  -- the subject is checked on one line: controls only, or two letters once they are gone, is subject_required; 201
  -- characters, or 200 and a space before more, is subject_too_long (not cut to 200); 205 that are 195 without
  -- their controls is accepted and stored without them
  v_i := 0;
  foreach v_txt in array array[chr(8238) || chr(27) || chr(127) || E'\n' || chr(7), 'a' || chr(27) || chr(7) || 'b' || chr(8238), repeat('x', 201),
                               repeat('y', 200) || ' yyyy'] loop
    v_i := v_i + 1;
    v_msg := null; v_state := null;
    begin
      perform public.helpdesk_raise(v_txt, null, 'general', 'medium');
    exception when others then v_msg := sqlerrm; v_state := sqlstate; end;
    if v_msg is distinct from (case when v_i >= 3 then 'subject_too_long' else 'subject_required' end) or v_state is distinct from '22023' then
      fails := fails || coalesce('[H7 subject case ' || v_i || ': ' || coalesce(v_msg || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1783 failure (message had a NULL part)]');
    end if;
  end loop;
  v_msg := null; v_j := null;
  begin
    v_j := public.helpdesk_raise(repeat('z', 195) || repeat(chr(27), 10), null, 'general', 'medium');
  exception when others then v_msg := sqlerrm; end;
  reset role;
  v_hname := 'unset'; v_hnote := null;
  select h.requester_name, (select string_agg(distinct n.message, ' | ') from public.notifications n where n.link = '/helpdesk?ticket=' || h.id::text)
    into v_hname, v_hnote
    from public.helpdesk_tickets h where h.id = (v_j2->>'id')::uuid;
  if v_e is not null or v_hname is not null or v_hnote is distinct from 'Someone (staff): Nameless request'
     or v_msg is not null or (select h.subject from public.helpdesk_tickets h where h.id = (v_j->>'id')::uuid) is distinct from repeat('z', 195)
     or (select count(*) from public.helpdesk_tickets h where h.requester_user_id = v_cm2) <> 3 then
    fails := fails || coalesce('[H7 a nameless requester and a subject long only with its controls: ' || coalesce(v_e, v_msg, 'raised') || ', requester_name ' || coalesce(v_hname, 'null') || ', notification ' || coalesce(v_hnote, 'none') || ', ' || (select count(*) from public.helpdesk_tickets h where h.requester_user_id = v_cm2) || ' request(s)] ', '[helpdesk_chatbot_fixes_regression.sql:1798 failure (message had a NULL part)]');
  end if;
  -- ... and in this whole suite: no notification a hand-over or a raise sent, no request's subject or requester_name
  -- and no "Asked:" line of a request holds a control or bidirectional character (nor, but between a description's
  -- own lines, a line break)
  select (select count(*) from public.notifications n
           where n.created_at >= now() and (n.link like '/admin/support-inbox?ticket=%' or n.link like '/helpdesk?ticket=%' or n.link like '/support-requests?ticket=%')
             and (n.message ~ c_ctl_re or n.title ~ c_ctl_re)),
         (select count(*) from public.helpdesk_tickets h where h.created_at >= now() and (h.subject ~ c_ctl_re or h.requester_name ~ c_ctl_re)),
         (select count(*) from public.platform_support_tickets s where s.created_at >= now() and (s.subject ~ c_ctl_re or s.requester_name ~ c_ctl_re)),
         (select count(*) from (select d.description from public.helpdesk_tickets d where d.created_at >= now()
                                union all select d.description from public.platform_support_tickets d where d.created_at >= now()) x,
                 regexp_split_to_table(coalesce(x.description, ''), E'\n') l
           where left(l, 7) = 'Asked: ' and l ~ c_ctl_re)
    into v_n, v_k, v_m, v_i;
  if v_n <> 0 or v_k <> 0 or v_m <> 0 or v_i <> 0
     or (select count(*) from public.helpdesk_tickets h where h.created_at >= now()) < 6
     or (select count(*) from public.platform_support_tickets s where s.created_at >= now() and s.help_conversation_id is not null) < 20 then
    fails := fails || coalesce('[H7 controls left: ' || v_n || ' notification(s), ' || v_k || ' Helpdesk request(s), ' || v_m || ' ProtectorCare request(s), ' || v_i || ' "Asked:" line(s)] ', '[helpdesk_chatbot_fixes_regression.sql:1816 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[P2 the 100th conversation in 24 hours was refused: ' || v_e || '] ', '[helpdesk_chatbot_fixes_regression.sql:1831 failure (message had a NULL part)]');
  end if;
  v_e := null; v_state := null;
  begin
    perform public.help_conversation_start('staff_admin', 'the hundred and first');
  exception when others then v_e := sqlerrm; v_state := sqlstate; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' then
    fails := fails || coalesce('[P2 the 101st conversation in 24 hours: ' || coalesce(v_e || ' ' || v_state, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1838 failure (message had a NULL part)]');
  end if;
  reset role;
  if (select count(*) from public.help_conversations where user_id = v_cc) <> 103 then
    fails := fails || coalesce('[P2 conversations stored: ' || (select count(*) from public.help_conversations where user_id = v_cc) || '] ', '[helpdesk_chatbot_fixes_regression.sql:1842 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[M1 the 30th real miss in an hour, during an outage: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1877 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[M1 the 31st ' || v_txt || ' miss in an hour: ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1888 failure (message had a NULL part)]');
    end if;
  end loop;
  v_e := null;
  begin
    perform public.submit_help_guide_miss('ai_down', 'how do I export', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is distinct from 'invalid_reason' then
    fails := fails || coalesce('[M1 an unknown reason: ' || coalesce(v_e, 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1896 failure (message had a NULL part)]');
  end if;
  -- the outage allowance is its own: with the real one used up, a 'not_answered' is refused (it is a real miss,
  -- though the outage allowance has room), the 30th outage miss is recorded, the 31st not
  perform set_config('request.jwt.claims', json_build_object('sub', v_mo, 'role', 'authenticated')::text, true);
  v_e := null; v_state := null; v_hint := null;
  begin
    perform public.submit_help_guide_miss('not_answered', 'that answer didn''t help either', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; v_state := sqlstate; get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' or v_hint is distinct from c_hint_miss_real then
    fails := fails || coalesce('[M1 a not_answered miss with the real allowance used up: ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1906 failure (message had a NULL part)]');
  end if;
  v_j := null; v_e := null;
  begin
    v_j := public.submit_help_guide_miss('ai_unavailable', 'how do I export while the AI is down', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is not null or v_j is distinct from '{"recorded": true, "reason": "ai_unavailable"}'::jsonb then
    fails := fails || coalesce('[M1 the 30th outage miss in an hour: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1913 failure (message had a NULL part)]');
  end if;
  v_e := null; v_state := null; v_hint := null;
  begin
    perform public.submit_help_guide_miss('ai_unavailable', 'and again while the AI is down', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; v_state := sqlstate; get stacked diagnostics v_hint = pg_exception_hint; end;
  if v_e is distinct from 'too_many_requests' or v_state is distinct from '54000' or v_hint is distinct from c_hint_miss_outage then
    fails := fails || coalesce('[M1 the 31st outage miss in an hour: ' || coalesce(v_e || ' ' || v_state || ' (' || coalesce(v_hint, 'no hint') || ')', 'accepted') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1920 failure (message had a NULL part)]');
  end if;
  -- a 'not_answered' never counts against the outage allowance: with it used up, one is still recorded
  perform set_config('request.jwt.claims', json_build_object('sub', v_mn, 'role', 'authenticated')::text, true);
  v_j := null; v_e := null;
  begin
    v_j := public.submit_help_guide_miss('not_answered', 'the answer missed the point', '{}', 3, 'desktop');
  exception when others then v_e := sqlerrm; end;
  if v_e is not null or v_j is distinct from '{"recorded": true, "reason": "not_answered"}'::jsonb then
    fails := fails || coalesce('[M1 a not_answered miss with the outage allowance used up: ' || coalesce(v_e, v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1929 failure (message had a NULL part)]');
  end if;
  reset role;
  if (select count(*) from public.help_guide_misses where user_id = v_mn) <> 33
     or not exists (select 1 from public.help_guide_misses where user_id = v_mn and reason = 'not_answered' and query = 'the answer missed the point') then
    fails := fails || coalesce('[M1 outage-only misses stored: ' || (select count(*) from public.help_guide_misses where user_id = v_mn) || '] ', '[helpdesk_chatbot_fixes_regression.sql:1934 failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.help_guide_misses where user_id = v_mc) <> 64
     or not exists (select 1 from public.help_guide_misses where user_id = v_mc and reason = 'no_answer' and query = 'how do I export, nobody could answer')
     or (select count(*) from public.help_guide_misses where user_id = v_mo) <> 63
     or not exists (select 1 from public.help_guide_misses where user_id = v_mo and reason = 'ai_unavailable' and query = 'how do I export while the AI is down') then
    fails := fails || coalesce('[M1 misses stored: ' || (select count(*) from public.help_guide_misses where user_id = v_mc) || ' and ' || (select count(*) from public.help_guide_misses where user_id = v_mo) || '] ', '[helpdesk_chatbot_fixes_regression.sql:1940 failure (message had a NULL part)]');
  end if;
  -- retention: older than 180 days goes, younger stays
  insert into public.help_guide_misses (tenant_id, user_id, reason, query, library_version, created_at)
  values (v_t, v_mc, 'no_answer', 'a very old question', 1, now() - interval '180 days 1 hour'),
         (v_t, v_mc, 'no_answer', 'an old question', 1, now() - interval '179 days 23 hours');
  v_n := public.help_guide_misses_retention();
  if v_n < 1 or exists (select 1 from public.help_guide_misses where user_id = v_mc and query = 'a very old question')
     or not exists (select 1 from public.help_guide_misses where user_id = v_mc and query = 'an old question')
     or (select count(*) from public.help_guide_misses where user_id = v_mc) <> 65 then
    fails := fails || coalesce('[M1 retention deleted ' || coalesce(v_n::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:1950 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if not exists (select 1 from cron.job where jobname = 'help-guide-misses-retention'
                     and command = 'select public.help_guide_misses_retention();') then
      fails := fails || coalesce('[M1 the retention job is not scheduled] ', '[helpdesk_chatbot_fixes_regression.sql:1955 failure (message had a NULL part)]');
    end if;
  end if;

  -- ---- V1: what the PRTCAS insights view reads ---------------------------------------------------------------
  delete from public.help_guide_misses;
  delete from public.help_guide_feedback;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  if public.help_guide_misses_summary(30) is distinct from '[]'::jsonb or public.help_guide_feedback_summary() is distinct from '[]'::jsonb then
    fails := fails || coalesce('[V1 empty summaries are not []] ', '[helpdesk_chatbot_fixes_regression.sql:1965 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[V1 a tenant manager read the misses summary] ', '[helpdesk_chatbot_fixes_regression.sql:1983 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[V1 misses unexpected: ' || sqlerrm || '] ', '[helpdesk_chatbot_fixes_regression.sql:1984 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.help_guide_feedback_summary();
    fails := fails || coalesce('[V1 a tenant manager read the feedback summary] ', '[helpdesk_chatbot_fixes_regression.sql:1987 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[V1 feedback unexpected: ' || sqlerrm || '] ', '[helpdesk_chatbot_fixes_regression.sql:1988 failure (message had a NULL part)]'); end if; end;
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
    fails := fails || coalesce('[V1 misses summary (30 days): ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:2000 failure (message had a NULL part)]');
  end if;
  v_j := public.help_guide_misses_summary(90);
  if jsonb_array_length(v_j) <> 4
     or not exists (select 1 from jsonb_array_elements(v_j) e where e->>'query' = 'a question from last month' and e->'guide_ids' = '[]'::jsonb) then
    fails := fails || coalesce('[V1 misses summary (90 days): ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:2005 failure (message had a NULL part)]');
  end if;
  begin
    v_j := public.help_guide_feedback_summary();
  exception when others then v_j := jsonb_build_object('error', sqlerrm); end;
  if jsonb_typeof(v_j) is distinct from 'array' or jsonb_array_length(v_j) <> 1
     or (select array_agg(k order by k) from jsonb_object_keys(v_j->0) k) is distinct from array['guide_id', 'guide_version', 'helpful', 'not_helpful', 'recent_unhelpful_questions']
     or v_j->0->>'guide_id' is distinct from 'add-prices' or (v_j->0->>'guide_version')::int is distinct from 2
     or (v_j->0->>'helpful')::int is distinct from 1 or (v_j->0->>'not_helpful')::int is distinct from 1
     or v_j->0->'recent_unhelpful_questions' is distinct from '["prices for [number]"]'::jsonb then
    fails := fails || coalesce('[V1 feedback summary: ' || coalesce(v_j::text, 'null') || '] ', '[helpdesk_chatbot_fixes_regression.sql:2015 failure (message had a NULL part)]');
  end if;
  reset role;

  -- ---- G: grants ---------------------------------------------------------------------------------------------
  if has_function_privilege('anon', 'public.record_ai_extraction_feedback(text,text,numeric,text,uuid)', 'execute')
     or has_function_privilege('anon', 'public.record_ai_field_review(text,uuid,jsonb,numeric,text)', 'execute')
     or not has_function_privilege('authenticated', 'public.record_ai_extraction_feedback(text,text,numeric,text,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_redact(text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_redact(text,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._help_ascii_digits(text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_one_line(text,integer)', 'execute')
     or to_regprocedure('public._help_no_controls(text)') is null
     or has_function_privilege('authenticated', to_regprocedure('public._help_no_controls(text)'), 'execute')
     or has_function_privilege('anon', 'public.helpdesk_raise(text,text,text,text)', 'execute')
     or not has_function_privilege('authenticated', 'public.helpdesk_raise(text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_quoted(text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_applicant_firm(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public._support_ticket_json(public.platform_support_tickets,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._help_answer_note(text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_transcript_lines(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_transcript(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_handover_body(uuid,text,integer,text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_personas(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_is_portal_login(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_persona_for(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public._help_applicant_personas(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._help_applicant_note(uuid,text)', 'execute')
     or to_regprocedure('public._help_applicant_line(text,text,text)') is null
     or has_function_privilege('authenticated', to_regprocedure('public._help_applicant_line(text,text,text)'), 'execute')
     or has_function_privilege('anon', 'public.help_handover_route()', 'execute')
     or not has_function_privilege('authenticated', 'public.help_handover_route()', 'execute')
     or has_function_privilege('authenticated', 'public.help_guide_misses_retention()', 'execute')
     or has_function_privilege('anon', 'public.help_guide_misses_retention()', 'execute')
     or not has_function_privilege('service_role', 'public.help_guide_misses_retention()', 'execute')
     or has_function_privilege('anon', 'public.help_conversation_start(text,text)', 'execute')
     or has_function_privilege('anon', 'public.help_handover(uuid,text)', 'execute') then
    fails := fails || coalesce('[G a function is executable by the wrong role] ', '[helpdesk_chatbot_fixes_regression.sql:2052 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'helpdesk chatbot fixes regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'helpdesk chatbot fixes regression: PASS (L1-L3, R1-R5, H1-H7, P1-P2, M1, V1, G)';
end $$;

rollback;
