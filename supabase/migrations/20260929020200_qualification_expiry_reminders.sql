-- Qualification expiry reminders that actually send (audit automations-11).
--
-- The qualification-expiry-reminders cron function matched expiry_date == today + 90/30/7/0
-- exactly (one missed or failed run and that reminder tier was skipped for good), swallowed
-- in-app notify errors, never told managers, and logged every email as 'suppressed /
-- email_pipeline_not_implemented' even when the tenant had switched expiry reminders on — although
-- the transactional email queue (enqueue_email → process-email-queue) is what every other product
-- email already uses.
--
-- run_qualification_expiry_reminders() now does the whole job in one transaction:
--   * RANGE matching: every live qualification expiring within 90 days (or up to 7 days ago) is in
--     scope; its tier is the most urgent one it has reached (90 → 30 → 7 → expired).
--   * A sent-log (qualification_reminder_log, unique per qualification + expiry date + tier):
--     a tier is sent once; a missed day catches up on the next run; once a more urgent tier has
--     gone out the less urgent ones are not sent late. A renewed qualification (new expiry date)
--     starts fresh.
--   * Worker gets an in-app notification (when they have a login); managers get one from the
--     30-day tier on; the worker is EMAILED through enqueue_email only when the tenant opted in
--     (tenant_settings.settings->>'expiry_reminders_enabled' = true). Not opted in / no email
--     address is recorded as such — nothing is reported as sent that was not queued.

create table if not exists public.qualification_reminder_log (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  qualification_id   uuid not null references public.employee_qualifications(id) on delete cascade,
  employee_id        uuid,
  expiry_date        date not null,
  tier               int not null check (tier in (0, 7, 30, 90)),
  email_status       text not null check (email_status in ('queued','not_opted_in','no_email')),
  email_message_id   text,
  worker_notified    boolean not null default false,
  managers_notified  int not null default 0,
  created_at         timestamptz not null default now(),
  unique (qualification_id, expiry_date, tier)
);
create index if not exists qualification_reminder_log_tenant_idx on public.qualification_reminder_log (tenant_id, created_at desc);

alter table public.qualification_reminder_log enable row level security;
drop policy if exists qrl_staff_read on public.qualification_reminder_log;
create policy qrl_staff_read on public.qualification_reminder_log for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete, truncate on public.qualification_reminder_log from anon, authenticated;
revoke all on public.qualification_reminder_log from anon;

