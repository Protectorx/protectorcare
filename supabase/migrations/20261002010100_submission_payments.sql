-- G3 — the payment step for public provider invoices and reimbursements. They stopped at
-- 'queued_for_payment' ("downstream not built"): any manager could flip the status to 'paid' with no
-- amount, date or reference, nothing was audit-logged and the submitter was never told.
--
--  * submission_payments: one row per paid submission — amount (cents), payment date, payment
--    reference, who recorded it, the submitter-notification outcome. Staff read (same rule as
--    form_submissions); written only by form_submission_mark_paid.
--  * form_submission_mark_paid(): finance staff — the tenant's company_admin, or a platform_admin —
--    record the payment of a 'queued_for_payment' reimbursement / provider invoice. In one transaction:
--    payment row, submission → 'paid', linked reimbursement → 'paid', submission event, audit_logs row,
--    and the submitter notified (email queued to submitted_by_email; in-app too when the submission is
--    linked to a participant with a login). The result says exactly which notifications went
--    ('queued' | 'no_email' | 'failed'), so the screen never claims an email it couldn't queue.
--  * form_submission_transition(): 'paid' can no longer be set through it (only via mark_paid), and a
--    paid submission is final. Search path pinned, VOLATILE.
--
-- This records a payment made outside the platform (bank transfer); it does not move money. Routing
-- invoices into a plan-management entity's pm_invoice_intake is a separate decision (PR body).

create table if not exists public.submission_payments (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  submission_id  uuid not null unique references public.form_submissions(id) on delete cascade,
  amount_cents   bigint not null check (amount_cents > 0 and amount_cents <= 100000000),
  paid_on        date not null,
  reference      text not null check (length(btrim(reference)) between 1 and 120),
  note           text check (note is null or length(note) <= 1000),
  paid_by        uuid not null,
  notify_email   text not null default 'no_email' check (notify_email in ('queued','no_email','failed')),
  notify_in_app  boolean not null default false,
  created_at     timestamptz not null default now()
);
alter table public.submission_payments enable row level security;
alter table public.submission_payments force row level security;
drop policy if exists submission_payments_staff_read on public.submission_payments;
create policy submission_payments_staff_read on public.submission_payments
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(),'manager'::app_role)
           or public.has_role(auth.uid(),'company_admin'::app_role)
           or public.has_role(auth.uid(),'platform_admin'::app_role)));
revoke insert, update, delete on public.submission_payments from anon, authenticated;
grant select on public.submission_payments to authenticated;
create index if not exists submission_payments_tenant_idx on public.submission_payments (tenant_id, paid_on desc);

create or replace function public.form_submission_transition(
  _submission_id uuid, _new_status text, _note text default null
) returns void
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid       uuid := auth.uid();
  v_tenant    uuid;
  v_form_type public.form_type;
  v_status    text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'forbidden'; end if;
  if not (public.has_role(v_uid,'manager'::app_role)
       or public.has_role(v_uid,'company_admin'::app_role)
       or public.has_role(v_uid,'platform_admin'::app_role)) then
    raise exception 'forbidden';
  end if;
  if _new_status not in ('received','in_review','approved','queued_for_payment','rejected','closed') then
    if _new_status = 'paid' then
      raise exception 'use_mark_paid' using hint = 'Record the payment (amount, date, reference) to mark it paid.';
    end if;
    raise exception 'invalid status';
  end if;

  select tenant_id, form_type, status into v_tenant, v_form_type, v_status
    from public.form_submissions where id = _submission_id for update;
  if v_tenant is null then raise exception 'not found'; end if;
  if not public.has_role(v_uid,'platform_admin'::app_role)
     and v_tenant <> public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden';
  end if;
  if v_status = 'paid' then raise exception 'already_paid'; end if;
  if _new_status = 'queued_for_payment' and v_form_type::text not in ('reimbursement','provider_invoice') then
    raise exception 'not_payable';
  end if;

  update public.form_submissions set status = _new_status, updated_at = now() where id = _submission_id;
  if v_form_type = 'reimbursement' then
    update public.reimbursements set status = _new_status, updated_at = now() where submission_id = _submission_id;
  end if;
  insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
  values (v_tenant, _submission_id, 'status_changed', v_uid::text, jsonb_build_object('from', v_status, 'to', _new_status, 'note', _note));
end $$;
revoke all on function public.form_submission_transition(uuid, text, text) from public, anon;
grant execute on function public.form_submission_transition(uuid, text, text) to authenticated;

