import { useState, useRef, useCallback, useEffect } from "react";
import type { LucideIcon } from "lucide-react";
import { Building2, LogOut, ChevronDown, Settings, Store, Layers, Plug, Inbox, Calculator, MessagesSquare, ClipboardCheck, Banknote, ShieldCheck, BookOpenText, HeartHandshake, HandCoins, Timer, Users, CalendarDays, ReceiptText, NotebookPen, FileCheck2, BriefcaseBusiness, UserCog, DoorOpen, FileSearch, Landmark, AlertTriangle, Webhook, Boxes, Siren, Ban, Palette, Bot, KeyRound, ScrollText, TrendingUp, CreditCard, LifeBuoy, Mail, Headset } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useCoordinationAccess } from "@/hooks/use-coordination";
import { showsCoordinationNav } from "@/lib/coordination";
import { dbRpc } from "@/integrations/supabase/db";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { NavLink } from "@/components/NavLink";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarFooter, SidebarRail, useSidebar,
} from "@/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { getModulesByCategory, MODULE_REGISTRY, type ModuleCategory } from "@/lib/modules";
import { useAuth } from "@/contexts/AuthContext";
import { routeAdmits } from "@/lib/route-roles";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useComplianceDocsAccess } from "@/hooks/useComplianceDocsAccess";
import { SegmentSwitcher } from "@/components/SegmentSwitcher";
import { cn } from "@/lib/utils";
import { GROUP_LABEL_CLASS, NAV_ACTIVE_CLASS, NAV_ITEM_CLASS } from "@/components/workspace/nav-styles";
import { entitySections, resolveEntitySection } from "@/lib/entity-sections";
import { ProviderSidebarBody } from "@/components/provider/ProviderSidebarBody";
import { PROVIDER_ROUTES } from "@/lib/provider-workspace";
import { useEntitySectionBadges } from "@/hooks/use-entity-badges";
import { Tag } from "@/components/workspace/primitives";
import { useSubNavBadges } from "@/hooks/use-sub-nav-badges";
import { useCloseMobileSidebarOnNavigate } from "@/hooks/use-close-mobile-sidebar";
import { useLayaNavVisible } from "@/hooks/use-laya";

type GroupKey = "care" | "finance" | "hr" | "sales" | "operations" | "communications" | "ai" | "portals" | "platform";
type SidebarGroupDef = { key: GroupKey; label: string; categories: ModuleCategory[] };

// Group order and labels follow the Desktop design (Provider / Tenant Admin sidebars).
const SIDEBAR_GROUPS: SidebarGroupDef[] = [
  { key: "care", label: "Care Operations", categories: ["care"] },
  { key: "finance", label: "Finance", categories: ["finance"] },
  { key: "hr", label: "Human Resources", categories: ["hr"] },
  { key: "sales", label: "Sales & CRM", categories: ["sales"] },
  { key: "operations", label: "Operations", categories: ["operations"] },
  { key: "communications", label: "Communications", categories: ["communications"] },
  { key: "ai", label: "AI & Automation", categories: ["ai"] },
  // No registry modules — holds the subcontractor's "My portals" (Desktop design).
  { key: "portals", label: "Portals", categories: [] },
  { key: "platform", label: "Platform", categories: ["platform"] },
];

// These IDs go into the tenant header menu instead of the sidebar body
const TENANT_MENU_IDS = ["admin", "settings", "app-store", "webhooks"];

const TENANT_QUICK_LINKS = [
  { id: "settings", label: "Settings & Admin", icon: Settings, route: "/settings" },
  { id: "care-services", label: "Care Services", icon: Layers, route: "/settings/care-services" },
  { id: "integrations", label: "Integrations", icon: Plug, route: "/settings/integrations" },
  { id: "email-domain", label: "Email domain", icon: Mail, route: "/settings/email-domain" },
  { id: "app-store", label: "App Store", icon: Store, route: "/app-store" },
];

// Quick links whose routes are gated to company_admin/platform_admin. Hidden
// from non-admins so they don't dead-end with a redirect to '/'.
const ADMIN_ONLY_QUICK_LINKS = new Set(["care-services", "integrations", "email-domain"]);

// Quick links only the PRTCAS umbrella tenant (is_platform) may use. The App Store used to be
// here, which left every customer with no way to switch on a module their plan includes (QA
// 2026-09-24: all "not enabled" gates pointed at a page they could not open). It is now a
// tenant-admin destination; entitlement is enforced server-side on tenant_modules.
const PLATFORM_ONLY_QUICK_LINKS = new Set<string>([]);

