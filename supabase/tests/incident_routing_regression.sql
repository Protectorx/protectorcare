-- Incident-routing regression (Phase 1). Replaces src/test/regulatory-router.test.ts, which
-- REIMPLEMENTED the routing logic in TypeScript with its own hardcoded lists and had already drifted
-- from production (it was missing the four SIRS types added in July, and its NDIS Priority 2 offset
-- was 7 calendar days — verifiably unlawful). A test that asserts against a copy of the logic can
-- pass forever while production is wrong, so these assertions run against the REAL database.
--
-- Runs inside one always-rolled-back transaction, so it is safe against any database and persists
-- nothing. It raises only on failure, so `psql -v ON_ERROR_STOP=1` gives the pass/fail exit code.
--
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/incident_routing_regression.sql

begin;

do $$
declare
  v_t uuid; v_c1 uuid; v_c2 uuid; v_p1 uuid; v_p2a uuid; v_p2b uuid;
  v_e uuid; v_sh uuid; v_scr uuid; v_i1 uuid; v_i2 uuid; v_i3 uuid; v_gen uuid;
  v_fail text := ''; v_blocked boolean := false;
  v_ts text; v_prog text; v_reg text; v_within text; v_due timestamptz; v_n int;
  v_unit text; v_val int; v_verified timestamptz;
