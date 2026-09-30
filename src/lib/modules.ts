import {
  LayoutDashboard, Users, ShoppingCart, DollarSign, Package,
  UserCircle, FolderKanban, Megaphone, Headphones, Store,
  CalendarDays, FileText, CheckSquare,
  Truck, Sparkles, Shield, Workflow, BarChart3, Settings,
  Webhook, Activity, Building2, Receipt, CreditCard, BookOpen,
  Clock, Briefcase, UserPlus, Car, ClipboardCheck, MessageCircle,
  Mail, Calendar, Star, Target, Landmark,
  Boxes, Search, Lightbulb, MapPin, Award,
  Bot, Eye, ArrowUpDown, ShieldAlert, Home, GitBranch,
  Heart, FileSignature, Repeat, Send, Baby, Plug, MapPin as MapPinIcon,
  type LucideIcon,
} from "lucide-react";

export type ModuleStatus = "installed" | "available" | "coming_soon";
export type ModuleCategory =
  | "care"
  | "finance"
  | "hr"
  | "sales"
  | "operations"
  | "communications"
  | "ai"
  | "platform";

export interface ERPModule {
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;
  route: string;
  category: ModuleCategory;
  status: ModuleStatus;
  version: string;
  permissions: string[];
  isPaid?: boolean;
  isCore?: boolean;
  dependencies?: string[];
  pricing?: string;
}

