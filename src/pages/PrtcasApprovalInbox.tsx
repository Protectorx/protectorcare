import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { updateMutation } from "@/lib/migrate-mutation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, ShieldCheck, Building2, UserCog, FileText, Check, X, ArrowRight } from "lucide-react";
import { toast } from "sonner";

/**
 * Unified PRTCAS approval inbox — every onboarding awaiting the platform owner's approval in one
 * place: PM/SC provider registrations, worker onboarding submissions, and AI-extracted care plans.
 * The platform owner (company_admin / platform_admin) approves here before anything goes live.
 */
export default function PrtcasApprovalInbox() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();

  const { data: entities = [], isLoading: le } = useQuery({
    queryKey: ["prtcas_entities", tenant?.id],
    queryFn: async () => {
      const { data } = await dbUntyped.from("business_entities").select("id, entity_type, legal_name, trading_name, contact_email, status")
        .eq("tenant_id", tenant!.id).in("status", ["pending", "invited"]).order("created_at", { ascending: false });
      return (data ?? []) as { id: string; entity_type: string; legal_name: string; trading_name: string | null; contact_email: string | null; status: string }[];
    },
    enabled: !!tenant,
  });

  const { data: workers = [], isLoading: lw } = useQuery({
    queryKey: ["prtcas_workers", tenant?.id],
    queryFn: async () => {
      const { data } = await dbUntyped.from("employees").select("id, full_name, email, onboarding_submitted_at")
        .eq("tenant_id", tenant!.id).eq("onboarding_status", "submitted").order("onboarding_submitted_at", { ascending: false });
      return (data ?? []) as { id: string; full_name: string | null; email: string | null; onboarding_submitted_at: string | null }[];
    },
    enabled: !!tenant,
  });

  const { data: plans = [], isLoading: lp } = useQuery({
    queryKey: ["prtcas_plans", tenant?.id],
    queryFn: async () => {
      const { data } = await dbUntyped.from("care_plans").select("id, client:clients!care_plans_client_id_fkey(name), created_at")
        .eq("tenant_id", tenant!.id).eq("review_status", "pending_review").order("created_at", { ascending: false });
      return (data ?? []) as { id: string; client?: { name: string | null } | null; created_at: string }[];
    },
    enabled: !!tenant,
  });

  const setEntity = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => { await dbUntyped.from("business_entities").update({ status, updated_at: new Date().toISOString() }).eq("id", id); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["prtcas_entities"] }); qc.invalidateQueries({ queryKey: ["business_entities"] }); toast.success("Updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const reviewWorker = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      if (!tenant || !user) throw new Error("No auth");
      await updateMutation("employees", id, approve
        ? { onboarding_status: "approved", onboarding_approved_at: new Date().toISOString(), onboarding_approved_by: user.id, is_active: true }
        : { onboarding_status: "rejected" }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["prtcas_workers"] }); toast.success("Worker onboarding updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const total = entities.length + workers.length + plans.length;
  const loading = le || lw || lp;

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2"><ShieldCheck className="h-6 w-6" /> PRTCAS approvals</h1>
        <p className="text-muted-foreground text-sm mt-1">Every onboarding awaiting your approval, in one place. Nothing goes live until you approve it here.</p>
      </div>

      {loading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      : total === 0 ? <Card><CardContent className="py-12 text-center text-muted-foreground text-sm">Nothing awaiting approval. 🎉</CardContent></Card>
      : (
        <div className="space-y-4">
          {/* PM/SC provider registrations */}
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4" /> PM / SC provider registrations <Badge variant="secondary">{entities.length}</Badge></CardTitle></CardHeader>
            <CardContent className="p-0 divide-y">
              {entities.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground">None pending.</p>
              : entities.map((e) => (
                <div key={e.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{e.trading_name || e.legal_name} <Badge variant="outline" className="ml-1 text-[10px] capitalize">{e.entity_type.replace(/_/g, " ")}</Badge> <Badge variant="secondary" className="text-[10px]">{e.status}</Badge></p>
                    <p className="text-[11px] text-muted-foreground truncate">{e.contact_email}</p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button size="sm" className="h-7 text-xs" onClick={() => setEntity.mutate({ id: e.id, status: "active" })}><Check className="h-3.5 w-3.5 mr-1" /> Approve</Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" onClick={() => setEntity.mutate({ id: e.id, status: "suspended" })}><X className="h-3.5 w-3.5" /></Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Worker onboarding */}
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><UserCog className="h-4 w-4" /> Worker onboarding <Badge variant="secondary">{workers.length}</Badge></CardTitle></CardHeader>
            <CardContent className="p-0 divide-y">
              {workers.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground">None pending.</p>
              : workers.map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0"><p className="text-sm font-medium truncate">{w.full_name || "—"}</p><p className="text-[11px] text-muted-foreground truncate">{w.email}</p></div>
                  <div className="flex gap-1 shrink-0">
                    <Button size="sm" className="h-7 text-xs" onClick={() => reviewWorker.mutate({ id: w.id, approve: true })}><Check className="h-3.5 w-3.5 mr-1" /> Approve</Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" onClick={() => reviewWorker.mutate({ id: w.id, approve: false })}><X className="h-3.5 w-3.5" /></Button>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" asChild><Link to="/hr/onboarding-approvals">Detail</Link></Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Care plans (detailed review lives in the review queue) */}
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><FileText className="h-4 w-4" /> Care plans awaiting review <Badge variant="secondary">{plans.length}</Badge></CardTitle></CardHeader>
            <CardContent className="p-0 divide-y">
              {plans.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground">None pending.</p>
              : plans.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <p className="text-sm font-medium truncate">{p.client?.name || "Participant"}</p>
                  <Button size="sm" variant="outline" className="h-7 text-xs" asChild><Link to="/client-management">Review <ArrowRight className="h-3.5 w-3.5 ml-1" /></Link></Button>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
