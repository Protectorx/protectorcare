// The waitlist and the crisis and risk register (P10). The database
// (supabase/migrations/20261224105400_waitlist_and_coordination_risks.sql) is the source of truth;
// src/test/waitlist-risks.test.ts pins these lists to it.

export const WAITLIST_SERVICES = [
  "personal_care", "community_access", "domestic_assistance", "transport", "nursing", "allied_health",
  "supported_independent_living", "respite", "support_coordination", "other",
] as const;
export type WaitlistService = (typeof WAITLIST_SERVICES)[number];
export const SERVICE_LABEL: Record<WaitlistService, string> = {
  personal_care: "Personal care", community_access: "Community access", domestic_assistance: "Domestic assistance",
  transport: "Transport", nursing: "Nursing", allied_health: "Allied health",
  supported_independent_living: "Supported independent living", respite: "Respite",
  support_coordination: "Support coordination", other: "Other",
};

export const FUNDING = ["ndis", "aged_care", "private", "other", "unknown"] as const;
export type Funding = (typeof FUNDING)[number];
export const FUNDING_LABEL: Record<Funding, string> = {
  ndis: "NDIS", aged_care: "Aged care", private: "Private", other: "Other", unknown: "Not known yet",
};

export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };
export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export const WAITLIST_STATUSES = ["waiting", "offered", "placed", "closed"] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];
export const WAITLIST_STATUS_LABEL: Record<WaitlistStatus, string> = {
  waiting: "Waiting", offered: "Offered a place", placed: "Placed", closed: "Closed",
};

export const CLOSED_REASONS = ["placed_elsewhere", "no_longer_needed", "unable_to_contact", "not_eligible", "other"] as const;
export type ClosedReason = (typeof CLOSED_REASONS)[number];
export const CLOSED_REASON_LABEL: Record<ClosedReason, string> = {
  placed_elsewhere: "Placed with another provider", no_longer_needed: "No longer needed",
  unable_to_contact: "Unable to contact", not_eligible: "Not eligible", other: "Other (say why)",
};

export const WAITLIST_EVENT_LABEL: Record<string, string> = {
  added: "Added", updated: "Details changed", contacted: "Contacted", offered: "Offered a place",
  placed: "Placed", closed: "Closed", reopened: "Reopened",
};

export interface WaitlistEntry {
  id: string; person_name: string; phone: string | null; email: string | null; services: WaitlistService[];
  funding: Funding; suburb: string | null; postcode: string | null; priority: Priority; added_on: string;
  follow_up_on: string | null; notes: string | null; status: WaitlistStatus; client_id: string | null;
  closed_reason: ClosedReason | null; created_at: string; updated_at: string;
}

/** Days between two yyyy-mm-dd dates (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** Open entries first by priority, then the longest waiting. */
export function sortWaitlist<T extends Pick<WaitlistEntry, "priority" | "added_on" | "status">>(rows: T[]): T[] {
  const open = (s: WaitlistStatus) => (s === "waiting" || s === "offered" ? 0 : 1);
  return [...rows].sort((x, y) => open(x.status) - open(y.status) || PRIORITY_RANK[x.priority] - PRIORITY_RANK[y.priority]
    || x.added_on.localeCompare(y.added_on));
}

/** What is wrong with the form, in words; empty when it can be saved. */
export function waitlistProblems(f: { person_name: string; email: string; postcode: string; follow_up_on: string }, today: string): string[] {
  const out: string[] = [];
  if (!f.person_name.trim()) out.push("Enter the person's name.");
  if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) out.push("The email address is not valid.");
  if (f.postcode.trim() && !/^[0-9]{4}$/.test(f.postcode.trim())) out.push("A postcode is four digits.");
  if (f.follow_up_on && f.follow_up_on < today) out.push("A follow-up is today or later.");
  return out;
}

// ---- crisis and risk register ----------------------------------------------------------------------------------------
export const RISK_CATEGORIES = [
  "mental_health", "self_harm_suicide", "safety_abuse", "health_hospital", "housing", "carer_breakdown",
  "plan_funding", "legal_justice", "financial", "other",
] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];
export const RISK_CATEGORY_LABEL: Record<RiskCategory, string> = {
  mental_health: "Mental health", self_harm_suicide: "Self-harm or suicide", safety_abuse: "Safety, abuse or neglect",
  health_hospital: "Health or hospital", housing: "Housing", carer_breakdown: "Carer or family breakdown",
  plan_funding: "Plan or funding", legal_justice: "Legal or justice", financial: "Financial", other: "Other",
};

export const RISK_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];
export const RISK_SEVERITY_LABEL: Record<RiskSeverity, string> = { low: "Low", medium: "Medium", high: "High", critical: "Critical" };
export const RISK_SEVERITY_RANK: Record<RiskSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export const RISK_STATUSES = ["open", "monitoring", "escalated", "resolved"] as const;
export type RiskStatus = (typeof RISK_STATUSES)[number];
export const RISK_STATUS_LABEL: Record<RiskStatus, string> = {
  open: "Open", monitoring: "Monitoring", escalated: "Escalated", resolved: "Resolved",
};

export const RISK_UPDATE_LABEL: Record<string, string> = {
  raised: "Raised", updated: "Updated", escalated: "Escalated", resolved: "Resolved", reopened: "Reopened",
};

export interface CoordinationRisk {
  id: string; client_id: string; category: RiskCategory; severity: RiskSeverity; status: RiskStatus; title: string;
  description: string | null; actions: string | null; review_on: string | null; raised_by: string; raised_at: string;
  escalated_by: string | null; escalated_at: string | null; escalation_note: string | null;
  resolved_by: string | null; resolved_at: string | null; resolution: string | null;
}

/** Escalated first, then by severity, then the oldest; resolved last. */
export function sortRisks<T extends Pick<CoordinationRisk, "status" | "severity" | "raised_at">>(rows: T[]): T[] {
  const bucket = (s: RiskStatus) => (s === "escalated" ? 0 : s === "resolved" ? 2 : 1);
  return [...rows].sort((x, y) => bucket(x.status) - bucket(y.status)
    || RISK_SEVERITY_RANK[x.severity] - RISK_SEVERITY_RANK[y.severity] || x.raised_at.localeCompare(y.raised_at));
}