// Who is looking at the sidebar — computed once per render and handed to each fixed link's gate.
interface NavCtx {
  isManagerPlus: boolean;
  isAdmin: boolean;
  isPlatformAdmin: boolean;
  isPlatformRole: boolean;
  isEntityMember: boolean;
  /** A PM/SC member whose partner workspace sections are listed at the top of the sidebar. */
  isPartnerWorkspace: boolean;
  /** A PRTCAS subcontractor (provider entity) working in its own, post-approval tenant. */
  isSubcontractor: boolean;
  showOpsInbox: boolean;
  /** Manager+ of an organisation without the Helpdesk module: worker requests land at /support-requests. */
  showSupportRequests: boolean;
  showAiConnection: boolean;
  /** Holds at least one ACTIVE coordinator assignment (my_coordination_access), whatever the app role. */
  isCoordinator: boolean;
  /** Laya is switched on for the tenant: its review queue gets a sidebar entry. */
  showLayaReview: boolean;
}

// Non-module destinations, placed in the design's groups. `lead` items render above the group's
// modules, the rest below. `prtcasOnly` items are platform operations: hidden from tenant admins
// and from a PRTCAS admin who has switched to the tenant view ("Signed in as").
interface FixedLink {
  id: string;
  label: string;
  icon: LucideIcon;
  route: string;
  group: GroupKey;
  lead?: boolean;
  prtcasOnly?: boolean;
  show: (c: NavCtx) => boolean;
  /** Key into admin_nav_badges() — the count shown as the design's accent badge. */
  badge?: string;
}

// Umbrella-operator functions stay hidden from subcontractors (entity members) — these are
// ProtectorCare's, not theirs; a subcontractor must never review other subcontractors' applications.
const umbrella = (c: NavCtx) => c.isManagerPlus && !c.isEntityMember;

