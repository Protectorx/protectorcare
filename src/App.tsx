import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast as sonnerToast } from "sonner";
import { queryErrorToast, shouldToastQueryError } from "@/lib/query-errors";
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { HelmetProvider } from "react-helmet-async";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { usePrtcasOperator } from "@/hooks/use-prtcas-operator";
import { WorkerSessionProvider } from "@/contexts/WorkerSessionContext";
import { MobileLayout } from "@/components/mobile/MobileLayout";
import { I18nProvider } from "@/lib/i18n";
import { ProtectedRoute, isDevBypass } from "@/components/ProtectedRoute";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AppLayout } from "@/components/AppLayout";
import { ScrollToTop } from "@/components/ScrollToTop";
import { TrialGate } from "@/components/TrialGate";
import { Loader2 } from "lucide-react";
import { useCoordinationAccess } from "@/hooks/use-coordination";
import { employeeHomeRoute } from "@/lib/coordination";

// Eagerly loaded (critical path — small, no code splitting needed)
import Landing from "./pages/Landing";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import JoinPortal from "./pages/JoinPortal";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import TermsOfService from "./pages/TermsOfService";
import Unsubscribe from "./pages/Unsubscribe";
import ComplianceDocs from "./pages/ComplianceDocs";
import ComplianceDocsSuccess from "./pages/ComplianceDocsSuccess";
import NotFound from "./pages/NotFound";
import Pricing from "./pages/Pricing";
import SetupWelcome from "./pages/mobile/SetupWelcome";
import SetupPin from "./pages/mobile/SetupPin";
import MobileLogin from "./pages/mobile/Login";
const MobileToday = lazy(() => import("./pages/mobile/Today"));
const MobileWork = lazy(() => import("./pages/mobile/Work"));
const MobileMessages = lazy(() => import("./pages/mobile/Messages"));
const MobileOnboarding = lazy(() => import("./pages/mobile/Onboarding"));
const MobileBiometric = lazy(() => import("./pages/mobile/Biometric"));
const MobileProfile = lazy(() => import("./pages/mobile/Profile"));
const MobileHelp = lazy(() => import("./pages/mobile/Help"));
const MobileCheckIn = lazy(() => import("./pages/mobile/CheckIn"));
const MobileOnShift = lazy(() => import("./pages/mobile/OnShift"));
const MobileCompleteShift = lazy(() => import("./pages/mobile/CompleteShift"));
const MobileShiftDone = lazy(() => import("./pages/mobile/ShiftDone"));
// Participant / family / coordinator phone portals (Worker design: consent, ptabs, ftabs, ctabs).
import { PortalLayout } from "@/components/mobile/PortalLayout";
import { HelpAssistant } from "@/components/help/HelpAssistant";
const PortalConsent = lazy(() => import("./pages/mobile/portal/Consent"));
const PortalClientHome = lazy(() => import("./pages/mobile/portal/ClientHome"));
const PortalClientNotes = lazy(() => import("./pages/mobile/portal/ClientNotes"));
const PortalClientBudget = lazy(() => import("./pages/mobile/portal/ClientBudget"));
const PortalClientMessages = lazy(() => import("./pages/mobile/portal/ClientMessages"));
const PortalSettings = lazy(() => import("./pages/mobile/portal/Settings"));
const PortalPlan = lazy(() => import("./pages/mobile/portal/Plan"));
const PortalInbox = lazy(() => import("./pages/mobile/portal/Inbox"));
const PortalSpeakUp = lazy(() => import("./pages/mobile/portal/SpeakUp"));
const PortalDocuments = lazy(() => import("./pages/mobile/portal/Documents"));
const PortalAgreement = lazy(() => import("./pages/mobile/portal/Agreement"));
const PortalStatement = lazy(() => import("./pages/mobile/portal/Statement"));
const PortalHelp = lazy(() => import("./pages/mobile/portal/Help"));
const PortalCoordHome = lazy(() => import("./pages/mobile/portal/CoordHome"));
const PortalCoordCaseload = lazy(() => import("./pages/mobile/portal/CoordCaseload"));
const PortalCoordCase = lazy(() => import("./pages/mobile/portal/CoordCase"));
const PortalCoordApprovals = lazy(() => import("./pages/mobile/portal/CoordApprovals"));
const PortalCoordMessages = lazy(() => import("./pages/mobile/portal/CoordMessages"));
const AcceptInvite = lazy(() => import("./pages/AcceptInvite"));

// ── Core ──
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Settings = lazy(() => import("./pages/Settings"));
const Mfa = lazy(() => import("./pages/Mfa"));
const SahBudgets = lazy(() => import("./pages/SahBudgets"));
const CareServices = lazy(() => import("./pages/CareServices"));
const EducatorQualifications = lazy(() => import("./pages/EducatorQualifications"));
const SubscriptionSettings = lazy(() => import("./pages/SubscriptionSettings"));
const AppsModules = lazy(() => import("./pages/AppsModules"));
const Portals = lazy(() => import("./pages/Portals"));
// Provider workspace (Desktop design → Provider Operations).
const ProvIntakePipeline = lazy(() => import("./pages/provider/IntakePipeline"));
const ProvCarePlanIntake = lazy(() => import("./pages/provider/CarePlanIntake"));
const ProvAgreements = lazy(() => import("./pages/provider/Agreements"));
const ProvRosterBuilder = lazy(() => import("./pages/provider/RosterBuilder"));
const ProvComplianceRegister = lazy(() => import("./pages/provider/ComplianceRegister"));
const ProvCosting = lazy(() => import("./pages/provider/Costing"));
const ProvCapacity = lazy(() => import("./pages/provider/Capacity"));
const ProvPlanReviews = lazy(() => import("./pages/provider/PlanReviews"));
const IntegrationStatus = lazy(() => import("./pages/IntegrationStatus"));
const AppStore = lazy(() => import("./pages/AppStore"));
const Admin = lazy(() => import("./pages/Admin"));
const Monitoring = lazy(() => import("./pages/Monitoring"));
const Enterprise = lazy(() => import("./pages/Enterprise"));
const Reporting = lazy(() => import("./pages/Reporting"));
const Requests = lazy(() => import("./pages/Requests"));
const Workflows = lazy(() => import("./pages/Workflows"));
const DataMigration = lazy(() => import("./pages/DataMigration"));
const DataExchange = lazy(() => import("./pages/DataExchange"));
const Maintenance = lazy(() => import("./pages/Maintenance"));
const DataRecycle = lazy(() => import("./pages/DataRecycle"));
const Helpdesk = lazy(() => import("./pages/Helpdesk"));
const SupportRequests = lazy(() => import("./pages/SupportRequests"));
const TeamChat = lazy(() => import("./pages/TeamChat"));
const KnowledgeBase = lazy(() => import("./pages/KnowledgeBase"));
const Install = lazy(() => import("./pages/Install"));