export const MODULE_REGISTRY: ERPModule[] = [
  // ── Core (always enabled) ──
  { id: "dashboard", name: "Dashboard", description: "Live KPIs, compliance alerts, and daily overview", icon: LayoutDashboard, route: "/dashboard", category: "platform", status: "installed", version: "1.0.0", permissions: ["view_dashboard"], isCore: true },
  { id: "admin", name: "Admin", description: "Platform administration, roles, and tenant management", icon: Shield, route: "/admin", category: "platform", status: "installed", version: "1.0.0", permissions: ["super_admin"], isCore: true },
  { id: "settings", name: "Settings", description: "Account preferences, branding, and configuration", icon: Settings, route: "/settings", category: "platform", status: "installed", version: "1.0.0", permissions: ["view_settings"], isCore: true },
  // PRTCAS-umbrella-tenant only (gated on tenant.is_platform in the sidebar + the /app-store
  // route). Onboarded Professional-plan tenants (subcontractors/PM/SC) don't get the marketplace.
  { id: "app-store", name: "App Store", description: "Browse and manage your active modules", icon: Store, route: "/app-store", category: "platform", status: "installed", version: "1.0.0", permissions: ["view_apps"], isCore: true },

  // ── Care Operations (the real product) ──
  { id: "client-management", name: "Client Management", description: "Clients, care plans, EMAR, NDIS claims, incidents, and family access", icon: Users, route: "/client-management", category: "care", status: "installed", version: "1.0.0", permissions: ["view_clients", "edit_clients"], isCore: true },
  { id: "worker-portal", name: "Worker Portal", description: "Shift check-in, geofence validation, compliance wizard, and timesheet submission", icon: ClipboardCheck, route: "/worker", category: "care", status: "installed", version: "1.0.0", permissions: ["view_clients"], dependencies: ["client-management"], isCore: true },
  { id: "manager-dashboard", name: "Manager Dashboard", description: "Real-time compliance visibility, escalation tracking, and worker oversight", icon: Shield, route: "/manager-dashboard", category: "care", status: "installed", version: "1.0.0", permissions: ["view_clients"], dependencies: ["client-management"] },
  { id: "family-portal", name: "Family Portal", description: "Secure family and guardian access to care updates, shift notes, and care plans", icon: Heart, route: "/family", category: "care", status: "installed", version: "1.0.0", permissions: ["view_clients"], dependencies: ["client-management"] },
  { id: "auditor-portal", name: "Auditor Portal", description: "External NDIS auditor access for shift review and compliance audit trails", icon: Eye, route: "/auditor", category: "care", status: "installed", version: "1.0.0", permissions: ["view_clients"], isPaid: true, dependencies: ["compliance-docs"] },
  { id: "compliance-docs", name: "Compliance Docs", description: "Document compliance tracking, checklists, expiry alerts, and NDIS document library", icon: ShieldAlert, route: "/compliance-docs", category: "care", status: "installed", version: "1.0.0", permissions: ["view_compliance"], dependencies: ["documents"] },
  // planning / timesheets / attendances / time-off used to depend on "hr", which Starter doesn't
  // include — so a paying Starter tenant was locked out of four advertised modules. They work off
  // the worker records every tenant has; "hr" is the Employees admin surface, not a prerequisite.
  { id: "planning", name: "Rostering", description: "Drag-and-drop shift scheduling with SCHADS coverage and geofencing", icon: Calendar, route: "/planning", category: "care", status: "installed", version: "1.0.0", permissions: ["view_planning"], isPaid: true },
  // Childcare / Early Learning DROPPED from the active product (2026-07) — hidden from the
  // sidebar and routed to the coming-soon page. Tables + code retained (reversible).
  { id: "childcare", name: "Childcare", description: "Centre & family day care, bookings, daily reports, attendance, immunisation, ACECQA quality, NQF/NQS, QIP, parent portal", icon: Baby, route: "/childcare", category: "care", status: "coming_soon", version: "1.0.0", permissions: ["view_clients"], isPaid: true, dependencies: ["client-management"] },
  { id: "childcare-billing", name: "Childcare Billing", description: "CCS subsidy claims, daily reports, and CCS provider setup", icon: Receipt, route: "/childcare/billing", category: "care", status: "coming_soon", version: "1.0.0", permissions: ["view_finance"], dependencies: ["childcare"] },

  // ── Finance ──
  { id: "finance", name: "Accounting", description: "Accounting, journals, NDIS invoice generation, and reconciliation", icon: DollarSign, route: "/finance", category: "finance", status: "installed", version: "1.0.0", permissions: ["view_finance", "edit_finance"] },
  { id: "payroll", name: "Payroll", description: "SCHADS Award rates, PAYG tax, superannuation, and payslip generation", icon: Landmark, route: "/payroll", category: "finance", status: "installed", version: "1.0.0", permissions: ["view_payroll"], isPaid: true, dependencies: ["hr"] },
  { id: "expenses", name: "Expenses", description: "Worker expense claims, kilometre reimbursements, and receipts", icon: CreditCard, route: "/expenses", category: "finance", status: "installed", version: "1.0.0", permissions: ["view_expenses"] },
  { id: "documents", name: "Documents", description: "Collect, organise, and share documents across all modules", icon: FileText, route: "/documents", category: "finance", status: "installed", version: "1.0.0", permissions: ["view_documents"] },
  { id: "subscriptions", name: "Subscriptions", description: "Recurring invoices and subscription billing for ongoing supports", icon: Repeat, route: "/subscriptions", category: "finance", status: "installed", version: "1.0.0", permissions: ["view_subscriptions"], isPaid: true, dependencies: ["finance"] },

  // ── Human Resources ──
  { id: "hr", name: "Employees", description: "Worker profiles, contracts, certifications, and departments", icon: UserCircle, route: "/hr", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_hr", "edit_hr"] },
  { id: "recruitment", name: "Recruitment", description: "Track applicants, manage hiring pipelines, and onboard new workers", icon: UserPlus, route: "/recruitment", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_recruitment"], dependencies: ["hr"] },
  { id: "onboarding-approvals", name: "Onboarding Approvals", description: "Review and approve worker-submitted onboarding documents and details", icon: ClipboardCheck, route: "/hr/onboarding-approvals", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_hr", "edit_hr"], dependencies: ["hr"] },
  // U-Sign was fully built (7 edge functions, 5 RLS'd tables, a public /sign/:token signer) but was
  // never registered here, so it had no App Store card and no sidebar link — reachable only by
  // typing /esign. Filed under `hr` deliberately: the route demands manager+, and `hr` is one of the
  // MANAGER_ONLY_GROUPS below, so tile visibility matches the route's real gate. It also belongs
  // beside recruitment/onboarding-approvals, which is what it is mostly used to sign.
  // Operating sites within one tenant. Franchise & Group (cross-organisation) builds on this.
  // Bring-your-own-AI. Free per the pricing proposal, entitled from Starter up.
  // NDIS funding tranches. Growth+ per the pricing proposal.
  // AI form generation. Writes into the existing surveys table; publishing is review-gated in the DB.
  { id: "ai-forms", name: "AI Form Generation", description: "Describe a form in plain language; review the draft and publish it", icon: Sparkles, route: "/forms", category: "ai", status: "installed", version: "1.0.0", permissions: ["view_settings"], isPaid: true },
  { id: "funding-periods", name: "NDIS Funding Periods", description: "Track spend against each funding tranche, not just the plan total", icon: CalendarDays, route: "/funding-periods", category: "finance", status: "installed", version: "1.0.0", permissions: ["view_clients"], isPaid: true, dependencies: ["client-management"] },
  // SIL: the RoC version effective on the service date governs claiming (0138 series).
  { id: "sil-homes", name: "SIL Homes & Roster of Care", description: "Houses, residencies and the versioned roster of care that governs SIL claiming", icon: Home, route: "/sil", category: "care", status: "installed", version: "1.0.0", permissions: ["view_clients"], isPaid: true, dependencies: ["client-management"] },
  // "Every AI feature" is now literally true — all 11 AI edge functions resolve the tenant connection.
  // If any future AI feature skips it, this line stops being true and must change with it.
  { id: "mcp", name: "MCP / AI Connection", description: "Connect your own Claude, ChatGPT or MCP endpoint and every AI feature runs on your account", icon: Plug, route: "/settings/ai-connection", category: "ai", status: "installed", version: "1.0.0", permissions: ["view_settings"] },
  // Cross-organisation AGGREGATE reporting only — never record access. Business+ like locations.
  { id: "franchise", name: "Franchise & Group", description: "Aggregate reporting across organisations in a group — figures only, never records", icon: Building2, route: "/group-reporting", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_settings"], isPaid: true },
  { id: "locations", name: "Locations & Multi-site", description: "Operating sites, and attribution of clients, staff and shifts to each", icon: MapPin, route: "/locations", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_clients"], isPaid: true },
  { id: "usign", name: "U-Sign", description: "Send documents for legally-binding e-signature with a sealed audit trail", icon: FileSignature, route: "/esign", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_documents"], isPaid: true, dependencies: ["documents"] },
  { id: "time-off", name: "Leave Management", description: "Allocate and track annual, sick, and carer leave", icon: CalendarDays, route: "/time-off", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_timeoff"] },
  { id: "attendances", name: "Attendances", description: "Track worker attendance, hours, and clock-in records", icon: Clock, route: "/attendances", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_attendances"] },
  { id: "appraisals", name: "Appraisals", description: "Performance reviews and worker assessments", icon: Star, route: "/appraisals", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_appraisals"], isPaid: true, dependencies: ["hr"] },
  { id: "timesheets", name: "Timesheets", description: "Track worker time on shifts and generate billing", icon: Clock, route: "/timesheets", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_timesheets"] },
  { id: "fleet", name: "Fleet", description: "Manage your vehicle fleet and track running costs for support workers", icon: Car, route: "/fleet", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_fleet"] },
  { id: "field-service", name: "Field Service", description: "Schedule, dispatch, and track mobile support jobs and field visits", icon: Truck, route: "/field-service", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_clients"], isPaid: true },
  { id: "referrals", name: "Staff Referrals", description: "Employee referral program for open support worker positions", icon: Award, route: "/hr/referrals", category: "hr", status: "installed", version: "1.0.0", permissions: ["view_referrals"], dependencies: ["recruitment"] },

  // ── Sales / CRM ──
  { id: "crm", name: "CRM", description: "Track referrals, manage participant pipelines, and close service agreements", icon: Users, route: "/crm", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_crm", "edit_crm", "delete_crm"] },
  { id: "contacts", name: "Partners & Contacts", description: "Manage GPs, allied health, NDIS planners, LACs, and support coordinators", icon: UserCircle, route: "/contacts", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_crm", "edit_crm"] },
  // The page is a generic order→invoice sales module. NDIS participant service agreements /
  // bookings live in Client Management (Service Bookings / Plan tabs); named honestly here.
  { id: "sales", name: "Sales Orders", description: "Create sales orders and convert them to invoices", icon: ShoppingCart, route: "/sales", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_sales", "edit_sales"], dependencies: ["contacts"] },
  { id: "email-marketing", name: "Email Campaigns", description: "Email campaigns for participants, families, and referral partners", icon: Mail, route: "/email-marketing", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_marketing"] },
  { id: "sms-marketing", name: "SMS Campaigns", description: "Send targeted SMS updates to participants, families, and workers for reminders and service updates", icon: Send, route: "/sms-marketing", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_marketing"], isPaid: true },
  { id: "social-marketing", name: "Social Media", description: "Create and schedule social posts across Facebook, Instagram, LinkedIn, and X without leaving ProtectorCare", icon: Megaphone, route: "/social-marketing", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_marketing"], isPaid: true },
  { id: "marketing-automation", name: "Marketing Automation", description: "Automated care communications, referral follow-ups, and nurture sequences", icon: Target, route: "/marketing-automation", category: "sales", status: "installed", version: "1.0.0", permissions: ["view_marketing"], isPaid: true },
  { id: "sales-agent", name: "AI Sales Agent", description: "AI-powered referral qualification, pipeline automation, and service matching", icon: Target, route: "/sales-agent", category: "ai", status: "available", version: "1.0.0", permissions: ["view_crm"], isPaid: true, dependencies: ["crm", "agents"] },

  // ── Operations ──
  { id: "projects", name: "Projects", description: "Organise and plan care delivery projects with Kanban boards and timelines", icon: FolderKanban, route: "/projects", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_projects", "edit_projects"] },
  { id: "helpdesk", name: "Helpdesk", description: "Track, prioritise, and resolve support requests from workers, participants and families", icon: Headphones, route: "/helpdesk", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_helpdesk"] },
  { id: "appointments", name: "Appointments", description: "Allow participants and families to book consultations and reviews", icon: CalendarDays, route: "/appointments", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_appointments"] },
  { id: "inventory", name: "Supplies & Inventory", description: "Track consumables, equipment, and participant aids across locations", icon: Package, route: "/inventory", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_inventory", "edit_inventory"] },
  { id: "purchase", name: "Purchase Orders", description: "Purchase orders, vendor management, and supply procurement", icon: ShoppingCart, route: "/purchase", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_purchase", "edit_purchase"], dependencies: ["contacts"] },
  { id: "approvals", name: "Approvals", description: "Multi-level approval requests for purchases, leave, and incidents", icon: CheckSquare, route: "/approvals", category: "operations", status: "installed", version: "1.0.0", permissions: ["view_approvals"], isPaid: true },

  // ── Communications ──
  { id: "communications", name: "Communications", description: "Send, receive, and track emails linked to participants, shifts, and workflows", icon: Mail, route: "/communications", category: "communications", status: "installed", version: "1.0.0", permissions: ["view_communications"] },
  { id: "discuss", name: "Team Chat", description: "Internal chat, direct messages, and private team channels", icon: MessageCircle, route: "/discuss", category: "communications", status: "installed", version: "1.0.0", permissions: ["view_discuss"] },
  { id: "knowledge", name: "Knowledge Base", description: "SOPs, training resources, compliance documentation, and policy wiki", icon: BookOpen, route: "/knowledge-base", category: "communications", status: "installed", version: "1.0.0", permissions: ["view_knowledge"] },
  { id: "elearning", name: "Worker Training", description: "Assign compliance courses to support workers, track completion, and manage mandatory training", icon: Award, route: "/elearning", category: "communications", status: "installed", version: "1.0.0", permissions: ["view_elearning"], isPaid: true },
  { id: "live-chat", name: "Live Chat", description: "Real-time support chat for participants, families, and referral partners", icon: MessageCircle, route: "/live-chat", category: "communications", status: "installed", version: "1.0.0", permissions: ["view_livechat"], isPaid: true },

  // ── AI & Agents ──
  { id: "ai", name: "AI Assistant", description: "AI-powered assistant integrated across all modules for care coordination", icon: Sparkles, route: "/ai", category: "ai", status: "installed", version: "1.0.0", permissions: ["view_ai"], isPaid: true },
  { id: "agents", name: "AI Agents", description: "Compliance, billing, and support agents that autonomously observe, decide, and act", icon: Bot, route: "/agents", category: "ai", status: "installed", version: "1.0.0", permissions: ["view_ai"], isPaid: true, dependencies: ["ai"] },
  { id: "workflows", name: "Workflows", description: "Visual automation rules engine — shift to invoice, incident to escalation", icon: Workflow, route: "/workflows", category: "ai", status: "installed", version: "1.0.0", permissions: ["view_workflows", "edit_workflows"] },

  // ── Platform ──
  { id: "reporting", name: "Reporting", description: "NDIS analytics dashboards, compliance reports, and custom report builder", icon: BarChart3, route: "/reporting", category: "platform", status: "installed", version: "1.0.0", permissions: ["view_reports"] },
  // One console for the public API: OAuth clients (the only credential public-api accepts) and
  // signed webhooks for the events the platform actually emits. Replaces the retired API Keys and
  // legacy Webhooks pages.
  { id: "webhooks", name: "API & Webhooks", description: "OAuth API clients and signed webhook endpoints for shift, timesheet, claim, booking, screening and incident events", icon: Webhook, route: "/api-integrations", category: "platform", status: "installed", version: "1.0.0", permissions: ["manage_webhooks"] },
  { id: "monitoring", name: "Monitoring", description: "System health, agent metrics, event bus status, and performance monitoring", icon: Activity, route: "/monitoring", category: "platform", status: "installed", version: "1.0.0", permissions: ["view_monitoring"] },
  { id: "enterprise", name: "Enterprise", description: "SSO, IP allowlists, compliance mapping, and data archival", icon: Building2, route: "/enterprise", category: "platform", status: "installed", version: "1.0.0", permissions: ["view_enterprise"], isPaid: true },
  { id: "data-migration", name: "Data Migration", description: "Bulk-import clients, employees, and invoices from CSV files. Templates included.", icon: ArrowUpDown, route: "/data-migration", category: "platform", status: "installed", version: "1.0.0", permissions: ["manage_data_exchange"], isPaid: true },
  // The page is a PWA add-to-home-screen helper (not an operator setup wizard) — useful to any
  // admin, so it is NOT gated to the platform tenant. Named honestly.
  { id: "install", name: "Install App", description: "Add the app to your device's home screen for quick, offline-ready access", icon: Home, route: "/install", category: "platform", status: "installed", version: "1.0.0", permissions: ["super_admin"], isCore: true },
];

export const CATEGORY_LABELS: Record<ModuleCategory, string> = {
  care: "Care Operations",
  finance: "Finance",
  hr: "Human Resources",
  sales: "Sales & CRM",
  operations: "Operations",
  communications: "Communications",
  ai: "AI & Automation",
  platform: "Platform",
};

// ── App Bundles ──

export interface AppBundle {
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;
  moduleIds: string[];
  pricing?: string;
}

export const APP_BUNDLES: AppBundle[] = [
  {
    id: "ndis-starter",
    name: "NDIS Starter Pack",
    description: "Everything you need to manage NDIS participants, shifts, billing, and compliance",
    icon: Heart,
    moduleIds: ["client-management", "compliance-docs", "timesheets", "finance", "documents", "worker-portal", "manager-dashboard"],
    pricing: "Included in Professional",
  },
  {
    id: "ndis-pro",
    name: "NDIS Professional",
    description: "Full NDIS automation with AI agents, auditor access, payroll, and family portal",
    icon: Shield,
    moduleIds: ["client-management", "compliance-docs", "timesheets", "finance", "documents", "worker-portal", "manager-dashboard", "auditor-portal", "payroll", "hr", "agents", "ai", "family-portal", "planning"],
    pricing: "Professional plan required",
  },
  {
    id: "operations",
    name: "Operations Pack",
    description: "Project management, workflows, reporting, and team collaboration",
    icon: FolderKanban,
    moduleIds: ["projects", "workflows", "reporting", "timesheets", "approvals"],
    pricing: "Free with Professional",
  },
  {
    id: "hr-payroll",
    name: "HR & Payroll Pack",
    description: "Full workforce management with SCHADS payroll and leave tracking",
    icon: UserCircle,
    moduleIds: ["hr", "payroll", "timesheets", "time-off", "attendances", "recruitment", "onboarding-approvals"],
    pricing: "Professional plan required",
  },
];

// Helper functions
export function getModulesByCategory(category: ModuleCategory): ERPModule[] {
  return MODULE_REGISTRY.filter((m) => m.category === category);
}

export function getModuleById(id: string): ERPModule | undefined {
  return MODULE_REGISTRY.find((m) => m.id === id);
}

export function getInstalledModules(): ERPModule[] {
  return MODULE_REGISTRY.filter((m) => m.status === "installed");
}

/**
 * Resolve all dependencies for a module id (or list of ids), transitively.
 * Returns the unique set of required module ids including the originals.
 */
export function resolveDependencies(input: string | string[]): string[] {
  const ids = Array.isArray(input) ? input : [input];
  const resolved = new Set<string>();
  const visit = (id: string) => {
    if (resolved.has(id)) return;
    resolved.add(id);
    const mod = getModuleById(id);
    mod?.dependencies?.forEach(visit);
  };
  ids.forEach(visit);
  return Array.from(resolved);
}


