// Compliance register — Desktop design → Provider → "Compliance register": screening,
// qualifications and compliance documents per worker with their expiry, soonest first. Chase /
// Remind sends the worker an in-app reminder; Escalate tells the organisation's admins.
import { Helmet } from "react-helmet-async";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, SectionState } from "@/components/provider/DesignTable";
import { useAuth } from "@/contexts/AuthContext";
import { useChaseCompliance, useComplianceRegister } from "@/hooks/use-provider-workspace";
import { complianceStatus, expiryText, itemLabel } from "@/lib/provider-workspace";

export default function ComplianceRegister() {
  const { isReadOnly } = useAuth();
  const { data = [], isLoading, error } = useComplianceRegister();
  const chase = useChaseCompliance();

  return (
    <div className="space-y-5">
      <Helmet><title>Compliance register — ProtectorCare</title></Helmet>
      <ModuleHeader title="Compliance register" description="Screening, qualifications and insurances — expiry watched continuously." />
      <SectionState loading={isLoading} error={error} empty={data.length === 0 ? "No screening records, qualifications or compliance documents with an expiry yet." : null}>
        <DesignTable cols={["Worker", "Item", "Expiry", "Status", ""]}>
          {data.map((r) => {
            const st = complianceStatus(r);
            return (
              <tr key={`${r.source}-${r.item_id}`}>
                <td>{r.worker}</td>
                <td>{itemLabel(r)}</td>
                <td>{expiryText(r)}</td>
                <td><Tag tone={st.tone}>{st.label}</Tag></td>
                <td className="text-right">
                  {st.action && !isReadOnly && (
                    <Button size="sm" variant="outline" className="min-h-[34px] px-2.5 text-xs"
                      disabled={chase.isPending && chase.variables?.itemId === r.item_id}
                      onClick={() => chase.mutate({ source: r.source, itemId: r.item_id, action: st.action! })}>
                      {st.actionLabel}
                    </Button>
                  )}
                  {r.reminded_at && st.action === "chase" && (
                    <div className="mt-0.5 text-[10px] text-foreground/50">Reminded {new Date(r.reminded_at).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}</div>
                  )}
                </td>
              </tr>
            );
          })}
        </DesignTable>
      </SectionState>
      <p className="text-xs text-foreground/60">
        Workers are reminded automatically before a qualification expires. A worker whose screening or a blocking document has lapsed can’t be rostered until it clears.
      </p>
    </div>
  );
}
