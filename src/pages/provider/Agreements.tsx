// Service agreements — Desktop design → Provider → "Service agreements": variations and
// utilisation thresholds tracked per agreement. Data and dialogs are the service-agreement register
// (service_agreement_register + its lifecycle RPCs); this is the design's table over it.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, SectionState } from "@/components/provider/DesignTable";
import { EditDraftDialog, SignedDialog, VaryDialog } from "@/components/client-management/ServiceAgreementsRegister";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { agreementRow } from "@/lib/provider-workspace";
import { agreementError, type RegisterRow } from "@/lib/service-agreements";

export default function Agreements() {
  const { tenantId, isReadOnly } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<RegisterRow | null>(null);
  const [varying, setVarying] = useState<RegisterRow | null>(null);
  const [signing, setSigning] = useState<RegisterRow | null>(null);

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["service_agreements", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbRpc("service_agreement_register", {});
      if (error) throw new Error(error.message);
      return (data ?? []) as RegisterRow[];
    },
  });
  // Live agreements only: superseded / ended / cancelled versions stay in the client record.
  const rows = data.filter((r) => ["draft", "sent", "signed"].includes(r.status));
  const refresh = () => { qc.invalidateQueries({ queryKey: ["service_agreements"] }); qc.invalidateQueries({ queryKey: ["provider_nav_counts"] }); };

  const send = async (r: RegisterRow) => {
    const { data: res, error: e } = await dbRpc<{ client_notified: boolean }>("send_service_agreement", { _agreement_id: r.id });
    if (e) { toast.error(agreementError(e.message)); return; }
    toast.success(res?.client_notified
      ? `Marked sent — ${r.client_name} is notified in their portal.`
      : `Marked sent — ${r.client_name} has no portal login, so share the agreement with them directly.`);
    refresh();
  };

  const openSigned = async (docId: string) => {
    const { data: doc } = await dbUntyped.from("client_documents").select("file_path").eq("id", docId).maybeSingle();
    const path = (doc as { file_path?: string } | null)?.file_path;
    if (!path) { toast.error("Signed copy not found."); return; }
    const { data: url } = await supabase.storage.from("files").createSignedUrl(path, 600);
    if (url?.signedUrl) window.open(url.signedUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="space-y-5">
      <Helmet><title>Service agreements — ProtectorCare</title></Helmet>
      <ModuleHeader title="Service agreements" description="Variations and utilisation thresholds tracked per agreement." />
      <SectionState loading={isLoading} error={error} empty={rows.length === 0 ? "No agreements yet. Approving a care plan drafts one." : null}>
        <DesignTable cols={["Client", "Agreement", "Utilised", "Status", ""]}>
          {rows.map((r) => {
            const v = agreementRow(r);
            return (
              <tr key={r.id}>
                <td>{r.client_name}{r.version > 1 ? <span className="text-foreground/50"> · v{r.version}</span> : null}</td>
                <td>{v.agreement}</td>
                <td className="tabular-nums">{v.utilised}</td>
                <td><Tag tone={v.tone}>{v.status}</Tag></td>
                <td className="text-right">
                  {v.action && !isReadOnly && (
                    <Button size="sm" variant="outline" className="min-h-[34px] px-2.5 text-xs"
                      onClick={() => {
                        if (v.action === "view" && r.signed_document_id) openSigned(r.signed_document_id);
                        else if (v.action === "vary") setVarying(r);
                        else if (v.action === "open") setEditing(r);
                        else if (v.action === "sign") setSigning(r);
                      }}>
                      {v.actionLabel}
                    </Button>
                  )}
                  {r.status === "draft" && !isReadOnly && (
                    <Button size="sm" variant="outline" className="ml-1.5 min-h-[34px] px-2.5 text-xs" onClick={() => send(r)}>Send</Button>
                  )}
                </td>
              </tr>
            );
          })}
        </DesignTable>
      </SectionState>
      <p className="text-xs text-foreground/60">
        Managers are notified when an agreement passes 80% of its value and again at 100%. A variation drafts the next version; the current agreement stays in force until it is signed.
      </p>

      {editing && <EditDraftDialog row={editing} onClose={() => { setEditing(null); refresh(); }} />}
      {varying && <VaryDialog row={varying} onClose={() => { setVarying(null); refresh(); }} />}
      {signing && tenantId && <SignedDialog row={signing} tenantId={tenantId} onClose={() => { setSigning(null); refresh(); }} />}
    </div>
  );
}
