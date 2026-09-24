import { useState, useRef, useCallback, useEffect } from "react";
import { Building2, LogOut, ChevronDown, ChevronRight, Settings, Store, Layers, Plug, Inbox, ClipboardCheck, Banknote, ShieldCheck, BookOpenText, HeartHandshake, HandCoins, Timer, FileSearch, Landmark, AlertTriangle, Webhook } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useLocation, useNavigate } from "react-router-dom";
import { NavLink } from "@/components/NavLink";
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem,
  SidebarFooter, SidebarRail, useSidebar,
} from "@/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { getModulesByCategory, MODULE_REGISTRY, type ModuleCategory } from "@/lib/modules";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useComplianceDocsAccess } from "@/hooks/useComplianceDocsAccess";
import { Separator } from "@/components/ui/separator";
import { SegmentSwitcher } from "@/components/SegmentSwitcher";

type SidebarGroupDef = { key: string; label: string; categories: ModuleCategory[] };

const SIDEBAR_GROUPS: SidebarGroupDef[] = [
  { key: "care", label: "Care Operations", categories: ["care"] },
  { key: "finance", label: "Finance", categories: ["finance"] },
  { key: "hr", label: "Human Resources", categories: ["hr"] },
  { key: "sales", label: "Sales & CRM", categories: ["sales"] },
  { key: "operations", label: "Operations", categories: ["operations"] },
  { key: "communications", label: "Communications", categories: ["communications"] },
  { key: "ai", label: "AI & Automation", categories: ["ai"] },
  { key: "platform", label: "Platform", categories: ["platform"] },
];

// These IDs go into the tenant header menu instead of the sidebar body
const TENANT_MENU_IDS = ["admin", "settings", "app-store", "api-keys", "webhooks"];

const TENANT_QUICK_LINKS = [
  { id: "settings", label: "Settings & Admin", icon: Settings, route: "/settings" },
  { id: "care-services", label: "Care Services", icon: Layers, route: "/settings/care-services" },
  { id: "integrations", label: "Integrations", icon: Plug, route: "/settings/integrations" },
  { id: "app-store", label: "App Store", icon: Store, route: "/app-store" },
];

// Quick links whose routes are gated to company_admin/platform_admin. Hidden
// from non-admins so they don't dead-end with a redirect to '/'.
const ADMIN_ONLY_QUICK_LINKS = new Set(["care-services", "integrations"]);

// Quick links only the PRTCAS umbrella tenant (is_platform) may use. The App Store used to be
// here, which left every customer with no way to switch on a module their plan includes (QA
// 2026-09-24: all "not enabled" gates pointed at a page they could not open). It is now a
// tenant-admin destination; entitlement is enforced server-side on tenant_modules.
const PLATFORM_ONLY_QUICK_LINKS = new Set<string>([]);

// Fixed (non-module) destinations this sidebar renders. Kept next to SIDEBAR_ROUTES so a new
// hardcoded link is added in one place.
const FIXED_SIDEBAR_ROUTES = [
  "/entity", "/provider-portal", "/ops-inbox", "/api-integrations", "/prtcas-approvals",
  "/knowledge-admin", "/requests", "/admin/timesheet-approvals", "/admin/profile-change-approvals",
  "/admin/submissions", "/admin/billing-ops", "/admin/subcontractor-claims", "/audit-reports",
  "/regulatory-notifications", "/admin/ndis-providers",
];

// Every destination the sidebar can link to. NavLink matches the LONGEST route covering the
// current path, so only one item is ever highlighted — plain prefix matching lit up "Settings &
// Admin" alongside "Integrations" on /settings/integrations (QA 2026-09-24).
const SIDEBAR_ROUTES: string[] = Array.from(new Set([
  ...MODULE_REGISTRY.map((m) => m.route),
  ...TENANT_QUICK_LINKS.map((l) => l.route),
  ...FIXED_SIDEBAR_ROUTES,
]));

// Modules that are real features but NOT top-level sidebar destinations. Family portal access is
// managed inside a client's record (Client Management → Family Portal tab), so the standalone tile
// (which linked staff OUT to the public token-entry page) is hidden from the sidebar body.
const SIDEBAR_HIDDEN_MODULE_IDS = new Set(["family-portal"]);

function isDevBypass(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.PROD) return false;
  const params = new URLSearchParams(window.location.search);
  return params.get("dev_bypass") === "true";
}

