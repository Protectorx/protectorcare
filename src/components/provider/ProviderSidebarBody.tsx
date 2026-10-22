// Sidebar body for Provider Operations (a tenant's manager) — Desktop design → Provider: the eight
// Care Operations sections, Portals, then the module groups populated only from modules the tenant
// has enabled, with "Apps & modules — <tenant>" leading Platform. Badges are live counts.
import type { LucideIcon } from "lucide-react";
import { Boxes, CalendarRange, ClipboardList, FileSignature, Gauge, Inbox, KanbanSquare, Receipt, ShieldCheck, Upload, CalendarClock, Timer, TrendingUp, Sparkles } from "lucide-react";
import { NavLink } from "@/components/NavLink";
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { GROUP_LABEL_CLASS, NAV_ACTIVE_CLASS, NAV_ITEM_CLASS } from "@/components/workspace/nav-styles";
import { MODULE_REGISTRY } from "@/lib/modules";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useProviderNavCounts } from "@/hooks/use-provider-workspace";
import {
  ADMIN_ONLY_MODULE_IDS, PROVIDER_CARE_OPS, PROVIDER_EXTRA_LINKS, PROVIDER_MODULE_GROUPS, PROVIDER_PORTALS, badgeText,
  type ProviderNavEntry,
} from "@/lib/provider-workspace";

const ICONS: Record<string, LucideIcon> = {
  pipeline: KanbanSquare, careplan: Upload, agreements2: FileSignature, roster: CalendarRange, compliance: ShieldCheck,
  costing: Receipt, capacity: Gauge, reviews: CalendarClock, portals: Inbox, profitability: TrendingUp, "timesheet-approvals": Timer,
  "laya-review": Sparkles,
};

interface Props {
  /** Laya is switched on for the tenant (its review queue link shows). */
  layaOn: boolean;
  collapsed: boolean;
  tenantName: string;
  isModuleEnabled: (id: string) => boolean;
  siblingRoutes: string[];
  href: (route: string) => string;
}

export function ProviderSidebarBody({ layaOn, collapsed, tenantName, isModuleEnabled, siblingRoutes, href }: Props) {
  const { data: counts } = useProviderNavCounts(true);
  const { enabledModuleIds } = useTenantModules();
  const on = (e: ProviderNavEntry) => (!e.moduleId || isModuleEnabled(e.moduleId)) && (!e.requiresLaya || layaOn);

  const link = (key: string, label: string, Icon: LucideIcon, route: string, badge: string | null = null) => (
    <SidebarMenuItem key={key}>
      <SidebarMenuButton asChild tooltip={label}>
        <NavLink to={href(route)} className={NAV_ITEM_CLASS} activeClassName={NAV_ACTIVE_CLASS} siblingRoutes={siblingRoutes}>
          {collapsed && <Icon className="h-3.5 w-3.5 shrink-0" />}
          {!collapsed && <span className="flex w-full items-center gap-2"><span className="truncate">{label}</span>
            {badge && <span className="ml-auto bg-primary/10 px-2 py-px text-[11px] text-sidebar-primary">{badge}</span>}</span>}
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );

  const group = (key: string, label: string | null, items: JSX.Element[]) => items.length === 0 ? null : (
    <SidebarGroup key={key} className="p-0">
      {!collapsed && label && <div className={GROUP_LABEL_CLASS}>{label}</div>}
      <SidebarGroupContent><SidebarMenu className="gap-0">{items}</SidebarMenu></SidebarGroupContent>
    </SidebarGroup>
  );

  const careOps = PROVIDER_CARE_OPS.filter(on).map((e) => link(e.id, e.label, ICONS[e.id] ?? ClipboardList, e.route, badgeText(counts, e.badge)));
  const modules = (ids: string[]) => ids
    .filter((id) => !ADMIN_ONLY_MODULE_IDS.has(id) && isModuleEnabled(id))
    .map((id) => MODULE_REGISTRY.find((m) => m.id === id))
    .filter((m): m is NonNullable<typeof m> => !!m && m.status === "installed")
    .map((m) => link(m.id, m.name, m.icon, m.route));
  const extras = (key: string) => (PROVIDER_EXTRA_LINKS[key] ?? []).filter(on).map((e) => link(e.id, e.label, ICONS[e.id] ?? ClipboardList, e.route));
  const moduleCount = enabledModuleIds.filter((id) => MODULE_REGISTRY.some((m) => m.id === id)).length;

  return (
    <>
      {group("care-ops", "Care Operations", careOps)}
      {group("portals", null, [link("portals", PROVIDER_PORTALS.label, ICONS.portals, PROVIDER_PORTALS.route, badgeText(counts, PROVIDER_PORTALS.badge))])}
      {PROVIDER_MODULE_GROUPS.map((g) => g.key === "platform"
        ? group(g.key, g.label, [link("apps-modules", `Apps & modules — ${tenantName}`, Boxes, "/apps", moduleCount ? String(moduleCount) : null), ...modules(g.moduleIds)])
        : group(g.key, g.label, [...modules(g.moduleIds), ...extras(g.key)]))}
    </>
  );
}
