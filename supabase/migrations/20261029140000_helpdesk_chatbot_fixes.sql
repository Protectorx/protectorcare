-- Help assistant fixes (task #7, audit 2026-10-29): the database half.
--
-- 1. Who writes the AI learning ledger, and what it keeps (SEC-2, TC-03). The rejected / corrected notes in
--    ai_extraction_feedback and the per-field corrections in ai_field_corrections become prompt text: the
--    "people said these answers didn't help" signal of help_answer and the "learn from past corrections" hints
--    of the other AI flows. Until now any login with an organisation could write them through
--    record_ai_extraction_feedback / record_ai_field_review: a worker or a family / portal login could put
--    text into the prompts of colleagues' AI calls. Now only organisation staff (is_tenant_staff: admins
--    and managers) write them. The one other writer the app has is a worker's own expense claim
--    (WorkerExpensesTab records whether the receipt-scan pre-fill was kept or corrected): it is still
--    counted, but without free text, so nothing a worker types reaches a prompt. Everyone else is refused
--    with 'staff_only'. Read-only auditors are refused first, with the same message the table's auditor
--    write block gives. record_sc_reasoning_feedback is unchanged: it is already limited to the
--    recommendation's own coordinator, its entity's members and the tenant's staff.
--    help_answer notes keep ONLY the screen ids the verdict was about ("→ fleet, shifts"), which is all the
--    help assistant learns from (fetchHelpAnswerRejections → helpFeedbackSignal reads the ids after the last
--    "→"). The question the browser sends with them ("<question> → <screen ids>") is dropped: every member
--    of the organisation, workers included, can read ledger rows (aief_staff_read, ai_extraction_stats'
--    recent_corrections), while help conversations are their asker's own. Rows already stored are reduced
--    the same way below.
--
-- 2. One redactor for every help writer (TC-05). _help_redact is the only server-side copy of the help
--    assistant's personal-data scrubber, rule for rule the same as supabase/functions/_shared/pii-redact.ts
--    (pinned on both sides with the same samples): e-mail addresses, accented and non-Latin ones too →
--    [email]; dates — numeric, written (12 Mar 80, 12-Mar-1980, 12Mar1980, March 12, 1980) and 6-8 bare digits
--    after a date-of-birth word — → [date]; phone, NDIS, Medicare, TFN and long account numbers → [number];
--    BSBs → [bsb]; digits after an account / acc / BSB keyword → [account]. Names and street addresses can't be told apart from
--    ordinary words by a pattern, so they are not redacted; the assistant tells people not to type them.
--    Both run the rules on the same form of the text, so they agree on every input, not just on rule text:
--    Unicode NFKC (fullwidth digits, letters and @, as a Japanese or Chinese IME types them, become ASCII), every
--    other decimal digit (Arabic-Indic, Devanagari, …) as its ASCII digit, and JavaScript's idea of whitespace
--    (_help_redact says how); one shared case list (src/test/fixtures/pii-cases.json) pins both. The stored text
--    is in that form. The written answer a browser stores is the one exception: redacted by the rules alone, as
--    before, since normalising JSON text can reshape it and its labels must match the library exactly.
--    submit_help_guide_miss and submit_help_guide_feedback had their own inline copies; they now call it.
--    Each writer redacts the whole text first and shortens after, so a cut can't leave half a number behind.
--
-- 3. The unanswered-question log (TC-06, C-7). One login records at most 30 misses in any hour
--    (too_many_requests), so nobody can flood the PRTCAS "Unanswered questions" view, and misses older than
--    180 days are deleted by a daily job (help-guide-misses-retention), like conversations. A third reason,
--    'ai_unavailable', records a question asked while the AI couldn't be reached, so outages are counted
--    apart from questions no guide answers ('no_answer'). Outage misses have their own 30-an-hour allowance:
--    they don't use up the one for real misses ('no_answer' — the browser logs off-topic questions under it
--    too — and 'not_answered'), so a question nobody can answer is still recorded during a long outage.
--
-- 4. Who is asking (SEC-4 / RA-4). help_conversation_start and help_handover work out the help persona from
--    the login, not from what the browser says: organisation admins and managers (staff_admin), other
--    organisation staff (staff_employee), provider-portal logins (provider), workers with a worker record
--    (worker), and members of an active plan-management or support-coordination firm (plan_manager,
--    support_coordinator) — the same people the browser offers the assistant to, by the same rules as the
--    ai-assistant edge function's helpPersonaOf. A member of a firm still being onboarded (any status but
--    active, rejected or exited — a self-registered applicant's firm is 'invited') may also ask, as an
--    applicant plan manager / support coordinator: ProtectorCare onboards them, and the request they send
--    says they are an applicant and what state their firm is in. The persona the browser sends is kept when
--    the login has it and replaced by the login's own otherwise. Everyone else is refused (persona_required):
--    family and participant logins have no help assistant (their questions go to their provider), and a
--    login with no organisation, worker record, provider role or such firm membership — a fresh signup, a
--    removed member, a rejected or exited firm — has nothing to ask as, whatever it claims. "Talk to a person"
--    (help_handover_route) answers {to: null, reason: 'no_route'} for all of them ('no_operators' when the
--    login could ask but nobody can take questions right now). One login starts at most 100 conversations
--    in any 24 hours (too_many_requests), and sends at most 10 requests to ProtectorCare in any 24 hours
--    (unchanged, now serialised per login so parallel hand-overs can't race past it).
--
-- 5. Hand-over (SEC-4, W6). What is sent to a person is built here from the stored turns and the optional
--    message only, and says where each part came from: questions ("Asked:") and the message ("Message:") are
--    the person's own words, and written answers are "as their app recorded them" — the turns are stored by
--    the person's own browser (help_conversation_add_turn), so they are not proof of what the assistant
--    said (20261028190000's header claimed otherwise). Each turn is one line (a typed line break can't fake
--    another line) and the message's own line breaks — of any kind — are quoted with "> ". When everything
--    would not fit in the organisation desk's 5,000-character description limit, the oldest turns are left
--    out (marked "[n earlier lines … left out to fit]", and what is kept starts at a question) instead of the
--    request failing with description_too_long, which the person was told to retry. No single line is longer
--    than 1,500 characters, so one long written answer can't push the questions out. The ProtectorCare route
--    uses the same limit. Whatever an applicant typed for their firm's name reaches a person only on one line,
--    cut to 120 characters and quoted (the request's applicant line, its requester_org and the operators'
--    notification, which says "(applicant)"), and the request is marked requester_applicant for the inbox; all
--    three name the one firm row the hand-over read. Names and question titles put on one line lose control
--    and bidirectional-override characters, so none can reorder or restyle what an operator sees: on both routes
--    the request's subject, its requester name and the notification (helpdesk_raise, the organisation desk's
--    own, now folds its ticket's subject and requester name and its managers' notification the same way). The
--    questions in the request ("Asked:") stay as typed but lose the same characters.
--
-- 6. The misses summary the PRTCAS view reads (W3, AI-8). help_guide_misses_summary errored ("cannot
--    accumulate empty arrays") whenever a miss with no guide ids was in the window — the usual case — so
--    the view would only ever have shown an error. Fixed without changing its output.

-- =============================================================================================
-- 1. who writes the AI learning ledger, and what it keeps
-- =============================================================================================
-- What a help_answer verdict note keeps: the screen ids after its last "→", redacted, cleaned like every
-- help id (_help_clean_ids: the library's id pattern, no repeats, at most 8), as "→ id, id". NULL when there
-- are none. Applying it twice changes nothing.
create or replace function public._help_answer_note(_notes text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case when cardinality(v.ids) > 0 then '→ ' || array_to_string(v.ids, ', ') end
    from (select public._help_clean_ids(array(
                   select btrim(x)
                     from unnest(string_to_array(public._help_redact(right(_notes, strpos(reverse(_notes), '→') - 1)), ','))
                          with ordinality as u(x, o)
                    order by o)) as ids
           where strpos(coalesce(_notes, ''), '→') > 0) v;
$$;
revoke all on function public._help_answer_note(text) from public, anon, authenticated;

create or replace function public.record_ai_extraction_feedback(
  _flow text, _action text, _confidence numeric default null, _notes text default null, _care_plan_id uuid default null)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_notes text := nullif(btrim(coalesce(_notes, '')), '');
  v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: Tier 1 auditor access is read-only — ai_extraction_feedback cannot be changed'
      using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no tenant'; end if;
  if _action is null or _action not in ('approved', 'rejected', 'auto_approved', 'corrected') then
    raise exception 'invalid action %', _action;
  end if;
  if not public.is_tenant_staff(v_uid) then
    -- A worker's own expense claim: the verdict on the receipt-scan pre-fill counts, its text doesn't.
    if _flow = 'receipt_extraction' and exists (
         select 1 from public.employees e
          where e.user_id = v_uid and e.tenant_id = v_tenant and e.deleted_at is null) then
      v_notes := null;
    else
      raise exception 'staff_only' using errcode = '42501',
        hint = 'Only organisation admins and managers record feedback that the AI learns from.';
    end if;
  elsif _flow = 'help_answer' then
    -- Only the screen ids the verdict was about: the question never reaches the organisation-wide ledger.
    v_notes := public._help_answer_note(v_notes);
  end if;

  insert into public.ai_extraction_feedback (tenant_id, flow, action, confidence, notes, care_plan_id, created_by)
  values (v_tenant, _flow, _action, _confidence, v_notes, _care_plan_id, v_uid)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.record_ai_extraction_feedback(text, text, numeric, text, uuid) from public, anon;
grant execute on function public.record_ai_extraction_feedback(text, text, numeric, text, uuid) to authenticated, service_role;
-- (help_answer notes already stored are reduced the same way at the end of section 2, once _help_redact is
-- the full scrubber.)

-- Unchanged from its current definition (20261028150000) except the auditor and staff checks.
create or replace function public.record_ai_field_review(
  _flow text, _ref_id uuid, _fields jsonb, _confidence numeric default null, _notes text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_reviewed int := 0; v_changed int := 0; f jsonb; v_action text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: Tier 1 auditor access is read-only — ai_field_corrections cannot be changed'
      using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'staff_only' using errcode = '42501',
      hint = 'Only organisation admins and managers record feedback that the AI learns from.';
  end if;
  if jsonb_typeof(coalesce(_fields,'[]'::jsonb)) <> 'array' then
    raise exception '_fields must be a json array';
  end if;

  for f in select * from jsonb_array_elements(coalesce(_fields,'[]'::jsonb))
  loop
    v_reviewed := v_reviewed + 1;
    if coalesce((f->>'was_changed')::boolean, false) then v_changed := v_changed + 1; end if;

    insert into public.ai_field_corrections
      (tenant_id, flow, ref_id, field_path, ai_value, human_value, was_changed,
       field_confidence, is_clinical, created_by)
    values
      (v_tenant, _flow, _ref_id, coalesce(f->>'field_path','(unnamed)'),
       f->>'ai_value', f->>'human_value',
       coalesce((f->>'was_changed')::boolean, false),
       nullif(f->>'confidence','')::numeric,
       coalesce((f->>'is_clinical')::boolean, false),
       v_uid);
  end loop;

  -- A review with any corrected field is 'corrected', otherwise a clean 'approved' confirmation.
  v_action := case when v_changed > 0 then 'corrected' else 'approved' end;

  insert into public.ai_extraction_feedback
    (tenant_id, flow, action, confidence, notes, care_plan_id, created_by,
     fields_reviewed, fields_changed)
  values
    (v_tenant, _flow, v_action, _confidence,
     coalesce(_notes, case when v_changed > 0
        then format('%s of %s field(s) corrected on review', v_changed, v_reviewed) end),
     _ref_id, v_uid, v_reviewed, v_changed);

  return jsonb_build_object('action', v_action, 'fields_reviewed', v_reviewed, 'fields_changed', v_changed);
end;
$$;
revoke all on function public.record_ai_field_review(text, uuid, jsonb, numeric, text) from public, anon;
grant execute on function public.record_ai_field_review(text, uuid, jsonb, numeric, text) to authenticated, service_role;

-- =============================================================================================
-- 2. one redactor for every help writer
-- =============================================================================================
-- Every decimal digit (Unicode general category Nd) written as its ASCII digit. Unicode 17.0 has 77 sets of ten
-- (each one contiguous, in order from its zero — a Unicode stability guarantee), listed below by the code point
-- of their zero: ASCII is left out, then Arabic-Indic (0660), Extended Arabic-Indic (06F0), NKo, Devanagari
-- (0966) and the other Indic scripts, Thai, Lao, Tibetan, Myanmar, Khmer, Mongolian, …, fullwidth (FF10), …,
-- the mathematical digits (1D7CE-1D7FF, five sets) and the segmented ones (1FBF0). Only the digits the text
-- actually has are looked up, so plain text costs one scan. Fullwidth and mathematical digits are already ASCII
-- after NFKC (_help_redact normalises first); they are listed so the map is all of Nd on its own.
create or replace function public._help_ascii_digits(_text text)
returns text
language plpgsql
immutable
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_from text;
  v_to text;
begin
  select string_agg(c.ch, '' order by ascii(c.ch)), string_agg(chr(48 + ascii(c.ch) - z.zero), '' order by ascii(c.ch))
    into v_from, v_to
    from (select distinct m[1] as ch from regexp_matches(coalesce(_text, ''), '[^\x01-\x7F]', 'g') m) c
    join (select ('x' || lpad(h, 8, '0'))::bit(32)::int as zero
            from unnest('{0660,06F0,07C0,0966,09E6,0A66,0AE6,0B66,0BE6,0C66,0CE6,0D66,0DE6,0E50,0ED0,0F20,1040,1090,17E0,1810,1946,19D0,1A80,1A90,1B50,1BB0,1C40,1C50,A620,A8D0,A900,A9D0,A9F0,AA50,ABF0,FF10,104A0,10D30,10D40,11066,110F0,11136,111D0,112F0,11450,114D0,11650,116C0,116D0,116DA,11730,118E0,11950,11BF0,11C50,11D50,11DA0,11DE0,11F50,16130,16A60,16AC0,16B50,16D70,1CCF0,1D7CE,1D7D8,1D7E2,1D7EC,1D7F6,1E140,1E2F0,1E4F0,1E5F1,1E950,1FBF0}'::text[]) h) z
      on ascii(c.ch) between z.zero and z.zero + 9;
  return coalesce(translate(_text, v_from, v_to), _text);
end;
$$;
revoke all on function public._help_ascii_digits(text) from public, anon, authenticated;

-- The rules of supabase/functions/_shared/pii-redact.ts (PII_RULES), in the same order and character for
-- character (they are written to run unchanged in PostgreSQL's ARE engine; the lines below are generated from
-- PII_RULES, and src/test/help-pii-redact.test.ts fails when they differ). Order matters: e-mail addresses
-- first, then dates (before the number rule would eat an ISO date or a date of birth), then phone / ID
-- numbers, then BSBs and digits after an account keyword.
-- With _normalise (what _help_redact(text), the scrubber of every help writer, does) the rules see the text
-- pii-redact.ts's do, so the two give the same result on every input: first the text in Unicode NFKC form
-- (fullwidth letters, digits and @ — what a Japanese or Chinese IME types — become ASCII), then every other
-- decimal digit as its ASCII digit (_help_ascii_digits: Arabic-Indic, Devanagari, …). And the rules' \s is
-- made JavaScript's: on this database \s also matches U+001C-U+001F and NEL (U+0085), which JavaScript's
-- doesn't, and misses U+FEFF, which JavaScript's matches; for the rules those six are swapped for characters
-- that no NFKC text holds (the ligatures U+FB00-U+FB04, which nothing here matches, and U+2000, a space to
-- both) and swapped back after. The redacted text is in that form (digits as ASCII, fullwidth as ASCII …).
-- Without _normalise: the rules alone, on the text as it is — for help_conversation_add_turn's written answer,
-- whose JSON text NFKC could reshape (a fullwidth quote becomes a real one) or break (a combining mark after
-- \n), and whose labels the browser matches against its library character for character.
-- The only other difference: surrounding spaces are trimmed here.
create or replace function public._help_redact(_text text, _normalise boolean)
returns text
language plpgsql
immutable
set search_path to 'public', 'pg_catalog'
as $$
declare v text := coalesce(_text, '');
begin
  if _normalise then
    v := translate(public._help_ascii_digits(normalize(v, NFKC)), U&'\001C\001D\001E\001F\0085\FEFF', U&'\FB00\FB01\FB02\FB03\FB04\2000');
  end if;
  v := btrim(v);
  v := regexp_replace(v, '[A-Za-z0-9._%+\u00C0-\u1FFF\u3040-\u9FFF\uAC00-\uD7AF-]+@[A-Za-z0-9.\u00C0-\u1FFF\u3040-\u9FFF\uAC00-\uD7AF-]+\.[A-Za-z\u00C0-\u1FFF\u3040-\u9FFF\uAC00-\uD7AF]{2,}', '[email]', 'g');  -- email
  v := regexp_replace(v, '(?<![0-9])(?:\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})|\d{4}[/.-]\d{1,2}[/.-]\d{1,2})(?![0-9])', '[date]', 'g');  -- date
  v := regexp_replace(v, '(?<![0-9])\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?[\s/.-]*(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?![A-Za-z])[\s,/.-]*(?:\d{4}(?![0-9])|''?\d{2}(?![0-9:A-Za-z]|\.[0-9]))', '[date]', 'gi');  -- date_words
  v := regexp_replace(v, '(?<![A-Za-z])(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?![A-Za-z])\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}(?![0-9])', '[date]', 'gi');  -- date_words_us
  v := regexp_replace(v, '(?<=(?:d\.?o\.?b\.?|date\s+of\s+birth|birth\s*date|birthday|born(?:\s+on)?)[\s:#.-]*)\d{6,8}(?![0-9])', '[date]', 'gi');  -- date_dob
  v := regexp_replace(v, '\+?\(?\d[\d\s().-]{6,}\d', '[number]', 'g');  -- number
  v := regexp_replace(v, '(?<![0-9])\d{3}[ -]\d{3}(?![0-9])', '[bsb]', 'g');  -- bsb
  v := regexp_replace(v, '(?<=(?:account|acct|acc|a/c|bsb)(?:\s*(?:no\.?|number|num|#))?[\s:#.-]*)\d[\d -]{3,}\d', '[account]', 'gi');  -- account
  if _normalise then
    v := translate(v, U&'\FB00\FB01\FB02\FB03\FB04\2000', U&'\001C\001D\001E\001F\0085\FEFF');
  end if;
  return v;
end;
$$;
revoke all on function public._help_redact(text, boolean) from public, anon, authenticated;

create or replace function public._help_redact(_text text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select public._help_redact(_text, true);
$$;
revoke all on function public._help_redact(text) from public, anon, authenticated;
comment on function public._help_redact(text) is
  'The help assistant''s server-side personal-data scrubber (every help writer uses it; rule for rule the same as supabase/functions/_shared/pii-redact.ts, on the same NFKC / ASCII-digit form of the text, pinned on both sides with one shared case list): e-mail addresses, dates including dates of birth, phone numbers, BSB / account numbers, Medicare, NDIS and other ID numbers, in any decimal digits. Names and street addresses are not pattern-detectable and are not redacted.';

-- Unchanged from 20261028180000 except: the written answer's JSON text is redacted by the rules alone
-- (_help_redact(…, false)), as before — normalising JSON text could turn a fullwidth quote (U+FF02) into a
-- real one and so reshape the answer, or compose a combining mark onto an escape and so refuse it, and the
-- browser rebuilds a reopened answer from its labels, matched against the library character for character.
create or replace function public.help_conversation_add_turn(
  _conversation_id uuid, _kind text, _text text default null, _guide_ids text[] default '{}',
  _screen_ids text[] default '{}', _answer jsonb default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_conv public.help_conversations;
  v_seq int;
  v_answer jsonb;
  v_id uuid;
begin
  select * into v_conv from public.help_conversations where id = _conversation_id for update;
  if v_conv.id is null or v_conv.user_id <> v_uid then raise exception 'not_found' using errcode = '42704'; end if;
  if _kind is null or _kind not in ('question', 'guides', 'written', 'none', 'off_topic') then
    raise exception 'invalid_kind' using errcode = '22023';
  end if;
  if _answer is not null then
    if _kind <> 'written' or jsonb_typeof(_answer) <> 'object' then raise exception 'invalid_answer' using errcode = '22023'; end if;
    if length(_answer::text) > 12000 then raise exception 'answer_too_large' using errcode = '22023'; end if;
    begin
      v_answer := public._help_redact(_answer::text, false)::jsonb;
    exception when others then
      raise exception 'invalid_answer' using errcode = '22023';
    end;
  end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.help_conversation_turns where conversation_id = v_conv.id;
  if v_seq > 200 then raise exception 'conversation_full' using errcode = '22023'; end if;

  insert into public.help_conversation_turns (conversation_id, user_id, seq, kind, text, guide_ids, screen_ids, answer)
  values (v_conv.id, v_uid, v_seq, _kind, nullif(left(public._help_redact(_text), 400), ''),
          public._help_clean_ids(_guide_ids), public._help_clean_ids(_screen_ids), v_answer)
  returning id into v_id;

  update public.help_conversations
     set updated_at = now(),
         status = case when _kind in ('guides', 'written') then 'answered'
                       when _kind in ('none', 'off_topic') then 'unanswered'
                       else status end
   where id = v_conv.id;

  return jsonb_build_object('id', v_id, 'seq', v_seq);
end;
$$;
revoke all on function public.help_conversation_add_turn(uuid, text, text, text[], text[], jsonb) from public, anon;
grant execute on function public.help_conversation_add_turn(uuid, text, text, text[], text[], jsonb) to authenticated;

-- help_answer verdict notes already stored: reduced to their screen ids (section 1).
update public.ai_extraction_feedback
   set notes = public._help_answer_note(notes)
 where flow = 'help_answer' and notes is not null and notes is distinct from public._help_answer_note(notes);

-- =============================================================================================
-- 3. the unanswered-question log: a third reason, a per-login limit, retention
-- =============================================================================================
alter table public.help_guide_misses drop constraint if exists help_guide_misses_reason_chk;
alter table public.help_guide_misses add constraint help_guide_misses_reason_chk
  check (reason in ('no_answer', 'not_answered', 'ai_unavailable'));
comment on column public.help_guide_misses.reason is
  'no_answer: no guide matched and no verified written answer could be given; not_answered: an answer was shown and the person said it didn''t answer their question; ai_unavailable: the question was asked while the AI couldn''t be reached (an outage, not a missing guide).';
create index if not exists help_guide_misses_user_idx on public.help_guide_misses (user_id, created_at desc);

-- Unchanged from 20261028170000 except: the shared _help_redact (applied before the cut), the
-- 'ai_unavailable' reason, and at most 30 misses per login in any hour — 30 real misses ('no_answer',
-- 'not_answered') and, apart from them, 30 outage misses ('ai_unavailable').
create or replace function public.submit_help_guide_miss(
  _reason text, _query text, _guide_ids text[] default '{}', _library_version int default 1,
  _surface text default 'desktop')
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_query text;
  v_ids text[];
  v_outage boolean;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role = 'auditor') then
    raise exception 'auditor_read_only' using errcode = '42501';
  end if;
  if _reason is null or _reason not in ('no_answer', 'not_answered', 'ai_unavailable') then
    raise exception 'invalid_reason' using errcode = '22023';
  end if;
  -- Belt and braces on top of the client-side redaction (the same scrubber as every help writer).
  v_query := btrim(left(public._help_redact(left(coalesce(_query, ''), 2000)), 200));
  if length(v_query) < 2 then raise exception 'invalid_question' using errcode = '22023'; end if;
  -- One login can't flood the PRTCAS view: at most 30 real misses in any hour, and apart from them at most
  -- 30 outage misses, so an outage (every question logged as 'ai_unavailable') doesn't stop real misses being
  -- recorded. Serialised per login and allowance, so parallel calls can't race past it.
  v_outage := _reason = 'ai_unavailable';
  perform pg_advisory_xact_lock(hashtextextended('help_guide_miss|' || v_uid::text || case when v_outage then '|outage' else '' end, 0));
  if (select count(*) from public.help_guide_misses
       where user_id = v_uid and created_at > now() - interval '1 hour'
         and (reason = 'ai_unavailable') = v_outage) >= 30 then
    raise exception 'too_many_requests' using errcode = '54000',
      hint = case when v_outage
                  then 'Thirty questions asked while the AI couldn''t be reached have been recorded from this login in the last hour.'
                  else 'Thirty unanswered questions have been recorded from this login in the last hour.' end;
  end if;
  -- Guide ids are the library's own (same pattern as help_guide_feedback_guide_chk); anything else is dropped.
  select coalesce(array_agg(distinct g), '{}') into v_ids
    from unnest(coalesce(_guide_ids, '{}')) g
   where g ~ '^[a-z0-9][a-z0-9-]{1,79}$';
  if cardinality(v_ids) > 5 then v_ids := v_ids[1:5]; end if;

  insert into public.help_guide_misses (tenant_id, user_id, reason, query, guide_ids, library_version, surface)
  values (public.get_user_tenant_id(v_uid), v_uid, _reason, v_query, v_ids,
          greatest(1, least(coalesce(_library_version, 1), 10000)), coalesce(nullif(_surface, ''), 'desktop'));

  return jsonb_build_object('recorded', true, 'reason', _reason);
end;
$$;
revoke all on function public.submit_help_guide_miss(text, text, text[], int, text) from public, anon;
grant execute on function public.submit_help_guide_miss(text, text, text[], int, text) to authenticated;

-- Retention: misses older than 180 days are deleted (the same window as conversations).
create or replace function public.help_guide_misses_retention()
returns int
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_n int;
begin
  delete from public.help_guide_misses where created_at < now() - interval '180 days';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.help_guide_misses_retention() from public, anon, authenticated;
grant execute on function public.help_guide_misses_retention() to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'help-guide-misses-retention') then
      perform cron.unschedule('help-guide-misses-retention');
    end if;
    perform cron.schedule('help-guide-misses-retention', '35 3 * * *', 'select public.help_guide_misses_retention();');
  end if;
end $$;

-- Unchanged from 20261001020000 except the redaction (the shared _help_redact, applied before the cut).
create or replace function public.submit_help_guide_feedback(
  _guide_id text, _guide_version int, _library_version int, _helpful boolean,
  _surface text default 'desktop', _query text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_query text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role = 'auditor') then
    raise exception 'auditor_read_only' using errcode = '42501';
  end if;
  if _helpful is null then raise exception 'invalid_feedback' using errcode = '22023'; end if;
  -- Belt and braces on top of the client-side redaction: never keep e-mail addresses, dates, phone numbers
  -- or ID / account numbers from the free-text question (the same scrubber as every help writer).
  v_query := nullif(btrim(left(public._help_redact(left(coalesce(_query, ''), 2000)), 200)), '');

  insert into public.help_guide_feedback (tenant_id, user_id, guide_id, guide_version, library_version, helpful, surface, query)
  values (public.get_user_tenant_id(v_uid), v_uid, _guide_id, _guide_version, _library_version, _helpful, coalesce(_surface, 'desktop'), v_query)
  on conflict (user_id, guide_id, guide_version) do update
    set helpful = excluded.helpful, library_version = excluded.library_version, surface = excluded.surface,
        query = coalesce(excluded.query, public.help_guide_feedback.query), updated_at = now();

  return jsonb_build_object('guide_id', _guide_id, 'guide_version', _guide_version, 'helpful', _helpful);
end;
$$;
revoke all on function public.submit_help_guide_feedback(text, int, int, boolean, text, text) from public, anon;
grant execute on function public.submit_help_guide_feedback(text, int, int, boolean, text, text) to authenticated;

-- =============================================================================================
-- 4. who is asking
-- =============================================================================================
-- The help personas this login has, best first (the order the edge function's helpPersonaOf checks them).
-- Entity personas need an active membership of an ACTIVE firm, as every other entity capability does.
create or replace function public._help_personas(_uid uuid)
returns text[]
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select array_remove(array[
           case when t.tenant is not null and r.roles && array['platform_admin', 'company_admin', 'manager'] then 'staff_admin' end,
           case when t.tenant is not null and r.roles && array['employee', 'viewer'] then 'staff_employee' end,
           case when 'provider' = any(r.roles) then 'provider' end,
           case when exists (select 1 from public.employees e
                              where e.user_id = _uid and e.deleted_at is null and e.is_active is not false) then 'worker' end,
           case when exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                              where m.user_id = _uid and m.active and b.status = 'active' and b.entity_type = 'plan_management') then 'plan_manager' end,
           case when exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                              where m.user_id = _uid and m.active and b.status = 'active' and b.entity_type = 'support_coordination') then 'support_coordinator' end
         ]::text[], null)
    from (select coalesce(array_agg(ur.role::text), '{}'::text[]) as roles from public.user_roles ur where ur.user_id = _uid) r,
         (select public.get_user_tenant_id(_uid) as tenant) t;
$$;
revoke all on function public._help_personas(uuid) from public, anon, authenticated;

-- The applicant personas this login has: an active membership of a plan-management / support-coordination
-- firm that is still being onboarded — not active yet, and not rejected or exited (a self-registered firm
-- starts 'invited'). Not a checked persona (the edge function's helpPersonaOf doesn't count it, so no AI
-- answers), but enough to ask ProtectorCare, who onboard them; help_handover labels the request.
create or replace function public._help_applicant_personas(_uid uuid)
returns text[]
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select array_remove(array[
           case when exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                              where m.user_id = _uid and m.active and b.entity_type = 'plan_management'
                                and b.status not in ('active', 'rejected', 'exited')) then 'plan_manager' end,
           case when exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                              where m.user_id = _uid and m.active and b.entity_type = 'support_coordination'
                                and b.status not in ('active', 'rejected', 'exited')) then 'support_coordinator' end
         ]::text[], null);
$$;
revoke all on function public._help_applicant_personas(uuid) from public, anon, authenticated;

-- A family or participant portal login (they ask their provider, not the help assistant).
create or replace function public._help_is_portal_login(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role in ('family', 'client'))
      or exists (select 1 from public.clients c where c.user_id = _uid and c.deleted_at is null)
      or exists (select 1 from public.family_portal_users f
                  where f.user_id = _uid and f.revoked_at is null and coalesce(f.is_active, true));
$$;
revoke all on function public._help_is_portal_login(uuid) from public, anon, authenticated;

-- The persona a help conversation / hand-over runs as: the one the browser sent when the login has it
-- (checked or applicant), else the login's own best one (checked first). A login with neither is refused
-- (persona_required), with a hint for family and participant logins.
create or replace function public._help_persona_for(_uid uuid, _claimed text)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_set text[] := public._help_personas(_uid) || public._help_applicant_personas(_uid);
begin
  if cardinality(v_set) > 0 then
    return case when _claimed = any(v_set) then _claimed else v_set[1] end;
  end if;
  if public._help_is_portal_login(_uid) then
    raise exception 'persona_required' using errcode = '42501',
      hint = 'The help assistant is for people who work in ProtectorCare. For help with your care or services, ask your provider.';
  end if;
  raise exception 'persona_required' using errcode = '42501',
    hint = 'This login has no organisation, worker record, provider account or firm yet. Ask whoever invited you to finish setting it up.';
end;
$$;
revoke all on function public._help_persona_for(uuid, text) from public, anon, authenticated;

-- Unchanged from 20261028180000 except: the persona is the login's (_help_persona_for), and one login starts
-- at most 100 conversations in any 24 hours.
create or replace function public.help_conversation_start(_persona text, _question text)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_title text := left(public._help_redact(_question), 120);
  v_persona text;
  v_id uuid;
begin
  if _persona is null or _persona not in ('staff_admin', 'staff_employee', 'plan_manager', 'support_coordinator', 'provider', 'worker') then
    raise exception 'invalid_persona' using errcode = '22023';
  end if;
  if length(v_title) < 2 then raise exception 'invalid_question' using errcode = '22023'; end if;
  v_persona := public._help_persona_for(v_uid, _persona);
  -- Serialised per login, so parallel calls can't race past the limit.
  perform pg_advisory_xact_lock(hashtextextended('help_conversation_start|' || v_uid::text, 0));
  if (select count(*) from public.help_conversations
       where user_id = v_uid and created_at > now() - interval '24 hours') >= 100 then
    raise exception 'too_many_requests' using errcode = '54000',
      hint = 'You have started 100 help conversations today. Carry on in one you already have.';
  end if;
  insert into public.help_conversations (user_id, tenant_id, persona, title)
  values (v_uid, public.get_user_tenant_id(v_uid), v_persona, v_title)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.help_conversation_start(text, text) from public, anon;
grant execute on function public.help_conversation_start(text, text) to authenticated;

-- =============================================================================================
-- 5. hand-over: what is sent, labelled and trimmed
-- =============================================================================================
-- Text someone typed, kept as they typed it except for the characters _help_one_line (below) removes: C0 and C1
-- controls and DEL, and the bidirectional controls U+061C, U+200E, U+200F, U+202A-U+202E and U+2066-U+2069.
-- Whitespace, line breaks of every kind included, is what _help_one_line folds to a space instead of removing,
-- so it is left as it is. NULL stays NULL.
create or replace function public._help_no_controls(_text text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select regexp_replace(_text, '(?![\s\u0085\u2028\u2029])[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]', '', 'g');
$$;
revoke all on function public._help_no_controls(text) from public, anon, authenticated;

-- One line per stored turn, oldest first, as a person will read it. Every turn was stored by the person's
-- own browser (help_conversation_add_turn), so written answers are labelled as their app recorded them. A
-- question ("Asked:") is in their own words without the characters _help_no_controls removes; a line break in
-- it still separates the words around it (every turn's whitespace is folded onto its one line).
create or replace function public._help_transcript_lines(_conversation_id uuid)
returns text[]
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(array_agg(
           btrim(regexp_replace(replace(case t.kind
             when 'question' then 'Asked: ' || coalesce(public._help_no_controls(t.text), '')
             when 'guides' then 'Shown guides: ' || array_to_string(t.guide_ids, ', ')
             when 'written' then 'Written answer, as their app recorded it: '
               || coalesce(nullif(btrim(concat_ws(' ', t.answer->>'intro',
                    (select string_agg(s->>'text', ' / ' order by o)
                       from jsonb_array_elements(case when jsonb_typeof(t.answer->'steps') = 'array' then t.answer->'steps' else '[]'::jsonb end)
                            with ordinality as e(s, o)))), ''), '(no text)')
               || case when cardinality(t.screen_ids) > 0 then ' (screens: ' || array_to_string(t.screen_ids, ', ') || ')' else '' end
             when 'none' then 'No answer found' || coalesce(' (their app noted: ' || nullif(btrim(t.text), '') || ')', '')
             else 'Not about the app'
           end, '**', ''), '\s+', ' ', 'g'))
           || case when t.verdict is false then ' [they said this didn''t answer their question]'
                   when t.verdict then ' [they said this answered it]' else '' end
           order by t.seq), '{}'::text[])
    from public.help_conversation_turns t
   where t.conversation_id = _conversation_id;
$$;
revoke all on function public._help_transcript_lines(uuid) from public, anon, authenticated;

-- The whole transcript, untrimmed (kept for callers of the 20261028190000 helper).
create or replace function public._help_transcript(_conversation_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select array_to_string(public._help_transcript_lines(_conversation_id), E'\n');
$$;
revoke all on function public._help_transcript(uuid) from public, anon, authenticated;

-- What help_handover sends: a legend (and, when given, a note on who is asking: the applicant line of
-- _help_applicant_note, whose firm name the applicant typed, so the legend then says the firm name is in their
-- own words too), the person's message (every kind of line break in it — CR LF, CR, vertical tab, form feed,
-- NEL, U+2028, U+2029 — becomes one quoted "> " line), then the transcript. No line is longer than 1,500 characters (a long written answer is cut at
-- its end, "…"), so one answer can't push the questions out. When it would not fit in _limit characters the
-- oldest lines are left out and that is said, and what is kept starts at a question; a newest line too long
-- on its own is cut at its end too.
-- (An unreleased draft of this migration had a 3-argument form; dropped so a re-run leaves no overload.)
drop function if exists public._help_handover_body(uuid, text, int);
create or replace function public._help_handover_body(_conversation_id uuid, _message text, _limit int default 5000, _note text default null)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_lines text[] := (select coalesce(array_agg(case when length(l) > 1500 then left(l, 1499) || '…' else l end order by o), '{}'::text[])
                       from unnest(public._help_transcript_lines(_conversation_id)) with ordinality as u(l, o));
  v_n int;
  -- their message as typed, without the characters _help_no_controls removes (line breaks kept, then normalised)
  v_msg text := nullif(btrim(regexp_replace(public._help_no_controls(coalesce(_message, '')), '\r\n|[\r\v\f\u0085\u2028\u2029]', E'\n', 'g')), '');
  v_head text;
  v_all text;
  v_budget int;
  v_reserve constant int := 80;   -- room for the "[n earlier lines … left out to fit]" marker
  v_used int := 0;
  v_first int;
begin
  v_n := coalesce(cardinality(v_lines), 0);
  v_head := case when nullif(btrim(_note), '') is null
                 then 'Sent from the help assistant. "Asked" and "Message" are in their own words; answers are as their app recorded them, not checked.'
                 else 'Sent from the help assistant. "Asked", "Message" and the firm name are in their own words; answers are as their app recorded them, not checked.'
                      || E'\n' || btrim(_note) end
         || E'\n\n'
         || coalesce('Message: ' || left(replace(v_msg, E'\n', E'\n> '), 2500) || E'\n\n', '')
         || 'The conversation:' || E'\n';
  v_budget := greatest(coalesce(_limit, 5000), 1000) - length(v_head);
  v_all := array_to_string(v_lines, E'\n');
  if length(v_all) <= v_budget then return v_head || v_all; end if;

  v_first := v_n + 1;
  for i in reverse v_n..1 loop
    exit when v_used + length(v_lines[i]) + 1 > v_budget - v_reserve;
    v_used := v_used + length(v_lines[i]) + 1;
    v_first := i;
  end loop;
  if v_first > v_n then
    v_first := v_n;
    v_lines[v_n] := left(v_lines[v_n], greatest(v_budget - v_reserve - 1, 0)) || '…';
  else
    -- Start what is kept at a question, so no answer is shown without the question it answered.
    for i in v_first..v_n loop
      if left(v_lines[i], 7) = 'Asked: ' then v_first := i; exit; end if;
    end loop;
  end if;
  return v_head
      || case when v_first > 1
              then '[' || (v_first - 1)::text || case when v_first = 2 then ' earlier line' else ' earlier lines' end
                   || ' of the conversation left out to fit]' || E'\n'
              else '' end
      || array_to_string(v_lines[v_first:v_n], E'\n');
end;
$$;
revoke all on function public._help_handover_body(uuid, text, int, text) from public, anon, authenticated;

-- Text someone typed, put on one line for another person to read: every run of whitespace and line breaks
-- (NEL, U+2028 and U+2029 too) folded to one space; then what is left of the control characters removed — C0
-- and C1 controls and DEL (an ESC sequence, say, which a terminal or log viewer acts on) and the bidirectional
-- controls U+061C, U+200E, U+200F, U+202A-U+202E and U+2066-U+2069 (a right-to-left override can make the
-- rest of a line read backwards, or text after a closing quote look as if it were inside it) — and the spaces
-- that leaves side by side folded again; trimmed, and only then cut to _max characters, so leading whitespace
-- can't cost a character. Zero-width joiners and non-joiners and variation selectors are kept: emoji and some
-- scripts need them. NULL when nothing is left. The one treatment of a firm or organisation name, a
-- requester's name and a question title wherever a hand-over puts them on one line.
create or replace function public._help_one_line(_text text, _max int)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select nullif(left(btrim(regexp_replace(regexp_replace(
           regexp_replace(coalesce(_text, ''), '[\s\u0085\u2028\u2029]+', ' ', 'g'),
           '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+', '', 'g'),
           ' {2,}', ' ', 'g')), _max), '');
$$;
revoke all on function public._help_one_line(text, int) from public, anon, authenticated;

-- A name in someone's own words, quoted: each \ doubled and each " preceded by \, inside double quotes, so the
-- quoted name can't be closed early. Applied after any cut (_help_one_line), so a cut can't split an escape.
create or replace function public._help_quoted(_text text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select '"' || replace(replace(coalesce(_text, ''), '\', '\\'), '"', '\"') || '"';
$$;
revoke all on function public._help_quoted(text) from public, anon, authenticated;

-- The firm an applicant (_help_applicant_personas) asks about: of the persona's kind, still being onboarded (any
-- status but active, rejected or exited), through an active membership — the oldest, and of two created at
-- the same moment the one with the smaller id. Its status, and its name as they typed it when registering:
-- the trading name, or the legal name when the trading name is blank, as one line of at most 120 characters
-- (_help_one_line), not yet quoted. No row when the login has no such firm. The applicant line of the request
-- (_help_applicant_note), the request's requester_org and the operators' notification all name this firm.
create or replace function public._help_applicant_firm(_uid uuid, _persona text)
returns table (status text, name text)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select b.status, coalesce(public._help_one_line(b.trading_name, 120), public._help_one_line(b.legal_name, 120), '')
    from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
   where m.user_id = _uid and m.active
     and b.entity_type = case _persona when 'plan_manager' then 'plan_management' when 'support_coordinator' then 'support_coordination' end
     and b.status not in ('active', 'rejected', 'exited')
   order by b.created_at, b.id
   limit 1;
$$;
revoke all on function public._help_applicant_firm(uuid, text) from public, anon, authenticated;

-- The line a request from an applicant carries under the legend, from one _help_applicant_firm row: the persona,
-- labelled as an applicant, the status of their firm, and then — last, so nothing in it can pass for the status
-- — the firm's name, quoted (_help_quoted). The legend says the name is their own words.
create or replace function public._help_applicant_line(_persona text, _status text, _name text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select 'Persona: ' || replace(_persona, '_', ' ') || ' (applicant) — their firm is not active (status: ' || _status
         || '); firm name: ' || public._help_quoted(_name);
$$;
revoke all on function public._help_applicant_line(text, text, text) from public, anon, authenticated;

-- The applicant line of a login asking as _persona (NULL when it has no such firm).
create or replace function public._help_applicant_note(_uid uuid, _persona text)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public._help_applicant_line(_persona, f.status, f.name)
    from public._help_applicant_firm(_uid, _persona) f;
$$;
revoke all on function public._help_applicant_note(uuid, text) from public, anon, authenticated;

-- Which ProtectorCare requests come from an applicant: their requester_org is then the firm's name in their own
-- words, quoted. The support inbox shows them as "<persona> (applicant) · <requester_org>".
alter table public.platform_support_tickets add column if not exists requester_applicant boolean not null default false;
comment on column public.platform_support_tickets.requester_applicant is
  'true: sent by an applicant (a member of a firm still being onboarded); requester_org is then that firm''s name as they typed it, on one line, quoted and escaped.';

-- Unchanged from 20261028190000 except the requester_applicant key.
create or replace function public._support_ticket_json(t public.platform_support_tickets, _with_messages boolean)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select jsonb_build_object(
    'id', t.id, 'ref', public._support_ref(t.ticket_no), 'subject', t.subject, 'description', t.description,
    'status', t.status, 'persona', t.persona, 'requester_name', t.requester_name, 'requester_org', t.requester_org,
    'requester_applicant', t.requester_applicant,
    'requester_email', (select u.email from auth.users u where u.id = t.requester_user_id),
    'assigned_to', t.assigned_to, 'assignee_name', (select p.full_name from public.profiles p where p.id = t.assigned_to),
    'created_at', t.created_at, 'last_activity_at', t.last_activity_at, 'first_response_at', t.first_response_at,
    'awaiting_reply', t.status in ('open', 'in_progress') and public._support_awaiting_reply(t.id))
  || case when _with_messages then jsonb_build_object('messages', (
       select coalesce(jsonb_agg(jsonb_build_object(
                'id', m.id, 'author_kind', m.author_kind, 'author_name', m.author_name, 'body', m.body,
                'is_internal', m.is_internal, 'created_at', m.created_at) order by m.created_at, m.id), '[]'::jsonb)
         from public.platform_support_messages m where m.ticket_id = t.id)) else '{}'::jsonb end
$$;
revoke all on function public._support_ticket_json(public.platform_support_tickets, boolean) from public, anon, authenticated;

-- Where "Talk to a person" would go. Unchanged from 20261028190000 except: nowhere ({to: null}) for a login
-- help_handover refuses — family and participant logins, and logins with no help persona at all — and a
-- {to: null} answer says why, so the browser can tell the two apart: 'no_route' (this login can't ask for help
-- here) or 'no_operators' (it could, but nobody can take questions right now: no organisation desk for it and
-- no ProtectorCare operator).
create or replace function public.help_handover_route()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid; v_route text; r record;
begin
  v_uid := public._help_require_writer();
  if cardinality(public._help_personas(v_uid) || public._help_applicant_personas(v_uid)) = 0 then
    return jsonb_build_object('to', null, 'reason', 'no_route');
  end if;
  v_route := public._help_handover_route();
  if v_route = 'organisation' then
    select * into r from public._helpdesk_requester();
    return jsonb_build_object('to', 'organisation', 'desk', case when public._helpdesk_enabled(r.tenant) then 'helpdesk' else 'managers' end);
  end if;
  if v_route is null then
    return jsonb_build_object('to', null, 'reason', 'no_operators');
  end if;
  return jsonb_build_object('to', v_route);
end;
$$;
revoke all on function public.help_handover_route() from public, anon;
grant execute on function public.help_handover_route() to authenticated;

-- The organisation desk's raise (the worker's Support tab, the participant and family apps, and help_handover's
-- organisation route). Unchanged from 20261001010000 except: the subject is put on one line (_help_one_line:
-- whitespace folded, control and bidirectional characters removed; not cut) before it is checked and stored, the
-- requester's name is stored on one line (at most 120 characters), and the managers' notification is one line
-- whose name, kind and subject each go through _help_one_line (120 characters) and can't be NULL.
create or replace function public.helpdesk_raise(_subject text, _description text default null,
                                                 _category text default 'general', _priority text default 'medium')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare r record; t public.helpdesk_tickets; v_recent int; v_prio text := coalesce(_priority, 'medium');
        v_enabled boolean; v_route text; v_link text; v_notified int;
        -- one line, not cut: the check below refuses one longer than 200 characters (a cut could end on a
        -- space, which the check trims, and so let a longer subject through cut short)
        v_subject text := public._help_one_line(_subject, 2147483647);
        -- the description as typed, without the characters _help_no_controls removes (line breaks kept)
        v_desc text := nullif(btrim(public._help_no_controls(coalesce(_description, ''))), '');
begin
  select * into r from public._helpdesk_requester();
  if r.kind is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_enabled := public._helpdesk_enabled(r.tenant);
  -- Without the Helpdesk module a WORKER's request goes to the admins and managers as a notification;
  -- anyone else still needs the module (there is no desk for participant / family requests otherwise).
  if not v_enabled and r.kind <> 'worker' then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
  v_route := case when v_enabled then 'helpdesk' else 'managers' end;
  if v_route = 'managers' and public._support_contacts(r.tenant) = 0 then
    raise exception 'no_support_contacts' using errcode = '42501',
      hint = 'Your organisation has no admin or manager to receive support requests. Contact them directly.';
  end if;
  if r.kind in ('participant','family') then v_prio := 'medium'; end if;
  perform public._helpdesk_check_text(v_subject, v_desc, coalesce(_category, 'general'), v_prio);
  select count(*) into v_recent from public.helpdesk_tickets
   where requester_user_id = auth.uid() and created_at > now() - interval '24 hours';
  if v_recent >= 20 then raise exception 'too_many_requests' using errcode = '54000', hint = 'You have raised 20 requests today. Add to an open one instead.'; end if;

  insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, requester_kind, requester_user_id,
                                       requester_name, employee_id, client_id, family_user_id, channel, created_by, routed_to)
  values (r.tenant, v_subject, v_desc, coalesce(_category, 'general'), v_prio, r.kind, auth.uid(),
          public._help_one_line(r.who, 120), r.employee, r.client, r.family, case when r.kind in ('participant','family') then 'app' else 'portal' end, auth.uid(), v_route)
  returning * into t;

  v_link := case when v_route = 'helpdesk' then '/helpdesk?ticket=' else '/support-requests?ticket=' end || t.id::text;
  v_notified := public._notify_tenant_managers(r.tenant,
    case when v_route = 'helpdesk' then 'New helpdesk request ' else 'Worker support request ' end || public._helpdesk_ref(t.ticket_no),
    coalesce(public._help_one_line(r.who, 120), 'Someone') || ' (' || coalesce(public._help_one_line(r.kind, 120), 'requester') || '): '
    || coalesce(public._help_one_line(t.subject, 120), ''),
    case when t.priority in ('high','urgent') then 'warning' else 'info' end, v_link);
  return jsonb_build_object('id', t.id, 'ref', public._helpdesk_ref(t.ticket_no), 'routed_to', v_route, 'notified', v_notified);
end;
$$;
revoke all on function public.helpdesk_raise(text, text, text, text) from public, anon;
grant execute on function public.helpdesk_raise(text, text, text, text) to authenticated;

-- Unchanged from 20261028190000 except: who is asking is worked out here (_help_persona_for; the request's
-- persona is the login's, and an applicant — a member of a firm still being onboarded — is labelled as one,
-- with the firm and its status), how the body is built (_help_handover_body, 5,000 characters), and the
-- ProtectorCare limit of 10 a day is counted under a per-login lock, so parallel hand-overs from different
-- conversations can't both see 9 and both go through. An applicant's firm is read once, before anything else
-- uses it: each later statement sees what others have committed by then, so a second read could find the firm
-- approved, turned down or left in between and name nothing (or another firm) where the first named it. The
-- operators' notification has no part that can be NULL. The request's subject and requester name are put on one
-- line (_help_one_line), like the notification's parts.
create or replace function public.help_handover(_conversation_id uuid, _message text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_conv public.help_conversations;
  v_msg text := nullif(left(public._help_redact(_message), 1000), '');
  v_persona text;
  v_firm_status text;
  v_firm_name text;
  v_note text;
  v_applicant boolean;
  v_subject text;
  v_body text;
  v_route text;
  v_res jsonb;
  v_t public.platform_support_tickets;
  v_tenant uuid;
  v_name text;
  v_org text;
  v_recent int;
begin
  select * into v_conv from public.help_conversations where id = _conversation_id for update;
  if v_conv.id is null or v_conv.user_id <> v_uid then raise exception 'not_found' using errcode = '42704'; end if;
  v_persona := public._help_persona_for(v_uid, v_conv.persona);
  -- An applicant's firm, read once (one statement): the applicant line, requester_org, requester_applicant and
  -- the operators' notification are all built from this row. No such row any more (the firm stopped being
  -- onboarded since the persona was worked out): not sent as an applicant.
  v_applicant := false;
  if not (v_persona = any(public._help_personas(v_uid))) then
    select f.status, f.name into v_firm_status, v_firm_name from public._help_applicant_firm(v_uid, v_persona) f;
    v_applicant := found;
  end if;
  if v_applicant then
    v_note := public._help_applicant_line(v_persona, v_firm_status, v_firm_name);
  end if;
  if v_conv.helpdesk_ticket_id is not null or v_conv.support_ticket_id is not null then
    raise exception 'already_with_a_person' using errcode = '22023', hint = 'Reply on the request you already sent.';
  end if;
  if not exists (select 1 from public.help_conversation_turns where conversation_id = v_conv.id and kind = 'question') then
    raise exception 'nothing_to_send' using errcode = '22023';
  end if;

  v_subject := public._help_one_line('Help assistant: ' || v_conv.title, 200);
  -- Fits the organisation desk's 5,000-character description limit (_helpdesk_check_text) and the support
  -- inbox's 6,000: the oldest turns give way, never the request.
  v_body := public._help_handover_body(v_conv.id, v_msg, 5000, v_note);
  v_route := public._help_handover_route();

  if v_route = 'organisation' then
    -- The organisation's own desk, exactly as the worker's Support tab raises it (module gate, 'managers'
    -- route without the module, 20-a-day limit, managers notified).
    v_res := public.helpdesk_raise(v_subject, v_body, 'technical', 'medium');
    update public.help_conversations
       set helpdesk_ticket_id = (v_res->>'id')::uuid, handed_over_at = now(), updated_at = now()
     where id = v_conv.id;
    return jsonb_build_object('to', 'organisation', 'desk', v_res->>'routed_to', 'ref', v_res->>'ref');
  elsif v_route = 'protectorcare' then
    -- Serialised per login: a parallel hand-over waits here until this one commits, then counts it.
    perform pg_advisory_xact_lock(hashtextextended('help_handover_protectorcare|' || v_uid::text, 0));
    select count(*) into v_recent from public.platform_support_tickets
     where requester_user_id = v_uid and created_at > now() - interval '24 hours';
    if v_recent >= 10 then
      raise exception 'too_many_requests' using errcode = '54000', hint = 'You have sent 10 questions to ProtectorCare today. Reply on an open one instead.';
    end if;
    v_tenant := public.get_user_tenant_id(v_uid);
    select public._help_one_line(p.full_name, 120) into v_name from public.profiles p where p.id = v_uid;
    if v_applicant then
      -- the firm the applicant line names (the row read above), quoted: the name is their own words
      v_org := public._help_quoted(v_firm_name);
    else
      -- their organisation, or else their oldest active firm (never one still being onboarded), on one line
      v_org := public._help_one_line(coalesce(
        (select t.name from public.tenants t where t.id = v_tenant),
        (select coalesce(public._help_one_line(b.trading_name, 120), b.legal_name) from public.business_entity_members m
           join public.business_entities b on b.id = m.entity_id
          where m.user_id = v_uid and m.active and b.status = 'active'
          order by b.created_at, b.id limit 1)), 120);
    end if;
    insert into public.platform_support_tickets (requester_user_id, requester_name, requester_org, requester_applicant,
                                                 requester_tenant_id, persona, help_conversation_id, subject, description)
    values (v_uid, v_name, v_org, v_applicant, v_tenant, v_persona, v_conv.id, v_subject, v_body)
    returning * into v_t;
    -- one line: "<name> (<organisation>): <question>", or for an applicant "<name> (applicant) · "<firm>": <question>"
    -- (every part coalesced, so the message is never NULL)
    perform public._support_notify_operators(v_t, 'New support question ' || public._support_ref(v_t.ticket_no),
      coalesce(public._help_one_line(v_name, 120), 'Someone')
      || case when v_applicant then ' (applicant) · ' || coalesce(v_org, '""') else coalesce(' (' || v_org || ')', '') end
      || ': ' || coalesce(public._help_one_line(v_conv.title, 120), ''), 'info');
    update public.help_conversations
       set support_ticket_id = v_t.id, handed_over_at = now(), updated_at = now()
     where id = v_conv.id;
    return jsonb_build_object('to', 'protectorcare', 'ref', public._support_ref(v_t.ticket_no));
  end if;
  raise exception 'no_support_contacts' using errcode = '42501', hint = 'Nobody can take questions right now. Try again later.';
end;
$$;
revoke all on function public.help_handover(uuid, text) from public, anon;
grant execute on function public.help_handover(uuid, text) to authenticated;

-- =============================================================================================
-- 6. the PRTCAS "Unanswered questions & guide feedback" view reads these
-- =============================================================================================
-- Unchanged from 20261028170000 except how the latest guide ids are picked: array_agg over the text[] column
-- failed with "cannot accumulate empty arrays" as soon as one miss in the window had no guide ids (every
-- "no guide matched" miss) and with "different dimensionality" when two misses of a question showed a
-- different number of guides, so the summary errored for everyone. Same output shape (guide_ids is a JSON
-- array, [] when none).
create or replace function public.help_guide_misses_summary(_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  perform public._require_prtcas();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'reason', m.reason, 'query', m.query, 'times', m.times, 'guide_ids', m.guide_ids, 'last_asked', m.last_asked)
           order by m.times desc, m.last_asked desc)
      from (
        select reason, lower(query) as query, count(*) as times, max(created_at) as last_asked,
               (array_agg(to_jsonb(guide_ids) order by created_at desc))[1] as guide_ids
          from public.help_guide_misses
         where created_at > now() - make_interval(days => greatest(1, least(coalesce(_days, 30), 365)))
         group by reason, lower(query)
         order by count(*) desc, max(created_at) desc
         limit 200) m), '[]'::jsonb);
end;
$$;
revoke all on function public.help_guide_misses_summary(int) from public, anon;
grant execute on function public.help_guide_misses_summary(int) to authenticated;
