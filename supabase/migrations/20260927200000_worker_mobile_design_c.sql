-- WORKER APP to the Worker design, part C: Messages and Profile (employee file).
--
-- * worker_mobile_get_threads_detail: each conversation with the other person's name and role
--   ("Grace Kim · Coordinator"), last message, time and unread count.
-- * worker_mobile_get_profile: the employee file — header (name, role, programs worked, SCHADS
--   level), compliance summary, my details, bank & super, emergency contacts, qualifications and
--   other documents.
-- * worker_mobile_get_payment_summaries: income per financial year from approved pay runs.
-- * Qualification uploads from the phone: the AI read of a certificate (expiry / issue date /
--   number) is stored with the qualification and a manager ticks it off
--   (employee_qualifications.ai_read / verified_by / verified_at; verify_employee_qualification).

alter table public.employee_qualifications
  add column if not exists ai_read jsonb,
  add column if not exists ai_read_at timestamptz,
  add column if not exists verified_by uuid,
  add column if not exists verified_at timestamptz;

-- Role wording shared by the phone app.
create or replace function public._role_label(_user_id uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  -- Coordinators are people with active coordinator assignments; everyone else by their app role.
  select case
    when exists (select 1 from public.coordinator_assignments ca where ca.user_id = _user_id and ca.is_active) then 'Coordinator'
    else (select case r.role::text
                   when 'platform_admin' then 'Platform Admin' when 'company_admin' then 'Provider Admin'
                   when 'manager' then 'Provider Manager' when 'employee' then 'Support Worker'
                   else initcap(replace(r.role::text, '_', ' ')) end
            from public.user_roles r where r.user_id = _user_id
           order by case r.role::text when 'manager' then 1 when 'company_admin' then 2 when 'platform_admin' then 3 else 4 end
           limit 1) end;
$$;
revoke all on function public._role_label(uuid) from public, anon, authenticated;

create or replace function public.worker_mobile_get_threads_detail(_session_token text)
returns table(id uuid, name text, role text, last_message text, last_at timestamptz, unread integer)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare w record;
begin
  select * into w from public._worker_mobile_user(_session_token);
  return query
  select t.id,
         coalesce((select string_agg(coalesce(pr.full_name, 'Team member'), ', ' order by pr.full_name)
                     from public.thread_participants o left join public.profiles pr on pr.id = o.user_id
                    where o.thread_id = t.id and o.user_id <> w.user_id), t.title, 'Conversation'),
         (select public._role_label(o.user_id) from public.thread_participants o
           where o.thread_id = t.id and o.user_id <> w.user_id limit 1),
         (select public._msg_decode(m.encrypted_content) from public.secure_messages m where m.thread_id = t.id order by m.created_at desc limit 1),
         coalesce((select max(m.created_at) from public.secure_messages m where m.thread_id = t.id), t.created_at),
         (select count(*)::int from public.secure_messages m where m.thread_id = t.id and m.sender_id <> w.user_id
            and m.created_at > coalesce(p.last_read_at, 'epoch'::timestamptz))
    from public.thread_participants p
    join public.message_threads t on t.id = p.thread_id and t.tenant_id = w.tenant_id
   where p.user_id = w.user_id
   order by 5 desc
   limit 50;
end; $$;
revoke all on function public.worker_mobile_get_threads_detail(text) from public;
grant execute on function public.worker_mobile_get_threads_detail(text) to anon, authenticated;

create or replace function public.worker_mobile_get_profile(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; e record; m record; v_today date; v_super numeric; v_programs jsonb; v_quals jsonb; v_docs jsonb;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  select * into e from public.employees where id = _session.employee_id;
  select classification_level, pay_point, employment_type into m from public.schads_worker_mapping
   where employee_id = e.id and status = 'confirmed' order by updated_at desc limit 1;

  -- Programs the worker has actually worked in (last 6 months).
  select coalesce(jsonb_agg(distinct case c.segment when 'aged_care' then 'Aged Care' when 'childcare' then 'Early Learning' else 'NDIS' end), '[]'::jsonb)
    into v_programs
    from public.client_shifts s join public.clients c on c.id = s.client_id
   where s.employee_id = e.id and s.shift_date >= v_today - 183;

  -- Employer super rate as last paid, else the Superannuation Guarantee (12% from 1 July 2025).
  select coalesce((pe.breakdown_json->>'superRate')::numeric, 0.12) into v_super
    from public.payroll_entries pe join public.payroll_runs pr on pr.id = pe.payroll_run_id
   where pe.employee_id = e.id and pr.approved_at is not null order by pr.period_end desc limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', q.id, 'type', q.qualification_type::text, 'number', q.qualification_number,
           'issue_date', q.issue_date, 'expiry_date', q.expiry_date, 'has_file', q.document_url is not null,
           'days', case when q.expiry_date is not null then q.expiry_date - v_today end,
           'ai_read', q.ai_read, 'verified', q.verified_at is not null)
         order by q.expiry_date nulls last), '[]'::jsonb)
    into v_quals
    from public.employee_qualifications q where q.employee_id = e.id and q.deleted_at is null;

  select coalesce(jsonb_agg(jsonb_build_object('name', d.document_name, 'type', d.document_type, 'expiry_date', d.expiry_date,
           'issued_date', d.issued_date, 'status', d.status, 'verified', d.verified_at is not null) order by d.document_name), '[]'::jsonb)
    into v_docs
    from public.document_compliance d where d.employee_id = e.id;

  return jsonb_build_object(
    'full_name', e.full_name, 'job_position', e.job_position, 'address', e.address,
    'date_of_birth', e.date_of_birth, 'phone', e.phone, 'email', e.email,
    'employment_type', coalesce(m.employment_type, e.schads_employment_type),
    'schads', case when m.classification_level is not null then 'SCHADS L' || m.classification_level || coalesce('.' || m.pay_point, '') end,
    'programs', v_programs,
    'bank_bsb', e.bank_bsb, 'bank_mask', e.bank_account_number_mask, 'bank_name', e.bank_account_name,
    'super_fund', e.super_fund_name, 'super_usi_mask', e.super_usi_mask, 'super_member_mask', e.super_member_number_mask,
    'employer_super', coalesce(v_super, 0.12), 'voluntary_super_pct', coalesce(e.voluntary_super_pct, 0),
    'emergency', jsonb_strip_nulls(jsonb_build_object('name', e.emergency_contact_name, 'phone', e.emergency_contact_phone,
                   'relationship', e.emergency_contact_relationship)),
    'qualifications', v_quals, 'documents', v_docs, 'today', v_today);