begin
  -- ================= CONFIG: the legally-verified NDIS deadlines =================
  select notify_within_value, notify_within_unit, verified_at into v_val, v_unit, v_verified
    from public.regulator_rules where program='ndis' and priority=1;
  if coalesce(v_val,0) <> 24 or coalesce(v_unit,'') <> 'hours' then
    v_fail := v_fail || coalesce(format(' [C1 NDIS P1 should be 24 hours, got %s %s]', v_val, v_unit), '[incident_routing_regression.sql:26 failure (message had a NULL part)]');
  end if;
  if v_verified is null then v_fail := v_fail || coalesce(' [C1 NDIS P1 must be marked verified]', '[incident_routing_regression.sql:28 failure (message had a NULL part)]'); end if;

  select notify_within_value, notify_within_unit, verified_at into v_val, v_unit, v_verified
    from public.regulator_rules where program='ndis' and priority=2;
  -- NDIS (Incident Management and Reportable Incidents) Rules 2018 s21 — 5 BUSINESS days.
  if coalesce(v_val,0) <> 5 or coalesce(v_unit,'') <> 'business_days' then
    v_fail := v_fail || coalesce(format(' [C2 NDIS P2 should be 5 business_days, got %s %s]', v_val, v_unit), '[incident_routing_regression.sql:34 failure (message had a NULL part)]');
  end if;
  if v_verified is null then v_fail := v_fail || coalesce(' [C2 NDIS P2 must be marked verified]', '[incident_routing_regression.sql:36 failure (message had a NULL part)]'); end if;

  -- ================= BUSINESS-DAY MATHS =================
  -- Reported Saturday 2026-08-08: 5 business days = Mon..Fri = Fri 2026-08-14. A flat 7 calendar
  -- days would say Sat 2026-08-15 — LATER than the law allows. This asserts we never regress to that.
  if public.add_business_days('2026-08-08 10:00+00'::timestamptz, 5, 'NSW')
     is distinct from '2026-08-14 10:00+00'::timestamptz then
    v_fail := v_fail || coalesce(format(' [B1 Sat+5bd should be Fri 14th, got %s]',
                               public.add_business_days('2026-08-08 10:00+00'::timestamptz, 5, 'NSW')), '[incident_routing_regression.sql:43 failure (message had a NULL part)]');
  end if;
  if public.add_business_days('2026-08-08 10:00+00'::timestamptz, 5, 'NSW')
     >= '2026-08-08 10:00+00'::timestamptz + interval '7 days' is not false then
    v_fail := v_fail || coalesce(' [B2 business-day deadline must be stricter than the old flat 7 days]', '[incident_routing_regression.sql:48 failure (message had a NULL part)]');
  end if;

  -- ================= FIXTURES =================
  insert into public.tenants (name, slug)
    values ('REGTEST incidents', 'regtest-inc-'||substr(md5(clock_timestamp()::text),1,8))
    returning id into v_t;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t,'REGTEST worker',true)
    returning id into v_e;

  insert into public.clients (tenant_id,name,segment) values (v_t,'NDIS only','ndis') returning id into v_c1;
  insert into public.care_plans (tenant_id,client_id,plan_type,segment,status,plan_start_date,plan_end_date,total_budget)
    values (v_t,v_c1,'ndis','ndis','active',current_date-60,current_date+300,1000) returning id into v_p1;
  insert into public.engagement_classifications
      (tenant_id,care_plan_id,client_id,version,config_key,program,management_type,status,effective_from)
    values (v_t,v_p1,v_c1,1,'ndis.ndia_managed','ndis','ndia_managed','active',current_date-60);

  -- a client holding BOTH programmes concurrently — the spec's ambiguous case
  insert into public.clients (tenant_id,name,segment) values (v_t,'Dual programme','ndis') returning id into v_c2;
  insert into public.care_plans (tenant_id,client_id,plan_type,segment,status,plan_start_date,plan_end_date,total_budget)
    values (v_t,v_c2,'ndis','ndis','active',current_date-60,current_date+300,1000) returning id into v_p2a;
  insert into public.care_plans (tenant_id,client_id,plan_type,segment,status,plan_start_date,plan_end_date,total_budget)
    values (v_t,v_c2,'aged_care','aged_care','active',current_date-60,current_date+300,1000) returning id into v_p2b;
  insert into public.engagement_classifications
      (tenant_id,care_plan_id,client_id,version,config_key,program,management_type,status,effective_from)
    values (v_t,v_p2a,v_c2,1,'ndis.ndia_managed','ndis','ndia_managed','active',current_date-60);
  insert into public.engagement_classifications
      (tenant_id,care_plan_id,client_id,version,config_key,program,status,effective_from)
    values (v_t,v_p2b,v_c2,1,'aged_care.sah','aged_care','active',current_date-60);

  -- ================= T1: reportable NDIS incident routes to the Commission =================
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at, assigned_to)
    values (v_t, v_c1, 'death', 'critical', 'REGTEST reportable incident', now(), v_e)
    returning id into v_i1;
  select triage_status, program into v_ts, v_prog from public.incidents where id=v_i1;
  if coalesce(v_ts,'') <> 'routed' or coalesce(v_prog,'') <> 'ndis' then
    v_fail := v_fail || coalesce(format(' [T1 ts=%s prog=%s]', v_ts, v_prog), '[incident_routing_regression.sql:84 failure (message had a NULL part)]');
  end if;
  select regulator, notify_within into v_reg, v_within from public.regulatory_notifications where incident_id=v_i1;
  if coalesce(v_reg,'') <> 'ndis_commission' or coalesce(v_within,'') <> '24 hours' then
    v_fail := v_fail || coalesce(format(' [T1 reg=%s within=%s]', coalesce(v_reg,'NULL'), coalesce(v_within,'NULL')), '[incident_routing_regression.sql:88 failure (message had a NULL part)]');
  end if;

  -- ================= T2: FAIL-SAFE — ambiguous programme must NOT auto-route =================
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at, assigned_to)
    values (v_t, v_c2, 'abuse_or_neglect', 'critical', 'REGTEST ambiguous programme', now(), v_e)
    returning id into v_i2;
  select triage_status into v_ts from public.incidents where id=v_i2;
  if coalesce(v_ts,'') <> 'needs_triage' then
    v_fail := v_fail || coalesce(format(' [T2 expected needs_triage, got %s]', v_ts), '[incident_routing_regression.sql:97 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.regulatory_notifications where incident_id=v_i2) then
    v_fail := v_fail || coalesce(' [T2 a regulator notification was created for an ambiguous incident]', '[incident_routing_regression.sql:100 failure (message had a NULL part)]');
  end if;

  -- ================= T3: non-reportable stays local =================
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at, assigned_to)
    values (v_t, v_c1, 'property_damage', 'low', 'REGTEST minor event', now(), v_e)
    returning id into v_i3;
  select triage_status into v_ts from public.incidents where id=v_i3;
  if coalesce(v_ts,'') <> 'not_required' then v_fail := v_fail || coalesce(format(' [T3 %s]', v_ts), '[incident_routing_regression.sql:108 failure (message had a NULL part)]'); end if;

  -- ================= T4: cannot close an incident with an outstanding notification =================
  begin
    update public.incidents
       set status='resolved', resolution_notes='REGTEST resolution notes long enough to pass.'
     where id=v_i1;
    v_fail := v_fail || coalesce(' [T4 resolve was allowed with a pending notification]', '[incident_routing_regression.sql:115 failure (message had a NULL part)]');
  exception when others then v_blocked := true;
  end;

  -- ================= T5: shift-completion incidents reach `incidents` =================
  insert into public.client_shifts
      (tenant_id,client_id,care_plan_id,employee_id,shift_date,start_time,end_time,status,unit_price,segment)
    values (v_t,v_c1,v_p1,v_e,current_date-1,'09:00','17:00','completed',100,'ndis')
    returning id into v_sh;
  insert into public.shift_compliance_records
      (tenant_id, shift_id, employee_id, client_id, status, completed_at,
       has_incident, incident_description, incident_medication, incident_medication_desc)
    values (v_t, v_sh, v_e, v_c1, 'completed', now(),
            true, 'REGTEST fall during transfer', true, 'REGTEST missed dose')
    returning id into v_scr;
  select count(*) into v_n from public.incidents where source_compliance_record_id = v_scr;
  if coalesce(v_n,0) <> 2 then
    v_fail := v_fail || coalesce(format(' [T5 expected 2 bridged incidents, got %s]', v_n), '[incident_routing_regression.sql:132 failure (message had a NULL part)]');
  end if;

  -- idempotent: re-saving the completion must not duplicate
  update public.shift_compliance_records set completed_at = now() where id = v_scr;
  select count(*) into v_n from public.incidents where source_compliance_record_id = v_scr;
  if coalesce(v_n,0) <> 2 then v_fail := v_fail || coalesce(format(' [T6 bridge duplicated: %s]', v_n), '[incident_routing_regression.sql:138 failure (message had a NULL part)]'); end if;

  -- ================= T7: classifying a bridged incident MUST create the deadline =================
  -- Regression guard for a real bug: the notification trigger was `AFTER UPDATE OF triage_status`,
  -- but a human classifies with `SET incident_type=..., severity=...`, so the trigger never fired and
  -- no deadline was ever created.
  select id into v_gen from public.incidents
   where source_compliance_record_id = v_scr and source_channel = 'general';
  update public.incidents set incident_type='serious_injury', severity='critical' where id=v_gen;
  select triage_status into v_ts from public.incidents where id=v_gen;
  select regulator, notify_within, due_at into v_reg, v_within, v_due
    from public.regulatory_notifications where incident_id=v_gen;
  if coalesce(v_ts,'') <> 'routed' then v_fail := v_fail || coalesce(format(' [T7 ts=%s]', v_ts), '[incident_routing_regression.sql:150 failure (message had a NULL part)]'); end if;
  if coalesce(v_reg,'') <> 'ndis_commission' then
    v_fail := v_fail || coalesce(format(' [T7 no notification after classification: reg=%s]', coalesce(v_reg,'NULL')), '[incident_routing_regression.sql:152 failure (message had a NULL part)]');
  end if;
  if v_due is null then v_fail := v_fail || coalesce(' [T7 notification has no due date]', '[incident_routing_regression.sql:154 failure (message had a NULL part)]'); end if;

  if v_fail is distinct from '' then
    raise exception 'INCIDENT_ROUTING_FAIL ::%', coalesce(v_fail, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'INCIDENT_ROUTING_PASS :: 7/7 (NDIS 24h + 5 business days verified; Sat+5bd=Fri; routed=%; ambiguous->needs_triage; non-reportable local; resolve blocked=%; 2 bridged + idempotent; classification creates deadline %)',
    v_reg, v_blocked, v_within;
end $$;

rollback;
