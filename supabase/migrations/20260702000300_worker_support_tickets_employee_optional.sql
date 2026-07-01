-- worker_support_tickets.employee_id was NOT NULL, but a ticket is identified by
-- submitted_by (the auth user). The worker support UI submits with submitted_by
-- and has no employee_id to hand, so every submission failed the not-null
-- constraint. Make employee_id optional; it can be linked later by staff.
alter table public.worker_support_tickets alter column employee_id drop not null;