// ── Care Operations ──
const ClientManagement = lazy(() => import("./pages/ClientManagement"));
const WorkerPortal = lazy(() => import("./pages/WorkerPortal"));
const ManagerDashboard = lazy(() => import("./pages/ManagerDashboard"));
const AuditReports = lazy(() => import("./pages/AuditReports"));
const Esign = lazy(() => import("./pages/Esign"));
const ShiftProfitability = lazy(() => import("./pages/ShiftProfitability"));
const LocationsPage = lazy(() => import("./pages/Locations"));
const AiConnectionPage = lazy(() => import("./pages/AiConnection"));
const EmailDomainPage = lazy(() => import("./pages/EmailDomain"));
const TenantEmailDomainsPage = lazy(() => import("./pages/admin/TenantEmailDomains"));
const FundingPeriodsPage = lazy(() => import("./pages/FundingPeriods"));
const SilHousesPage = lazy(() => import("./pages/SilHouses"));
const OpsInboxPage = lazy(() => import("./pages/OpsInbox"));
const ApiIntegrationsPage = lazy(() => import("./pages/ApiIntegrations"));
const FormBuilderPage = lazy(() => import("./pages/FormBuilder"));
const GroupReportingPage = lazy(() => import("./pages/GroupReporting"));
const SignDocument = lazy(() => import("./pages/SignDocument"));
const FamilyPortal = lazy(() => import("./pages/FamilyPortal"));
const ClientPortal = lazy(() => import("./pages/ClientPortal"));
const EntityPortal = lazy(() => import("./pages/EntityPortal"));
const AuditorPortal = lazy(() => import("./pages/AuditorPortal"));
const ProviderPortal = lazy(() => import("./pages/ProviderPortal"));
const NdisProviderAdmin = lazy(() => import("./pages/NdisProviderAdmin"));
const SubmissionsInbox = lazy(() => import("./pages/SubmissionsInbox"));
const BillingOps = lazy(() => import("./pages/BillingOps"));
const SubcontractorClaims = lazy(() => import("./pages/SubcontractorClaims"));
const SubClients = lazy(() => import("./pages/subcontractor/SubClients"));
const SubShifts = lazy(() => import("./pages/subcontractor/SubShifts"));
const SubInvoices = lazy(() => import("./pages/subcontractor/SubInvoices"));
const SubRemittance = lazy(() => import("./pages/subcontractor/SubRemittance"));
const SubCareNotes = lazy(() => import("./pages/subcontractor/SubCareNotes"));
const SubCompliance = lazy(() => import("./pages/subcontractor/SubCompliance"));
const SubWorkers = lazy(() => import("./pages/subcontractor/SubWorkers"));
const SubPortals = lazy(() => import("./pages/subcontractor/SubPortals"));
const SubJobs = lazy(() => import("./pages/subcontractor/SubJobs"));
const SubMessages = lazy(() => import("./pages/subcontractor/SubMessages"));
const SubAccounting = lazy(() => import("./pages/subcontractor/SubAccounting"));
const SubApi = lazy(() => import("./pages/subcontractor/SubApi"));
const SubCoordination = lazy(() => import("./pages/subcontractor/SubCoordination"));
const JobBoardApprovals = lazy(() => import("./pages/JobBoardApprovals"));
const Coordination = lazy(() => import("./pages/Coordination"));
const TimesheetApprovals = lazy(() => import("./pages/TimesheetApprovals"));
const ProfileChangeApprovals = lazy(() => import("./pages/ProfileChangeApprovals"));
// PRTCAS NDIS public marketing site
const NdisHome = lazy(() => import("./pages/public/NdisHome"));
const PublicContentPage = lazy(() => import("./pages/public/ContentPage"));
const PublicReferralPage = lazy(() => import("./pages/public/ReferralPage"));
const PublicIntakePage = lazy(() => import("./pages/public/IntakePage"));
const PublicIncidentPage = lazy(() => import("./pages/public/IncidentPage"));
const PublicFeedbackPage = lazy(() => import("./pages/public/FeedbackPage"));
const PublicComplaintsPage = lazy(() => import("./pages/public/ComplaintsPage"));
const PrivacyComplaintsPage = lazy(() => import("./pages/public/PrivacyComplaintsPage"));
const PublicWhistleblowerPage = lazy(() => import("./pages/public/WhistleblowerPage"));
const PublicReimbursementPage = lazy(() => import("./pages/public/ReimbursementPage"));
const PublicPlanReviewRequestPage = lazy(() => import("./pages/public/PlanReviewRequestPage"));
const ConflictOfInterest = lazy(() => import("./pages/public/ConflictOfInterest"));
const PublicContact = lazy(() => import("./pages/public/Contact"));
const PublicEvents = lazy(() => import("./pages/public/Events"));
const PublicEventDetail = lazy(() => import("./pages/public/EventDetail"));
const KnowledgeIndex = lazy(() => import("./pages/public/KnowledgeIndex"));
const KnowledgeArticle = lazy(() => import("./pages/public/KnowledgeArticle"));
const JobListings = lazy(() => import("./pages/public/JobListings"));
const JobDetail = lazy(() => import("./pages/public/JobDetail"));
const Planning = lazy(() => import("./pages/Planning"));
const FieldService = lazy(() => import("./pages/FieldService"));
const OnboardingApprovals = lazy(() => import("./pages/OnboardingApprovals"));
const PrtcasApprovalInbox = lazy(() => import("./pages/PrtcasApprovalInbox"));
const KnowledgeHubAdmin = lazy(() => import("./pages/KnowledgeHubAdmin"));
const RegulatoryNotifications = lazy(() => import("./pages/RegulatoryNotifications"));
// Tenant Admin / PRTCAS (Desktop design)
const ReportableIncidents = lazy(() => import("./pages/admin/ReportableIncidents"));
const RestrictedPayments = lazy(() => import("./pages/admin/RestrictedPayments"));
const WhiteLabel = lazy(() => import("./pages/admin/WhiteLabel"));
const AiAutomations = lazy(() => import("./pages/admin/AiAutomations"));
const AccessRoles = lazy(() => import("./pages/admin/AccessRoles"));
const AuditLogPage = lazy(() => import("./pages/admin/AuditLog"));
const AuditEvidence = lazy(() => import("./pages/admin/AuditEvidence"));
const RegulatoryNotices = lazy(() => import("./pages/admin/RegulatoryNotices"));
const RoiTelemetry = lazy(() => import("./pages/admin/RoiTelemetry"));
const TenantBilling = lazy(() => import("./pages/admin/TenantBilling"));
const SalesEnquiries = lazy(() => import("./pages/admin/SalesEnquiries"));
const Childcare = lazy(() => import("./pages/Childcare"));
const ChildcareBilling = lazy(() => import("./pages/ChildcareBilling"));

// ── Finance ──
const Finance = lazy(() => import("./pages/Finance"));
const Payroll = lazy(() => import("./pages/Payroll"));
const Expenses = lazy(() => import("./pages/Expenses"));
const Documents = lazy(() => import("./pages/Documents"));
const Subscriptions = lazy(() => import("./pages/Subscriptions"));

// ── Human Resources ──
const HR = lazy(() => import("./pages/HR"));
const EmployeeProfile = lazy(() => import("./pages/EmployeeProfile"));
const Recruitment = lazy(() => import("./pages/Recruitment"));
const TimeOff = lazy(() => import("./pages/TimeOff"));
const Attendances = lazy(() => import("./pages/Attendances"));
const Appraisals = lazy(() => import("./pages/Appraisals"));
const Timesheets = lazy(() => import("./pages/Timesheets"));
const Fleet = lazy(() => import("./pages/Fleet"));
const Referrals = lazy(() => import("./pages/Referrals"));

