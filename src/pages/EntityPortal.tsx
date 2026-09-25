import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppLayout } from "@/components/AppLayout";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Building2, Receipt, AlertTriangle, Check, X, HelpCircle } from "lucide-react";
import { toast } from "sonner";
import ScRecommendationDialog from "@/components/entities/ScRecommendationDialog";
import OnboardingForm, { type Onboarding } from "@/components/entities/OnboardingForm";
import TeamPanel from "@/components/entities/TeamPanel";
import FamilyRequestsPanel from "@/components/entities/FamilyRequestsPanel";
import EntityOrganisationPanel from "@/components/entities/EntityOrganisationPanel";
import EntityWorkQueue from "@/components/entities/EntityWorkQueue";
import CoordinationBillingPanel from "@/components/entities/CoordinationBillingPanel";
import PmInvoiceIntakePanel from "@/components/entities/PmInvoiceIntakePanel";
import PmPaymentRunPanel from "@/components/entities/PmPaymentRunPanel";
import ParticipantStatementDialog from "@/components/entities/ParticipantStatementDialog";
import { JobBoardApprovalsPanel } from "@/components/job-board/JobBoardApprovalsPanel";
import { ModuleHeader } from "@/components/ModuleHeader";
import { EntityWorkspaceLayout } from "@/components/workspace/EntityWorkspaceLayout";
import { ScBudgetsSection, ScNotesSection, ScParticipantsSection, ScProvidersSection } from "@/components/entities/sc/ScSections";
import { pickerParticipants, useEntityParticipants } from "@/hooks/use-entity-participant";
import { entitySections, resolveEntitySection, type EntitySectionId } from "@/lib/entity-sections";

