// Care plan intake — Desktop design → Provider → "Care plan intake": upload once, the details are
// read and checked, and everything downstream is staged for approval. Upload/extraction is the
// existing CarePlanUpload flow (AI extraction, human-confirmed fields); the staged chain comes from
// care_plan_intake_chain and approval from approve_pending_care_plan (managers and company admins).
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import CarePlanUpload from "@/components/client-management/CarePlanUpload";
import { useAuth } from "@/contexts/AuthContext";
import { useActiveSegment } from "@/contexts/ActiveSegmentContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useIntakeChain } from "@/hooks/use-provider-workspace";
import { recordAiFeedback } from "@/lib/ai-learning";
import { approvalError, billingWarnings, sendPortalInvites, type ApprovalResult } from "@/lib/intake-chain";
import { chainFacts, chainSteps } from "@/lib/provider-workspace";
import { cn } from "@/lib/utils";

interface PendingPlan { id: string; client_id: string; extraction_confidence: number | null; created_at: string; client?: { name: string } | null }

export default function CarePlanIntake() {
  const { tenant, hasRole, isReadOnly } = useAuth();
  const { activeSegment } = useActiveSegment();
  const qc = useQueryClient();
  const canApprove = !isReadOnly && (hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager"));
  const [selected, setSelected] = useState<string | null>(null);
  const [approved, setApproved] = useState<string | null>(null);
  // Set when the approved plan's shifts can't be invoiced yet: what to fill in, kept on screen.
  const [billingNote, setBillingNote] = useState<string | null>(null);

  const pending = useQuery({
    queryKey: ["care_plans_pending_review", tenant?.id],
    enabled: !!tenant,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("care_plans")
        .select("id, client_id, extraction_confidence, created_at, client:clients!care_plans_client_id_fkey ( name )")
        .eq("tenant_id", tenant!.id).eq("review_status", "pending_review")
        .order("created_at", { ascending: true }).limit(50);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as PendingPlan[];
    },
  });
  const plans = useMemo(() => pending.data ?? [], [pending.data]);
  useEffect(() => {
    if (approved) return;
    if (!selected || !plans.some((p) => p.id === selected)) setSelected(plans[0]?.id ?? null);
  }, [plans, selected, approved]);

  const current = approved ?? selected;
  const chain = useIntakeChain(current);

  const refresh = () => {
    for (const k of ["care_plans_pending_review", "care_plans", "service_agreements", "provider_nav_counts", "provider_intake_pipeline", "care_plan_intake_chain"]) {
      qc.invalidateQueries({ queryKey: [k] });
    }
  };

  const approve = useMutation({
    mutationFn: async (plan: PendingPlan) => {
      const { data, error } = await dbRpc<ApprovalResult>("approve_pending_care_plan", { _care_plan_id: plan.id });
      if (error) throw new Error(approvalError(error.message));
      await recordAiFeedback("care_plan_extraction", "approved", { confidence: plan.extraction_confidence, refId: plan.id });
      try { await dbRpc("close_approval_for_entity", { _entity_type: "care_plan", _entity_id: plan.id, _status: "approved" }); } catch { /* non-fatal */ }
      const invites = data?.portal_invites?.length ? await sendPortalInvites(data.portal_invites, tenant?.name) : [];
      return { plan, result: data, invites };
    },
    onSuccess: ({ plan, result, invites }) => {
      setApproved(plan.id);
      const billing = result ? billingWarnings([{ ...result, care_plan_id: plan.id, ok: true }]) : [];
      setBillingNote(billing[0] ?? null);
      const sent = invites.filter((i) => i.ok).length;
      const parts = [
        "Approved — record live",
        result?.service_agreement_id ? "agreement drafted" : null,
        result?.shifts_activated ? `${result.shifts_activated} visit${result.shifts_activated === 1 ? "" : "s"} rostered` : null,
        invites.length ? `${sent} of ${invites.length} portal invite${invites.length === 1 ? "" : "s"} sent` : null,
      ].filter(Boolean);
      toast.success(parts.join(", "));
      if (invites.length > sent) toast.warning("Some portal invites didn’t send — resend them from Portals.");
      if (billing[0]) toast.warning("Approved — shifts can’t be invoiced yet", { description: billing[0], duration: 20000 });
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const discard = useMutation({
    mutationFn: async (plan: PendingPlan) => {
      const notes = "Discarded at care plan intake";
      const { error } = await dbRpc("reject_pending_care_plan", { _care_plan_id: plan.id, _notes: notes });
      if (error) throw new Error(approvalError(error.message));
      await recordAiFeedback("care_plan_extraction", "rejected", { confidence: plan.extraction_confidence, notes, refId: plan.id });
      try { await dbRpc("close_approval_for_entity", { _entity_type: "care_plan", _entity_id: plan.id, _status: "rejected" }); } catch { /* non-fatal */ }
    },
    onSuccess: () => { toast.success("Discarded — nothing was created; its draft visits were cancelled."); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const segment = activeSegment === "aged_care" ? "aged_care" : "ndis";
  const uploadCard = (
    <div className="max-w-[640px] border-2 border-border bg-card p-7">
      <div className="text-[10px] uppercase tracking-[0.1em] text-primary">New intake</div>
      <div className="mt-1.5 text-[17px] font-bold">Upload a care plan or referral pack</div>
      <div className="mt-1 text-[13px] leading-[1.55] text-foreground/60">
        PDF or Word document. Details are read, checked and filed — supports, frequencies, funding, contacts. Everything is staged for your review before anything is created.
      </div>
      <CarePlanUpload segment={segment} onPlanCreated={refresh} trigger={<Button className="mt-4 min-h-[46px]">Upload care plan</Button>} />
    </div>
  );

  const plan = plans.find((p) => p.id === current) ?? (approved ? { id: approved, client_id: "", extraction_confidence: null, created_at: "" } : null);
  const c = chain.data;
  const isApproved = !!approved || c?.review_status === "active";
  const steps = c ? chainSteps(c, isApproved) : [];

  return (
    <div className="space-y-5">
      <Helmet><title>Care plan intake — ProtectorCare</title></Helmet>
      <ModuleHeader title="Care plan intake" description="Upload once — details are read, checked and everything downstream is staged for your approval." />

      {pending.isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        : pending.error ? <p className="text-sm text-destructive">Couldn’t load staged care plans: {(pending.error as Error).message}</p>
        : !current ? uploadCard
        : (
          <>
            <div className="flex flex-wrap gap-1.5">
              {plans.map((p) => (
                <button key={p.id} type="button" onClick={() => { setApproved(null); setBillingNote(null); setSelected(p.id); }}
                  className={cn("min-h-10 border-2 px-3.5 py-2 text-left text-[13px] font-semibold",
                    p.id === current ? "border-foreground bg-foreground text-background" : "border-border bg-background")}>
                  {p.client?.name ?? "Client"}
                </button>
              ))}
              <CarePlanUpload segment={segment} onPlanCreated={() => { setApproved(null); setBillingNote(null); refresh(); }}
                trigger={<button type="button" className="min-h-10 border-2 border-border bg-background px-3.5 py-2 text-[13px] font-semibold">+ Upload another</button>} />
            </div>
            {chain.isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              : !c ? <p className="text-sm text-muted-foreground">This care plan is no longer staged.</p>
              : (
                <div className="grid items-start gap-5 lg:grid-cols-[340px_1fr]">
                  <div className="border-2 border-border bg-card p-4">
                    <div className="text-[10px] uppercase tracking-[0.1em] text-primary">Extracted from the care plan</div>
                    {chainFacts(c).map((f) => (
                      <div key={f.k} className="flex justify-between gap-3 border-b border-border py-2 text-xs last:border-0">
                        <span className="shrink-0 text-foreground/60">{f.k}</span><span className="text-right font-semibold">{f.v}</span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div className="mb-2 text-[11px] uppercase tracking-[0.12em] text-foreground/60">
                      {isApproved ? "Approved — the chain is running" : "Staged for your approval — nothing runs until you approve"}
                    </div>
                    {steps.map((s) => (
                      <div key={s.num} className="flex items-start gap-3 border-b border-border py-2.5">
                        <span className={cn("inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center border-2 border-foreground text-xs font-bold",
                          s.done ? "bg-foreground text-background" : "bg-background")}>{s.num}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-bold">{s.title}</div>
                          <div className="mt-0.5 text-xs leading-normal text-foreground/60">{s.sub}</div>
                        </div>
                        <Tag tone={s.tone} className="shrink-0">{s.tag}</Tag>
                      </div>
                    ))}
                    {isApproved && billingNote && (
                      <div role="alert" className="mt-3 border-2 border-destructive/40 bg-destructive/10 p-3 text-xs leading-normal text-destructive">
                        <div className="font-bold">Shifts can’t be invoiced yet</div>
                        <div className="mt-0.5">{billingNote}</div>
                      </div>
                    )}
                    <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
                      <Button className="min-h-[46px]" disabled={isApproved || !canApprove || approve.isPending || !plan}
                        onClick={() => plan && approve.mutate(plan as PendingPlan)}>
                        {approve.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                        {isApproved ? "Approved — running" : "Approve chain & run"}
                      </Button>
                      {!isApproved && (
                        <Button variant="ghost" className="min-h-[46px]" disabled={!canApprove || discard.isPending || !plan}
                          onClick={() => { if (plan && window.confirm("Discard this care plan? Nothing is created and its draft visits are cancelled.")) discard.mutate(plan as PendingPlan); }}>
                          Discard
                        </Button>
                      )}
                      {!canApprove && !isApproved && <span className="text-xs text-foreground/60">A manager or company admin approves care plans — they see this staged in their queue.</span>}
                    </div>
                  </div>
                </div>
              )}
          </>
        )}
    </div>
  );
}
