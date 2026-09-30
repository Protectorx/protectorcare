// Monitoring — Desktop design → PRTCAS-only ("System health, agent metrics, event bus status, and
// performance monitoring"). Everything here is measured across the whole platform by
// prtcas_platform_monitoring(): scheduled jobs, queues, the dead-letter queue, Stripe events, client
// error reports and audit-chain verification. The headline is derived from those numbers — it never
// claims "operational" on its own, and a failed read is shown as an error, not as zeros.
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, SectionLabel, StatCard, StatGrid, TableEmpty } from "@/components/admin/design";
import { dbRpc } from "@/integrations/supabase/db";
import { rpcMessage } from "@/lib/admin-design";
import { monitoringIssues, type PlatformMonitoring } from "@/lib/platform-monitoring";

type ErrorRow = { occurred_at: string; tenant_name: string | null; component: string | null; action: string | null; error_msg: string; url: string | null };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");
const n = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("en-AU"));

export default function Monitoring() {
  const m = useQuery({
    queryKey: ["prtcas_platform_monitoring"],
    meta: { errorInline: true },
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await dbRpc<PlatformMonitoring>("prtcas_platform_monitoring");
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
  });
  const errors = useQuery({
    queryKey: ["prtcas_recent_errors"],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<ErrorRow[]>("prtcas_recent_errors", { _limit: 25 });
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
  });

  const d = m.data;
  const issues = d ? monitoringIssues(d) : [];
  return (
    <div className="space-y-5">
      <Helmet><title>Monitoring — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Monitoring"
        description="Platform health across every tenant — scheduled jobs, queues, event bus and audit chains. Refreshes every minute."
        actions={d ? <Tag tone={issues.length ? "accent" : "neutral"}>{issues.length ? `${issues.length} issue${issues.length === 1 ? "" : "s"} need attention` : "No problems measured"}</Tag> : undefined}
      />
      {m.error ? <QueryError what="platform monitoring" error={m.error} onRetry={() => void m.refetch()} retrying={m.isFetching} /> : !d ? <Loading /> : (
        <>
          {issues.length > 0 && (
            <div className="border-2 border-l-4 border-border border-l-primary bg-card px-4 py-3 text-sm">
              <div className="text-[10px] uppercase tracking-[0.1em] text-primary">Needs attention</div>
              <ul className="mt-1 list-disc pl-5">{issues.map((i) => <li key={i}>{i}</li>)}</ul>
            </div>
          )}
          <StatGrid>
            <StatCard k="Email (24 h)" v={n(d.queues.email_sent_24h)} sub={`sent · ${n(d.queues.email_queued)} queued · ${n(d.queues.email_failed_24h)} failed · ${n(d.queues.email_dlq)} in DLQ`} />
            <StatCard k="Webhooks (24 h)" v={n(d.queues.webhooks_delivered_24h)} sub={`delivered · ${n(d.queues.webhooks_pending)} pending · ${n(d.queues.webhooks_dead_24h)} dead`} />
            <StatCard k="Workflow events (24 h)" v={n(d.queues.workflow_done_24h)} sub={`done · ${n(d.queues.workflow_pending_stale)} waiting >10 min · ${n(d.queues.workflow_failed_24h)} failed`} />
            <StatCard k="Dead-letter queue" v={n(d.queues.dead_letters_unresolved)} sub={`unresolved · ${n(d.queues.system_events_failed_24h)} system events failed (24 h)`} />
            <StatCard k="Stripe events" v={n(d.queues.stripe_events_failed_7d)} sub={`failed in 7 days · ${n(d.queues.stripe_events_stuck)} stuck`} />
            <StatCard k="Client errors (24 h)" v={n(d.queues.client_errors_24h)} sub="reported from browsers" />
            <StatCard k="PRODA submissions" v={n(d.queues.proda_failed)} sub="failed / rejected in the queue" />
            <StatCard k="Audit chains" v={d.audit_chain && d.audit_chain.tenants_checked > 0 ? `${d.audit_chain.tenants_checked - d.audit_chain.broken}/${d.audit_chain.tenants_checked}` : "—"}
              sub={d.audit_chain && d.audit_chain.tenants_checked > 0 ? `intact · last anchored ${when(d.audit_chain.last_anchor_at)}` : "no anchors yet"} />
          </StatGrid>
          {d.audit_chain && d.audit_chain.broken > 0 && (
            <p className="text-sm text-destructive">
              Chain break: {d.audit_chain.broken_tenants.map((b) => `${b.tenant} (entry ${b.first_break_seq ?? "?"})`).join(", ")} — investigate before any export. See <Link to="/admin/audit-log" className="underline">Audit log</Link>.
            </p>
          )}

          <section className="space-y-2">
            <SectionLabel>Scheduled jobs · {d.jobs.length}</SectionLabel>
            <DesignTable cols={["Job", "Schedule", "Last run", "Status", "Runs / failures (24 h)"]}
              empty={d.jobs.length === 0 ? <TableEmpty>No scheduled jobs are registered.</TableEmpty> : null}>
              {d.jobs.map((j) => (
                <tr key={j.name}>
                  <td className="font-semibold">{j.name}{!j.active && <span className="ml-1 text-xs font-normal text-foreground/50">(paused)</span>}</td>
                  <td className="font-mono text-xs">{j.schedule}</td>
                  <td className="whitespace-nowrap">{when(j.last_run_at)}</td>
                  <td>
                    <Tag tone={j.last_status === "failed" ? "accent" : j.last_status === "succeeded" ? "neutral" : "outline"}>{j.last_status ?? "not run yet"}</Tag>
                    {j.last_status === "failed" && j.last_message && <span className="block max-w-[360px] truncate text-xs text-foreground/60" title={j.last_message}>{j.last_message}</span>}
                  </td>
                  <td className="tabular-nums">{j.runs_24h} / <span className={j.failures_24h ? "font-bold text-primary" : undefined}>{j.failures_24h}</span></td>
                </tr>
              ))}
            </DesignTable>
          </section>
        </>
      )}

      <section className="space-y-2">
        <SectionLabel>Latest client error reports</SectionLabel>
        {errors.error ? <QueryError compact what="error reports" error={errors.error} onRetry={() => void errors.refetch()} retrying={errors.isFetching} />
          : errors.isLoading ? <Loading /> : (
          <DesignTable cols={["When", "Tenant", "Where", "Error"]} empty={(errors.data ?? []).length === 0 ? <TableEmpty>No client errors reported.</TableEmpty> : null}>
            {(errors.data ?? []).map((e, i) => (
              <tr key={`${e.occurred_at}-${i}`}>
                <td className="whitespace-nowrap">{when(e.occurred_at)}</td>
                <td>{e.tenant_name ?? "—"}</td>
                <td className="text-xs">{[e.component, e.action].filter(Boolean).join(" · ") || "—"}</td>
                <td className="max-w-[420px] text-xs">{e.error_msg}</td>
              </tr>
            ))}
          </DesignTable>
        )}
      </section>
      <p className="text-xs text-foreground/60">
        Credential checks for email, SMS, Stripe and accounting are on <Link to="/settings/integrations" className="underline">Integrations status</Link>.
      </p>
    </div>
  );
}