create or replace function public._html_escape(_s text)
returns text language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select replace(replace(replace(replace(coalesce(_s, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
$$;

create or replace function public.run_qualification_expiry_reminders(p_today date default current_date)
returns jsonb
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  q record; v_tier int; v_days int; v_when text; v_type text; v_enabled boolean; v_tenant_name text;
  v_status text; v_msg_id text; v_mgr int; v_worker boolean;
  v_sent int := 0; v_queued int := 0; v_not_opted int := 0; v_no_email int := 0;
  c_domain constant text := 'notify.prtcas.com.au';
begin
  for q in
    select eq.id, eq.tenant_id, eq.employee_id, eq.qualification_type::text as qtype, eq.expiry_date,
           e.full_name, e.email, e.user_id
      from public.employee_qualifications eq
      join public.employees e on e.id = eq.employee_id
     where eq.deleted_at is null and eq.expiry_date is not null
       and eq.expiry_date between p_today - 7 and p_today + 90
       and e.deleted_at is null and coalesce(e.is_active, true)
     order by eq.expiry_date
  loop
    v_days := q.expiry_date - p_today;
    v_tier := case when v_days <= 0 then 0 when v_days <= 7 then 7 when v_days <= 30 then 30 else 90 end;
    -- this tier, or a more urgent one, already went out for this expiry date
    continue when exists (select 1 from public.qualification_reminder_log l
                           where l.qualification_id = q.id and l.expiry_date = q.expiry_date and l.tier <= v_tier);

    v_type := initcap(replace(q.qtype, '_', ' '));
    v_when := case when v_days < 0 then 'expired on ' || to_char(q.expiry_date, 'DD Mon YYYY')
                   when v_days = 0 then 'expires today'
                   else 'expires on ' || to_char(q.expiry_date, 'DD Mon YYYY') || ' (in ' || v_days || ' day' || case when v_days = 1 then '' else 's' end || ')' end;

    -- worker, in-app
    v_worker := q.user_id is not null;
    if v_worker then
      perform public._notify_user(q.tenant_id, q.user_id, 'Document expiring',
        'Your ' || v_type || ' ' || v_when || '. Upload the renewal from your profile.',
        case when v_tier <= 7 then 'warning' else 'info' end, '/worker');
    end if;

    -- managers, in-app, from the 30-day tier on
    v_mgr := 0;
    if v_tier <= 30 then
      v_mgr := public._notify_tenant_managers(q.tenant_id,
        case when v_days < 0 then 'Worker qualification expired' else 'Worker qualification expiring' end,
        coalesce(q.full_name, 'A worker') || '''s ' || v_type || ' ' || v_when || '.',
        case when v_tier <= 7 then 'warning' else 'info' end, '/hr');
    end if;

    -- worker, email (tenant opt-in)
    select coalesce((ts.settings->>'expiry_reminders_enabled')::boolean, false) into v_enabled
      from public.tenant_settings ts where ts.tenant_id = q.tenant_id;
    v_enabled := coalesce(v_enabled, false);
    v_msg_id := null;
    if not v_enabled then
      v_status := 'not_opted_in'; v_not_opted := v_not_opted + 1;
    elsif coalesce(btrim(q.email), '') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
      v_status := 'no_email'; v_no_email := v_no_email + 1;
    else
      select name into v_tenant_name from public.tenants where id = q.tenant_id;
      v_msg_id := 'qual-expiry-' || q.id || '-' || v_tier || '-' || q.expiry_date;
      perform public.enqueue_email('transactional_emails', jsonb_build_object(
        'message_id', v_msg_id,
        'to', btrim(q.email),
        'from', coalesce(v_tenant_name, 'ProtectorCare') || ' <noreply@' || c_domain || '>',
        'sender_domain', c_domain,
        'subject', case when v_days <= 0 then 'Action needed: your ' || v_type || ' ' || v_when
                        else 'Reminder: your ' || v_type || ' ' || v_when end,
        'html', '<p>Hi ' || public._html_escape(coalesce(q.full_name, 'there')) || ',</p>'
                || '<p>Your <strong>' || public._html_escape(v_type) || '</strong> ' || public._html_escape(v_when) || '.</p>'
                || '<p>Please upload the renewed document from your ' || public._html_escape(coalesce(v_tenant_name, 'ProtectorCare'))
                || ' worker profile so you can keep being rostered.</p>',
        'text', 'Hi ' || coalesce(q.full_name, 'there') || ', your ' || v_type || ' ' || v_when
                || '. Please upload the renewed document from your ' || coalesce(v_tenant_name, 'ProtectorCare') || ' worker profile.',
        'purpose', 'transactional',
        'label', 'qualification_expiry_reminder',
        'tenant_id', q.tenant_id,
        'queued_at', now()));
      v_status := 'queued'; v_queued := v_queued + 1;
    end if;

    insert into public.qualification_reminder_log
      (tenant_id, qualification_id, employee_id, expiry_date, tier, email_status, email_message_id, worker_notified, managers_notified)
    values (q.tenant_id, q.id, q.employee_id, q.expiry_date, v_tier, v_status, v_msg_id, v_worker, v_mgr);
    v_sent := v_sent + 1;
  end loop;

  return jsonb_build_object('reminders', v_sent, 'emails_queued', v_queued, 'not_opted_in', v_not_opted,
                            'no_email', v_no_email, 'as_of', p_today, 'run_at', now());
end $$;
revoke all on function public.run_qualification_expiry_reminders(date) from public, anon, authenticated;
grant execute on function public.run_qualification_expiry_reminders(date) to service_role;

select public._attach_auditor_write_block();
