import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, ShieldCheck, ShieldAlert, Clock, Users, ChevronDown, ChevronRight } from "lucide-react";
import {
  requiredDocCodesForWorker,
  workerComplianceStatus,
  normalizeRole,
  effectiveRoleTemplates,
  type DocStatus,
  type RoleRequiredOverrides,
} from "@/lib/compliance-docs";
import { MetricValue } from "@/components/dashboard/MetricValue";
import { safePercent, formatPercent } from "@/lib/metric-format";
import BulkInviteWorkers from "@/components/BulkInviteWorkers";
import RoleComplianceTemplates from "@/components/RoleComplianceTemplates";
import ScreeningRecordsPanel from "@/components/ScreeningRecordsPanel";
import RegisterChecksPanel from "@/components/RegisterChecksPanel";
import { segmentOf } from "@/lib/segment-config";
import { QueryError } from "@/components/QueryError";

interface EmployeeRow {
  id: string;
  full_name: string | null;
  position: string | null;
  provider_id: string | null;
  is_active: boolean | null;
}
interface DocRow {
  employee_id: string;
  document_type: string;
  expiry_date: string | null;
  status: string | null;
  blocks_shifts: boolean | null;
}

interface WorkerStatus {
  employee: EmployeeRow;
  roleLabel: string;
  result: ReturnType<typeof workerComplianceStatus>;
  /** worst state — blocked (missing/expired blocking doc), at_risk (expiring), or ok */
  band: "blocked" | "at_risk" | "ok";
}

const stateBadge = (d: DocStatus) => {
  switch (d.state) {
    case "missing": return <Badge variant="destructive" className="text-[10px]">Missing</Badge>;
    case "awaiting_check": return <Badge variant="outline" className="text-[10px]">Uploaded — awaiting check</Badge>;
    case "expired": return <Badge variant="destructive" className="text-[10px]">Expired {d.daysUntil != null ? `${Math.abs(d.daysUntil)}d ago` : ""}</Badge>;
    case "expiring": return <Badge className="bg-warning text-white text-[10px]">Expires in {d.daysUntil}d</Badge>;
    default: return <Badge variant="secondary" className="text-[10px]">Valid</Badge>;
  }
};

/**
 * Worker Compliance Hub — per-worker roll-up. For every worker, derives the required docs
 * from their role (+ subcontractor status) and reconciles against document_compliance, so an
 * admin sees at a glance who is blocked, who is at risk, and exactly what's missing/expired.
 *
 * The required set is SEGMENT-dependent: an NDIS worker needs an NDIS Worker Screening Check,
 * an aged-care worker needs a National Police Certificate (an NDIS Worker Screening clearance
 * is accepted in its place). The hub follows the segment it is opened in.
 */