const FIXED_LINKS: FixedLink[] = [
  // Subcontractors (business_entity members) get their engaged-participant workspace (participants,
  // budgets, family-request approvals, PM invoice queue, SC recs) — served by the membership-scoped,
  // engagement-gated RPCs. Providers see allocated participants at /provider-portal; PM/SC at /entity.
  // In-tenant support coordinators (coordinator_assignments) — employees included.
  { id: "coordination", label: "Coordination", icon: HeartHandshake, route: "/coordination", group: "care", lead: true, show: (c) => c.isCoordinator && !c.isSubcontractor },
  { id: "engaged", label: "Engaged participants", icon: HeartHandshake, route: "/entity", group: "care", lead: true, show: (c) => c.isEntityMember && !c.isPartnerWorkspace },
  // Subcontractor workspace (Desktop design → Subcontractor role), in the design's order.
  { id: "sub-clients", label: "My clients", icon: Users, route: "/provider-portal/clients", group: "care", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-shifts", label: "Shifts & schedule", icon: CalendarDays, route: "/provider-portal/shifts", group: "care", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-care-notes", label: "Care notes & wellbeing", icon: NotebookPen, route: "/provider-portal/care-notes", group: "care", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-jobs", label: "Job board", icon: BriefcaseBusiness, route: "/provider-portal/jobs", group: "care", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-compliance", label: "Compliance documents", icon: FileCheck2, route: "/provider-portal/compliance", group: "care", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-invoices", label: "Invoices to PRTCAS", icon: ReceiptText, route: "/provider-portal/invoices", group: "finance", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-remittance", label: "Remittance", icon: Banknote, route: "/provider-portal/remittance", group: "finance", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-accounting", label: "Accounting integrations", icon: Calculator, route: "/provider-portal/accounting", group: "finance", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-messages", label: "Messages", icon: MessagesSquare, route: "/provider-portal/messages", group: "communications", lead: true, show: (c) => c.isSubcontractor },
  { id: "prtcas-approvals", label: "PRTCAS Approvals", icon: ShieldCheck, route: "/prtcas-approvals", group: "care", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin, badge: "prtcas_approvals" },
  { id: "reportable-incidents", label: "Reportable incidents", icon: Siren, route: "/admin/reportable-incidents", group: "care", lead: true, show: umbrella },
  // /ops-inbox is ModuleRoute-gated on manager-dashboard — hidden when that module is disabled.
  { id: "ops-inbox", label: "Ops Inbox", icon: AlertTriangle, route: "/ops-inbox", group: "care", lead: true, show: (c) => umbrella(c) && c.showOpsInbox },
  { id: "support-requests", label: "Worker support", icon: LifeBuoy, route: "/support-requests", group: "communications", show: (c) => c.isManagerPlus && c.showSupportRequests },
  { id: "job-board-approvals", label: "Job board approvals", icon: ClipboardCheck, route: "/job-board-approvals", group: "care", lead: true, show: umbrella },
  // The design's "Portals" destination: portal requests plus who can reach each portal.
  { id: "portals", label: "Portals", icon: Inbox, route: "/portals", group: "care", show: umbrella, badge: "portal_requests" },
  { id: "billing-ops", label: "Billing Ops", icon: Banknote, route: "/admin/billing-ops", group: "finance", lead: true, show: umbrella },
  { id: "subcontractor-claims", label: "Subcontractor Claims", icon: HandCoins, route: "/admin/subcontractor-claims", group: "finance", lead: true, show: umbrella, badge: "subcontractor_claims" },
  // Tenant-visible: the tenant's own payment guardrail, not platform ops.
  { id: "restricted-payments", label: "Restricted payments", icon: Ban, route: "/admin/restricted-payments", group: "finance", lead: true, show: umbrella, badge: "restricted_payments" },
  { id: "sub-workers", label: "My workers", icon: UserCog, route: "/provider-portal/workers", group: "hr", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-portals", label: "My portals", icon: DoorOpen, route: "/provider-portal/portals", group: "portals", lead: true, show: (c) => c.isSubcontractor },
  { id: "sub-api", label: "API / MCP connections", icon: Plug, route: "/provider-portal/api", group: "platform", lead: true, show: (c) => c.isSubcontractor },
  { id: "timesheet-approvals", label: "Timesheet Approvals", icon: Timer, route: "/admin/timesheet-approvals", group: "hr", lead: true, show: (c) => c.isManagerPlus, badge: "timesheet_approvals" },
  { id: "profile-change-approvals", label: "Profile Change Approvals", icon: ShieldCheck, route: "/admin/profile-change-approvals", group: "hr", lead: true, show: (c) => umbrella(c) && c.isAdmin, badge: "profile_change_approvals" },
  // PRTCAS-only: public demo requests + Contact-sales enquiries (leads in the PRTCAS CRM).
  { id: "sales-enquiries", label: "Sales enquiries", icon: Inbox, route: "/admin/sales-enquiries", group: "operations", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin, badge: "sales_enquiries" },
  // PRTCAS-only: help-assistant questions handed to ProtectorCare ("Talk to a person").
  { id: "support-inbox", label: "Support inbox", icon: Headset, route: "/admin/support-inbox", group: "operations", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin, badge: "support_inbox" },
  { id: "form-submissions", label: "Form Submissions", icon: ClipboardCheck, route: "/admin/submissions", group: "operations", lead: true, show: umbrella },
  // The SEO Knowledge Hub publishes to the ONE shared public website, so it belongs to the platform
  // operator (PRTCAS) alone — not to every tenant admin. Matches the route + edge-function gates.
  { id: "knowledge-admin", label: "Knowledge Hub (SEO)", icon: BookOpenText, route: "/knowledge-admin", group: "communications", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isPlatformAdmin },
  // PRTCAS-only (design's restricted list): AI & automations training register.
  { id: "ai-automations", label: "AI & automations", icon: Bot, route: "/admin/ai-automations", group: "ai", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin, badge: "ai_staged" },
  // Laya's review queue (flagged notes, feedback, documents). Managers do these reviews, and document
  // items never notify, so the queue needs a way in besides a notification link.
  { id: "laya-review", label: "Laya review queue", icon: Bot, route: "/laya-review", group: "ai", lead: true, show: (c) => umbrella(c) && c.showLayaReview },
  // Platform, in the design's order: Apps & modules, Access & roles, Audit log, Audit Reports,
  // Regulatory Notices, NDIS Providers, White-label, ROI & telemetry — then the registry modules.
  { id: "apps-modules", label: "Apps & modules", icon: Boxes, route: "/apps", group: "platform", lead: true, show: (c) => c.isAdmin },
  { id: "access-roles", label: "Access & roles", icon: KeyRound, route: "/admin/access", group: "platform", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin },
  { id: "audit-log", label: "Audit log", icon: ScrollText, route: "/admin/audit-log", group: "platform", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin },
  { id: "audit-reports", label: "Audit Reports", icon: FileSearch, route: "/admin/audit-reports", group: "platform", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin },
  { id: "tenant-email-domains", label: "Tenant email domains", icon: Mail, route: "/admin/email-domains", group: "platform", lead: true, prtcasOnly: true, show: (c) => c.isPlatformAdmin },
  { id: "regulatory-notices", label: "Regulatory Notices", icon: Landmark, route: "/admin/regulatory-notices", group: "platform", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin, badge: "regulatory_notices" },
  { id: "ndis-providers", label: "NDIS Providers", icon: Building2, route: "/admin/ndis-providers", group: "platform", lead: true, prtcasOnly: true, show: (c) => c.isPlatformRole },
  { id: "white-label", label: "White-label", icon: Palette, route: "/admin/white-label", group: "platform", lead: true, show: (c) => umbrella(c) && c.isAdmin },
  { id: "roi", label: "ROI & telemetry", icon: TrendingUp, route: "/admin/roi", group: "platform", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin },
  // PRTCAS-only: every tenant's trial / grace / locked billing state (not in the design's list; the
  // README's trial + grace rules had no operator view).
  { id: "tenant-billing", label: "Tenant billing", icon: CreditCard, route: "/admin/tenant-billing", group: "platform", lead: true, prtcasOnly: true, show: (c) => umbrella(c) && c.isAdmin },
  { id: "api-integrations", label: "API & Integrations", icon: Webhook, route: "/api-integrations", group: "platform", show: (c) => umbrella(c) && c.isAdmin },
];

// Registry modules that are PRTCAS platform operations in the design's restricted list.
const PRTCAS_ONLY_MODULE_IDS = new Set(["monitoring"]);

// Every destination the sidebar can link to. NavLink matches the LONGEST route covering the
// current path, so only one item is ever highlighted — plain prefix matching lit up "Settings &
// Admin" alongside "Integrations" on /settings/integrations (QA 2026-09-24).
const SIDEBAR_ROUTES: string[] = Array.from(new Set([
  ...MODULE_REGISTRY.map((m) => m.route),
  ...TENANT_QUICK_LINKS.map((l) => l.route),
  ...FIXED_LINKS.map((l) => l.route),
  ...PROVIDER_ROUTES,
  "/provider-portal",
]));

// Modules that are real features but NOT top-level sidebar destinations. Family portal access is
// managed inside a client's record (Client Management → Family Portal tab), so the standalone tile
// (which linked staff OUT to the public token-entry page) is hidden from the sidebar body.
const SIDEBAR_HIDDEN_MODULE_IDS = new Set(["family-portal"]);

const ENTITY_ROLE_TITLES: Record<string, string> = {
  support_coordination: "Support Coordination",
  plan_management: "Plan Management",
  provider: "Subcontractor",
};

// "Signed in as" choice for PRTCAS admins. A per-viewer convenience only — the route gates, not
// this toggle, decide what anyone can open.
type WorkspaceView = "prtcas" | "tenant";
const VIEW_STORAGE_KEY = "pc:workspace-view";
function readWorkspaceView(): WorkspaceView {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === "tenant" ? "tenant" : "prtcas";
  } catch {
    return "prtcas";
  }
}


