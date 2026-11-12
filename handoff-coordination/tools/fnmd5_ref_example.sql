\set ON_ERROR_STOP on
begin;
select count(*) filter (where proname='_help_no_controls') as has_new_fn_before, (select max(version) from supabase_migrations.schema_migrations) as last_mig from pg_proc where pronamespace='public'::regnamespace;
\o /dev/null
\i /tmp/claude-0/-home-claude/d01abe86-1c2b-5511-b2ef-c91e0be02a49/scratchpad/help/helpdesk_chatbot_fixes_PASTE.sql
\o
select md5(string_agg(proname||'('||pg_get_function_identity_arguments(oid)||')='||md5(replace(prosrc, chr(13), '')), ';' order by proname, pg_get_function_identity_arguments(oid))) as all_md5, count(*) as n from pg_proc where pronamespace='public'::regnamespace and proname in ('_help_answer_note','_help_applicant_firm','_help_applicant_line','_help_applicant_note','_help_applicant_personas','_help_ascii_digits','_help_handover_body','_help_is_portal_login','_help_no_controls','_help_one_line','_help_persona_for','_help_personas','_help_quoted','_help_redact','_help_transcript','_help_transcript_lines','_support_ticket_json','help_conversation_add_turn','help_conversation_start','help_guide_misses_retention','help_guide_misses_summary','help_handover','help_handover_route','helpdesk_raise','record_ai_extraction_feedback','record_ai_field_review','submit_help_guide_feedback','submit_help_guide_miss');
select jobname, schedule, command from cron.job where jobname='help-guide-misses-retention';
select conname, pg_get_constraintdef(oid) from pg_constraint where conname='help_guide_misses_reason_chk';
rollback;
