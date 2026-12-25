// The Ops Inbox — exception-only administration (OPS-INBOX-SPEC).
//
// One queue, canon ranking (statutory by clock → money by |net| → operational
// by age), same-cause groups render as one card with one fix, and statutory
// items only ever resolve one-by-one. The metrics header is the honesty panel:
// if the numbers are bad, the product says so.
import { orgDateOf } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { buildQueue, computeMetrics, stpRateAtTolerance, type OpsExceptionRow, type QueueCard, type TimesheetSample } from "@/lib/ops-inbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Inbox, ShieldAlert, Settings2, Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";

const TYPE_LABEL: Record<string, string> = {
  incident_clock: "Incident clock",
  screening_block: "Screening",
  claim_rejection: "Claim rejection",
  timesheet_delta: "Timesheet variance",
  cancellation_payable: "Cancellation payable",
  remittance_mismatch: "Remittance mismatch",
  funding_period_gap: "Funding period gap",
  handoff_expiring: "Handover expiring",
  roc_drift: "RoC drift",
  unfunded_booking: "Unfunded booking",
  document_missing: "Document check",
};

const money = (n: number) =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// NAVIGATION actions: clicking takes you to the surface where the fix happens
// and does NOT resolve the card — the card closes itself (close_healed / the
// system triggers) once the underlying cause is actually gone. Every other
// action key resolves via the RPC, and the resolution trigger PERFORMS it
// (approve/trim/reject the timesheet, confirm the booking + escort shift,
// record privately-funded, notify the worker).
const NAV_ACTIONS: Record<string, (first: OpsExceptionRow) => string> = {
  open_notification: (f) =>
    f.source_table === "regulatory_notifications" ? `/regulatory-notifications/${f.source_id}` : "/regulatory-notifications",
  check_plan: () => "/funding-periods",
  attach_line: () => "/client-management",
  stage_reassignment: () => "/planning",
  resubmit: () => "/client-management",
};