// ── Sales & CRM ──
const CRM = lazy(() => import("./pages/CRM"));
const Contacts = lazy(() => import("./pages/Contacts"));
const Sales = lazy(() => import("./pages/Sales"));
const EmailMarketing = lazy(() => import("./pages/EmailMarketing"));
const SmsMarketing = lazy(() => import("./pages/SmsMarketing"));
const SocialMarketing = lazy(() => import("./pages/SocialMarketing"));
const MarketingAutomation = lazy(() => import("./pages/MarketingAutomation"));
const Elearning = lazy(() => import("./pages/Elearning"));
const LiveChat = lazy(() => import("./pages/LiveChat"));
const LayaReview = lazy(() => import("./pages/LayaReview"));
const SalesAgent = lazy(() => import("./pages/SalesAgent"));

// ── Operations ──
const Projects = lazy(() => import("./pages/Projects"));
const Appointments = lazy(() => import("./pages/Appointments"));
const Inventory = lazy(() => import("./pages/Inventory"));
const Purchase = lazy(() => import("./pages/Purchase"));
const Approvals = lazy(() => import("./pages/Approvals"));

// ── Communications ──
const Communications = lazy(() => import("./pages/Communications"));

// ── AI & Agents ──
const AI = lazy(() => import("./pages/AI"));
const AgentsApp = lazy(() => import("./pages/AgentsApp"));

