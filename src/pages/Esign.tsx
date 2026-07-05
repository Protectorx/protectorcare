import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/EmptyState";
import { FileSignature, Plus } from "lucide-react";
import EsignPrepare from "@/components/esign/EsignPrepare";
import { USIGN_DOC_TYPES } from "@/lib/usign";

const STATUS_VARIANT: Record<string, string> = {
  draft: "secondary", sent: "default", in_progress: "default",
  completed: "default", declined: "destructive", voided: "secondary", expired: "secondary",
};
const docLabel = (v: string) => USIGN_DOC_TYPES.find((d) => d.value === v)?.label ?? v;

export default function Esign() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"list" | "prepare">("list");

  const { data: envelopes = [], isLoading } = useQuery({
    queryKey: ["usign_envelopes", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("usign_envelopes")
        .select("*, usign_recipients(id, status)")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId && mode === "list",
  });

  if (mode === "prepare") {
    return (
      <div className="space-y-4">
        <EsignPrepare onDone={() => { setMode("list"); qc.invalidateQueries({ queryKey: ["usign_envelopes"] }); }} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><FileSignature className="h-6 w-6 text-primary" /> E-Signatures</h1>
          <p className="text-muted-foreground text-sm mt-1">Prepare care documents for legally-binding electronic signing.</p>
        </div>
        <Button onClick={() => setMode("prepare")}><Plus className="h-4 w-4 mr-1" /> New envelope</Button>
      </div>

      {isLoading ? (
        <div className="py-16 text-center text-muted-foreground">Loading…</div>
      ) : envelopes.length === 0 ? (
        <EmptyState icon={FileSignature} title="No documents yet" description="Prepare a PDF, add signers and fields, then send for signature." actionLabel="New envelope" onAction={() => setMode("prepare")} />
      ) : (
        <Card>
          <CardContent className="p-0 divide-y">
            {envelopes.map((e: any) => {
              const recs = e.usign_recipients || [];
              const signed = recs.filter((r: any) => r.status === "signed").length;
              return (
                <div key={e.id} className="flex items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{e.title}</p>
                    <p className="text-xs text-muted-foreground">{docLabel(e.doc_type)} · {recs.length} signer(s){recs.length ? ` · ${signed}/${recs.length} signed` : ""} · {new Date(e.created_at).toLocaleDateString()}</p>
                  </div>
                  <Badge variant={(STATUS_VARIANT[e.status] as any) || "secondary"}>{e.status}</Badge>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