function isDevBypass(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.PROD) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("dev_bypass") === "true";
}

export function AppSidebar() {
  const { state, setOpen } = useSidebar();
  const collapsed = state === "collapsed";
  // Phones: the drawer closes once a destination is picked (route change or a tap on a link in it).
  const closeDrawerOnLinkTap = useCloseMobileSidebarOnNavigate();
  const { profile, tenant, roles, signOut, isReadOnly, user } = useAuth();
  const { isModuleEnabled, enabledModuleIds } = useTenantModules();
  const enabledCount = enabledModuleIds?.length ?? 0;
  // The compliance/legal-docs store is restricted to registered-provider tenant admins.
  const { eligible: canSeeComplianceDocs } = useComplianceDocsAccess();

  // Umbrella staff aren't entity members, so get_my_entities returns [] for them.
  const { data: myEntities } = useQuery({
    queryKey: ["sidebar_my_entities", user?.id],
    queryFn: async () => { const { data, error } = await dbRpc<Array<{ entity_id: string; entity_type: string; member_role: string; status: string }>>("get_my_entities"); if (error) throw error; return data ?? []; },
    enabled: !!user,
  });
  const isEntityMember = (myEntities?.length ?? 0) > 0;
  // Sidebar counts (design badges). Staff-only server-side; PRTCAS counts only for PRTCAS operators.
  const { data: coordinationAccess } = useCoordinationAccess();
  const { data: navBadges } = useQuery({
    queryKey: ["admin_nav_badges", user?.id],
    queryFn: async () => { const { data, error } = await dbRpc<Record<string, number>>("admin_nav_badges"); if (error) throw error; return data ?? {}; },
    enabled: !!user && (roles.includes("manager") || roles.includes("company_admin") || roles.includes("platform_admin")),
    staleTime: 60_000,
  });
  // White-label: the tenant's uploaded logo in the app header (same query key as the White-label
  // page, so a saved logo shows here straight away).
  const { data: branding } = useQuery({
    queryKey: ["tenant_branding", tenant?.id],
    queryFn: async () => { const { data, error } = await dbRpc<{ logo_url: string | null }>("get_tenant_branding"); if (error) throw new Error(error.message); return data; },
    enabled: !!user && !!tenant?.id,
    staleTime: 5 * 60_000,
  });
  const engagedRoute = (myEntities ?? []).some((e) => e.entity_type === "provider") ? "/provider-portal" : "/entity";
  // Laya needs the AI Assistant module; the queue link shows only while Laya itself is switched on.
  const layaOn = useLayaNavVisible(!isReadOnly && isModuleEnabled("ai")
    && (roles.includes("manager") || roles.includes("company_admin") || roles.includes("platform_admin")));
  const devBypass = isDevBypass();
  const [tenantMenuOpen, setTenantMenuOpen] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(readWorkspaceView);
  const navigate = useNavigate();
  const location = useLocation();
  const tenantMenuRef = useRef<HTMLDivElement>(null);

  const href = (route: string) => (devBypass ? `${route}?dev_bypass=true` : route);

  const getRoleLabel = () => {
    if (devBypass) return "Demo User";
    if (roles.includes("platform_admin")) return "Platform Admin";
    if (roles.includes("company_admin")) return "Admin";
    if (roles.includes("manager")) return "Manager";
    if (roles.includes("employee")) return "Employee";
    if (roles.includes("viewer")) return "Viewer";
    return "User";
  };

  const tenantName = devBypass ? "ProtectorCare Demo" : (tenant?.name || "ProtectorCare");
  const planName = tenant?.plan ? tenant.plan.charAt(0).toUpperCase() + tenant.plan.slice(1) : null;
  const tenantPlan = devBypass ? "Live Preview" : planName ? `${planName} Plan` : "Enterprise Platform";

  const handleTenantMenuLeave = useCallback((e: React.MouseEvent) => {
    const related = e.relatedTarget;
    if (related instanceof Node && tenantMenuRef.current?.contains(related)) {
      return;
    }
    setTenantMenuOpen(false);
  }, []);

  // Keep sidebar expanded while the org menu is open (especially from icon-only mode)
  useEffect(() => {
    if (tenantMenuOpen && collapsed) {
      setOpen(true);
    }
  }, [tenantMenuOpen, collapsed, setOpen]);

  // Close org menu when clicking elsewhere in the app
  useEffect(() => {
    if (!tenantMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && tenantMenuRef.current?.contains(target)) {
        return;
      }
      setTenantMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [tenantMenuOpen]);

  const handleLogout = async () => {
    await signOut();
    navigate("/login");
  };

  // Workers (employee role only, no manager/admin) get a heavily restricted sidebar
  const isWorkerOnly =
    !devBypass &&
    roles.length > 0 &&
    roles.includes("employee") &&
    !roles.includes("manager") &&
    !roles.includes("company_admin") &&
    !roles.includes("platform_admin");

  // Workers also get their team's chat and the knowledge base (procedures they must read and confirm).
  const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings", "discuss", "knowledge"]);

  const isManagerPlus =
    devBypass ||
    roles.includes("manager") ||
    roles.includes("company_admin") ||
    roles.includes("platform_admin");

  const isAdmin =
    devBypass || roles.includes("company_admin") || roles.includes("platform_admin");

  const isPlatformRole = devBypass || roles.includes("platform_admin");
  const isPlatformAdmin = isAdmin && (devBypass || !!tenant?.is_platform);

  // PRTCAS operators may switch to the tenant-admin view; everyone else is always tenant-scoped.
  const isPrtcasOperator = isPlatformRole || isPlatformAdmin;
  const prtcasView = isPrtcasOperator && workspaceView === "prtcas";
  // As in the design, switching lands on that view's home: PRTCAS Approvals, or Apps & modules.
  const chooseView = (view: WorkspaceView) => {
    setWorkspaceView(view);
    navigate(href(view === "prtcas" ? "/prtcas-approvals" : "/apps"));
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, view);
    } catch {
      // Storage blocked (private window) — the choice simply lasts for this page load.
    }
  };

  const roleTitle = (() => {
    if (devBypass) return "Live Preview";
    const entityType = myEntities?.[0]?.entity_type;
    if (myEntities?.[0]?.member_role === "field_worker") return "Support worker";
    if (entityType && ENTITY_ROLE_TITLES[entityType]) return ENTITY_ROLE_TITLES[entityType];
    if (isPrtcasOperator) return prtcasView ? "PRTCAS Platform Admin" : "Tenant Admin";
    if (isAdmin) return "Tenant Admin";
    if (roles.includes("manager")) return "Provider Operations";
    return getRoleLabel();
  })();

  // PM/SC partners with their own tenant: the /entity workspace sections (same list as the
  // standalone workspace rail), highlighted from ?s= since they share one path.
  const partnerEntities = (myEntities ?? []).filter((e) => e.entity_type === "plan_management" || e.entity_type === "support_coordination");
  const partnerCaps = {
    hasSC: partnerEntities.some((e) => e.entity_type === "support_coordination"),
    hasPM: partnerEntities.some((e) => e.entity_type === "plan_management"),
    pmAdmin: partnerEntities.some((e) => e.entity_type === "plan_management" && e.status === "active" && ["owner", "admin"].includes(e.member_role)),
    owner: partnerEntities.some((e) => e.status === "active" && ["owner", "admin"].includes(e.member_role)),
  };
  const isPartnerWorkspace = !!tenant && partnerEntities.length > 0;
  const partnerSections = isPartnerWorkspace ? entitySections(partnerCaps) : [];
  const partnerBadges = useEntitySectionBadges(isPartnerWorkspace && partnerCaps.hasSC);
  const activePartnerSection = location.pathname === "/entity"
    ? resolveEntitySection(new URLSearchParams(location.search).get("s"), partnerCaps).id
    : null;

  const navCtx: NavCtx = {
    isManagerPlus,
    isAdmin,
    isPlatformAdmin,
    isPlatformRole,
    isEntityMember,
    isPartnerWorkspace,
    // Owners/admins only — get_my_entities also returns the provider for its field workers.
    isSubcontractor: !!tenant && (myEntities ?? []).some((e) => e.entity_type === "provider" && e.member_role !== "field_worker"),
    // /settings/ai-connection is ModuleRoute-gated on "mcp".
    showAiConnection: devBypass || isModuleEnabled("mcp"),
    showOpsInbox: devBypass || isReadOnly || isModuleEnabled("manager-dashboard"),
    showSupportRequests: !isReadOnly && !isModuleEnabled("helpdesk"),
    isCoordinator: !isReadOnly && showsCoordinationNav(coordinationAccess) && isModuleEnabled("client-management"),
    showLayaReview: layaOn,
  };

  // Provider Operations (a tenant's manager): the design's plan-gated provider sidebar.
  const isProviderOps = !devBypass && !isReadOnly && !isWorkerOnly && roles.includes("manager") && !isAdmin && !isPlatformRole && !isEntityMember;

  // A link is shown only when its route admits one of the login's roles (App.tsx's route gates, in route-roles.ts):
  // otherwise it would send a viewer or a login without a role straight back to their home (Q14). Live auditors
  // open every route read-only, and the dev bypass sees everything.
  const opensFor = (route: string) => isReadOnly || devBypass || routeAdmits(route, roles);

  // A subcontractor's sidebar is exactly the design's list: its own workspace sections only.
  const fixedLinksFor = (group: GroupKey, lead: boolean) =>
    FIXED_LINKS.filter((l) => l.group === group && !!l.lead === lead)
      .filter((l) => l.show(navCtx))
      .filter((l) => !navCtx.isSubcontractor || l.id.startsWith("sub-"))
      .filter((l) => !l.prtcasOnly || prtcasView)
      .map((l) => (l.id === "engaged" ? { ...l, route: engagedRoute } : l))
      .filter((l) => opensFor(l.route));

  // Groups whose routes are all gated to MANAGER_ROLES. Hide them entirely from
  // non-manager staff (e.g. viewers) so they don't see links that would just
  // redirect back to '/'. Managers/admins (isManagerPlus, incl. dev bypass) and
  // auditors (read-only, review everything) still see them.
  const MANAGER_ONLY_GROUPS = new Set<GroupKey>(["finance", "hr", "platform"]);

  // Route-gate parity (audit fix): these tiles' ROUTES demand roles beyond `manager`, but the
  // tiles rendered for managers anyway — clicking one ejected the user from the app (the old
  // role-denied redirect landed on the public marketing homepage). Tile visibility must match
  // the route's actual gate, or the sidebar advertises doors that slam.
  const ADMIN_ONLY_TILE_IDS = new Set(["install", "monitoring", "enterprise", "data-migration"]);
  const tileMatchesRouteGate = (id: string): boolean => {
    if (devBypass || isReadOnly) return true;
    if (ADMIN_ONLY_TILE_IDS.has(id)) return isAdmin;
    // /worker admits employees (and admins via ?admin_preview=1) — a plain manager is rejected.
    if (id === "worker-portal") return isWorkerOnly || isAdmin || roles.includes("employee");
    // /auditor admits auditors and admins.
    if (id === "auditor-portal") return isAdmin || roles.includes("auditor");
    return true;
  };

  const subBadges = useSubNavBadges(navCtx.isSubcontractor);

  const renderLink = (key: string, label: string, Icon: LucideIcon, route: string, badge?: number) => (
    <SidebarMenuItem key={key}>
      <SidebarMenuButton asChild tooltip={label}>
        <NavLink
          to={href(route)}
          className={NAV_ITEM_CLASS}
          activeClassName={NAV_ACTIVE_CLASS}
          siblingRoutes={SIDEBAR_ROUTES}
        >
          {/* Icons carry the collapsed rail; the expanded list is text-only, per the design. */}
          {collapsed && <Icon className="h-3.5 w-3.5 shrink-0" />}
          {!collapsed && <span className="min-w-0 truncate">{label}</span>}
          {!collapsed && !!badge && badge > 0 && (
            <span className="ml-auto shrink-0 bg-primary/10 px-2 py-px text-[11px] tabular-nums text-sidebar-primary" aria-label={`${badge} need attention`}>{badge}</span>
          )}
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );

  const renderGroup = (group: SidebarGroupDef) => {
    const managerOnly = MANAGER_ONLY_GROUPS.has(group.key) && !isManagerPlus && !isReadOnly;
    const modules = managerOnly || navCtx.isSubcontractor ? [] : group.categories
      .flatMap((c) => getModulesByCategory(c))
      // Auditors (read-only) see every installed module regardless of whether the
      // tenant has it enabled, so they can review everything.
      .filter((m) => m.status === "installed" && (isReadOnly || isModuleEnabled(m.id)))
      .filter((m) => !TENANT_MENU_IDS.includes(m.id))
      .filter((m) => !SIDEBAR_HIDDEN_MODULE_IDS.has(m.id))
      .filter((m) => !PRTCAS_ONLY_MODULE_IDS.has(m.id) || prtcasView || isReadOnly)
      // Compliance/legal-docs store: registered-provider tenant admins only.
      .filter((m) => m.id !== "compliance-docs" || canSeeComplianceDocs || devBypass)
      .filter((m) => !isWorkerOnly || WORKER_ALLOWED_IDS.has(m.id))
      .filter((m) => tileMatchesRouteGate(m.id))
      .filter((m) => opensFor(m.route));
    const lead = fixedLinksFor(group.key, true);
    const trail = fixedLinksFor(group.key, false);
    if (lead.length + modules.length + trail.length === 0) return null;

    // Flat, always-open groups (design): the header is a label, not an accordion trigger. In the
    // collapsed icon rail the labels drop out and every group's icons stay visible.
    return (
      <SidebarGroup key={group.key} className="p-0">
        {!collapsed && <div className={GROUP_LABEL_CLASS}>{group.label}</div>}
        <SidebarGroupContent>
          <SidebarMenu className="gap-0">
            {lead.map((l) => renderLink(l.id, l.id === "apps-modules" ? `Apps & modules — ${tenantName}` : l.label, l.icon, l.route,
              l.id === "apps-modules" ? enabledCount : l.badge ? navBadges?.[l.badge] : subBadges[l.id]))}
            {modules.map((m) => renderLink(m.id, m.name, m.icon, m.route))}
            {trail.map((l) => renderLink(l.id, l.label, l.icon, l.route, l.badge ? navBadges?.[l.badge] : undefined))}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  };

  return (
    <Sidebar
      collapsible="icon"
      className="border-r-2 border-sidebar-border"
    >
      {!collapsed && (
        <SidebarHeader className="gap-0 border-b-2 border-sidebar-border px-[18px] pt-[18px] pb-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-sidebar-primary">
            {/* Subcontractors work under the PRTCAS umbrella brand (design). */}
            {!navCtx.isSubcontractor && branding?.logo_url && (
              <img src={branding.logo_url} alt="" className="h-6 w-6 shrink-0 object-contain" data-testid="sidebar-tenant-logo" />
            )}
            <span className="truncate">{navCtx.isSubcontractor ? "PRTCAS" : tenantName}</span>
          </div>
          <div className="mt-1 text-base font-bold leading-tight truncate">{roleTitle}</div>
        </SidebarHeader>
      )}

      <SidebarContent className="gap-0 py-2" onClickCapture={closeDrawerOnLinkTap}>
        {!collapsed && isPrtcasOperator && (
          <div role="radiogroup" aria-label="Signed in as">
            <div className={GROUP_LABEL_CLASS}>Signed in as</div>
            {([
              ["prtcas", "PRTCAS platform admin"],
              ["tenant", `Tenant admin (${tenantName})`],
            ] as const).map(([view, label]) => {
              const active = workspaceView === view;
              return (
                <button
                  key={view}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => chooseView(view)}
                  className={cn(
                    "flex w-full min-h-8 items-center gap-2 border-l-[3px] px-[15px] py-[7px] text-left text-xs",
                    active
                      ? "border-primary bg-sidebar-active font-bold text-sidebar-primary"
                      : "border-transparent font-semibold text-sidebar-muted hover:bg-sidebar-accent",
                  )}
                >
                  <span className="truncate">{label}</span>
                  {active && <span className="ml-auto text-[10px]" aria-hidden="true">●</span>}
                </button>
              );
            })}
          </div>
        )}
        {!collapsed && planName && isManagerPlus && !isAdmin && !isEntityMember && !devBypass && (
          <div className={GROUP_LABEL_CLASS}>{planName} plan — features follow billing</div>
        )}
        {partnerSections.length > 0 && (
          <SidebarGroup className="p-0">
            <SidebarGroupContent>
              <SidebarMenu className="gap-0">
                {partnerSections.map((sec, i) => (
                  <SidebarMenuItem key={sec.id}>
                    {!collapsed && sec.group !== partnerSections[i - 1]?.group && <div className={GROUP_LABEL_CLASS}>{sec.group}</div>}
                    <SidebarMenuButton asChild tooltip={sec.label}>
                      <Link
                        to={`/entity?s=${sec.id}`}
                        aria-current={activePartnerSection === sec.id ? "page" : undefined}
                        className={cn(NAV_ITEM_CLASS, activePartnerSection === sec.id && NAV_ACTIVE_CLASS)}
                      >
                        {collapsed ? <HeartHandshake className="h-3.5 w-3.5 shrink-0" /> : <span>{sec.label}</span>}
                        {!collapsed && partnerBadges[sec.id] && <Tag tone="accent" className="ml-auto">{partnerBadges[sec.id]}</Tag>}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {isProviderOps ? (
          <ProviderSidebarBody
            layaOn={layaOn}
            collapsed={collapsed}
            tenantName={tenantName}
            isModuleEnabled={isModuleEnabled}
            siblingRoutes={SIDEBAR_ROUTES}
            href={href}
          />
        ) : SIDEBAR_GROUPS.map(renderGroup)}
      </SidebarContent>

      <SidebarFooter className="mt-auto gap-0 border-t-2 border-sidebar-border p-0" onClickCapture={closeDrawerOnLinkTap}>
        <div
          ref={tenantMenuRef}
          onMouseLeave={handleTenantMenuLeave}
          className="relative"
        >
          <Collapsible open={tenantMenuOpen} onOpenChange={setTenantMenuOpen}>
            <CollapsibleContent>
              <SidebarMenu className="gap-0 border-b-2 border-sidebar-border py-1">
                {TENANT_QUICK_LINKS
                  .filter((item) => isAdmin || !ADMIN_ONLY_QUICK_LINKS.has(item.id))
                  .filter((item) => tenant?.is_platform || !PLATFORM_ONLY_QUICK_LINKS.has(item.id))
                  .filter((item) => opensFor(item.route))
                  .map((item) => (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton asChild>
                        <NavLink
                          to={href(item.route)}
                          className={NAV_ITEM_CLASS}
                          activeClassName={NAV_ACTIVE_CLASS}
                          siblingRoutes={SIDEBAR_ROUTES}
                          onClick={() => setTenantMenuOpen(false)}
                        >
                          <item.icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{item.label}</span>
                        </NavLink>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
              </SidebarMenu>
            </CollapsibleContent>
            <CollapsibleTrigger className="w-full">
              <div
                className={cn(
                  "flex items-center gap-2 px-[18px] pt-3.5 pb-1 text-left hover:bg-sidebar-accent transition-colors",
                  collapsed && "justify-center px-2 pb-3.5",
                )}
                title={collapsed ? tenantName : undefined}
              >
                {collapsed ? (
                  <Building2 className="h-4 w-4 shrink-0" />
                ) : (
                  <>
                    <div className="flex flex-col flex-1 min-w-0">
                      <span className="text-xs font-semibold truncate">
                        {devBypass ? "Demo User" : (profile?.full_name || "User")}
                      </span>
                      <span className="mt-0.5 text-[11px] text-sidebar-muted truncate">
                        {/* Design footer: the admin's org line; subcontractors and provider ops managers show their role; everyone else keeps tenant · plan. */}
                        {isPrtcasOperator && prtcasView ? "PRTCAS · platform operations"
                          : navCtx.isSubcontractor ? `${tenantName} · PRTCAS subcontractor`
                          : isAdmin && !isEntityMember && !devBypass ? `${tenantName} · tenant admin`
                          : isProviderOps ? `${tenantName} · manager`
                          : `${tenantName} · ${tenantPlan}`}
                      </span>
                    </div>
                    <ChevronDown
                      aria-label="Settings menu"
                      className={`h-3.5 w-3.5 shrink-0 text-sidebar-muted transition-transform duration-200 ${tenantMenuOpen ? "" : "rotate-180"}`}
                    />
                  </>
                )}
              </div>
            </CollapsibleTrigger>
          </Collapsible>
          {/* Segment switcher and sign-out are their own buttons, so they sit OUTSIDE the trigger
              button above — nesting a <button> inside the trigger <button> is invalid DOM. */}
          {!collapsed && (
            <div className="flex flex-wrap items-center gap-2 px-[18px] pt-2.5 pb-3.5">
              <Button
                variant="ghost"
                size="sm"
                className="h-9 justify-start gap-2 px-2.5 text-xs"
                onClick={handleLogout}
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </Button>
              <SegmentSwitcher />
            </div>
          )}
        </div>
      </SidebarFooter>
      {/* Click/drag handle on the sidebar's edge — a second, always-visible way to collapse/expand. */}
      <SidebarRail />
    </Sidebar>
  );
}