const queryClient = new QueryClient({
  // App-wide safety net: a failed fetch is always announced, even on screens that do not yet render
  // their own <QueryError>. Screens that do mark the query `meta: { errorInline: true }`.
  queryCache: new QueryCache({
    onError: (err, query) => {
      if (!shouldToastQueryError(query)) return;
      const t = queryErrorToast(err, query);
      sonnerToast.error(t.title, { id: t.id, description: t.description });
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function PageLoader() {
  return (
    <div className="flex items-center justify-center h-64">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
}

function LP({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>;
}

// Manager-and-up. Back-office / sensitive modules (finance, payroll, HR, CRM,
// marketing, etc.) are restricted to this set so a logged-in worker (employee)
// or viewer can't reach them by typing the URL. Care-delivery + self-service
// modules stay open to all signed-in staff.
const MANAGER_ROLES: ("platform_admin" | "company_admin" | "manager")[] = [
  "platform_admin",
  "company_admin",
  "manager",
];

function ModuleRoute({
  moduleId,
  children,
  roles,
}: {
  moduleId?: string;
  children: React.ReactNode;
  roles?: ("platform_admin" | "company_admin" | "manager" | "employee" | "viewer" | "auditor" | "family" | "client")[];
}) {
  return (
    <ProtectedRoute requiredRoles={roles} moduleId={moduleId}>
      <AppLayout>
        {/* 30-day trial: banner in the last week, hard paywall after (except /settings/subscription). */}
        <TrialGate>
          <LP>{children}</LP>
        </TrialGate>
      </AppLayout>
    </ProtectedRoute>
  );
}

function isMobileDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent;
  const isIPad = /iPad/.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  if (isIPad) return false;
  const phoneUaPattern = /iPhone|Android.*Mobile|Windows Phone|BlackBerry|IEMobile|Opera Mini/i;
  if (phoneUaPattern.test(ua)) return true;
  return window.innerWidth <= 767 && navigator.maxTouchPoints > 0;
}

const NEVER_REDIRECT = new Set([
  "/", "/landing", "/login", "/signup", "/join", "/pricing",
  "/forgot-password", "/reset-password", "/privacy", "/terms",
  "/unsubscribe", "/compliance-docs", "/compliance-docs/success",
]);

function MobileRedirector() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, roles } = useAuth();
  useEffect(() => {
    // ?desktop=1 is a sticky escape hatch so staff can force the back-office on a phone.
    const params = new URLSearchParams(location.search);
    if (params.get("desktop") === "1") { try { sessionStorage.setItem("force_desktop", "1"); } catch { /* ignore */ } }
    let forceDesktop = false;
    try { forceDesktop = sessionStorage.getItem("force_desktop") === "1"; } catch { /* ignore */ }

    const path = location.pathname;
    if (path.startsWith("/m/")) return;
    if (NEVER_REDIRECT.has(path)) return;
    // Public / token-based external entry points must never be hijacked into the worker
    // app — e-signature links and the family/client/auditor/provider portals are opened
    // on phones by logged-out or token-authed visitors (no Supabase user).
    if (path.startsWith("/sign/")) return;
    if (path.startsWith("/accept-invite")) return;
    if (["/family", "/family-portal", "/client", "/entity", "/auditor", "/auditor-portal", "/provider-portal"].some((p) => path === p || path.startsWith(p + "/"))) return;
    // The coordinator workspace is responsive and is the only home of a coordinator who has no
    // support-worker record: hijacking it to /worker would bounce straight back (WorkerPortal sends
    // such a user to /coordination) — a redirect loop on phones.
    if (path === "/coordination" || path.startsWith("/coordination/")) return;
    // Public NDIS marketing site is fully responsive — never hijack it to the worker app.
    if (["/about-us","/our-team","/our-partners","/conflict-of-interest","/services","/ndis","/knowledge","/faqs","/provider-resources","/provider-invoice","/participants-hub","/careers","/jobs","/refer","/referrals","/contact","/complaints","/terms-and-conditions","/events","/software","/pricing","/reimbursement","/bills","/request-plan-review","/submit-a-provider","/feedback","/privacy-complaints","/incidents","/plan-review","/whistleblower"].some((p) => path === p || path.startsWith(p + "/"))) return;
    if (forceDesktop) return;
    if (!isMobileDevice()) return;

    // Only push worker/anonymous sessions into the mobile worker app. Staff (any
    // non-employee role) and authenticated users still onboarding (no role yet)
    // must reach the responsive back-office — previously EVERY mobile visitor was
    // forced to /m/today → /m/login, locking managers/admins out entirely.
    const isStaff = !!user && (roles ?? []).some((r) => r !== "employee");
    const onboardingNoRole = !!user && (roles ?? []).length === 0;
    if (isStaff || onboardingNoRole) return;

    // Audit fix: an employee-only user with a Supabase login but NO mobile PIN session was
    // force-navigated to /m/today, which bounced them to /m/login — a dead end that locked them
    // out of /worker (which their auth already opens). Only hijack to the mobile app when a PIN
    // session actually exists; otherwise the responsive worker portal is the right destination.
    let hasPinSession = false;
    try {
      const raw = localStorage.getItem("pc_worker_session");
      const parsed = raw ? JSON.parse(raw) : null;
      hasPinSession = !!parsed?.token && new Date(parsed.expires_at).getTime() > Date.now();
    } catch { /* treat as no session */ }
    if (!hasPinSession) {
      if (!!user && (path === "/worker" || path.startsWith("/worker/"))) return;
      if (user) { navigate("/worker", { replace: true }); return; }
      // Logged out entirely: the mobile login IS the right front door.
    }

    navigate("/m/today", { replace: true });
  }, [location.pathname, location.search, navigate, user, roles]);
  return null;
}

// Line-staff (employee-only, no manager/admin role) don't belong on the org-ops overview.
// Login.landingRouteForRoles already maps them to /worker, but that races role-loading and
// doesn't cover direct navigation or bookmarks — this route-level guard is the backstop.
// Hooks stay unconditional here (the conditional is which child mounts), so no rules-of-hooks
// issue, unlike an early return inside Dashboard itself.
function DashboardHome() {
  const { roles } = useAuth();
  const notStaff = !roles.some((r) => r === "manager" || r === "company_admin" || r === "platform_admin");
  const isEmployeeOnly = roles.length > 0 && roles.includes("employee") && notStaff;
  const { data: coordination, isLoading: coordinationLoading } = useCoordinationAccess();
  if (isEmployeeOnly && coordinationLoading) {
    return <div className="flex h-[60vh] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }
  // Coordinators who don't also deliver shifts land on Coordination; everyone else on /worker.
  if (isEmployeeOnly) return <Navigate to={employeeHomeRoute(coordination)} replace />;
  // Auditors are read-only compliance reviewers — send them to their purpose-built portal, not the
  // ops dashboard (its direct tenant queries 403 under the auditor RPC-based access model). Same
  // backstop shape as the employee case: covers the post-login role-loading race, where
  // landingRouteForRoles saw empty roles and defaulted to /dashboard, plus direct nav / bookmarks.
  const isAuditorOnly = roles.length > 0 && roles.includes("auditor") && notStaff;
  if (isAuditorOnly) return <Navigate to="/auditor" replace />;
  return <Dashboard />;
}

// The App Store / module marketplace belongs to the PRTCAS umbrella tenant only. Onboarded
// Professional-plan tenants (subcontractors, PM/SC) never get it — even by direct URL — so gate
// the route on tenant.is_platform, not just role (a subcontractor is company_admin in its OWN
// tenant). Non-platform users are bounced to their dashboard.
function AppStoreRoute() {
  // QA 2026-09-24: the App Store was platform-tenant only, yet every "module not enabled" gate
  // sent customers here — a dead end (it bounced them to /dashboard). Company admins now open
  // it for their own tenant; what they can switch on is bounded server-side by
  // module_entitled_for_tenant() on tenant_modules, so this widens the door, not the entitlement.
  const { tenant, hasRole } = useAuth();
  if (!tenant) return <Navigate to="/dashboard" replace />;
  if (!tenant.is_platform && !hasRole("company_admin") && !hasRole("platform_admin")) {
    return <Navigate to="/dashboard" replace />;
  }
  return <AppStore />;
}

// /entity and /provider-portal deliberately sit OUTSIDE ProtectedRoute: its role-redirect chain
// sends a tenant-less partner to /entity and a tenant-less provider to /provider-portal, so wrapping
// them in it would be an infinite redirect. The side effect was that they also skipped the MFA
// step-up — and an APPROVED plan manager / support coordinator / provider owner holds company_admin,
// which WAS in MFA_REQUIRED_ROLES (now optional — src/lib/mfa.ts). So an account due a step-up could work at AAL1 simply by navigating
// straight to its portal URL instead of the dashboard.
//
// This applies the MFA check ALONE and leaves portal routing to the portals themselves. mfaRequired
// is false for signed-out visitors and fails open when the AAL is unreadable, so nobody who could
// reach these routes before is locked out by it.
function PortalMfaGate({ children }: { children: React.ReactNode }) {
  const { mfaRequired } = useAuth();
  const location = useLocation();
  if (isDevBypass()) return <>{children}</>;
  if (mfaRequired) return <Navigate to="/mfa" state={{ from: location }} replace />;
  return <>{children}</>;
}

// The SEO Knowledge Hub is ONE shared public website, not a per-tenant surface: articles are keyed
// by slug across the whole table and served from the public /knowledge pages. A tenant admin
// reaching this page could publish to — or silently overwrite — the public PRTCAS site. So gate it
// on tenant.is_platform, not on a role every subcontractor company_admin also holds in its own
// tenant. The edge function enforces the same rule server-side; this only removes the surface.
// PRTCAS-only sections (the design's restricted list). A platform_admin, or a company_admin of the
// PRTCAS umbrella tenant — the same rule as public.is_prtcas_operator(), which every backing RPC
// checks. A tenant admin who types the URL lands on the dashboard.
function PrtcasOnly({ children }: { children: React.ReactNode }) {
  const { isLoading } = useAuth();
  const ok = usePrtcasOperator();
  if (isLoading) return null;
  if (!ok) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

function KnowledgeAdminRoute() {
  const { tenant } = useAuth();
  if (!tenant?.is_platform) return <Navigate to="/dashboard" replace />;
  return <KnowledgeHubAdmin />;
}


const App = () => (
  <HelmetProvider>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            {/* React Router v7: startTransition + relativeSplatPath are the default behaviour now,
                so the v6 `future` opt-in flags no longer exist as a prop. Same behaviour, built in. */}
            <BrowserRouter>
              <AuthProvider>
                <WorkerSessionProvider>
                <MobileRedirector />
                {/* Floating "how do I…?" help assistant on signed-in desktop pages (src/lib/help). */}
                <HelpAssistant />
                <ScrollToTop />
                <Routes>
                  {/* ── Mobile worker app ── */}
                  <Route path="/m" element={<MobileLayout />}>
                    <Route index element={<Navigate to="/m/today" replace />} />
                    <Route path="setup/:token" element={<SetupWelcome />} />
                    <Route path="setup/:token/onboard" element={<LP><MobileOnboarding /></LP>} />
                    <Route path="setup/:token/pin" element={<SetupPin />} />
                    <Route path="pin" element={<SetupPin />} />
                    <Route path="bio" element={<LP><MobileBiometric /></LP>} />
                    <Route path="login" element={<MobileLogin />} />
                    <Route path="today" element={<LP><MobileToday /></LP>} />
                    <Route path="work" element={<LP><MobileWork /></LP>} />
                    <Route path="messages" element={<LP><MobileMessages /></LP>} />
                    <Route path="setup-details" element={<Navigate to="/m/profile" replace />} />
                    <Route path="profile" element={<LP><MobileProfile /></LP>} />
                    <Route path="help" element={<LP><MobileHelp /></LP>} />
                    <Route path="qualifications" element={<Navigate to="/m/profile?sec=quals" replace />} />
                    <Route path="shift/:id/checkin" element={<LP><MobileCheckIn /></LP>} />
                    <Route path="shift/:id/on" element={<LP><MobileOnShift /></LP>} />
                    <Route path="shift/:id/complete" element={<LP><MobileCompleteShift /></LP>} />
                    <Route path="shift/:id/done" element={<LP><MobileShiftDone /></LP>} />
                  </Route>
                  {/* ── Participant / family / coordinator phone portals (Supabase login, not the PIN session) ── */}
                  <Route element={<PortalMfaGate><PortalLayout /></PortalMfaGate>}>
                    <Route path="/m/consent" element={<LP><PortalConsent /></LP>} />
                    <Route path="/m/me" element={<LP><PortalSettings /></LP>} />
                    <Route path="/m/inbox" element={<LP><PortalInbox /></LP>} />
                    <Route path="/m/p/plan" element={<LP><PortalPlan /></LP>} />
                    <Route path="/m/f/plan" element={<LP><PortalPlan /></LP>} />
                    <Route path="/m/p/speak" element={<LP><PortalSpeakUp /></LP>} />
                    <Route path="/m/f/speak" element={<LP><PortalSpeakUp /></LP>} />
                    <Route path="/m/p/docs" element={<LP><PortalDocuments /></LP>} />
                    <Route path="/m/f/docs" element={<LP><PortalDocuments /></LP>} />
                    <Route path="/m/p/agreement" element={<LP><PortalAgreement /></LP>} />
                    <Route path="/m/f/agreement" element={<LP><PortalAgreement /></LP>} />
                    <Route path="/m/p/statement/:month" element={<LP><PortalStatement /></LP>} />
                    <Route path="/m/f/statement/:month" element={<LP><PortalStatement /></LP>} />
                    <Route path="/m/p" element={<LP><PortalClientHome /></LP>} />
                    <Route path="/m/p/notes" element={<LP><PortalClientNotes /></LP>} />
                    <Route path="/m/p/budget" element={<LP><PortalClientBudget /></LP>} />
                    <Route path="/m/p/messages" element={<LP><PortalClientMessages /></LP>} />
                    <Route path="/m/p/help" element={<LP><PortalHelp /></LP>} />
                    <Route path="/m/f" element={<LP><PortalClientHome /></LP>} />
                    <Route path="/m/f/notes" element={<LP><PortalClientNotes /></LP>} />
                    <Route path="/m/f/budget" element={<LP><PortalClientBudget /></LP>} />
                    <Route path="/m/f/messages" element={<LP><PortalClientMessages /></LP>} />
                    <Route path="/m/f/help" element={<LP><PortalHelp /></LP>} />
                    <Route path="/m/c" element={<LP><PortalCoordHome /></LP>} />
                    <Route path="/m/c/caseload" element={<LP><PortalCoordCaseload /></LP>} />
                    <Route path="/m/c/case/:id" element={<LP><PortalCoordCase /></LP>} />
                    <Route path="/m/c/approvals" element={<LP><PortalCoordApprovals /></LP>} />
                    <Route path="/m/c/messages" element={<LP><PortalCoordMessages /></LP>} />
                  </Route>
                  {/* ── Public ── */}
                  <Route path="/" element={<LP><NdisHome /></LP>} />
                  <Route path="/software" element={<Landing />} />
                  <Route path="/landing" element={<Landing />} />
                  {/* PRTCAS NDIS public marketing site (§3) */}
                  <Route path="/about-us" element={<LP><PublicContentPage slug="about-us" /></LP>} />
                  <Route path="/our-team" element={<LP><PublicContentPage slug="our-team" /></LP>} />
                  <Route path="/our-partners" element={<LP><PublicContentPage slug="our-partners" /></LP>} />
                  <Route path="/conflict-of-interest" element={<LP><ConflictOfInterest /></LP>} />
                  <Route path="/services/support-coordination" element={<LP><PublicContentPage slug="services/support-coordination" /></LP>} />
                  <Route path="/services/plan-management" element={<LP><PublicContentPage slug="services/plan-management" /></LP>} />
                  <Route path="/services/self-managed-support" element={<LP><PublicContentPage slug="services/self-managed-support" /></LP>} />
                  <Route path="/ndis" element={<LP><PublicContentPage slug="ndis" /></LP>} />
                  <Route path="/ndis/getting-started" element={<LP><PublicContentPage slug="ndis/getting-started" /></LP>} />
                  <Route path="/ndis/plan-management-types" element={<LP><PublicContentPage slug="ndis/plan-management-types" /></LP>} />
                  <Route path="/ndis/support-categories" element={<LP><PublicContentPage slug="ndis/support-categories" /></LP>} />
                  <Route path="/ndis/reviews-and-reassessments" element={<LP><PublicContentPage slug="ndis/reviews-and-reassessments" /></LP>} />
                  <Route path="/ndis/plan-budget-calculator" element={<LP><PublicContentPage slug="ndis/plan-budget-calculator" /></LP>} />
                  <Route path="/knowledge" element={<LP><KnowledgeIndex /></LP>} />
                  <Route path="/knowledge/:slug" element={<LP><KnowledgeArticle /></LP>} />
                  <Route path="/events" element={<LP><PublicEvents /></LP>} />
                  <Route path="/events/:slug" element={<LP><PublicEventDetail /></LP>} />
                  <Route path="/faqs" element={<LP><PublicContentPage slug="faqs" /></LP>} />
                  <Route path="/provider-resources" element={<LP><PublicContentPage slug="provider-resources" /></LP>} />
                  <Route path="/provider-invoice" element={<LP><PublicContentPage slug="provider-invoice" /></LP>} />
                  <Route path="/participants-hub" element={<LP><PublicContentPage slug="participants-hub" /></LP>} />
                  <Route path="/careers" element={<LP><PublicContentPage slug="careers" /></LP>} />
                  <Route path="/jobs/listings" element={<LP><JobListings /></LP>} />
                  <Route path="/jobs/listings/:slug" element={<LP><JobDetail /></LP>} />
                  {/* Refer a participant — referral form + NDIS intake */}
                  <Route path="/refer" element={<LP><PublicReferralPage /></LP>} />
                  <Route path="/refer/intakes" element={<LP><PublicIntakePage /></LP>} />
                  <Route path="/referrals" element={<Navigate to="/refer" replace />} />
                  <Route path="/referrals/intakes" element={<Navigate to="/refer/intakes" replace />} />
                  {/* Public safety, feedback & disclosure forms (anonymous-capable) → Submissions Inbox */}
                  <Route path="/incidents" element={<LP><PublicIncidentPage /></LP>} />
                  <Route path="/feedback" element={<LP><PublicFeedbackPage /></LP>} />
                  <Route path="/complaints" element={<LP><PublicComplaintsPage /></LP>} />
                  <Route path="/privacy-complaints" element={<LP><PrivacyComplaintsPage /></LP>} />
                  <Route path="/whistleblower" element={<LP><PublicWhistleblowerPage /></LP>} />
                  <Route path="/reimbursement" element={<LP><PublicReimbursementPage /></LP>} />
                  <Route path="/bills" element={<Navigate to="/reimbursement" replace />} />
                  <Route path="/request-plan-review" element={<LP><PublicPlanReviewRequestPage /></LP>} />
                  {/* Participant + provider intake / action pages. (Removed dead duplicate
                      PublicContentPage routes for /reimbursement, /bills, /feedback,
                      /privacy-complaints, /incidents, /whistleblower, /complaints — they were
                      shadowed by the dedicated pages declared above and never rendered.) */}
                  <Route path="/submit-a-provider" element={<LP><PublicContentPage slug="submit-a-provider" /></LP>} />
                  <Route path="/plan-review" element={<LP><PublicContentPage slug="plan-review" /></LP>} />
                  <Route path="/contact" element={<LP><PublicContact /></LP>} />
                  <Route path="/terms-and-conditions" element={<LP><PublicContentPage slug="terms-and-conditions" /></LP>} />
                  <Route path="/login" element={<Login />} />
                  {/* MFA enrol / step-up — requires login; ProtectedRoute exempts this path from the MFA gate. */}
                  <Route path="/mfa" element={<ProtectedRoute><LP><Mfa /></LP></ProtectedRoute>} />
                  <Route path="/signup" element={<Signup />} />
                  <Route path="/join" element={<JoinPortal />} />
                  <Route path="/accept-invite/:id" element={<LP><AcceptInvite /></LP>} />
                  <Route path="/sign/:token" element={<LP><SignDocument /></LP>} />
                  {/* Public NDIS pricing (participant-facing). SaaS seat pricing lives under /software. */}
                  <Route path="/pricing" element={<LP><PublicContentPage slug="pricing" /></LP>} />
                  <Route path="/software/pricing" element={<Pricing />} />
                  <Route path="/forgot-password" element={<ForgotPassword />} />
                  <Route path="/reset-password" element={<ResetPassword />} />
                  <Route path="/privacy" element={<PrivacyPolicy />} />
                  <Route path="/terms" element={<TermsOfService />} />
                  <Route path="/unsubscribe" element={<Unsubscribe />} />
                  <Route path="/compliance-docs" element={<ComplianceDocs />} />
                  <Route path="/compliance-docs/success" element={<ComplianceDocsSuccess />} />
                  <Route path="/family" element={<LP><FamilyPortal /></LP>} />
                  <Route path="/client" element={<LP><ClientPortal /></LP>} />
                  <Route path="/entity" element={<PortalMfaGate><LP><EntityPortal /></LP></PortalMfaGate>} />
                  {/* Render the portal directly here — a Navigate redirect drops the ?token= from the emailed magic link. */}
                  <Route path="/family-portal" element={<LP><FamilyPortal /></LP>} />

                  {/* ── Core ── */}
                  <Route path="/dashboard" element={<ModuleRoute moduleId="dashboard"><DashboardHome /></ModuleRoute>} />
                  <Route path="/settings" element={<ModuleRoute moduleId="settings"><Settings /></ModuleRoute>} />
                  <Route path="/settings/care-services" element={<ModuleRoute roles={["company_admin", "platform_admin"]}><CareServices /></ModuleRoute>} />
                  <Route path="/settings/sah-budgets" element={<ModuleRoute roles={["company_admin", "platform_admin", "manager"]}><SahBudgets /></ModuleRoute>} />
                  <Route path="/settings/educator-qualifications" element={<ModuleRoute roles={["company_admin", "platform_admin", "manager"]}><EducatorQualifications /></ModuleRoute>} />
                  <Route path="/settings/subscription" element={<ModuleRoute roles={["company_admin", "platform_admin"]}><SubscriptionSettings /></ModuleRoute>} />
                  {/* Apps & modules (Desktop design → Tenant Admin): plan cards, plan detail, switch confirmation. */}
                  <Route path="/apps" element={<ModuleRoute roles={MANAGER_ROLES}><AppsModules /></ModuleRoute>} />
                  <Route path="/settings/integrations" element={<ModuleRoute roles={["company_admin", "platform_admin"]}><IntegrationStatus /></ModuleRoute>} />
                  <Route path="/app-store" element={<ModuleRoute moduleId="app-store"><AppStoreRoute /></ModuleRoute>} />
                  <Route path="/reporting" element={<ModuleRoute moduleId="reporting" roles={MANAGER_ROLES}><Reporting /></ModuleRoute>} />
                  <Route path="/requests" element={<ModuleRoute roles={MANAGER_ROLES}><Requests /></ModuleRoute>} />
                  {/* Portals (Desktop design → Tenant Admin): requests + who can reach each portal. */}
                  {/* Provider workspace — each section gated by the module it runs on (Desktop design). */}
                  <Route path="/ops/pipeline" element={<ModuleRoute moduleId="crm" roles={MANAGER_ROLES}><ProvIntakePipeline /></ModuleRoute>} />
                  <Route path="/ops/care-plan" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}><ProvCarePlanIntake /></ModuleRoute>} />
                  <Route path="/ops/agreements" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}><ProvAgreements /></ModuleRoute>} />
                  <Route path="/ops/roster" element={<ModuleRoute moduleId="planning" roles={MANAGER_ROLES}><ProvRosterBuilder /></ModuleRoute>} />
                  <Route path="/ops/compliance" element={<ModuleRoute moduleId="compliance-docs" roles={MANAGER_ROLES}><ProvComplianceRegister /></ModuleRoute>} />
                  <Route path="/ops/costing" element={<ModuleRoute moduleId="timesheets" roles={MANAGER_ROLES}><ProvCosting /></ModuleRoute>} />
                  <Route path="/ops/capacity" element={<ModuleRoute moduleId="planning" roles={MANAGER_ROLES}><ProvCapacity /></ModuleRoute>} />
                  <Route path="/ops/reviews" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}><ProvPlanReviews /></ModuleRoute>} />
                  <Route path="/portals" element={<ModuleRoute roles={MANAGER_ROLES}><Portals /></ModuleRoute>} />
                  {/* Any signed-in tenant user; get_job_board_approvals returns only participants they coordinate. */}
                  <Route path="/job-board-approvals" element={<ModuleRoute><JobBoardApprovals /></ModuleRoute>} />
                  {/* Coordinator workspace: any signed-in tenant user, whatever their app role — every read and
                      write behind it is gated server-side on an ACTIVE coordinator assignment. */}
                  <Route path="/coordination" element={<ModuleRoute moduleId="client-management"><Coordination /></ModuleRoute>} />
                  <Route path="/workflows" element={<ModuleRoute moduleId="workflows" roles={MANAGER_ROLES}><Workflows /></ModuleRoute>} />

                  {/* ── Care Operations ── */}
                  <Route path="/client-management" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}><ClientManagement /></ModuleRoute>} />
                  <Route path="/worker" element={<ProtectedRoute requiredRoles={["employee", "company_admin", "platform_admin"]} moduleId="client-management"><LP><WorkerPortal /></LP></ProtectedRoute>} />
                  <Route path="/worker-portal" element={<Navigate to="/worker" replace />} />
                  <Route path="/manager-dashboard" element={<ModuleRoute moduleId="manager-dashboard" roles={["platform_admin", "company_admin", "manager"]}><ManagerDashboard /></ModuleRoute>} />
                  <Route path="/audit-reports" element={<ModuleRoute moduleId="manager-dashboard" roles={["platform_admin", "company_admin", "manager"]}><AuditReports /></ModuleRoute>} />
                  {/* ── Tenant Admin / PRTCAS (Desktop design) ── */}
                  <Route path="/admin/reportable-incidents" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><ReportableIncidents /></ModuleRoute>} />
                  <Route path="/admin/restricted-payments" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><RestrictedPayments /></ModuleRoute>} />
                  <Route path="/admin/white-label" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><WhiteLabel /></ModuleRoute>} />
                  <Route path="/admin/ai-automations" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><AiAutomations /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/access" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><AccessRoles /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/audit-log" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><AuditLogPage /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/audit-reports" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><AuditEvidence /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/regulatory-notices" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><RegulatoryNotices /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/sales-enquiries" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><SalesEnquiries /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/roi" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><RoiTelemetry /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/admin/tenant-billing" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><TenantBilling /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/group-reporting" element={<ModuleRoute moduleId="franchise" roles={["platform_admin", "company_admin"]}><GroupReportingPage /></ModuleRoute>} />
                  <Route path="/forms" element={<ModuleRoute moduleId="ai-forms" roles={["platform_admin", "company_admin", "manager"]}><FormBuilderPage /></ModuleRoute>} />
                  <Route path="/funding-periods" element={<ModuleRoute moduleId="funding-periods" roles={["platform_admin", "company_admin", "manager"]}><FundingPeriodsPage /></ModuleRoute>} />
                  <Route path="/sil" element={<ModuleRoute moduleId="sil-homes" roles={["platform_admin", "company_admin", "manager"]}><SilHousesPage /></ModuleRoute>} />
                  <Route path="/ops-inbox" element={<ModuleRoute moduleId="manager-dashboard" roles={["platform_admin", "company_admin", "manager"]}><OpsInboxPage /></ModuleRoute>} />
                  <Route path="/api-integrations" element={<ModuleRoute moduleId="admin" roles={["platform_admin", "company_admin"]}><ApiIntegrationsPage /></ModuleRoute>} />
                  {/* Connect your API/MCP is free on every plan (pricing page) — admin-gated, not module-gated. */}
                  <Route path="/settings/ai-connection" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><AiConnectionPage /></ModuleRoute>} />
                  {/* Own sending domain on Amazon SES (feat/tenant-email-domains) — admin-gated; the RPCs re-check. */}
                  <Route path="/settings/email-domain" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><EmailDomainPage /></ModuleRoute>} />
                  <Route path="/admin/email-domains" element={<ModuleRoute roles={["platform_admin"]}><TenantEmailDomainsPage /></ModuleRoute>} />
                  <Route path="/locations" element={<ModuleRoute moduleId="locations" roles={["platform_admin", "company_admin", "manager"]}><LocationsPage /></ModuleRoute>} />
                  <Route path="/finance/profitability" element={<ModuleRoute moduleId="reporting" roles={["platform_admin", "company_admin", "manager"]}><ShiftProfitability /></ModuleRoute>} />
                  <Route path="/esign" element={<ModuleRoute moduleId="usign" roles={["platform_admin", "company_admin", "manager"]}><Esign /></ModuleRoute>} />
                  <Route path="/auditor" element={<ProtectedRoute requiredRoles={["auditor", "company_admin", "platform_admin"]}><LP><AuditorPortal /></LP></ProtectedRoute>} />
                  <Route path="/auditor-portal" element={<Navigate to="/auditor" replace />} />
                  <Route path="/provider-portal" element={<PortalMfaGate><LP><ProviderPortal /></LP></PortalMfaGate>} />
                  {/* Subcontractor workspace sections (post-approval, own tenant) — same gate as the portal. */}
                  <Route path="/provider-portal/clients" element={<PortalMfaGate><LP><SubClients /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/shifts" element={<PortalMfaGate><LP><SubShifts /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/invoices" element={<PortalMfaGate><LP><SubInvoices /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/remittance" element={<PortalMfaGate><LP><SubRemittance /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/care-notes" element={<PortalMfaGate><LP><SubCareNotes /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/compliance" element={<PortalMfaGate><LP><SubCompliance /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/workers" element={<PortalMfaGate><LP><SubWorkers /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/portals" element={<PortalMfaGate><LP><SubPortals /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/jobs" element={<PortalMfaGate><LP><SubJobs /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/messages" element={<PortalMfaGate><LP><SubMessages /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/accounting" element={<PortalMfaGate><LP><SubAccounting /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/api" element={<PortalMfaGate><LP><SubApi /></LP></PortalMfaGate>} />
                  <Route path="/provider-portal/coordination" element={<PortalMfaGate><LP><SubCoordination /></LP></PortalMfaGate>} />
                  <Route path="/admin/ndis-providers" element={<ProtectedRoute requiredRoles={["platform_admin"]}><LP><NdisProviderAdmin /></LP></ProtectedRoute>} />
                  <Route path="/admin/submissions" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><SubmissionsInbox /></ModuleRoute>} />
                  <Route path="/admin/billing-ops" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><BillingOps /></ModuleRoute>} />
                  <Route path="/admin/subcontractor-claims" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><SubcontractorClaims /></ModuleRoute>} />
                  <Route path="/admin/timesheet-approvals" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><TimesheetApprovals /></ModuleRoute>} />
                  <Route path="/admin/profile-change-approvals" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><ProfileChangeApprovals /></ModuleRoute>} />
                  {/* Org-wide roster over every client_shift in the tenant. client_shifts is only
                      tenant-scoped in RLS, so the route IS the boundary — the sidebar hiding it
                      from employees is not a control. Line staff get their own shifts in /worker. */}
                  <Route path="/planning" element={<ModuleRoute moduleId="planning" roles={MANAGER_ROLES}><Planning /></ModuleRoute>} />
                  <Route path="/field-service" element={<ModuleRoute roles={MANAGER_ROLES}><FieldService /></ModuleRoute>} />
                  <Route path="/childcare" element={<ModuleRoute moduleId="childcare"><Childcare /></ModuleRoute>} />
                  <Route path="/childcare/billing" element={<ModuleRoute moduleId="childcare-billing" roles={MANAGER_ROLES}><ChildcareBilling /></ModuleRoute>} />
                  <Route path="/hr/onboarding-approvals" element={<ModuleRoute moduleId="onboarding-approvals" roles={["platform_admin", "company_admin", "manager"]}><OnboardingApprovals /></ModuleRoute>} />
                  <Route path="/prtcas-approvals" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><PrtcasOnly><PrtcasApprovalInbox /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/knowledge-admin" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><KnowledgeAdminRoute /></ModuleRoute>} />
                  <Route path="/regulatory-notifications" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><RegulatoryNotifications /></ModuleRoute>} />
                  <Route path="/regulatory-notifications/:id" element={<ModuleRoute roles={["platform_admin", "company_admin", "manager"]}><RegulatoryNotifications /></ModuleRoute>} />

                  {/* ── Finance ── */}
                  <Route path="/finance" element={<ModuleRoute moduleId="finance" roles={MANAGER_ROLES}><Finance /></ModuleRoute>} />
                  <Route path="/payroll" element={<ModuleRoute moduleId="payroll" roles={MANAGER_ROLES}><Payroll /></ModuleRoute>} />
                  <Route path="/expenses" element={<ModuleRoute moduleId="expenses" roles={MANAGER_ROLES}><Expenses /></ModuleRoute>} />
                  {/* Org-wide file store (files / file_attachments / document_folders), tenant-scoped
                      only. Workers see their own compliance documents in /worker. */}
                  <Route path="/documents" element={<ModuleRoute moduleId="documents" roles={MANAGER_ROLES}><Documents /></ModuleRoute>} />
                  <Route path="/subscriptions" element={<ModuleRoute moduleId="subscriptions" roles={MANAGER_ROLES}><Subscriptions /></ModuleRoute>} />

                  {/* ── Human Resources ── */}
                  <Route path="/hr" element={<ModuleRoute moduleId="hr" roles={MANAGER_ROLES}><HR /></ModuleRoute>} />
                  <Route path="/hr/employees/:id" element={<ModuleRoute moduleId="hr" roles={MANAGER_ROLES}><EmployeeProfile /></ModuleRoute>} />
                  <Route path="/recruitment" element={<ModuleRoute moduleId="recruitment" roles={MANAGER_ROLES}><Recruitment /></ModuleRoute>} />
                  <Route path="/time-off" element={<ModuleRoute moduleId="time-off"><TimeOff /></ModuleRoute>} />
                  <Route path="/attendances" element={<ModuleRoute moduleId="attendances"><Attendances /></ModuleRoute>} />
                  <Route path="/appraisals" element={<ModuleRoute moduleId="appraisals" roles={MANAGER_ROLES}><Appraisals /></ModuleRoute>} />
                  {/* All-staff timesheets. Workers submit + review their OWN in /worker (timesheets
                      tab); this page is the manager view over everyone's. */}
                  <Route path="/timesheets" element={<ModuleRoute moduleId="timesheets" roles={MANAGER_ROLES}><Timesheets /></ModuleRoute>} />
                  <Route path="/fleet" element={<ModuleRoute moduleId="fleet" roles={MANAGER_ROLES}><Fleet /></ModuleRoute>} />
                  {/* Staff referral program — public participant referrals live at /refer */}
                  <Route path="/hr/referrals" element={<ModuleRoute moduleId="referrals" roles={MANAGER_ROLES}><Referrals /></ModuleRoute>} />

                  {/* ── Sales & CRM ── */}
                  <Route path="/crm" element={<ModuleRoute moduleId="crm" roles={MANAGER_ROLES}><CRM /></ModuleRoute>} />
                  <Route path="/contacts" element={<ModuleRoute moduleId="contacts" roles={MANAGER_ROLES}><Contacts /></ModuleRoute>} />
                  <Route path="/sales" element={<ModuleRoute moduleId="sales" roles={MANAGER_ROLES}><Sales /></ModuleRoute>} />
                  <Route path="/email-marketing" element={<ModuleRoute moduleId="email-marketing" roles={MANAGER_ROLES}><EmailMarketing /></ModuleRoute>} />
                  <Route path="/sms-marketing" element={<ModuleRoute moduleId="sms-marketing" roles={MANAGER_ROLES}><SmsMarketing /></ModuleRoute>} />
                  <Route path="/social-marketing" element={<ModuleRoute moduleId="social-marketing" roles={MANAGER_ROLES}><SocialMarketing /></ModuleRoute>} />
                  <Route path="/marketing-automation" element={<ModuleRoute moduleId="marketing-automation" roles={MANAGER_ROLES}><MarketingAutomation /></ModuleRoute>} />
                  <Route path="/elearning" element={<ModuleRoute moduleId="elearning"><Elearning /></ModuleRoute>} />
                  <Route path="/live-chat" element={<ModuleRoute moduleId="live-chat"><LiveChat /></ModuleRoute>} />
                  {/* Laya decisions review queue (feat/laya-integration) — managers; the RPCs re-check. */}
                  <Route path="/laya-review" element={<ModuleRoute roles={MANAGER_ROLES}><LayaReview /></ModuleRoute>} />
                  <Route path="/sales-agent" element={<ModuleRoute moduleId="sales-agent" roles={MANAGER_ROLES}><SalesAgent /></ModuleRoute>} />

                  {/* ── Operations ── */}
                  <Route path="/projects" element={<ModuleRoute moduleId="projects" roles={MANAGER_ROLES}><Projects /></ModuleRoute>} />
                  {/* Org-wide bookings diary (bookings / appointment_types), tenant-scoped only. */}
                  <Route path="/appointments" element={<ModuleRoute moduleId="appointments" roles={MANAGER_ROLES}><Appointments /></ModuleRoute>} />
                  <Route path="/inventory" element={<ModuleRoute moduleId="inventory" roles={MANAGER_ROLES}><Inventory /></ModuleRoute>} />
                  <Route path="/purchase" element={<ModuleRoute moduleId="purchase" roles={MANAGER_ROLES}><Purchase /></ModuleRoute>} />
                  <Route path="/approvals" element={<ModuleRoute moduleId="approvals" roles={MANAGER_ROLES}><Approvals /></ModuleRoute>} />

                  {/* ── Communications ── */}
                  <Route path="/communications" element={<ModuleRoute moduleId="communications"><Communications /></ModuleRoute>} />

                  {/* ── AI & Agents ── */}
                  <Route path="/ai" element={<ModuleRoute moduleId="ai" roles={MANAGER_ROLES}><AI /></ModuleRoute>} />
                  <Route path="/agents" element={<ModuleRoute moduleId="agents" roles={MANAGER_ROLES}><AgentsApp /></ModuleRoute>} />

                  {/* ── Platform / Admin ── */}
                  <Route path="/admin" element={<ModuleRoute moduleId="admin" roles={["platform_admin", "company_admin"]}><Admin /></ModuleRoute>} />
                  {/* Retired 2026-09: /api-keys issued keys nothing accepted (public-api authenticates OAuth
                      api_clients only) and /webhooks subscribed to events nothing emits. The working
                      console for both is /api-integrations. Old links land there. */}
                  <Route path="/api-keys" element={<Navigate to="/api-integrations" replace />} />
                  <Route path="/webhooks" element={<Navigate to="/api-integrations" replace />} />
                  <Route path="/monitoring" element={<ModuleRoute moduleId="monitoring" roles={["platform_admin", "company_admin"]}><PrtcasOnly><Monitoring /></PrtcasOnly></ModuleRoute>} />
                  <Route path="/enterprise" element={<ModuleRoute moduleId="enterprise" roles={["platform_admin", "company_admin"]}><Enterprise /></ModuleRoute>} />
                  <Route path="/data-migration" element={<ModuleRoute moduleId="data-migration" roles={["platform_admin", "company_admin"]}><DataMigration /></ModuleRoute>} />
                  <Route path="/data-exchange" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><DataExchange /></ModuleRoute>} />
                  <Route path="/data-recycle" element={<ModuleRoute roles={["platform_admin", "company_admin"]}><DataRecycle /></ModuleRoute>} />
                  <Route path="/maintenance" element={<ModuleRoute roles={MANAGER_ROLES}><Maintenance /></ModuleRoute>} />
                  {/* Team Chat and the Knowledge Base are for staff and workers; the Helpdesk desk is managers'. Each
                      RPC re-checks role, tenant and module server-side. */}
                  <Route path="/discuss" element={<ModuleRoute moduleId="discuss" roles={["platform_admin", "company_admin", "manager", "employee"]}><TeamChat /></ModuleRoute>} />
                  <Route path="/knowledge-base" element={<ModuleRoute moduleId="knowledge" roles={["platform_admin", "company_admin", "manager", "employee", "viewer"]}><KnowledgeBase /></ModuleRoute>} />
                  <Route path="/helpdesk" element={<ModuleRoute moduleId="helpdesk" roles={MANAGER_ROLES}><Helpdesk /></ModuleRoute>} />
                  {/* Worker support for organisations without the Helpdesk module: not module-gated (owner decision 1 Oct). */}
                  <Route path="/support-requests" element={<ModuleRoute roles={MANAGER_ROLES}><SupportRequests /></ModuleRoute>} />
                  <Route path="/install" element={<ProtectedRoute requiredRoles={["company_admin", "platform_admin"]}><LP><Install /></LP></ProtectedRoute>} />

                  <Route path="*" element={<NotFound />} />
                </Routes>
                </WorkerSessionProvider>
              </AuthProvider>
            </BrowserRouter>
          </TooltipProvider>
        </I18nProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </HelmetProvider>
);

export default App;