create or replace function public.form_submission_mark_paid(
  _submission_id uuid, _amount_cents bigint, _paid_on date, _reference text, _note text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  c_domain constant text := 'notify.prtcas.com.au';
  v_uid uuid := auth.uid();
  s public.form_submissions;
  v_ref text := btrim(coalesce(_reference, ''));
  v_note text := nullif(btrim(coalesce(_note, '')), '');
  v_email text; v_email_status text := 'no_email'; v_in_app boolean := false;
  v_pay uuid; v_label text; v_amount text; v_user uuid; v_tenant_name text; v_msg text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor()
     or not (public.has_role(v_uid,'company_admin'::app_role) or public.has_role(v_uid,'platform_admin'::app_role)) then
    raise exception 'finance_only' using errcode = '42501',
      hint = 'Only a company admin (finance) can record a payment.';
  end if;
  select * into s from public.form_submissions where id = _submission_id for update;
  if s.id is null then raise exception 'not found' using errcode = '42501'; end if;
  if not public.has_role(v_uid,'platform_admin'::app_role) and s.tenant_id <> public.get_user_tenant_id(v_uid) then
    raise exception 'not found' using errcode = '42501';
  end if;
  if s.form_type::text not in ('reimbursement','provider_invoice') then raise exception 'not_payable' using errcode = '22023'; end if;
  if s.status = 'paid' then raise exception 'already_paid' using errcode = '22023'; end if;
  if s.status <> 'queued_for_payment' then
    raise exception 'not_queued' using errcode = '22023', hint = 'Approve and queue it for payment first.';
  end if;
  if _amount_cents is null or _amount_cents <= 0 or _amount_cents > 100000000 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if _paid_on is null or _paid_on > (now() at time zone 'Australia/Sydney')::date then
    raise exception 'invalid_paid_on' using errcode = '22023', hint = 'The payment date can''t be in the future.';
  end if;
  if _paid_on < (s.submitted_at at time zone 'Australia/Sydney')::date then
    raise exception 'paid_before_submitted' using errcode = '22023';
  end if;
  if length(v_ref) < 1 or length(v_ref) > 120 then raise exception 'reference_required' using errcode = '22023'; end if;
  if v_note is not null and length(v_note) > 1000 then raise exception 'note_too_long' using errcode = '22023'; end if;

  insert into public.submission_payments (tenant_id, submission_id, amount_cents, paid_on, reference, note, paid_by)
  values (s.tenant_id, s.id, _amount_cents, _paid_on, v_ref, v_note, v_uid)
  returning id into v_pay;
  update public.form_submissions set status = 'paid', updated_at = now() where id = s.id;
  if s.form_type = 'reimbursement' then
    update public.reimbursements set status = 'paid', updated_at = now() where submission_id = s.id;
  end if;

  v_label := case when s.form_type = 'provider_invoice' then 'invoice' else 'reimbursement claim' end;
  v_amount := '$' || to_char(_amount_cents / 100.0, 'FM999,999,990.00');
  select name into v_tenant_name from public.tenants where id = s.tenant_id;
  v_msg := 'Your ' || v_label
        || coalesce(' ' || nullif(s.payload->>'invoice_number', ''), coalesce(' ' || nullif(s.payload->>'receipt_number', ''), ''))
        || ' was paid: ' || v_amount || ' on ' || to_char(_paid_on, 'DD Mon YYYY') || ', reference ' || v_ref || '.';

  -- Submitter: email (public forms) …
  v_email := lower(btrim(coalesce(s.submitted_by_email, '')));
  if v_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    begin
      perform public.enqueue_email('transactional_emails', jsonb_build_object(
        'message_id', 'submission-paid-' || s.id,
        'to', v_email,
        'from', coalesce(v_tenant_name, 'ProtectorCare') || ' <noreply@' || c_domain || '>',
        'sender_domain', c_domain,
        'subject', 'Payment made: your ' || v_label,
        'html', '<p>Hello,</p><p>' || public._html_escape(v_msg) || '</p><p>Please allow a few business days for the funds to clear.</p>',
        'text', 'Hello, ' || v_msg || ' Please allow a few business days for the funds to clear.',
        'purpose', 'transactional',
        'label', 'submission_paid',
        'tenant_id', s.tenant_id,
        'queued_at', now()));
      v_email_status := 'queued';
    exception when others then
      v_email_status := 'failed';
    end;
  end if;
  -- … and in-app when the submission belongs to a participant with a login.
  if s.participant_id is not null then
    select c.user_id into v_user from public.clients c where c.id = s.participant_id and c.tenant_id = s.tenant_id;
    if v_user is not null then
      perform public._notify_user(s.tenant_id, v_user, 'Payment made', v_msg, 'info', null);
      v_in_app := true;
    end if;
  end if;
  update public.submission_payments set notify_email = v_email_status, notify_in_app = v_in_app where id = v_pay;

  insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
  values (s.tenant_id, s.id, 'paid', v_uid::text,
          jsonb_build_object('payment_id', v_pay, 'amount_cents', _amount_cents, 'paid_on', _paid_on, 'reference', v_ref,
                             'notify_email', v_email_status, 'notify_in_app', v_in_app));
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (s.tenant_id, v_uid, 'submission_marked_paid', 'form_submission', s.id,
          jsonb_build_object('status', s.status),
          jsonb_build_object('status', 'paid', 'payment_id', v_pay, 'amount_cents', _amount_cents, 'paid_on', _paid_on,
                             'reference', v_ref, 'form_type', s.form_type));

  return jsonb_build_object('ok', true, 'payment_id', v_pay, 'notify_email', v_email_status, 'notify_in_app', v_in_app,
                            'email_to', case when v_email_status = 'queued' then v_email end);
end $$;
revoke all on function public.form_submission_mark_paid(uuid, bigint, date, text, text) from public, anon;
grant execute on function public.form_submission_mark_paid(uuid, bigint, date, text, text) to authenticated;

select public._attach_auditor_write_block();
