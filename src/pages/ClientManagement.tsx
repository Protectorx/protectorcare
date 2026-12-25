import { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useUrlTab } from "@/hooks/use-url-tab";
import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCoordinatorSession } from "@/hooks/use-coordinator-session";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Phone, PhoneOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, Users, FileText, Clock, CalendarDays, CalendarClock, Shield, BarChart3, Heart, Contact, BookOpen, Receipt, AlertTriangle, Pill, Award, Users2, Settings, DollarSign, MessageSquare, FileWarning, Sparkles, Upload, ShieldCheck, ShieldAlert, Stethoscope, GitPullRequestArrow, FileSignature, ClipboardList, ScrollText, Activity, ListOrdered, Siren, Baby, Inbox } from "lucide-react";
import { cn } from "@/lib/utils";
import ClientsTab from "@/components/client-management/ClientsTab";
import NotesTab from "@/components/client-management/NotesTab";
import DocumentsTab from "@/components/client-management/DocumentsTab";
import AttendanceTab from "@/components/client-management/AttendanceTab";
import ComplianceChecklistManager from "@/components/compliance/ComplianceChecklistManager";
import ComplianceDashboard from "@/components/compliance/ComplianceDashboard";
import CarePlansTab from "@/components/client-management/CarePlansTab";
import CoordinatorAssignmentsBoard from "@/components/coordination/CoordinatorAssignmentsBoard";
import ClientContactsTab from "@/components/client-management/ClientContactsTab";
import ConsentTab from "@/components/client-management/ConsentTab";
import AgedCareRightsTab from "@/components/client-management/AgedCareRightsTab";
import ClinicalTab from "@/components/client-management/ClinicalTab";
import ClinicalBookingsTab from "@/components/client-management/ClinicalBookingsTab";
import ChangeRequestsTab from "@/components/client-management/ChangeRequestsTab";
import ClientFormsTab from "@/components/client-management/ClientFormsTab";
import NDISPriceGuide from "@/components/client-management/NDISPriceGuide";
import NDISServiceBookings from "@/components/client-management/NDISServiceBookings";
import NDISClaimsManager from "@/components/client-management/NDISClaimsManager";
import IncidentsTab from "@/components/client-management/IncidentsTab";
import EMARTab from "@/components/client-management/EMARTab";
import CarerSkillsTab from "@/components/client-management/CarerSkillsTab";
import FamilyPortalTab from "@/components/client-management/FamilyPortalTab";
import CarePlanUpload from "@/components/client-management/CarePlanUpload";
import ClientReviewQueue from "@/components/client-management/ClientReviewQueue";
import ServiceAgreementsRegister from "@/components/client-management/ServiceAgreementsRegister";
import PlanReviewsTab from "@/components/client-management/PlanReviewsTab";
import ProviderReportsTab from "@/components/client-management/ProviderReportsTab";
import EarlyChildhoodTab from "@/components/client-management/EarlyChildhoodTab";
import NoteQualityReview from "@/components/client-management/NoteQualityReview";
import RestrictivePracticeTab from "@/components/client-management/RestrictivePracticeTab";
import RiskAssessmentsTab from "@/components/client-management/RiskAssessmentsTab";
import ObservationsTab from "@/components/client-management/ObservationsTab";
import WaitlistTab from "@/components/client-management/WaitlistTab";
import ReferralsTab from "@/components/client-management/ReferralsTab";
import CoordinationRisksTab from "@/components/client-management/CoordinationRisksTab";
import { CareMinutesTab } from "@/components/client-management/CareMinutesTab";
import { AnaccFundingTab } from "@/components/client-management/AnaccFundingTab";
import SahPriceGuideTab from "@/components/client-management/SahPriceGuideTab";
import { RnCoverageTab } from "@/components/client-management/RnCoverageTab";
import { AgedCareClaimsTab } from "@/components/client-management/AgedCareClaimsTab";
import SahStatementsTab from "@/components/client-management/SahStatementsTab";
import { StarRatingsTab } from "@/components/client-management/StarRatingsTab";
import { QfrReportTab } from "@/components/client-management/QfrReportTab";
import { DexReportTab } from "@/components/client-management/DexReportTab";
import BusinessEntitiesAdmin from "@/components/entities/BusinessEntitiesAdmin";
import ParticipantEngagementsTab from "@/components/entities/ParticipantEngagementsTab";
import HcpPriceUploader from "@/components/finance/HcpPriceUploader";
import { ScheduleView, type ScheduleInitial } from "@/components/schedule/ScheduleView";
import { legacyScheduleTab, type SchedulePeriod } from "@/lib/schedule";
import BudgetReports from "@/components/BudgetReports";
import MessagingCenter from "@/components/MessagingCenter";
import DocumentComplianceManager from "@/components/DocumentComplianceManager";
import WorkerComplianceHub from "@/components/WorkerComplianceHub";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { useActiveSegment } from "@/contexts/ActiveSegmentContext";
import { ModuleHeader } from "@/components/ModuleHeader";
import { terminologyFor } from "@/lib/segment-config";