export function AppSidebar() {
  const { state, setOpen } = useSidebar();
  const collapsed = state === "collapsed";
  const { profile, tenant, roles, signOut, isReadOnly, user } = useAuth();
  const { isModuleEnabled } = useTenantModules();
  // The compliance/legal-docs store is restricted to registered-provider tenant admins.
  const { eligible: canSeeComplianceDocs } = useComplianceDocsAccess();

  // Subcontractors (business_entity members) get a link to their engaged-participant workspace
  // (participants, budgets, family-request approvals, PM invoice queue, SC recs) — served by the
  // membership-scoped, engagement-gated RPCs at /entity. Umbrella staff aren't members, so they
  // never see it (get_my_entities returns []).
  const { data: myEntities } = useQuery({
    queryKey: ["sidebar_my_entities", user?.id],
    queryFn: async () => { const { data, error } = await dbRpc<Array<{ entity_id: string; entity_type: string }>>("get_my_entities"); if (error) throw error; return data ?? []; },
    enabled: !!user,
  });
  const isEntityMember = (myEntities?.length ?? 0) > 0;
  // Providers see their allocated participants at /provider-portal; PM/SC at /entity.
  const engagedRoute = (myEntities ?? []).some((e) => e.entity_type === "provider") ? "/provider-portal" : "/entity";
  const devBypass = isDevBypass();
  const [tenantMenuOpen, setTenantMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const tenantMenuRef = useRef<HTMLDivElement>(null);

  // Determine which sidebar group contains the active route
  const getActiveGroup = (): string | null => {
    for (const group of SIDEBAR_GROUPS) {
      const modules = group.categories.flatMap((c) => getModulesByCategory(c));
      if (modules.some((m) => location.pathname === m.route || location.pathname.startsWith(m.route + "/"))) {
        return group.key;
      }
    }
    return null;
  };
  const [openCategory, setOpenCategory] = useState<string | null>(getActiveGroup);

  const getInitials = (name: string | null) => {
    if (!name) return "??";
    return name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2);
  };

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
  const tenantPlan = devBypass
    ? "Live Preview"
    : tenant?.plan
      ? `${tenant.plan.charAt(0).toUpperCase() + tenant.plan.slice(1)} Plan`
      : "Enterprise Platform";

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

  // 'discuss' (Team Chat) is coming_soon — don't show workers a dead-end link.
  const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings"]);

  // Managers/admins see the portal-requests queue (family/client requests).
  // It is not a MODULE_REGISTRY entry, so it is wired in directly here.
  const isManagerPlus =
    devBypass ||
    roles.includes("manager") ||
    roles.includes("company_admin") ||
    roles.includes("platform_admin");

  const isAdmin =
    devBypass || roles.includes("company_admin") || roles.includes("platform_admin");

  // The SEO Knowledge Hub publishes to the ONE shared public website, so it belongs to the platform
  // operator (PRTCAS) alone — not to every tenant admin. Matches the route + edge-function gates.
  const isPlatformAdmin = isAdmin && (devBypass || !!tenant?.is_platform);

  // Groups whose routes are all gated to MANAGER_ROLES. Hide them entirely from
  // non-manager staff (e.g. viewers) so they don't see links that would just
  // redirect back to '/'. Managers/admins (isManagerPlus, incl. dev bypass) and
  // auditors (read-only, review everything) still see them.
  const MANAGER_ONLY_GROUPS = new Set(["finance", "hr", "platform"]);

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

  const renderGroup = (group: SidebarGroupDef) => {
    if (MANAGER_ONLY_GROUPS.has(group.key) && !isManagerPlus && !isReadOnly) {
      return null;
    }
    const modules = group.categories.flatMap((c) => getModulesByCategory(c));
    const visible = modules
      // Auditors (read-only) see every installed module regardless of whether the
      // tenant has it enabled, so they can review everything.
      .filter((m) => m.status === "installed" && (isReadOnly || isModuleEnabled(m.id)))
      .filter((m) => !TENANT_MENU_IDS.includes(m.id))
      .filter((m) => !SIDEBAR_HIDDEN_MODULE_IDS.has(m.id))
      // Compliance/legal-docs store: registered-provider tenant admins only.
      .filter((m) => m.id !== "compliance-docs" || canSeeComplianceDocs || devBypass)
      .filter((m) => !isWorkerOnly || WORKER_ALLOWED_IDS.has(m.id))
      .filter((m) => tileMatchesRouteGate(m.id));
    if (visible.length === 0) return null;

    const isOpen = openCategory === group.key;

    // Collapsed (icon rail): the group accordion has no header to click, so every group's icons
    // are shown; otherwise the rail would only show the one group that happened to be open.
    return (
      <SidebarGroup key={group.key}>
        <Collapsible open={collapsed || isOpen} onOpenChange={(open) => setOpenCategory(open ? group.key : null)}>
          {!collapsed && (
            <CollapsibleTrigger className="w-full">
              <div className="flex items-center justify-between px-2 py-1 rounded-md hover:bg-sidebar-accent transition-colors cursor-pointer">
                <span className="text-sidebar-muted text-[10px] uppercase tracking-wider font-semibold">
                  {group.label}
                </span>
                <ChevronRight className={`h-3 w-3 text-sidebar-muted transition-transform duration-200 ${isOpen ? "rotate-90" : ""}`} />
              </div>
            </CollapsibleTrigger>
          )}
          <CollapsibleContent>
            <SidebarGroupContent>
              <SidebarMenu>
                {visible.map((item) => {
                  const to = devBypass ? `${item.route}?dev_bypass=true` : item.route;
                  return (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton asChild tooltip={item.name}>
                        <NavLink
                          to={to}
                          className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                          activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                          siblingRoutes={SIDEBAR_ROUTES}
                        >
                          <item.icon className="h-3.5 w-3.5 shrink-0" />
                          {!collapsed && <span>{item.name}</span>}
                        </NavLink>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </CollapsibleContent>
        </Collapsible>
      </SidebarGroup>
    );
  };

  return (
    <Sidebar
      collapsible="icon"
      className="border-r-0"
    >
      <SidebarContent className="px-1.5 pt-1.5">
        {isEntityMember && (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Engaged participants">
                    <NavLink
                      to={devBypass ? `${engagedRoute}?dev_bypass=true` : engagedRoute}
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <HeartHandshake className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Engaged participants</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {isManagerPlus && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="Timesheet Approvals">
                      <NavLink
                        to="/admin/timesheet-approvals"
                        className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                        activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                        siblingRoutes={SIDEBAR_ROUTES}
                      >
                        <Timer className="h-3.5 w-3.5 shrink-0" />
                        {!collapsed && <span>Timesheet Approvals</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {SIDEBAR_GROUPS.map(renderGroup)}
        {/* Umbrella-operator functions (approving subcontractors, SEO, portal requests, form
            submissions, billing ops). Hidden from subcontractors — these are ProtectorCare's, not
            theirs; a subcontractor must never review other subcontractors' applications. */}
        {isManagerPlus && !isEntityMember && (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {/* /ops-inbox is ModuleRoute-gated on manager-dashboard — hide the link when disabled. */}
                {(devBypass || isReadOnly || isModuleEnabled("manager-dashboard")) && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="Ops Inbox">
                      <NavLink
                        to={devBypass ? "/ops-inbox?dev_bypass=true" : "/ops-inbox"}
                        className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                        activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                        siblingRoutes={SIDEBAR_ROUTES}
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {!collapsed && <span>Ops Inbox</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                {isAdmin && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="API & Integrations">
                      <NavLink
                        to="/api-integrations"
                        className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                        activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                        siblingRoutes={SIDEBAR_ROUTES}
                      >
                        <Webhook className="h-3.5 w-3.5 shrink-0" />
                        {!collapsed && <span>API & Integrations</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                {isAdmin && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="PRTCAS Approvals">
                      <NavLink
                        to={devBypass ? "/prtcas-approvals?dev_bypass=true" : "/prtcas-approvals"}
                        className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                        activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                        siblingRoutes={SIDEBAR_ROUTES}
                      >
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                        {!collapsed && <span>PRTCAS Approvals</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                {isPlatformAdmin && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="Knowledge Hub (SEO)">
                      <NavLink
                        to={devBypass ? "/knowledge-admin?dev_bypass=true" : "/knowledge-admin"}
                        className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                        activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                        siblingRoutes={SIDEBAR_ROUTES}
                      >
                        <BookOpenText className="h-3.5 w-3.5 shrink-0" />
                        {!collapsed && <span>Knowledge Hub (SEO)</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Portal Requests">
                    <NavLink
                      to={devBypass ? "/requests?dev_bypass=true" : "/requests"}
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <Inbox className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Portal Requests</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Timesheet Approvals">
                    <NavLink
                      to="/admin/timesheet-approvals"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <Timer className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Timesheet Approvals</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {isAdmin && (
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="Profile Change Approvals">
                      <NavLink
                        to="/admin/profile-change-approvals"
                        className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                        activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                        siblingRoutes={SIDEBAR_ROUTES}
                      >
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                        {!collapsed && <span>Profile Change Approvals</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Form Submissions">
                    <NavLink
                      to="/admin/submissions"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <ClipboardCheck className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Form Submissions</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Billing Ops">
                    <NavLink
                      to="/admin/billing-ops"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <Banknote className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Billing Ops</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Subcontractor Claims">
                    <NavLink
                      to="/admin/subcontractor-claims"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <HandCoins className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Subcontractor Claims</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {/* Previously orphaned pages — reachable only by URL until these links were added. */}
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Audit Reports">
                    <NavLink
                      to="/audit-reports"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <FileSearch className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Audit Reports</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Regulatory Notices">
                    <NavLink
                      to="/regulatory-notifications"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <Landmark className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>Regulatory Notices</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {(devBypass || roles.includes("platform_admin")) && (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="NDIS Providers">
                    <NavLink
                      to="/admin/ndis-providers"
                      className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                      activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                      siblingRoutes={SIDEBAR_ROUTES}
                    >
                      <Building2 className="h-3.5 w-3.5 shrink-0" />
                      {!collapsed && <span>NDIS Providers</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter className="mt-auto border-t border-sidebar-border p-1.5">
        <div
          ref={tenantMenuRef}
          onMouseLeave={handleTenantMenuLeave}
          className="relative"
        >
          <Collapsible open={tenantMenuOpen} onOpenChange={setTenantMenuOpen}>
            <CollapsibleContent>
              <div className="space-y-1 rounded-lg border border-sidebar-border bg-sidebar p-1 shadow-lg">
                {/* User info */}
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <div className="h-5 w-5 rounded-full bg-sidebar-primary flex items-center justify-center text-[9px] font-semibold text-sidebar-primary-foreground shrink-0">
                    {devBypass ? "DM" : getInitials(profile?.full_name)}
                  </div>
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="text-[11px] font-medium text-sidebar-accent-foreground truncate">
                      {devBypass ? "Demo User" : (profile?.full_name || "User")}
                    </span>
                    <span className="text-[9px] text-sidebar-muted">{getRoleLabel()}</span>
                  </div>
                </div>
                <Separator className="bg-sidebar-muted/30" />
                {/* Quick links */}
                <SidebarMenu>
                  {TENANT_QUICK_LINKS
                    .filter((item) => isAdmin || !ADMIN_ONLY_QUICK_LINKS.has(item.id))
                    .filter((item) => tenant?.is_platform || !PLATFORM_ONLY_QUICK_LINKS.has(item.id))
                    .map((item) => {
                    const to = devBypass ? `${item.route}?dev_bypass=true` : item.route;
                    return (
                      <SidebarMenuItem key={item.id}>
                        <SidebarMenuButton asChild>
                          <NavLink
                            to={to}
                            className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground rounded-md transition-colors text-[13px] py-1.5"
                            activeClassName="bg-sidebar-accent text-sidebar-primary font-medium"
                            siblingRoutes={SIDEBAR_ROUTES}
                            onClick={() => setTenantMenuOpen(false)}
                          >
                            <item.icon className="h-3.5 w-3.5 shrink-0" />
                            <span>{item.label}</span>
                          </NavLink>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
                <Separator className="bg-sidebar-muted/30" />
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start gap-2 text-xs text-sidebar-muted hover:text-destructive hover:bg-destructive/10 h-7"
                  onClick={handleLogout}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </Button>
              </div>
            </CollapsibleContent>
            <CollapsibleTrigger className="w-full">
              <div
                className={`flex items-center gap-2 rounded-lg p-2 hover:bg-sidebar-accent transition-colors cursor-pointer ${
                  collapsed ? "justify-center" : ""
                }`}
                title={collapsed ? tenantName : undefined}
              >
                <div className="h-7 w-7 rounded-lg bg-sidebar-primary flex items-center justify-center shrink-0">
                  <Building2 className="h-3.5 w-3.5 text-sidebar-primary-foreground" />
                </div>
                {!collapsed && (
                  <>
                    <div className="flex flex-col text-left flex-1 min-w-0">
                      <span className="text-xs font-semibold text-sidebar-accent-foreground truncate">
                        {tenantName}
                      </span>
                      <span className="text-[10px] text-sidebar-muted">{tenantPlan}</span>
                    </div>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-sidebar-muted transition-transform duration-200 ${tenantMenuOpen ? "rotate-180" : ""}`}
                    />
                  </>
                )}
              </div>
            </CollapsibleTrigger>
            {/* Segment switcher is its OWN dropdown button, so it must sit OUTSIDE the trigger
                button above — nesting a <button> inside the trigger <button> is invalid DOM. */}
            {!collapsed && (
              <div className="px-2 pb-1">
                <SegmentSwitcher />
              </div>
            )}
          </Collapsible>
        </div>
      </SidebarFooter>
      {/* Click/drag handle on the sidebar's edge — a second, always-visible way to collapse/expand. */}
      <SidebarRail />
    </Sidebar>
  );
}