export default function OpsInbox() {
  const { tenant, user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [policyOpen, setPolicyOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState({ enabled: false, tolerance_minutes: "15" });

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["ops-exceptions", tenant?.id],
    queryFn: async (): Promise<OpsExceptionRow[]> => {
      const { data, error } = await dbUntyped.from("ops_exceptions")
        .select("*").eq("tenant_id", tenant!.id)
        .order("created_at", { ascending: false }).limit(500);
      if (error) throw new Error(error.message);
      return (data ?? []) as OpsExceptionRow[];
    },
    enabled: !!tenant,
    refetchInterval: 60_000,
  });

  const { data: autoApprovedWeek = 0 } = useQuery({
    queryKey: ["ops-stp-week", tenant?.id],
    queryFn: async () => {
      const since = new Date(Date.now() - 7 * 86400000).toISOString();
      const { count, error } = await dbUntyped.from("timesheet_automation_log")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant!.id).eq("kind", "auto_approved").gte("created_at", since);
      if (error) throw error;
      return count ?? 0;
    },
    enabled: !!tenant,
  });

  const { data: rule } = useQuery({
    queryKey: ["ops-rule-ts01", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("ops_policy_rules")
        .select("enabled, params, version").eq("tenant_id", tenant!.id).eq("rule_id", "TS-01").maybeSingle();
      if (error) throw error;
      return data ?? { enabled: false, params: { tolerance_minutes: 15 }, version: 1 };
    },
    enabled: !!tenant,
  });

  // Tolerance preview: the last 4 weeks of REAL submitted timesheets vs roster.
  const { data: samples = [] } = useQuery({
    queryKey: ["ops-stp-preview", tenant?.id],
    queryFn: async (): Promise<TimesheetSample[]> => {
      const since = orgDateOf(Date.now() - 28 * 86400000);
      const [tsRes, shiftRes] = await Promise.all([
        dbUntyped.from("worker_timesheets")
          .select("employee_id, week_start, total_hours")
          .eq("tenant_id", tenant!.id).gte("week_start", since)
          .in("status", ["submitted", "approved"]),
        dbUntyped.from("client_shifts")
          .select("employee_id, shift_date, start_time, end_time")
          .eq("tenant_id", tenant!.id).eq("status", "completed").gte("shift_date", since),
      ]);
      const rostered = new Map<string, number>();
      for (const s of shiftRes.data ?? []) {
        const d = new Date(s.shift_date + "T00:00:00Z");
        const monday = new Date(d);
        monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        const key = `${s.employee_id}|${monday.toISOString().slice(0, 10)}`;
        const [sh, sm] = s.start_time.split(":").map(Number);
        const [eh, em] = s.end_time.split(":").map(Number);
        let hours = (eh * 60 + em - sh * 60 - sm) / 60;
        if (hours <= 0) hours += 24;
        rostered.set(key, (rostered.get(key) ?? 0) + hours);
      }
      return (tsRes.data ?? []).map((t: { employee_id: string; week_start: string; total_hours: number }) => ({
        submittedHours: Number(t.total_hours),
        rosteredHours: rostered.get(`${t.employee_id}|${t.week_start}`) ?? 0,
      }));
    },
    enabled: !!tenant && policyOpen,
  });

  const cards = useMemo(() => buildQueue(rows), [rows]);
  const metrics = useMemo(() => computeMetrics(rows), [rows]);

  const resolve = useMutation({
    mutationFn: async ({ card, action }: { card: QueueCard; action: string }) => {
      if (card.isGroup) {
        const { data, error } = await dbRpc<{ resolved: number }>("resolve_ops_exception_group",
          { _group_key: card.key, _action: action, _note: null });
        if (error) throw new Error(error.message);
        return data!.resolved;
      }
      const { error } = await dbRpc("resolve_ops_exception",
        { _exception: card.items[0].id, _action: action, _note: null });
      if (error) throw new Error(error.message);
      return 1;
    },
    onSuccess: (n) => {
      qc.invalidateQueries({ queryKey: ["ops-exceptions"] });
      toast.success(n > 1 ? `Cause cleared — ${n} exceptions resolved in one commit` : "Resolved — the action was applied");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saveRule = useMutation({
    mutationFn: async () => {
      const { error } = await dbUntyped.from("ops_policy_rules").upsert({
        tenant_id: tenant!.id, rule_id: "TS-01",
        enabled: ruleForm.enabled,
        params: { tolerance_minutes: Math.max(0, Number(ruleForm.tolerance_minutes) || 15), geofence_required: false },
        updated_by: user?.id ?? null,
      }, { onConflict: "tenant_id,rule_id" });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ops-rule-ts01"] });
      setPolicyOpen(false);
      toast.success("Policy updated — applies prospectively only");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openPolicy = () => {
    setRuleForm({
      enabled: Boolean(rule?.enabled),
      tolerance_minutes: String(rule?.params?.tolerance_minutes ?? 15),
    });
    setPolicyOpen(true);
  };

  const previewAt = (mins: number) => stpRateAtTolerance(samples, mins);

  return (
    <div className="space-y-4">
      <Helmet><title>Ops Inbox — ProtectorCare</title></Helmet>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
            <Inbox className="h-6 w-6" /> Ops Inbox
          </h1>
          <p className="text-sm text-muted-foreground">
            Everything that matched policy was processed straight through. This queue is the
            remainder — statutory clocks first, then money by impact, then operational by age.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={openPolicy}>
          <Settings2 className="h-4 w-4 mr-1" /> Auto-approve policy
        </Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: "Open exceptions", value: String(metrics.openCount) },
          { label: "Statutory", value: String(metrics.statutoryCount), tone: metrics.statutoryCount > 0 ? "bad" : "" },
          { label: "$ at risk in queue", value: money(metrics.dollarsAtRisk) },
          { label: "Median time to clear", value: metrics.medianClearHours == null ? "—" : `${metrics.medianClearHours}h` },
          { label: "Auto-approved (7d)", value: String(autoApprovedWeek) },
        ].map((k) => (
          <div key={k.label} className="kpi-card">
            <p className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground mb-0.5">{k.label}</p>
            <p className={`text-2xl font-extrabold tracking-tight ${k.tone === "bad" ? "text-destructive" : ""}`}>{k.value}</p>
          </div>
        ))}
      </div>

      {isLoading ? (
        <Card><CardContent className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></CardContent></Card>
      ) : cards.length === 0 ? (
        <Card><CardContent className="py-12 text-center">
          <CheckCircle2 className="h-8 w-8 mx-auto text-success mb-2" />
          <p className="text-sm font-medium">Queue clear.</p>
          <p className="text-xs text-muted-foreground">Nothing needs a human right now — that is the product working.</p>
        </CardContent></Card>
      ) : (
        <div className="space-y-2">
          {cards.map((card) => {
            const first = card.items[0];
            return (
              <Card key={card.key} className={card.severity === "statutory" ? "border-destructive/50" : ""}>
                <CardContent className="pt-4 pb-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {card.severity === "statutory" && <ShieldAlert className="h-4 w-4 text-destructive" />}
                    <Badge variant={card.severity === "statutory" ? "destructive" : card.severity === "money" ? "default" : "secondary"}>
                      {card.severity}
                    </Badge>
                    <Badge variant="outline">{TYPE_LABEL[first.type] ?? first.type}</Badge>
                    {card.isGroup && <Badge variant="secondary">{card.items.length} records · one fix</Badge>}
                    {first.rule_id && (
                      <span className="text-[11px] text-muted-foreground font-mono">
                        {first.rule_id} v{first.rule_version}
                      </span>
                    )}
                    <span className="text-[11px] text-muted-foreground ml-auto">
                      {card.deadline
                        ? `due ${formatDistanceToNow(new Date(card.deadline), { addSuffix: true })}`
                        : `raised ${formatDistanceToNow(new Date(card.createdAt), { addSuffix: true })}`}
                    </span>
                  </div>
                  <p className="text-sm">{card.isGroup ? `${card.items.length} × ${first.cause}` : first.cause}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    {(first.impact?.cost != null || first.impact?.revenue != null || card.net !== 0) && (
                      <span className="text-xs text-muted-foreground">
                        {first.impact?.cost != null && <>cost {money(Number(first.impact.cost))} · </>}
                        {first.impact?.revenue != null && !card.isGroup && <>revenue {money(Number(first.impact.revenue))} · </>}
                        net <strong className={card.net < 0 ? "text-destructive" : ""}>{money(card.net)}</strong>
                      </span>
                    )}
                    <span className="ml-auto flex gap-1.5">
                      {(first.actions ?? []).map((a) => (
                        <Button key={a.key} size="sm" variant={a.suggested ? "default" : "outline"} className="h-7 text-xs"
                          disabled={resolve.isPending}
                          onClick={() => {
                            const dest = NAV_ACTIONS[a.key];
                            if (dest) navigate(dest(first));
                            else resolve.mutate({ card, action: a.key });
                          }}>
                          {a.label}
                        </Button>
                      ))}
                      <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={resolve.isPending}
                        onClick={() => resolve.mutate({ card, action: "dismiss" })}>
                        Dismiss
                      </Button>
                    </span>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={policyOpen} onOpenChange={setPolicyOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Auto-approve policy — rule TS-01</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={ruleForm.enabled}
                onChange={(e) => setRuleForm((p) => ({ ...p, enabled: e.target.checked }))} />
              Auto-approve timesheets that match the roster within tolerance
            </label>
            <div>
              <Label>Tolerance (minutes)</Label>
              <Input type="number" min={0} value={ruleForm.tolerance_minutes}
                onChange={(e) => setRuleForm((p) => ({ ...p, tolerance_minutes: e.target.value }))} />
            </div>
            <div className="rounded-md border bg-muted/40 p-2.5 text-xs space-y-1">
              <p className="font-medium">What each tolerance would have auto-approved (last 4 weeks, real data):</p>
              {samples.length === 0 ? (
                <p className="text-muted-foreground">No submitted timesheets in the last 4 weeks — nothing to preview yet.</p>
              ) : (
                <p className="text-muted-foreground">
                  {[10, 15, 20, 30].map((m) => {
                    const r = previewAt(m);
                    return `${m} min → ${r == null ? "—" : `${r}%`}`;
                  }).join(" · ")}
                  {" "}({samples.length} timesheet{samples.length === 1 ? "" : "s"})
                </p>
              )}
              <p className="text-muted-foreground">
                Changes apply prospectively only. Every auto-approval is stamped with the rule
                version that made it (currently v{rule?.version ?? 1}). Statutory items are never
                auto-approvable.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPolicyOpen(false)}>Cancel</Button>
            <Button onClick={() => saveRule.mutate()} disabled={saveRule.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
