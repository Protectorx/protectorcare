import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Loader2, Building2, Users, ShieldCheck, LogOut, Receipt, AlertTriangle, Check, X, HelpCircle, ListChecks, Wallet } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import ScRecommendationDialog from "@/components/entities/ScRecommendationDialog";
import OnboardingForm, { type Onboarding } from "@/components/entities/OnboardingForm";
import TeamPanel from "@/components/entities/TeamPanel";
import FamilyRequestsPanel from "@/components/entities/FamilyRequestsPanel";
import ParticipantCareLog from "@/components/entities/ParticipantCareLog";
import ParticipantReports from "@/components/entities/ParticipantReports";
import CaseloadUtilisationPanel from "@/components/entities/CaseloadUtilisationPanel";
import EntityOrganisationPanel from "@/components/entities/EntityOrganisationPanel";
import EntityWorkQueue from "@/components/entities/EntityWorkQueue";
import CoordinationBillingPanel from "@/components/entities/CoordinationBillingPanel";
import { NotificationCenter } from "@/components/NotificationCenter";
import ScRecommendationHistory from "@/components/entities/ScRecommendationHistory";
import PmInvoiceIntakePanel from "@/components/entities/PmInvoiceIntakePanel";
import PmPaymentRunPanel from "@/components/entities/PmPaymentRunPanel";
import ParticipantStatementDialog from "@/components/entities/ParticipantStatementDialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { JobBoardApprovalsPanel } from "@/components/job-board/JobBoardApprovalsPanel";

type EntityRow = { entity_id: string; entity_type: string; legal_name: string; trading_name: string | null; status: string; member_role: string };
type ParticipantRow = { participant_id: string; participant_name: string | null; service_kind: string; entity_id: string; entity_name: string | null; engaged_since: string | null };
type DetailRow = { participant_id: string; participant_name: string | null; service_kind: string; plan_type: string | null; plan_status: string | null; plan_start: string | null; plan_end: string | null; total_budget: number | null; upcoming_shifts: number };
type BudgetRow = { category_name: string; category_code: string; allocated: number; spent: number; committed: number; remaining: number };
type InvoiceRow = { review_id: string; invoice_id: string; invoice_number: string | null; invoice_total: number | null; participant_name: string | null; provider_name: string | null; provider_affiliated: boolean; decision: string; created_at: string };

const KIND_LABEL: Record<string, string> = { pm: "Plan management", sc: "Support coordination" };
const money = (n: number | null) => (n == null ? "—" : n.toLocaleString(undefined, { style: "currency", currency: "AUD" }));

/**
 * Scoped PM/SC partner portal. An entity member ("partner" role, tenant-less) sees ONLY the
 * participants engaged with their entity — served by SECURITY DEFINER RPCs that are the entire data
 * firewall. PM members also get an invoice-review queue with an affiliation-disclosure guard.
 */