type Segment = "ndis" | "aged_care";

interface NavItem {
  id: string;
  label: string;
  icon: React.ElementType;
  ndisOnly?: boolean;
  agedCareOnly?: boolean;
  /** RESIDENTIAL aged care only. RN 24/7 on-site coverage, AN-ACC funding, care minutes
   *  and the Quality Indicators (Star Ratings) are residential obligations — they do not
   *  apply to a Support at Home (in-home) provider, so they hang off the
   *  `care.aged_care_residential` capability rather than `care.aged_care`. */
  residentialOnly?: boolean;
}

interface NavGroup {
  title: string;
  icon: React.ElementType;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Operations",
    icon: CalendarDays,
    items: [
      { id: "compliance", label: "Compliance", icon: BarChart3 },
      // One calendar for rostering (owner decision 2026-10-27): it replaced Shift Alerts, Shifts,
      // Rostering and Vacant Shifts. Their old ?tab= ids open it in the matching state.
      { id: "schedule", label: "Schedule", icon: CalendarDays },
      { id: "attendance", label: "Attendance", icon: Clock },
      { id: "rn_coverage", label: "RN Coverage", icon: Shield, agedCareOnly: true, residentialOnly: true },
      { id: "doc_compliance", label: "Worker Docs", icon: FileWarning },
    ],
  },
  {
    title: "Clinical",
    icon: Heart,
    items: [
      { id: "clients", label: "Clients", icon: Users },
      { id: "referrals", label: "Referrals", icon: Inbox },
      { id: "waitlist", label: "Waitlist", icon: ListOrdered },
      { id: "clinical", label: "Clinical Record", icon: Stethoscope },
      { id: "risk_assessments", label: "Risk Assessments", icon: ShieldAlert },
      { id: "observations", label: "Observations", icon: Activity },
      { id: "crisis_register", label: "Crisis Register", icon: Siren },
      { id: "clinical_bookings", label: "Clinic Bookings", icon: CalendarClock },
      { id: "change_requests", label: "Change Requests", icon: GitPullRequestArrow },
      { id: "care_plans", label: "Care Plans", icon: Heart },
      { id: "coordinators", label: "Coordinators", icon: Users2 },
      { id: "review_queue", label: "AI Review Queue", icon: Sparkles },
      { id: "plan_reviews", label: "Plan Reviews", icon: CalendarClock },
      { id: "ndia_reports", label: "NDIA Reports", icon: FileText, ndisOnly: true },
      { id: "early_childhood", label: "Early Childhood", icon: Baby, ndisOnly: true },
      { id: "incidents", label: "Incidents", icon: AlertTriangle },
      { id: "forms", label: "Forms", icon: ClipboardList },
      { id: "restrictive_practices", label: "Restrictive Practices", icon: Shield },
      { id: "emar", label: "eMAR", icon: Pill },
      { id: "care_minutes", label: "Care Minutes", icon: Clock, agedCareOnly: true, residentialOnly: true },
      { id: "star_ratings", label: "Quality Indicators", icon: Award, agedCareOnly: true, residentialOnly: true },
      { id: "notes", label: "Notes", icon: FileText },
      { id: "note_review", label: "Note Review", icon: Sparkles },
      { id: "skills", label: "Carer Skills", icon: Award },
    ],
  },
  {
    title: "Admin & Billing",
    icon: Settings,
    items: [
      { id: "pricing", label: "Price Guide", icon: BookOpen },
      { id: "residential_funding", label: "Residential Funding", icon: DollarSign, agedCareOnly: true, residentialOnly: true },
      { id: "aged_care_claims", label: "SaH Claims", icon: Receipt, agedCareOnly: true },
      { id: "sah_statements", label: "SaH Statements", icon: FileText, agedCareOnly: true },
      { id: "qfr", label: "QFR (GPMS)", icon: FileText, agedCareOnly: true },
      { id: "dex", label: "DEX Reporting", icon: BarChart3, agedCareOnly: true },
      { id: "hcp_upload", label: "HCP Price Upload", icon: Upload },
      { id: "ndis_bookings", label: "Bookings", icon: FileText, ndisOnly: true },
      { id: "ndis_claims", label: "Claims", icon: Receipt, ndisOnly: true },
      { id: "agreements", label: "Service Agreements", icon: FileSignature },
      { id: "budget_reports", label: "Budget Reports", icon: DollarSign },
      { id: "contacts", label: "Contacts", icon: Contact },
      { id: "consent", label: "Consent", icon: ShieldCheck },
      // Aged Care Act 2024: a copy of the Statement of Rights, explained, before or when services start.
      { id: "aged_care_rights", label: "Statement of Rights", icon: ScrollText, agedCareOnly: true },
      { id: "checklists", label: "Checklists", icon: Shield },
      { id: "pm_sc_providers", label: "PM/SC Providers", icon: Contact },
      { id: "participant_services", label: "Participant PM/SC", icon: Users2 },
      { id: "family_portal", label: "Family Portal", icon: Users2 },
      { id: "documents", label: "Documents", icon: FileText },
      { id: "messaging", label: "Messages", icon: MessageSquare },
    ],
  },
];

