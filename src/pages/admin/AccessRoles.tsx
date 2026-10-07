// Access & roles — Desktop design → PRTCAS platform admin only. The two-tier compliance separation
// (Tier 1 auditor read-only, Tier 2 manager with the dual-factor override), the platform switch for
// that override, and the role matrix the RLS policies enforce.
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { DesignTable, Loading } from "@/components/admin/design";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { rpcMessage } from "@/lib/admin-design";
import { QueryError } from "@/components/QueryError";

type Overview = { dual_factor: boolean; auditor_seats: number; roles: Record<string, number> };

// What each role reaches. Mirrors the RLS model: caseload/managed-plan scoping for partners,
// own-shift scoping for workers, consent-gated family access, read-only auditors.
const MATRIX: string[][] = [
  ["Support Coordinator", "Caseload only", "Budgets (read)", "—", "—", "Yes"],
  ["Plan Manager", "Managed plans only", "Claims & payments", "—", "—", "Yes"],
  ["Provider Manager", "Own clients", "Invoicing", "Full", "—", "Yes"],
  ["Worker", "Assigned shifts only", "—", "Own shifts", "—", "Yes"],
  ["Family / nominee", "Consented client only", "Per consent", "—", "—", "Consent state drives visibility"],
  ["Tier 1 Auditor", "All (read-only)", "Read-only", "Read-only", "Full read", "Bypass logged"],
];

export default function AccessRoles() {
  const qc = useQueryClient();
  const { aal } = useAuth();
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["prtcas_access_overview"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Overview>("prtcas_access_overview");
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
  });
  const toggle = useMutation({
    mutationFn: async (on: boolean) => {
      const { error } = await dbRpc("prtcas_set_dual_factor", { _on: on });
      if (error) throw new Error(rpcMessage(error.message));
      return on;
    },
    onSuccess: (on) => { toast.success(on ? "Dual-factor enabled" : "Dual-factor disabled — logged to audit"); qc.invalidateQueries({ queryKey: ["prtcas_access_overview"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const seats = data?.auditor_seats ?? 0;
  return (
    <div className="space-y-5">
      <Helmet><title>Access & roles — ProtectorCare</title></Helmet>
      <ModuleHeader title="Access & roles" description="RBAC, consent states and the two-tier compliance separation." />
      {error ? <QueryError what="access & roles" error={error} onRetry={() => void refetch()} retrying={isFetching} /> : isLoading || !data ? <Loading /> : (
        <>
          <div className="flex flex-col gap-3">
            <WorkspaceCard className="border-2 border-border" kicker="Tier 1 — Auditor" title="Read-only everything, exports watermarked"
              meta={`Cannot alter records, approve payments or edit rosters. Every auditor session and export is logged. ${seats} seat${seats === 1 ? "" : "s"} active.`} tag="Enforced" />
            <WorkspaceCard className="border-2 border-border" kicker="Tier 2 — Manager" title="Operational control with dual-factor override"
              meta={<>Payment release, restricted-status changes and audit exports require a second factor + a second Tier 2 approver. Audit exports are requested and approved under <Link to="/admin/audit-reports" className="underline">Audit Reports</Link>.</>}
              tag={data.dual_factor ? "Dual-factor ON" : "Dual-factor OFF"} tone={data.dual_factor ? "accent" : "outline"}
              actions={<>
                <Button variant="outline" className="min-h-[42px]" disabled={toggle.isPending} onClick={() => toggle.mutate(!data.dual_factor)}>
                  {data.dual_factor ? "Disable dual-factor (not advised)" : "Enable dual-factor"}
                </Button>
                {data.dual_factor && aal?.current !== "aal2" && <Link to="/settings?tab=security" className="self-center text-xs underline">Disabling needs MFA — turn it on in Settings → Security</Link>}
              </>} />
          </div>
          <DesignTable cols={["Role", "Clients", "Financials", "Rosters", "Audit", "Consent-gated"]}>
            {MATRIX.map((r) => (
              <tr key={r[0]}>{r.map((c, i) => <td key={i} className={i === 0 ? "font-semibold" : undefined}>{c}</td>)}</tr>
            ))}
          </DesignTable>
          <p className="text-xs text-foreground/60">
            Accounts on the platform by role: {Object.entries(data.roles).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ") || "none"}.
            Tenant admins manage their own users under Settings.
          </p>
        </>
      )}
    </div>
  );
}