export default function EntityPortal() {
  const { user, profile, isLoading, signOut, tenant } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [recFor, setRecFor] = useState<{ id: string; name: string } | null>(null);
  const [approveFor, setApproveFor] = useState<InvoiceRow | null>(null);
  const [reason, setReason] = useState("");
  const [tab, setTab] = useState("overview");
  const [statementFor, setStatementFor] = useState<{ id: string; name: string | null } | null>(null);

  const { data: entities = [], isLoading: le } = useQuery({
    queryKey: ["my_entities"],
    queryFn: async () => { const { data, error } = await dbRpc<EntityRow[]>("get_my_entities"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!user,
  });

  const { data: participants = [], isLoading: lp } = useQuery({
    queryKey: ["entity_participants"],
    queryFn: async () => { const { data, error } = await dbRpc<ParticipantRow[]>("get_entity_participants"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!user,
  });

  // Until the entity is approved, the portal IS the onboarding form (compliance pack).
  const { data: onboarding } = useQuery({
    queryKey: ["my_onboarding"],
    queryFn: async () => { const { data, error } = await dbRpc<Onboarding | null>("get_my_onboarding"); if (error) throw new Error(error.message); return data ?? null; },
    enabled: !!user,
  });
  const onboardingIncomplete = !!onboarding && onboarding.entity?.onboarding_status !== "active";

  const hasPM = entities.some((e) => e.entity_type === "plan_management");
  const hasSC = entities.some((e) => e.entity_type === "support_coordination");
  // Intake, payment runs and remittances are all scoped to one plan-management entity and are
  // administrator actions, so a plain member sees the review queue but not the money movements.
  const pmEntity = entities.find(
    (e) => e.entity_type === "plan_management" && e.status === "active" && ["owner", "admin"].includes(e.member_role),
  );
  const ownedEntity = entities.find((e) => e.status === "active" && ["owner", "admin"].includes(e.member_role));
  const { data: pmQueue = [], isLoading: lq } = useQuery({
    queryKey: ["pm_invoice_queue"],
    queryFn: async () => { const { data, error } = await dbRpc<InvoiceRow[]>("get_pm_invoice_queue"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!user && hasPM,
  });

  const { data: detail, isLoading: ld } = useQuery({
    queryKey: ["entity_participant_detail", detailId],
    queryFn: async () => { const { data, error } = await dbRpc<DetailRow[]>("get_entity_participant_detail", { _participant_id: detailId }); if (error) throw new Error(error.message); return data?.[0] ?? null; },
    enabled: !!detailId,
  });

  const { data: budget = [], isLoading: lb } = useQuery({
    queryKey: ["entity_participant_budget", detailId],
    queryFn: async () => { const { data, error } = await dbRpc<BudgetRow[]>("get_entity_participant_budget", { _participant_id: detailId }); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!detailId,
  });

  const decide = useMutation({
    mutationFn: async ({ invoiceId, decision, reasoning }: { invoiceId: string; decision: string; reasoning?: string }) => {
      const { error } = await dbRpc("record_pm_invoice_decision", { _invoice_id: invoiceId, _decision: decision, _reasoning: reasoning ?? null });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pm_invoice_queue"] }); setApproveFor(null); setReason(""); toast.success("Decision recorded"); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!isLoading && !user) return <Navigate to="/login" replace />;

  const Shell: any = tenant ? AppLayout : "div";
  const shellProps = tenant ? {} : { className: "min-h-screen bg-background" };
  return (
    <Shell {...shellProps}>
      {!tenant && (
      <div className="border-b bg-card">
        <div className="max-w-4xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-primary" /><span className="font-semibold">Protector & Care — Partner portal</span></div>
          <div className="flex items-center gap-3">
            {/* NotificationCenter normally lives in AppLayout, which only wraps this page once the
                entity has its own tenant. A pre-approval (tenant-less) partner therefore had NO
                notification UI at all — including the onboarding-decision notification written
                straight to them, and now the plan-expiry / funding-low alerts. Mount it here too. */}
            <NotificationCenter />
            <span className="text-sm text-muted-foreground hidden sm:inline">{profile?.full_name}</span>
            <Button variant="ghost" size="sm" onClick={async () => { await signOut(); navigate("/login"); }}><LogOut className="h-4 w-4 mr-1" /> Sign out</Button>
          </div>
        </div>
      </div>
      )}

      <div className="max-w-6xl mx-auto px-4 py-8 space-y-6">
        {onboardingIncomplete && onboarding ? <OnboardingForm onboarding={onboarding} /> : <>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="participants">Participants</TabsTrigger>
            <TabsTrigger value="budgets">Budgets</TabsTrigger>
            {hasPM && <TabsTrigger value="invoices">Invoices</TabsTrigger>}
            {pmEntity && <TabsTrigger value="payments">Payments</TabsTrigger>}
            {hasSC && <TabsTrigger value="recommendations">Recommendations</TabsTrigger>}
            {hasSC && <TabsTrigger value="billing">My billing</TabsTrigger>}
            {hasSC && <TabsTrigger value="job-board">Job board</TabsTrigger>}
            <TabsTrigger value="organisation">Organisation</TabsTrigger>
            {ownedEntity && <TabsTrigger value="team">Team</TabsTrigger>}
          </TabsList>

          <TabsContent value="overview" className="space-y-6 mt-4">
        {/* Who am I */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4" /> Your business</CardTitle></CardHeader>
          <CardContent>
            {le ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            : entities.length === 0 ? <p className="text-sm text-muted-foreground">No active entity membership. Contact Protector & Care if you believe this is an error.</p>
            : entities.map((e) => (
              <div key={e.entity_id} className="flex items-center justify-between py-1.5 first:pt-0">
                <div>
                  <p className="text-sm font-medium">{e.trading_name || e.legal_name}</p>
                  <p className="text-[11px] text-muted-foreground capitalize">{e.entity_type.replace(/_/g, " ")} · your role: {e.member_role}</p>
                </div>
                <Badge variant={e.status === "active" ? "default" : "secondary"} className="capitalize">{e.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

            <EntityWorkQueue onOpenParticipant={(id) => setDetailId(id)} onViewAll={() => setTab("budgets")} />

            <FamilyRequestsPanel />
          </TabsContent>

          <TabsContent value="participants" className="mt-4">
        {/* Engaged participants */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Users className="h-4 w-4" /> Your participants <Badge variant="secondary">{participants.length}</Badge></CardTitle></CardHeader>
          <CardContent className="p-0 divide-y">
            {lp ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            : participants.length === 0 ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">No participants have chosen your service yet. Participants select their plan manager and support coordinator themselves — you'll see them here once engaged.</p>
            : participants.map((p) => (
              <button key={`${p.participant_id}-${p.service_kind}`} className="w-full flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/50 text-left transition-colors" onClick={() => setDetailId(p.participant_id)}>
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{p.participant_name || "Participant"}</p>
                  <p className="text-[11px] text-muted-foreground">{KIND_LABEL[p.service_kind] || p.service_kind}{p.engaged_since ? ` · since ${format(new Date(p.engaged_since), "dd MMM yyyy")}` : ""}</p>
                </div>
                <Badge variant="outline" className="text-[10px] shrink-0">{p.entity_name}</Badge>
              </button>
            ))}
          </CardContent>
        </Card>

          </TabsContent>

          <TabsContent value="budgets" className="mt-4">
            <CaseloadUtilisationPanel onOpenParticipant={(id) => setDetailId(id)} />
          </TabsContent>

          {hasPM && (
          <TabsContent value="invoices" className="mt-4 space-y-6">
        {/* Receiving other providers' invoices — the step that feeds the review queue below. */}
        {pmEntity && <PmInvoiceIntakePanel entityId={pmEntity.entity_id} />}

        {/* PM invoice review queue */}
        {hasPM && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Receipt className="h-4 w-4" /> Invoice review <Badge variant="secondary">{pmQueue.filter((i) => i.decision === "pending").length} pending</Badge></CardTitle></CardHeader>
            <CardContent className="p-0 divide-y">
              {lq ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              : pmQueue.length === 0 ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">No invoices to review. Invoices for your plan-managed participants appear here as they're raised.</p>
              : pmQueue.map((inv) => (
                <div key={inv.review_id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{inv.invoice_number || "Invoice"} · {money(inv.invoice_total)}
                      {inv.provider_affiliated && <Badge variant="outline" className="ml-1 text-[10px] border-warning text-warning-emphasis"><AlertTriangle className="h-3 w-3 mr-0.5" /> Affiliated</Badge>}
                    </p>
                    <p className="text-[11px] text-muted-foreground truncate">{inv.participant_name || "Participant"}{inv.provider_name ? ` · ${inv.provider_name}` : ""}</p>
                  </div>
                  {inv.decision === "pending" ? (
                    <div className="flex gap-1 shrink-0">
                      <Button size="sm" className="h-7 text-xs" onClick={() => { if (inv.provider_affiliated) { setApproveFor(inv); setReason(""); } else { decide.mutate({ invoiceId: inv.invoice_id, decision: "approved" }); } }}><Check className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => decide.mutate({ invoiceId: inv.invoice_id, decision: "queried" })}><HelpCircle className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" onClick={() => decide.mutate({ invoiceId: inv.invoice_id, decision: "rejected" })}><X className="h-3.5 w-3.5" /></Button>
                    </div>
                  ) : <Badge variant={inv.decision === "approved" ? "default" : "secondary"} className="capitalize shrink-0">{inv.decision}</Badge>}
                </div>
              ))}
            </CardContent>
          </Card>
        )}

          </TabsContent>
          )}

          {pmEntity && (
          <TabsContent value="payments" className="mt-4">
            <PmPaymentRunPanel entityId={pmEntity.entity_id} />
          </TabsContent>
          )}

          {hasSC && (
          <TabsContent value="recommendations" className="mt-4">
            <ScRecommendationHistory />
          </TabsContent>
          )}

          {hasSC && (
          <TabsContent value="billing" className="mt-4">
            <CoordinationBillingPanel />
          </TabsContent>
          )}
          {hasSC && (
          <TabsContent value="job-board" className="mt-4">
            <JobBoardApprovalsPanel
              participants={participants
                .filter((p) => p.service_kind === "sc")
                .map((p) => ({ id: p.participant_id, name: p.participant_name ?? "Participant" }))}
            />
          </TabsContent>
          )}

          <TabsContent value="organisation" className="mt-4">
            <EntityOrganisationPanel />
          </TabsContent>

          {ownedEntity && (
          <TabsContent value="team" className="mt-4">
            <TeamPanel entityId={ownedEntity.entity_id} entityType={ownedEntity.entity_type} />
          </TabsContent>
          )}
        </Tabs>

        <p className="text-xs text-muted-foreground text-center">You see only the participants engaged with your business. Protector & Care is the registered provider; plan management and support coordination operate independently under its umbrella.</p>
        </>}
      </div>

      {/* Participant detail */}
      <Dialog open={!!detailId} onOpenChange={(o) => { if (!o) setDetailId(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{detail?.participant_name || "Participant"}</DialogTitle></DialogHeader>
          {ld ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : !detail ? <p className="text-sm text-muted-foreground">No detail available.</p>
          : (
            <div className="space-y-3 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Service</span><span>{KIND_LABEL[detail.service_kind] || detail.service_kind}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Plan</span><span>{detail.plan_type || "—"} {detail.plan_status ? `(${detail.plan_status})` : ""}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Plan period</span><span>{detail.plan_start ? format(new Date(detail.plan_start), "dd MMM yyyy") : "—"}{detail.plan_end ? ` – ${format(new Date(detail.plan_end), "dd MMM yyyy")}` : ""}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Total budget</span><span>{money(detail.total_budget)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Upcoming shifts</span><span>{detail.upcoming_shifts}</span></div>

              {/* Budget breakdown */}
              <div className="pt-2 border-t">
                <p className="text-xs font-medium flex items-center gap-1 mb-2"><Wallet className="h-3.5 w-3.5" /> Budget</p>
                {lb ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                : budget.length === 0 ? <p className="text-[11px] text-muted-foreground">No funding categories configured for this participant.</p>
                : (
                  <div className="space-y-2.5">
                    {budget.map((b) => {
                      const used = b.spent + b.committed;
                      const pct = b.allocated > 0 ? Math.min(100, Math.round((used / b.allocated) * 100)) : 0;
                      return (
                        <div key={b.category_code}>
                          <div className="flex justify-between text-[11px]"><span>{b.category_name}</span><span className="text-muted-foreground">{money(b.remaining)} left</span></div>
                          <Progress value={pct} className="h-1.5 mt-0.5" />
                          <p className="text-[10px] text-muted-foreground mt-0.5">{money(b.spent)} spent · {money(b.committed)} committed · {money(b.allocated)} allocated</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* The balances above answer "how much is left". This answers "where did it go" —
                  the question participants actually ask, and the one a plan manager must be able
                  to answer on request. */}
              <Button
                size="sm"
                variant="outline"
                className="w-full mt-1"
                onClick={() => { setStatementFor({ id: detail.participant_id, name: detail.participant_name }); setDetailId(null); }}
              >
                <Receipt className="h-3.5 w-3.5 mr-1" /> Plan statement
              </Button>

              {hasSC && detail.service_kind === "sc" && (
                <Button size="sm" variant="outline" className="w-full mt-1" onClick={() => { setRecFor({ id: detail.participant_id, name: detail.participant_name || "Participant" }); setDetailId(null); }}>
                  <ListChecks className="h-3.5 w-3.5 mr-1" /> Recommend providers
                </Button>
              )}
              <div className="pt-2 border-t">
                <ParticipantReports participantId={detail.participant_id} />
              </div>
              <div className="pt-2 border-t">
                {/* Plan managers read the care log but don't author it — funding admin, not care. */}
                <ParticipantCareLog participantId={detail.participant_id} canWrite={detail.service_kind !== "pm"} />
              </div>
              <p className="text-[11px] text-muted-foreground pt-1">Scoped summary only. For full plan documents, contact Protector & Care.</p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {recFor && <ScRecommendationDialog participantId={recFor.id} participantName={recFor.name} open={!!recFor} onOpenChange={(o) => { if (!o) setRecFor(null); }} />}

      <ParticipantStatementDialog
        participantId={statementFor?.id ?? null}
        participantName={statementFor?.name ?? null}
        open={!!statementFor}
        onOpenChange={(o) => { if (!o) setStatementFor(null); }}
      />


      {/* Affiliated-provider approval requires a disclosure */}
      <Dialog open={!!approveFor} onOpenChange={(o) => { if (!o) { setApproveFor(null); setReason(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-warning-emphasis" /> Affiliated provider — disclosure required</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">This invoice is from a provider affiliated with the umbrella. To approve it, record why this is in the participant's interest (min 20 characters). This is logged as a conflict-of-interest disclosure.</p>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="e.g. Participant chose this provider; rate matches the NDIS price guide; no cheaper equivalent was available." />
          <DialogFooter>
            <Button onClick={() => approveFor && decide.mutate({ invoiceId: approveFor.invoice_id, decision: "approved", reasoning: reason })} disabled={decide.isPending || reason.trim().length < 20}>
              {decide.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Approve with disclosure
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