// Umbrella-operator-only tabs — hidden from subcontractors. Claiming (only PRTCAS, the registered
// provider of record, claims against a participant's plan), the PM/SC registry, participant PM/SC
// assignment, service bookings, plan budgets, HCP price upload and the umbrella's family-portal admin.
const UMBRELLA_ONLY_TABS = new Set([
  "ndis_claims", "ndis_bookings", "budget_reports", "pm_sc_providers", "participant_services",
  "family_portal", "hcp_upload",
]);

export default function ClientManagement() {
  // `residentialAgedCare` gates the four residential-only surfaces (RN coverage, AN-ACC
  // funding, care minutes, Quality Indicators). A Support at Home provider has none of
  // those obligations, so they stay hidden until the capability is switched on.
  const { residentialAgedCare } = useTenantCapabilities();
  // Subcontractors (business_entity members) work engaged participants but never claim against the
  // participant's plan — that's PRTCAS's. Hide the claiming/umbrella-only tabs from them.
  const { data: myEntities, isLoading: entitiesLoading, isError: entitiesError } = useQuery({
    queryKey: ["cm_my_entities"],
    queryFn: async () => { const { data, error } = await dbRpc<Array<{ entity_id: string }>>("get_my_entities"); if (error) throw error; return data ?? []; },
  });
  // Fail CLOSED: until entity membership is confirmed (loading or errored), treat the user as a
  // subcontractor so the claiming/umbrella-only tabs can never flash open on a failed check.
  const isSubcontractor = entitiesLoading || entitiesError || (myEntities?.length ?? 0) > 0;
  const { activeSegment, setActiveSegment, availableSegments } = useActiveSegment();
  const initialSegment: Segment =
    (activeSegment as Segment) || (availableSegments[0] as Segment) || "ndis";
  const [segment, setSegment] = useState<Segment>(initialSegment);

  // Keep local segment in sync with the global active segment selector.
  useEffect(() => {
    if (activeSegment && activeSegment !== segment) {
      setSegment(activeSegment as Segment);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSegment]);

  const handleSegmentChange = (v: Segment) => {
    setSegment(v);
    setActiveSegment(v);
  };

  // Deep link: /client-management?tab=clients&create=1 (Control Wizard → "Add Clients", search
  // results). The tab is seeded from the URL once; ClientsTab handles `create=1` itself.
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState(() => {
    const t = searchParams.get("tab") || "compliance";
    return legacyScheduleTab(t) ? "schedule" : t;
  });
  // What a link into the Schedule asks for (?tab=shifts → List, ?tab=shift_alerts → the alerts
  // drawer, ?tab=shift_offers → vacant shifts, plus ?date= and ?shift=). The key changes per link, so a
  // link to the page that is already open still applies.
  const [scheduleLink, setScheduleLink] = useState<{ initial: ScheduleInitial; key: string }>(() => ({
    initial: scheduleInitial(searchParams), key: "mount",
  }));
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    Operations: true,
    Clinical: false,
    "Admin & Billing": false,
  });

  // Follow the URL's ?tab= on every navigation (a "Take me there" link while this page is already
  // open doesn't remount it) and expand the menu group that holds that tab.
  useUrlTab((raw) => {
    const t = legacyScheduleTab(raw) ? "schedule" : raw;
    setActiveTab(t);
    if (t === "schedule") {
      setScheduleLink((prev) => ({ initial: scheduleInitial(new URLSearchParams(window.location.search)), key: `${prev.key}+` }));
    }
    const group = NAV_GROUPS.find((g) => g.items.some((i) => i.id === t));
    if (group) setOpenGroups((prev) => (prev[group.title] ? prev : { ...prev, [group.title]: true }));
  });

  // Track coordinator time when viewing client-specific tabs
  const clientContextTabs = ["clients", "care_plans", "incidents", "emar", "notes"];
  const isClientContext = clientContextTabs.includes(activeTab);
  // Coordinator time bills the SELECTED participant (not a placeholder). Time on a chosen
  // participant's profile + phone calls become priced 0106 draft entries (see BillingOps).
  const [coordClientId, setCoordClientId] = useState<string | null>(null);
  const [coordClients, setCoordClients] = useState<{ id: string; name: string }[]>([]);
  const { reportActivity, startCall, stopCall, isCallActive, callSeconds } = useCoordinatorSession(
    isClientContext ? coordClientId : null,
    activeTab
  );
  useEffect(() => {
    let cancelled = false;
    supabase.from("clients").select("id, name").is("deleted_at", null).order("name").limit(500)
      .then(({ data }) => { if (!cancelled) setCoordClients((data as { id: string; name: string }[] | null) || []); });
    return () => { cancelled = true; };
  }, []);

  const segmentLabel = segment === "aged_care" ? "Aged Care" : "NDIS";
  const legacySegment: "ndis" | "aged_care" = segment === "aged_care" ? "aged_care" : "ndis";

  const toggleGroup = (title: string) => {
    setOpenGroups((prev) => ({ ...prev, [title]: !prev[title] }));
  };

  const renderContent = () => {
    if (isSubcontractor && UMBRELLA_ONLY_TABS.has(activeTab)) {
      return <div className="text-sm text-muted-foreground p-6">This isn't available to subcontractors — ProtectorCare (the registered provider) manages claiming, plan budgets and participant assignment. Your delivered shifts are invoiced to ProtectorCare and appear under your remittances.</div>;
    }
    switch (activeTab) {
      case "compliance": return <ComplianceDashboard />;
      case "schedule": return <ScheduleView segment={legacySegment} initial={scheduleLink.initial} initialKey={scheduleLink.key} />;
      case "attendance": return <AttendanceTab />;
      case "doc_compliance": return (
        <div className="space-y-6">
          <WorkerComplianceHub segment={legacySegment} />
          <DocumentComplianceManager />
        </div>
      );
      case "clients": return <ClientsTab segment={legacySegment} />;
      case "care_plans": return <CarePlansTab segment={legacySegment} />;
      case "coordinators": return <CoordinatorAssignmentsBoard />;
      case "review_queue": return <ClientReviewQueue />;
      case "plan_reviews": return <PlanReviewsTab />;
      case "ndia_reports": return <ProviderReportsTab />;
      case "early_childhood": return <EarlyChildhoodTab />;
      case "note_review": return <NoteQualityReview />;
      case "hcp_upload": return <HcpPriceUploader />;
      case "contacts": return <ClientContactsTab />;
      case "consent": return <ConsentTab />;
      case "aged_care_rights": return <AgedCareRightsTab />;
      case "clinical": return <ClinicalTab />;
      case "risk_assessments": return <RiskAssessmentsTab />;
      case "observations": return <ObservationsTab />;
      case "referrals": return <ReferralsTab />;
      case "waitlist": return <WaitlistTab />;
      case "crisis_register": return <CoordinationRisksTab />;
      case "clinical_bookings": return <ClinicalBookingsTab segment={legacySegment} />;
      case "change_requests": return <ChangeRequestsTab />;
      case "incidents": return <IncidentsTab />;
      case "forms": return <ClientFormsTab />;
      case "restrictive_practices": return <RestrictivePracticeTab segment={legacySegment} />;
      case "emar": return <EMARTab />;
      case "care_minutes": return <CareMinutesTab />;
      case "rn_coverage": return <RnCoverageTab />;
      case "star_ratings": return <StarRatingsTab />;
      // Aged care runs on Support at Home (replaced HCP 1 Nov 2025), so its Price Guide tab shows
      // the SaH caps; NDIS keeps the NDIS price guide. (Legacy HCP still reachable via HCP Upload.)
      case "pricing": return legacySegment === "ndis" ? <NDISPriceGuide /> : <SahPriceGuideTab />;
      case "residential_funding": return <AnaccFundingTab />;
      case "aged_care_claims": return <AgedCareClaimsTab />;
      case "sah_statements": return <SahStatementsTab />;
      case "qfr": return <QfrReportTab />;
      case "dex": return <DexReportTab />;
      case "ndis_bookings": return <NDISServiceBookings />;
      case "ndis_claims": return <NDISClaimsManager />;
      case "agreements": return <ServiceAgreementsRegister />;
      case "budget_reports": return <BudgetReports />;
      case "skills": return <CarerSkillsTab />;
      case "checklists": return <ComplianceChecklistManager />;
      case "pm_sc_providers": return <BusinessEntitiesAdmin />;
      case "participant_services": return <ParticipantEngagementsTab />;
      case "family_portal": return <FamilyPortalTab />;
      case "notes": return <NotesTab />;
      case "documents": return <DocumentsTab />;
      case "messaging": return <MessagingCenter />;
      default: return <ComplianceDashboard />;
    }
  };

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="client-management"
        title={`${segmentLabel} Compliance & Client Management`}
        description={
          segment === "aged_care"
            // Home Care Packages closed to new entrants on 2025-11-01 — the programme is
            // Support at Home. Naming the retired scheme here misdescribed the whole module.
            ? `${terminologyFor("aged_care").program} management and aged care service delivery`
            : "Zero-tolerance documentation enforcement for every NDIS shift"
        }
        actions={<>
          <CarePlanUpload segment={legacySegment} />
          <Select value={segment} onValueChange={(v) => handleSegmentChange(v as Segment)}>
            <SelectTrigger className="w-[220px] max-w-full" aria-label="Care programme">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ndis">
                <div className="flex items-center gap-2">
                  <Badge variant="default" className="text-xs">NDIS</Badge>
                  National Disability
                </div>
              </SelectItem>
              <SelectItem value="aged_care">
                <div className="flex items-center gap-2">
                  <Badge variant="secondary" className="text-xs">SaH</Badge>
                  Aged Care
                </div>
              </SelectItem>
            </SelectContent>
          </Select>
        </>}
      />

      <div className="flex flex-col lg:flex-row gap-6">
          {/* Sidebar navigation */}
          <nav className="lg:w-56 shrink-0 space-y-1">
            {NAV_GROUPS.map((group) => {
              const visibleItems = group.items.filter(
                (item) => (!item.ndisOnly || segment === "ndis")
                  && (!item.agedCareOnly || segment === "aged_care")
                  && (!item.residentialOnly || residentialAgedCare)
                  && !(isSubcontractor && UMBRELLA_ONLY_TABS.has(item.id))
              );
              if (visibleItems.length === 0) return null;

              return (
                <Collapsible
                  key={group.title}
                  open={openGroups[group.title]}
                  onOpenChange={() => toggleGroup(group.title)}
                >
                  <CollapsibleTrigger className="flex items-center justify-between w-full px-3 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider hover:text-foreground transition-colors">
                    <span className="flex items-center gap-2">
                      <group.icon className="h-3.5 w-3.5" />
                      {group.title}
                    </span>
                    <ChevronDown className={cn(
                      "h-3.5 w-3.5 transition-transform",
                      openGroups[group.title] && "rotate-180"
                    )} />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="space-y-0.5 mt-0.5">
                    {visibleItems.map((item) => (
                      <button
                        key={item.id}
                        onClick={() => {
                          // A menu click is a fresh visit: the last deep link's drawer / filter isn't replayed.
                          setScheduleLink((prev) => ({ initial: {}, key: prev.key }));
                          setActiveTab(item.id);
                        }}
                        className={cn(
                          "flex items-center gap-2.5 w-full px-3 py-2 text-sm rounded-md transition-colors",
                          activeTab === item.id
                            ? "bg-primary/10 text-primary font-medium"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground"
                        )}
                      >
                        <item.icon className="h-4 w-4 shrink-0" />
                        {item.label}
                      </button>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              );
            })}
          </nav>

          {/* Content area */}
          <div className="flex-1 min-w-0" onClick={reportActivity} onKeyDown={reportActivity}>
            {isClientContext && (
              <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Coordinating</span>
                <Select value={coordClientId ?? ""} onValueChange={(v) => setCoordClientId(v || null)}>
                  <SelectTrigger className="h-8 w-56"><SelectValue placeholder={`Select ${terminologyFor(legacySegment).person}…`} /></SelectTrigger>
                  <SelectContent>
                    {coordClients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {coordClientId ? (
                  isCallActive ? (
                    <button type="button" onClick={stopCall}
                      className="inline-flex items-center gap-1.5 rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground">
                      <PhoneOff className="h-3.5 w-3.5" /> End call · {Math.floor(callSeconds / 60)}:{String(callSeconds % 60).padStart(2, "0")}
                    </button>
                  ) : (
                    <button type="button" onClick={startCall}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary">
                      <Phone className="h-3.5 w-3.5" /> Start call
                    </button>
                  )
                ) : (
                  <span className="text-xs text-muted-foreground">Select a {terminologyFor(legacySegment).person} to log billable coordination time + calls.</span>
                )}
              </div>
            )}
            {renderContent()}
          </div>
        </div>
    </div>
  );
}

/** YYYY-MM-DD that is a real calendar day (2026-02-31 is not). */
const isRealDate = (d: string) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/** The Schedule state a Client Management URL asks for (old tab ids included). */
function scheduleInitial(params: URLSearchParams): ScheduleInitial {
  const legacy = legacyScheduleTab(params.get("tab") ?? "") ?? {};
  const date = params.get("date");
  const period = params.get("period") as SchedulePeriod | null;
  return {
    ...legacy,
    ...(period && ["day", "week", "fortnight", "list"].includes(period) ? { period } : {}),
    ...(date && isRealDate(date) ? { date } : {}),
    ...(params.get("shift") ? { shiftId: params.get("shift")! } : {}),
  };
}