export default function WorkerComplianceHub({ segment }: { segment?: string } = {}) {
  const { tenant } = useAuth();
  const seg = segmentOf(segment ?? null);
  const [filter, setFilter] = useState<"all" | "blocked" | "at_risk" | "ok">("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const { data: employees = [], isLoading: loadingEmp, error: empError, refetch: refetchEmp, isFetching: empFetching } = useQuery({
    queryKey: ["compliance_employees", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<EmployeeRow[]> => {
      const { data, error } = await dbUntyped
        .from("employees")
        .select("id, full_name, position, provider_id, is_active")
        .eq("tenant_id", tenant!.id)
        .is("deleted_at", null);
      if (error) throw error;
      return ((data ?? []) as EmployeeRow[]).filter((e) => e.is_active !== false);
    },
    enabled: !!tenant,
  });

  const { data: roleOverrides = null, error: overridesError, refetch: refetchOverrides, isFetching: overridesFetching } = useQuery({
    queryKey: ["role_compliance_templates", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<RoleRequiredOverrides | null> => {
      const { data, error } = await dbUntyped.from("tenants").select("role_compliance_templates").eq("id", tenant!.id).maybeSingle();
      if (error) throw error;
      return (data as { role_compliance_templates?: RoleRequiredOverrides } | null)?.role_compliance_templates ?? null;
    },
    enabled: !!tenant,
  });

  const { data: docs = [], isLoading: loadingDocs, error: docsError, refetch: refetchDocs, isFetching: docsFetching } = useQuery({
    queryKey: ["compliance_docs_all", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<DocRow[]> => {
      const { data, error } = await dbUntyped
        .from("document_compliance")
        .select("employee_id, document_type, expiry_date, status, blocks_shifts")
        .eq("tenant_id", tenant!.id);
      if (error) throw error;
      return (data ?? []) as DocRow[];
    },
    enabled: !!tenant,
  });

  const workers: WorkerStatus[] = useMemo(() => {
    const templates = effectiveRoleTemplates(roleOverrides, seg);
    const byEmp = new Map<string, DocRow[]>();
    for (const d of docs) {
      const arr = byEmp.get(d.employee_id) ?? [];
      arr.push(d);
      byEmp.set(d.employee_id, arr);
    }
    return employees
      .map((emp) => {
        const required = requiredDocCodesForWorker(
          { position: emp.position, isSubcontractor: !!emp.provider_id, segment: seg },
          roleOverrides,
        );
        const result = workerComplianceStatus(
          required,
          (byEmp.get(emp.id) ?? []).map((d) => ({
            document_type: d.document_type,
            expiry_date: d.expiry_date,
            status: d.status,
            blocks_shifts: d.blocks_shifts,
          })),
          { segment: seg },
        );
        const blocked = result.docs.some((d) => (d.state === "missing" || d.state === "awaiting_check" || d.state === "expired") && d.blocksShifts);
        const band: WorkerStatus["band"] = blocked ? "blocked" : result.expiring > 0 ? "at_risk" : "ok";
        return { employee: emp, roleLabel: templates[normalizeRole(emp.position)].label, result, band };
      })
      .sort((a, b) => {
        const rank = { blocked: 0, at_risk: 1, ok: 2 };
        return rank[a.band] - rank[b.band] || (a.employee.full_name ?? "").localeCompare(b.employee.full_name ?? "");
      });
  }, [employees, docs, roleOverrides, seg]);

  const stats = useMemo(() => ({
    total: workers.length,
    blocked: workers.filter((w) => w.band === "blocked").length,
    at_risk: workers.filter((w) => w.band === "at_risk").length,
    ok: workers.filter((w) => w.band === "ok").length,
  }), [workers]);

  const shown = filter === "all" ? workers : workers.filter((w) => w.band === filter);
  // Zero workers is NOT 100% compliant — it is nothing to measure. safePercent returns null for
  // 0/0 so the header renders "—" instead of a green all-clear over an empty roster.
  const rate = safePercent(stats.ok, stats.total);

  // With docs = [] every worker would read "blocked"; with no employees it reads "nothing to measure".
  // Either would be a false compliance picture, so a failed source replaces the hub with the error.
  const hubError = empError || docsError || overridesError;
  if (hubError) {
    return (
      <QueryError
        what={empError ? "workers" : docsError ? "compliance documents" : "role compliance templates"}
        error={hubError}
        retrying={empFetching || docsFetching || overridesFetching}
        onRetry={() => { void refetchEmp(); void refetchDocs(); void refetchOverrides(); }}
      />
    );
  }

  if (loadingEmp || loadingDocs) {
    return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> Worker Compliance Hub</h2>
          <p className="text-sm text-muted-foreground">
            Every worker's document status against their role's requirements. Fully compliant:{" "}
            <MetricValue value={rate} format={(n) => formatPercent(n)} reason="Not computable — no workers on record yet" />
          </p>
        </div>
        <div className="flex gap-2">
          <RoleComplianceTemplates segment={seg} />
          <BulkInviteWorkers />
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard active={filter === "all"} onClick={() => setFilter("all")} icon={<Users className="h-3 w-3" />} label="Workers" value={stats.total} />
        <StatCard active={filter === "blocked"} onClick={() => setFilter("blocked")} icon={<ShieldAlert className="h-3 w-3 text-destructive" />} label="Blocked" value={stats.blocked} valueClass="text-destructive" />
        <StatCard active={filter === "at_risk"} onClick={() => setFilter("at_risk")} icon={<Clock className="h-3 w-3 text-warning-emphasis" />} label="At risk" value={stats.at_risk} valueClass="text-warning-emphasis" />
        <StatCard active={filter === "ok"} onClick={() => setFilter("ok")} icon={<ShieldCheck className="h-3 w-3 text-success" />} label="Compliant" value={stats.ok} valueClass="text-success" />
      </div>

      <Card>
        <CardContent className="p-0 divide-y">
          {shown.length === 0 ? (
            <div className="text-center text-muted-foreground py-10 text-sm">No workers in this view.</div>
          ) : shown.map((w) => {
            const open = expanded[w.employee.id];
            const issues = w.result.missing + w.result.expired + w.result.expiring;
            return (
              <div key={w.employee.id}>
                <button
                  className="w-full flex items-center justify-between gap-3 p-3 hover:bg-muted/30 text-left"
                  onClick={() => setExpanded((e) => ({ ...e, [w.employee.id]: !open }))}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                    <div className="min-w-0">
                      <p className="font-medium text-sm truncate">{w.employee.full_name ?? "Unnamed worker"}</p>
                      <p className="text-xs text-muted-foreground truncate">{w.roleLabel}{w.employee.provider_id ? " · subcontractor" : ""}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {w.band === "blocked" && <Badge variant="destructive" className="text-[10px]">Shift-blocked</Badge>}
                    {w.band === "at_risk" && <Badge className="bg-warning text-white text-[10px]">At risk</Badge>}
                    {w.band === "ok" && <Badge variant="secondary" className="text-[10px]">Compliant</Badge>}
                    {issues > 0 && <span className="text-xs text-muted-foreground">{w.result.missing}M · {w.result.expired}E · {w.result.expiring}⏳</span>}
                  </div>
                </button>
                {open && (
                  <div className="px-4 pb-3 pt-0 grid gap-1.5 sm:grid-cols-2">
                    {w.result.docs.map((d) => (
                      <div key={d.code} className="flex items-center justify-between gap-2 rounded border border-border/60 px-2.5 py-1.5">
                        <span className="text-xs">{d.label}{d.blocksShifts && (d.state === "missing" || d.state === "expired") ? <span className="ml-1 text-[10px] text-destructive">(blocks)</span> : ""}</span>
                        {stateBadge(d)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* The screening STATE MACHINE — registry-derived states that block
          rostering immediately (no manual override to cleared). */}
      <ScreeningRecordsPanel segment={seg} />

      {/* Banned-worker checks against the NDIS Commission's compliance and enforcement actions (NDIS only: the
          register covers NDIS providers and workers). */}
      {seg === "ndis" && <RegisterChecksPanel />}
    </div>
  );
}

function StatCard({ active, onClick, icon, label, value, valueClass }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; value: number; valueClass?: string }) {
  return (
    <Card className={`cursor-pointer ${active ? "ring-1 ring-primary" : ""}`} onClick={onClick}>
      <CardContent className="pt-4">
        <p className="text-xs text-muted-foreground flex items-center gap-1">{icon}{label}</p>
        <p className={`text-xl font-bold ${valueClass ?? ""}`}>{value}</p>
      </CardContent>
    </Card>
  );
}
