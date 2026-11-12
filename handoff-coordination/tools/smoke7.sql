do $smoke$
declare
  r text := '';
  v_x text;
  v_j jsonb;
  v_ghost uuid := gen_random_uuid();
  v_prtcas uuid;
begin
  -- pure helpers, as the owner
  r := r || ' redact=' || public._help_redact('call 0412 345 678 or a.b@ex.com, dob 12/03/1980, bsb 062-000');
  r := r || ' | tolong=' || public._help_ascii_digits('x' || (select string_agg(chr(x'11DE0'::int + d), '' order by d) from generate_series(0,9) d) || 'y');
  r := r || ' | note=' || coalesce(public._help_answer_note('how do I add a car → fleet, shifts'), 'NULL');
  r := r || ' | oneline=' || public._help_one_line(E'Bob‮evil\nline2', 120);
  r := r || ' | cron=' || (select count(*) from cron.job where jobname = 'help-guide-misses-retention')::text;
  r := r || ' | chk=' || (select pg_get_constraintdef(oid) from pg_constraint where conname = 'help_guide_misses_reason_chk');
  r := r || ' | col=' || (select count(*) from information_schema.columns where table_schema='public' and table_name='platform_support_tickets' and column_name='requester_applicant')::text;
  -- a signed-in login with no persona
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ghost, 'role', 'authenticated')::text, true);
  begin
    perform public.help_conversation_start('worker', 'how do I log a shift?');
    r := r || ' | start=ALLOWED(bad)';
  exception when others then r := r || ' | start=' || sqlerrm;
  end;
  begin
    v_j := public.help_handover_route();
    r := r || ' | route=' || v_j::text;
  exception when others then r := r || ' | route_err=' || sqlerrm;
  end;
  begin
    perform public.record_ai_extraction_feedback('help_answer', 'rejected', null, 'x → fleet');
    r := r || ' | aief=ALLOWED(bad)';
  exception when others then r := r || ' | aief=' || sqlerrm;
  end;
  begin
    v_j := public.help_guide_misses_summary(30);
    r := r || ' | summary_ghost=ALLOWED(bad)';
  exception when others then r := r || ' | summary_ghost=' || sqlerrm;
  end;
  -- a PRTCAS operator reads the misses summary (it used to error on misses with no guide ids)
  perform set_config('role', 'postgres', true);
  select ur.user_id into v_prtcas from public.user_roles ur
   where public.is_prtcas_operator(ur.user_id) limit 1;
  if v_prtcas is not null then
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_prtcas, 'role', 'authenticated')::text, true);
    begin
      v_j := public.help_guide_misses_summary(30);
      r := r || ' | summary_prtcas=' || coalesce(v_j::text, 'NULL');
    exception when others then r := r || ' | summary_prtcas_err=' || sqlerrm;
    end;
  else
    r := r || ' | summary_prtcas=NO_OPERATOR';
  end if;
  raise exception 'SMOKE7 (rolled back): %', r;
end
$smoke$;
