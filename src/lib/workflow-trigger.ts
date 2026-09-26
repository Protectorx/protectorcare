/**
 * Tenant workflows are fired SERVER-SIDE now.
 *
 * Every trigger a workflow can be saved on (see WORKFLOW_TRIGGERS in workflow-catalog.ts) is
 * emitted by the database itself — public.tg_workflow_event on tasks / invoices / crm_deals /
 * sales_orders / employees queues the event in public.workflow_event_outbox, and the pg_cron job
 * dispatch-workflow-events delivers it to the execute-workflow edge function with delivery
 * tracking and retries. That covers records created by the billing cron and other server paths,
 * which a browser call never saw, and it survives the tab closing.
 *
 * Calling execute-workflow from the browser as well would run each workflow twice, and the other
 * event names still passed here by older call sites (care_plan_created, stock_moved, …) match no
 * saveable trigger. So this is intentionally a no-op kept for those call sites; it makes no
 * network request.
 */
export async function triggerWorkflow(
  _triggerType: string,
  _tenantId: string,
  _record: Record<string, unknown>,
  _userId: string,
): Promise<{ executed: 0; dispatched: "server" }> {
  return { executed: 0, dispatched: "server" };
}
