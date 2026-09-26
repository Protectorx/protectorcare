// Sections of the partner (/entity) workspace — Desktop design → Support Coordinator / Plan Manager.
// One list drives both sidebars: the standalone workspace (tenant-less members) and AppSidebar
// (members whose entity has its own tenant), so a section is added in exactly one place.

export type EntitySectionId =
  | "overview" | "rfs" | "participants" | "job-board" | "approvals" | "budgets" | "goals" | "notes" | "reports" | "providers"
  | "agreements" | "onboarding"
  | "billing" | "pmonboard" | "invoices" | "validation" | "claims" | "ndia" | "submissions" | "rejections" | "remittance"
  | "payments" | "statements" | "organisation" | "team";

export interface EntitySection {
  id: EntitySectionId;
  label: string;
  group: string;
  title: string;
  description: string;
}

export interface EntityCaps {
  hasSC: boolean;
  hasPM: boolean;
  /** Owner/admin of an active plan-management entity (payment runs, intake). */
  pmAdmin: boolean;
  /** Owner/admin of any active entity (team management). */
  owner: boolean;
}

const ALL: Array<EntitySection & { when: (c: EntityCaps) => boolean }> = [
  { id: "overview", label: "Home", group: "Coordination", title: "Home", description: "New requests and what needs your attention across your caseload.", when: () => true },
  { id: "rfs", label: "RFS inbox", group: "Coordination", title: "RFS inbox", description: "Requests for service from the NDIA (PACE payloads) and My Aged Care referrals.", when: (c) => c.hasSC },
  { id: "participants", label: "Participants", group: "Coordination", title: "Participants", description: "Profile hub — identity, plan, contacts, consents.", when: () => true },
  { id: "job-board", label: "Job board approvals", group: "Coordination", title: "Job board approvals", description: "Nothing reaches the job board without your approval — client/family service requests, and services the onboarding provider or subcontractor can’t deliver.", when: (c) => c.hasSC },
  { id: "budgets", label: "Plan & budgets", group: "Coordination", title: "Plan & budgets", description: "Utilisation by support category with burn-rate alerts.", when: () => true },
  { id: "goals", label: "Goals", group: "Coordination", title: "Goals", description: "Goal hierarchy with progress, linked to case notes and shift records.", when: (c) => c.hasSC },
  { id: "notes", label: "Case notes", group: "Coordination", title: "Case notes", description: "Goal-linked notes with billable / non-billable split.", when: (c) => c.hasSC },
  { id: "reports", label: "Report builder", group: "Coordination", title: "Report builder", description: "NDIA-ready reports compiled from goals, shift records, notes and budgets.", when: (c) => c.hasSC },
  { id: "providers", label: "Provider directory", group: "Coordination", title: "Provider directory", description: "Registered providers — send referrals directly, or recommend options for the participant to choose from.", when: (c) => c.hasSC },
  { id: "agreements", label: "Agreements & consents", group: "Coordination", title: "Agreements & consents", description: "Service agreements and consent instruments across your caseload.", when: (c) => c.hasSC },
  { id: "onboarding", label: "Onboarding board", group: "Coordination", title: "Onboarding board", description: "Referral → consent → agreement → service booking → active.", when: (c) => c.hasSC },
  { id: "approvals", label: "Approvals", group: "Coordination", title: "Approvals", description: "Delivered shifts to release for payment, client and family service requests, and job board listings.", when: (c) => c.hasSC },
  { id: "pmonboard", label: "Onboard client", group: "Plan management", title: "Onboard client", description: "Bring a plan-managed client on — send their NDIS plan to the provider, who confirms the record and loads the budgets.", when: (c) => c.pmAdmin },
  { id: "invoices", label: "Invoice intake", group: "Plan management", title: "Invoice intake", description: "Invoices arrive by email or upload — details are read and matched automatically, then staged for review.", when: (c) => c.pmAdmin },
  { id: "validation", label: "Validation", group: "Plan management", title: "Validation", description: "Every invoice line checked against the NDIS Pricing Arrangements in force on its service date — before you approve or claim.", when: (c) => c.pmAdmin },
  { id: "claims", label: "Claims board", group: "Plan management", title: "Claims board", description: "Every invoice from intake to payment. Cards move by decision: review, payment run, payment.", when: (c) => c.hasPM },
  { id: "ndia", label: "NDIA claims", group: "Plan management", title: "NDIA claims", description: "Claim approved invoices from the NDIA under your firm’s registration — lines are checked against the NDIS price limits before they can be exported.", when: (c) => c.pmAdmin },
  { id: "submissions", label: "Submission queue", group: "Plan management", title: "Submission queue", description: "Exported claim files and the NDIA’s results for each line.", when: (c) => c.pmAdmin },
  { id: "rejections", label: "Rejections", group: "Plan management", title: "Rejections", description: "Rejected lines with what the NDIA said and how to fix it.", when: (c) => c.pmAdmin },
  { id: "remittance", label: "Remittance", group: "Plan management", title: "Remittance reconciliation", description: "NDIA payments matched to claims, and who to pay.", when: (c) => c.pmAdmin },
  { id: "payments", label: "Payments", group: "Plan management", title: "Payments", description: "Payment runs for approved provider invoices.", when: (c) => c.pmAdmin },
  { id: "statements", label: "Statements", group: "Plan management", title: "Statements", description: "Participant statements — plain-language, itemised, ready to send.", when: (c) => c.hasPM },
  { id: "billing", label: "My billing", group: "Finance", title: "My billing", description: "Your support-coordination time, billed against each participant’s coordination budget.", when: (c) => c.hasSC },
  { id: "organisation", label: "Organisation", group: "Organisation", title: "Organisation", description: "Your business details and agreement with Protector & Care.", when: () => true },
  { id: "team", label: "Team", group: "Organisation", title: "Team", description: "Invite and manage the people who work in your portal.", when: (c) => c.owner },
];

export function entitySections(caps: EntityCaps): EntitySection[] {
  return ALL.filter((s) => s.when(caps)).map(({ when: _when, ...s }) => s);
}

export function resolveEntitySection(requested: string | null, caps: EntityCaps): EntitySection {
  const sections = entitySections(caps);
  return sections.find((s) => s.id === requested) ?? sections[0];
}
