-- Tenant workflow events are run by the Rust service's job runner, no longer posted to an edge function.
--
-- Until now the 'dispatch-workflow-events' job ran dispatch_workflow_events(), which, with the vault's
-- supabase_url and service_role_key set, queued one net.http_post per event to the execute-workflow edge
-- function, each request carrying the service key in its headers, and marked the event dispatched. On the
-- Rust stack nothing sends net.http_request_queue, so every event ended 'failed' after five tries (or, with the
-- vault secrets unset, stayed 'pending' for ever).
--
-- Now:
--   1. dispatch_workflow_events() does only the outbox's bookkeeping: it settles events the old dispatcher
--      left 'dispatched' (from pg_net's recorded responses, or after 30 minutes with none), queues
--      invoice_overdue for unpaid invoices past due, and removes finished events after 30 days. It reads no
--      vault secret and posts nothing.
--   2. The job's command is a single post to '/functions/v1/execute-workflow' with no key at all, which the
--      Rust job runner never sends: it calls its own execute-workflow in its place (backend/src/workflows.rs),
--      which runs that bookkeeping and then claims, runs and settles the due events.
--   3. workflow_event_outbox.action_results records each action that has its outcome, so an event tried again
--      runs only the actions not yet done.
--
-- Apply with the switch to the Rust service: under pg_cron and pg_net the new command would post without a
-- key, be refused, and leave events pending.

alter table public.workflow_event_outbox
  add column if not exists action_results jsonb not null default '{}'::jsonb;
comment on column public.workflow_event_outbox.action_results is
  'Outcome of each workflow action already run for this event, by action id: {"ok": true} or {"ok": false, "error": ...}. Written by the service in the same transaction as the action; a retry skips these.';

create or replace function public.dispatch_workflow_events(p_limit int default 50)
returns jsonb
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_reconcile jsonb; v_overdue int; v_cleaned int; v_pending int;
begin
  -- (p_limit is kept for the signature's callers: the service decides how many events it runs)
  v_reconcile := public._workflow_outbox_reconcile();
  v_overdue := public._workflow_outbox_sweep_overdue();

  delete from public.workflow_event_outbox
   where status in ('done','skipped') and completed_at < now() - interval '30 days';
  get diagnostics v_cleaned = row_count;

  select count(*) into v_pending from public.workflow_event_outbox where status = 'pending';
  return jsonb_build_object('status', 'ran', 'executed_by', 'service', 'pending', v_pending,
                            'overdue_enqueued', v_overdue, 'cleaned_up', v_cleaned,
                            'reconcile', v_reconcile, 'run_at', now());
end $$;
revoke all on function public.dispatch_workflow_events(int) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'dispatch-workflow-events') then
    perform cron.unschedule('dispatch-workflow-events');
  end if;
  perform cron.schedule('dispatch-workflow-events', '*/2 * * * *', $cron$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/execute-workflow',
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $cron$);
end $$;
