-- Phase K2 — the notification trigger fires on every statement that can ROUTE.
--
-- Regression re-run finding (and the EXACT bug the routing suite's T7 guard
-- was written for, reintroduced by C2's trigger recreation): a human
-- classifies a bridged incident with SET incident_type=..., severity=... —
-- the BEFORE router fires on those columns and sets triage_status='routed',
-- but `UPDATE OF` column lists match the STATEMENT's columns, not what a
-- BEFORE trigger changed. The AFTER notification trigger listed only
-- triage_status/program/became_aware_at, so a classification update routed
-- the incident and created NO regulator deadline — silently, again.
--
-- Fix: the notification trigger's column list is the UNION of the router's —
-- any statement that can route can also create the notification. The function
-- body is unchanged and already idempotent (existing notification → clock
-- move; none → create).

drop trigger if exists trg_incident_regulatory_notification on public.incidents;
create trigger trg_incident_regulatory_notification
  after insert or update of triage_status, program, became_aware_at,
                            incident_type, severity, client_id, reported_at, occurred_at
  on public.incidents
  for each row execute function public.tg_incident_regulatory_notification();

-- ---------------------------------------------------------------------------
-- The migration proves its own claims: classifying a bridged-style incident
-- (typeless insert, then SET incident_type/severity) must create the deadline.
-- ---------------------------------------------------------------------------
do $$
declare
  v_t uuid; v_c uuid; v_p uuid; v_i uuid; v_reg text; v_due timestamptz;
begin
  insert into public.tenants (name, slug)
  values ('K2 check', 'k2-'||substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'K2 client', 'ndis') returning id into v_c;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_c, 'ndis', 'ndis', 'active', current_date-60, current_date+300, 1000) returning id into v_p;
  insert into public.engagement_classifications
      (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from)
  values (v_t, v_p, v_c, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', current_date-60);

  insert into public.incidents (tenant_id, client_id, description, reported_at)
  values (v_t, v_c, 'K2 self-check bridged incident', now()) returning id into v_i;
  update public.incidents set incident_type = 'serious_injury', severity = 'critical' where id = v_i;

  select regulator, due_at into v_reg, v_due
    from public.regulatory_notifications where incident_id = v_i;
  if v_reg is distinct from 'ndis_commission' or v_due is null then
    raise exception 'K2: classification still does not create the regulator deadline (reg=%, due=%)', v_reg, v_due;
  end if;

  -- Leave nothing behind: this self-check cleans up its fixture. Cleanup is
  -- best-effort — the assertion above already proved the fix, and a stray
  -- RESTRICT FK must not roll the fix back.
  begin
    perform set_config('app.retention_destruction', 'on', true);
    delete from public.regulatory_notifications where incident_id = v_i;
    delete from public.incidents where id = v_i;
    perform set_config('app.retention_destruction', '', true);
    delete from public.tenants where id = v_t;
  exception when others then
    raise notice 'K2 self-check fixture cleanup incomplete (%) — harmless', sqlerrm;
  end;
end $$;
