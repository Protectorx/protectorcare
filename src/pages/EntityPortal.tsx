import { useCallback, useState } from "react";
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
import { Loader2, Building2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import ScRecommendationDialog from "@/components/entities/ScRecommendationDialog";
import OnboardingForm, { type Onboarding } from "@/components/entities/OnboardingForm";
import TeamPanel from "@/components/entities/TeamPanel";
import FamilyRequestsPanel from "@/components/entities/FamilyRequestsPanel";
import EntityOrganisationPanel from "@/components/entities/EntityOrganisationPanel";
import EntityWorkQueue from "@/components/entities/EntityWorkQueue";
import CoordinationBillingPanel from "@/components/entities/CoordinationBillingPanel";
import PmInvoiceIntakePanel from "@/components/entities/PmInvoiceIntakePanel";
import ParticipantStatementDialog from "@/components/entities/ParticipantStatementDialog";
import { JobBoardApprovalsPanel } from "@/components/job-board/JobBoardApprovalsPanel";
import { ModuleHeader } from "@/components/ModuleHeader";
import { EntityWorkspaceLayout } from "@/components/workspace/EntityWorkspaceLayout";
import {
  ScBudgetsSection, ScCaseloadTransfer, ScNotesSection, ScOnboardClientDialog, ScParticipantsSection, ScProvidersSection,
} from "@/components/entities/sc/ScSections";
import { ScApprovalsSection, ScHomeSection } from "@/components/entities/sc/ScApprovalsSections";
import { useEntitySectionBadges } from "@/hooks/use-entity-badges";
import { ScAgreementsSection, ScGoalsSection, ScOnboardingSection, ScReportsSection, ScRfsSection } from "@/components/entities/sc/ScWorkspaceSections";
import { pickerParticipants, useEntityParticipants } from "@/hooks/use-entity-participant";
import { PmClaimsBoard } from "@/components/entities/pm/PmClaimsBoard";
import { PmOnboardSection, PmValidationSection } from "@/components/entities/pm/PmWorkspaceSections";
import { pmClaimError } from "@/hooks/use-pm-ndia";
import { PmRejectionsSection, PmRemittanceSection, PmSubmissionsSection } from "@/components/entities/pm/PmNdiaSections";
import { PmRiskSection } from "@/components/entities/pm/PmRiskSection";
import { PmStatementsSection } from "@/components/entities/pm/PmStatementsSection";
import { usePmBadges } from "@/hooks/use-pm-design";
import { ParticipantPicker } from "@/components/entities/sc/ParticipantPicker";
import { entitySections, resolveEntitySection, type EntitySectionId } from "@/lib/entity-sections";

type EntityRow = { entity_id: string; entity_type: string; legal_name: string; trading_name: string | null; status: string; member_role: string };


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
  const [approveFor, setApproveFor] = useState<{ invoice_id: string } | null>(null);
  const [reason, setReason] = useState("");
  const [statementFor, setStatementFor] = useState<{ id: string; name: string | null } | null>(null);
  const [onboarding2, setOnboarding2] = useState(false);
  // Sections whose design subtitle carries a live figure (plan elapsed, this month's note split).
  const [sub, setSub] = useState<{ id: EntitySectionId; text: string } | null>(null);

  const { data: entities = [], isLoading: le } = useQuery({
    queryKey: ["my_entities"],
    queryFn: async () => { const { data, error } = await dbRpc<EntityRow[]>("get_my_entities"); if (error) throw new Error(error.message); return data ?? []; },
    enabled: !!user,
  });

  const { data: participants = [], error: participantsError } = useEntityParticipants(!!user);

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
  // Any active membership of a plan-management firm — the claims board reads for plain members too.
  const pmMemberEntity = entities.find((e) => e.entity_type === "plan_management" && e.status === "active");
  const scEntity = entities.find((e) => e.entity_type === "support_coordination" && e.status === "active");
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
  const pmPicker = pickerParticipants(participants, "pm");
  const pmPid = selectedPid && pmPicker.some((p) => p.id === selectedPid) ? selectedPid : pmPicker[0]?.id ?? null;
  const openParticipant = (id: string) => { setSelectedPid(id); go("participants"); };
  const badges = useEntitySectionBadges(hasSC && !onboardingIncomplete);
  const subFor = useCallback((id: EntitySectionId) => (text: string | null) => setSub(text ? { id, text } : null), []);
  const budgetsSub = useCallback((t: string | null) => subFor("budgets")(t), [subFor]);
  const notesSub = useCallback((t: string | null) => subFor("notes")(t), [subFor]);

  const decide = useMutation({
    mutationFn: async ({ invoiceId, decision, reasoning }: { invoiceId: string; decision: string; reasoning?: string }) => {
      const { error } = await dbRpc("record_pm_invoice_decision", { _invoice_id: invoiceId, _decision: decision, _reasoning: reasoning ?? null });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      for (const key of ["pm_invoice_queue", "pm_claims_board", "pm_badges", "pm_risk_flags", "pm_payees", "pm_payable", "pm_invoice_funds", "pm_coordinator_release"]) qc.invalidateQueries({ queryKey: [key] });
      setApproveFor(null); setReason(""); toast.success("Decision recorded");
    },
    onError: (e: Error) => toast.error(pmClaimError(e)),
  });

  const pmBadges = usePmBadges(pmEntity?.entity_id ?? null);

  if (!isLoading && !user) return <Navigate to="/login" replace />;

  const primary = entities.find((e) => e.status === "active") ?? entities[0];
  const brandName = primary ? (primary.trading_name || primary.legal_name) : "Protector & Care";
  const roleTitle = hasSC && hasPM ? "Coordination & Plan Management" : hasPM ? "Plan Management" : hasSC ? "Support Coordination" : "Partner portal";

  const content = onboardingIncomplete && onboarding ? <OnboardingForm onboarding={onboarding} /> : (
    <div className="space-y-5">
      <ModuleHeader
        className="print:hidden"
        title={section.title}
        description={sub?.id === section.id ? sub.text : section.description}
        actions={section.id === "participants" && hasSC ? (
          <>
            <ScCaseloadTransfer entityId={scEntity?.entity_id ?? null} />
            {scEntity && <Button className="min-h-[42px]" onClick={() => setOnboarding2(true)}>+ Onboard client</Button>}
          </>
        ) : undefined}
      />

      {section.id === "overview" && (
        <div className="space-y-6">
          {hasSC && <ScHomeSection participantCount={allPicker.length} onGo={go} />}
          <EntityWorkQueue onOpenParticipant={openParticipant} onViewAll={() => go("budgets")} />
          <FamilyRequestsPanel />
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

      {section.id === "approvals" && <ScApprovalsSection onGo={go} />}

      {section.id === "budgets" && (
        <ScBudgetsSection participants={allPicker} selected={pid} onSelect={setSelectedPid} onSub={budgetsSub} />
      )}

      {section.id === "notes" && (
        <ScNotesSection participants={scPicker} selected={scPid} onSelect={setSelectedPid} onSub={notesSub} />
      )}

      {section.id === "providers" && (
        <ScProvidersSection participants={scPicker} onRecommend={(id, name) => setRecFor({ id, name })} />
      )}

      {section.id === "rfs" && <ScRfsSection entityId={scEntity?.entity_id ?? null} />}
      {section.id === "onboarding" && <ScOnboardingSection />}
      {section.id === "goals" && <ScGoalsSection participants={scPicker} selected={scPid} onSelect={setSelectedPid} />}
      {section.id === "reports" && (
        <ScReportsSection participants={scPicker} selected={scPid} onSelect={setSelectedPid} brandName={brandName} authorName={profile?.full_name ?? "Coordinator"} />
      )}
      {section.id === "agreements" && <ScAgreementsSection onOpenParticipant={openParticipant} />}

      {section.id === "pmonboard" && <PmOnboardSection entityId={pmEntity?.entity_id ?? null} />}
      {section.id === "validation" && <PmValidationSection entityId={pmEntity?.entity_id ?? null} />}
      {section.id === "invoices" && pmEntity && <PmInvoiceIntakePanel entityId={pmEntity.entity_id} />}

      {section.id === "claims" && (
        <PmClaimsBoard
          entityId={pmMemberEntity?.entity_id ?? null}
          canDecide={!!pmEntity}
          onGo={go}
          deciding={decide.isPending}
          onDecide={(card, decision, reasoning) => {
            if (!card.invoiceId) return;
            // Approving an affiliated provider's invoice needs a written disclosure first.
            if (decision === "approved" && card.affiliated) { setApproveFor({ invoice_id: card.invoiceId }); setReason(""); return; }
            decide.mutate({ invoiceId: card.invoiceId, decision, reasoning });
          }}
        />
      )}

      {section.id === "statements" && (
        <PmStatementsSection participants={pmPicker} selected={pmPid} onSelect={setSelectedPid} firmName={pmMemberEntity ? (pmMemberEntity.trading_name || pmMemberEntity.legal_name) : brandName}
          entityId={pmMemberEntity?.entity_id ?? null} participantsError={participantsError as Error | null} />
      )}

      {section.id === "submissions" && <PmSubmissionsSection entityId={pmEntity?.entity_id ?? null} canAct={!!pmEntity} />}
      {section.id === "rejections" && <PmRejectionsSection entityId={pmEntity?.entity_id ?? null} canAct={!!pmEntity} />}
      {section.id === "remittance" && <PmRemittanceSection entityId={pmEntity?.entity_id ?? null} canAct={!!pmEntity} />}
      {section.id === "risk" && <PmRiskSection entityId={pmEntity?.entity_id ?? null} canAct={!!pmEntity} />}
      {section.id === "billing" && <CoordinationBillingPanel />}
      {section.id === "organisation" && <EntityOrganisationPanel />}
      {section.id === "team" && ownedEntity && <TeamPanel entityId={ownedEntity.entity_id} entityType={ownedEntity.entity_type} />}

      <p className="text-xs text-muted-foreground print:hidden">You see only the participants engaged with your business. Protector & Care is the registered provider; plan management and support coordination operate independently under its umbrella.</p>
    </div>
  );

  const dialogs = (
    <>
      {scEntity && <ScOnboardClientDialog entityId={scEntity.entity_id} open={onboarding2} onOpenChange={setOnboarding2} />}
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
      userOrg={primary ? (hasSC && hasPM ? `${brandName} · coordinator & plan manager` : hasSC ? `${brandName} · coordinator` : brandName) : ""}
      sections={onboardingIncomplete ? [] : sections}
      badges={{ ...badges, ...pmBadges.data }}
      active={section.id}
      onSelect={go}
      onSignOut={async () => { await signOut(); navigate("/login"); }}
    >
      {content}
      {dialogs}
    </EntityWorkspaceLayout>
  );
}
