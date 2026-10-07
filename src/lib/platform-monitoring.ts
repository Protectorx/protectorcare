// PRTCAS Monitoring: the shape of prtcas_platform_monitoring() and the rule that turns it into a
// headline. Pure; unit-tested. The headline is derived from measured values only — there is no
// "All systems operational" unless nothing measured is wrong.

export type MonitoredJob = {
  name: string; schedule: string; active: boolean; last_run_at: string | null; last_status: string | null;
  last_message: string | null; runs_24h: number; failures_24h: number;
};
export type PlatformMonitoring = {
  jobs: MonitoredJob[];
  queues: {
    email_queued: number | null; email_dlq: number | null; email_failed_24h: number; email_sent_24h: number;
    webhooks_pending: number; webhooks_dead_24h: number; webhooks_delivered_24h: number;
    workflow_pending_stale: number; workflow_failed_24h: number; workflow_done_24h: number;
    stripe_events_failed_7d: number; stripe_events_stuck: number; dead_letters_unresolved: number;
    system_events_failed_24h: number; client_errors_24h: number; proda_failed: number;
  };
  audit_chain: { tenants_checked: number; broken: number; broken_tenants: Array<{ tenant: string; first_break_seq: number | null; anchored_at: string }>; last_anchor_at: string | null } | null;
  checked_at: string;
};

export function monitoringIssues(m: PlatformMonitoring): string[] {
  const out: string[] = [];
  const failing = m.jobs.filter((j) => j.active && (j.failures_24h > 0 || j.last_status === "failed"));
  if (failing.length) out.push(`${failing.length} scheduled job${failing.length === 1 ? "" : "s"} failing: ${failing.slice(0, 3).map((j) => j.name).join(", ")}${failing.length > 3 ? "…" : ""}`);
  const q = m.queues;
  if (q.email_queued == null) out.push("Email queue depth could not be measured");
  if ((q.email_dlq ?? 0) > 0) out.push(`${q.email_dlq} email${q.email_dlq === 1 ? "" : "s"} in the dead-letter queue`);
  if (q.email_failed_24h > 0) out.push(`${q.email_failed_24h} email${q.email_failed_24h === 1 ? "" : "s"} failed in 24 h`);
  if (q.webhooks_dead_24h > 0) out.push(`${q.webhooks_dead_24h} webhook deliver${q.webhooks_dead_24h === 1 ? "y" : "ies"} dead in 24 h`);
  if (q.workflow_pending_stale > 0) out.push(`${q.workflow_pending_stale} workflow event${q.workflow_pending_stale === 1 ? "" : "s"} waiting over 10 min`);
  if (q.workflow_failed_24h > 0) out.push(`${q.workflow_failed_24h} workflow event${q.workflow_failed_24h === 1 ? "" : "s"} failed in 24 h`);
  if (q.stripe_events_failed_7d > 0) out.push(`${q.stripe_events_failed_7d} Stripe event${q.stripe_events_failed_7d === 1 ? "" : "s"} failed in 7 days`);
  if (q.stripe_events_stuck > 0) out.push(`${q.stripe_events_stuck} Stripe event${q.stripe_events_stuck === 1 ? "" : "s"} stuck processing`);
  if (q.dead_letters_unresolved > 0) out.push(`${q.dead_letters_unresolved} unresolved dead-letter event${q.dead_letters_unresolved === 1 ? "" : "s"}`);
  if (q.proda_failed > 0) out.push(`${q.proda_failed} PRODA submission${q.proda_failed === 1 ? "" : "s"} failed`);
  if ((m.audit_chain?.broken ?? 0) > 0) out.push(`Audit chain broken for ${m.audit_chain!.broken} tenant${m.audit_chain!.broken === 1 ? "" : "s"}`);
  return out;
}