type EntityRow = { entity_id: string; entity_type: string; legal_name: string; trading_name: string | null; status: string; member_role: string };
type InvoiceRow = { review_id: string; invoice_id: string; invoice_number: string | null; invoice_total: number | null; participant_name: string | null; provider_name: string | null; provider_affiliated: boolean; decision: string; created_at: string };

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
  const [params, setParams] = useSearchParams();
  const [selectedPid, setSelectedPid] = useState<string | null>(null);
  const [recFor, setRecFor] = useState<{ id: string; name: string } | null>(null);
  const [approveFor, setApproveFor] = useState<InvoiceRow | null>(null);
  const [reason, setReason] = useState("");
  const [statementFor, setStatementFor] = useState<{ id: string; name: string | null } | null>(null);

  const { data: entities = [], isLoading: le } = useQuery({
    queryKey: ["my_entities"],
    queryFn: async () => { const { data, error } = await dbRpc<EntityRow[]>("get_my_entities"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!user,
  });

  const { data: participants = [] } = useEntityParticipants(!!user);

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
  const caps = { hasSC, hasPM, pmAdmin: !!pmEntity, owner: !!ownedEntity };
  const sections = entitySections(caps);
  const section = resolveEntitySection(params.get("s"), caps);
  const go = (id: EntitySectionId) => {
    const next = new URLSearchParams(params);
    next.set("s", id);
    setParams(next);
  };

  // One participant stays selected across Participants / Plan & budgets / Case notes (design).
  const allPicker = pickerParticipants(participants);
  const scPicker = pickerParticipants(participants, "sc");
  const pid = selectedPid ?? allPicker[0]?.id ?? null;
  const scPid = selectedPid && scPicker.some((p) => p.id === selectedPid) ? selectedPid : scPicker[0]?.id ?? null;
  const openParticipant = (id: string) => { setSelectedPid(id); go("participants"); };

  const { data: pmQueue = [], isLoading: lq } = useQuery({
    queryKey: ["pm_invoice_queue"],
    queryFn: async () => { const { data, error } = await dbRpc<InvoiceRow[]>("get_pm_invoice_queue"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!user && hasPM,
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

  const primary = entities.find((e) => e.status === "active") ?? entities[0];
  const brandName = primary ? (primary.trading_name || primary.legal_name) : "Protector & Care";
  const roleTitle = hasSC && hasPM ? "Coordination & Plan Management" : hasPM ? "Plan Management" : hasSC ? "Support Coordination" : "Partner portal";

  const content = onboardingIncomplete && onboarding ? <OnboardingForm onboarding={onboarding} /> : (
    <div className="space-y-5">
      <ModuleHeader title={section.title} description={section.description} />

      {section.id === "overview" && (
        <div className="space-y-6">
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
          <EntityWorkQueue onOpenParticipant={openParticipant} onViewAll={() => go("budgets")} />
          <FamilyRequestsPanel />
        </div>
      )}

      {section.id === "participants" && (
        <ScParticipantsSection
          participants={allPicker}
          selected={pid}
          onSelect={setSelectedPid}
          rows={participants}
          onStatement={(id, name) => setStatementFor({ id, name })}
          onRecommend={(id, name) => setRecFor({ id, name })}
          canRecommend={hasSC && participants.some((p) => p.participant_id === pid && p.service_kind === "sc")}
        />
      )}

      {section.id === "job-board" && (
        <JobBoardApprovalsPanel participants={scPicker} />
      )}

      {section.id === "budgets" && (
        <ScBudgetsSection participants={allPicker} selected={pid} onSelect={setSelectedPid} />
      )}

      {section.id === "notes" && (
        <ScNotesSection participants={scPicker} selected={scPid} onSelect={setSelectedPid} />
      )}

      {section.id === "providers" && (
        <ScProvidersSection participants={scPicker} onRecommend={(id, name) => setRecFor({ id, name })} />
      )}

      {section.id === "invoices" && (
        <div className="space-y-6">
          {/* Receiving other providers' invoices — the step that feeds the review queue below. */}
          {pmEntity && <PmInvoiceIntakePanel entityId={pmEntity.entity_id} />}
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
                      <Button size="sm" className="h-7 text-xs" aria-label="Approve" onClick={() => { if (inv.provider_affiliated) { setApproveFor(inv); setReason(""); } else { decide.mutate({ invoiceId: inv.invoice_id, decision: "approved" }); } }}><Check className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="outline" className="h-7 text-xs" aria-label="Query" onClick={() => decide.mutate({ invoiceId: inv.invoice_id, decision: "queried" })}><HelpCircle className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="outline" className="h-7 text-xs text-destructive" aria-label="Reject" onClick={() => decide.mutate({ invoiceId: inv.invoice_id, decision: "rejected" })}><X className="h-3.5 w-3.5" /></Button>
                    </div>
                  ) : <Badge variant={inv.decision === "approved" ? "default" : "secondary"} className="capitalize shrink-0">{inv.decision}</Badge>}
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}

      {section.id === "payments" && pmEntity && <PmPaymentRunPanel entityId={pmEntity.entity_id} />}
      {section.id === "billing" && <CoordinationBillingPanel />}
      {section.id === "organisation" && <EntityOrganisationPanel />}
      {section.id === "team" && ownedEntity && <TeamPanel entityId={ownedEntity.entity_id} entityType={ownedEntity.entity_type} />}

      <p className="text-xs text-muted-foreground">You see only the participants engaged with your business. Protector & Care is the registered provider; plan management and support coordination operate independently under its umbrella.</p>
    </div>
  );

  const dialogs = (
    <>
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
    </>
  );

  // Members whose entity has its own tenant work inside the full app (AppSidebar lists these same
  // sections); tenant-less members get the standalone workspace with its own rail.
  if (tenant) {
    return <AppLayout>{content}{dialogs}</AppLayout>;
  }
  return (
    <EntityWorkspaceLayout
      brandName={brandName}
      roleTitle={roleTitle}
      userName={profile?.full_name ?? "Signed in"}
      userOrg={primary ? `${brandName} · ${primary.member_role}` : ""}
      sections={onboardingIncomplete ? [] : sections}
      active={section.id}
      onSelect={go}
      onSignOut={async () => { await signOut(); navigate("/login"); }}
    >
      {content}
      {dialogs}
    </EntityWorkspaceLayout>
  );
}