end; $$;
revoke all on function public.worker_mobile_get_profile(text) from public;
grant execute on function public.worker_mobile_get_profile(text) to anon, authenticated;

-- Income per financial year (1 July – 30 June) from approved pay runs; the current year is YTD.
create or replace function public.worker_mobile_get_payment_summaries(_session_token text)
returns table(fy_start integer, gross numeric, tax numeric, super numeric, runs integer, current_year boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_fy int;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_fy := extract(year from current_date)::int - case when extract(month from current_date) < 7 then 1 else 0 end;
  return query
  select y.fy, coalesce(sum(pe.gross_pay), 0), coalesce(sum(pe.tax_amount), 0), coalesce(sum(pe.super_amount), 0), count(pe.id)::int, y.fy = v_fy
    from generate_series(v_fy - 2, v_fy) y(fy)
    left join public.payroll_runs pr on pr.tenant_id = _session.tenant_id and pr.approved_at is not null
         and pr.period_end between make_date(y.fy, 7, 1) and make_date(y.fy + 1, 6, 30)
    left join public.payroll_entries pe on pe.payroll_run_id = pr.id and pe.employee_id = _session.employee_id
   group by y.fy
   order by y.fy desc;
end; $$;
revoke all on function public.worker_mobile_get_payment_summaries(text) from public;
grant execute on function public.worker_mobile_get_payment_summaries(text) to anon, authenticated;

-- The phone's AI read of an uploaded certificate (called by the upload edge function). It fills
-- dates the record is missing or that the new certificate renews, and waits for a manager tick.
create or replace function public.worker_mobile_set_qualification_ai_read(_session_token text, _qualification_id uuid, _read jsonb)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; q record; v_exp date; v_iss date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select * into q from public.employee_qualifications where id = _qualification_id and deleted_at is null;
  if q.id is null or q.employee_id <> _session.employee_id then raise exception 'Qualification not found or not yours'; end if;
  begin v_exp := nullif(_read->>'expiry_date', '')::date; exception when others then v_exp := null; end;
  begin v_iss := nullif(_read->>'issue_date', '')::date; exception when others then v_iss := null; end;
  update public.employee_qualifications
     set ai_read = _read, ai_read_at = now(), verified_by = null, verified_at = null,
         expiry_date = case when v_exp is not null and (expiry_date is null or v_exp > expiry_date) then v_exp else expiry_date end,
         issue_date = coalesce(v_iss, issue_date),
         qualification_number = coalesce(qualification_number, nullif(btrim(_read->>'number'), '')),
         updated_at = now()
   where id = q.id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Certificate uploaded',
    (select full_name from public.employees where id = q.employee_id) || ' uploaded a ' || replace(q.qualification_type::text, '_', ' ')
      || coalesce(' (AI read: expires ' || to_char(v_exp, 'DD Mon YYYY') || ')', '') || ' — tick it off when checked.',
    'info', '/staff-compliance');
end; $$;
revoke all on function public.worker_mobile_set_qualification_ai_read(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.worker_mobile_set_qualification_ai_read(text, uuid, jsonb) to service_role;

-- Manager tick-off of a qualification's details.
create or replace function public.verify_employee_qualification(_qualification_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare q record;
begin
  select * into q from public.employee_qualifications where id = _qualification_id and deleted_at is null;
  if q.id is null or q.tenant_id <> public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;
  update public.employee_qualifications set verified_by = auth.uid(), verified_at = now() where id = q.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (q.tenant_id, auth.uid(), 'qualification_verified', 'employee_qualification', q.id,
          jsonb_build_object('expiry_date', q.expiry_date, 'ai_read', q.ai_read));
end; $$;
revoke all on function public.verify_employee_qualification(uuid) from public, anon;
grant execute on function public.verify_employee_qualification(uuid) to authenticated;
