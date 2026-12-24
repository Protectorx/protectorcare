// Banned-worker checks: dated manual checks of workers and providers against the NDIS Commission's compliance and
// enforcement actions (Part 2 of the NDIS Provider Register, NDIS Act s 73ZDA). The register has no API, so staff
// search it and record the result. Checked 23 December 2026 against
// https://www.ndiscommission.gov.au/about-us/compliance-and-enforcement/compliance-actions (last updated 12 May 2026).
// The database rules are in supabase/migrations/20261223191700_ndis_register_checks.sql.

export const REGISTER = {
  about: "https://www.ndiscommission.gov.au/about-us/compliance-and-enforcement/compliance-actions",
  search: "https://www.ndiscommission.gov.au/about-us/compliance-and-enforcement/compliance-actions/search",
  infringements: "https://www.ndiscommission.gov.au/about-us/compliance-and-enforcement/compliance-actions/infringements",
  checked: "2026-12-23",
} as const;

/** The app's suggestion only: no law sets how often to recheck; the organisation picks each next date. */
export const DEFAULT_RECHECK_DAYS = 90;
export const DUE_SOON_DAYS = 14;

export type ActionType = "banning_order" | "compliance_notice" | "enforceable_undertaking" | "suspension_or_revocation" | "infringement_notice";
export const ACTION_TYPES: { value: ActionType; label: string }[] = [
  { value: "banning_order", label: "Banning order" },
  { value: "compliance_notice", label: "Compliance notice" },
  { value: "enforceable_undertaking", label: "Enforceable undertaking" },
  { value: "suspension_or_revocation", label: "Suspension or revocation of registration" },
  { value: "infringement_notice", label: "Infringement notice" },
];
export const actionTypeLabel = (v: string) => ACTION_TYPES.find((x) => x.value === v)?.label ?? v;

export interface RegisterCheck {
  id: string;
  subject_kind: "worker" | "provider";
  employee_id: string | null;
  business_entity_id: string | null;
  searched_name: string;
  checked_on: string;
  result: "no_record" | "record_found";
  action_types: string[];
  infringements_checked: boolean;
  details: string | null;
  /** C18: which register (NDIS Act, or the aged care banning orders under the 2024 or 2018 Act). */
  register?: "ndis_act" | "aged_care_act_2024" | "acqsc_act_2018";
  banning_order_in_force?: boolean | null;
  next_check_due: string;
  supersedes: string | null;
  recorded_at: string;
}

/** yyyy-mm-dd plus n days, in UTC so no time zone shifts the day. */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + n)).toISOString().slice(0, 10);
}

/** The checks nobody has corrected, newest first. */
export function currentChecks<C extends Pick<RegisterCheck, "id" | "supersedes" | "checked_on" | "recorded_at">>(rows: C[]): C[] {
  const replaced = new Set(rows.map((r) => r.supersedes).filter((x): x is string => !!x));
  return rows.filter((r) => !replaced.has(r.id))
    .sort((a, b) => (a.checked_on === b.checked_on ? b.recorded_at.localeCompare(a.recorded_at) : b.checked_on.localeCompare(a.checked_on)));
}

export type CheckState = "never" | "record_found" | "overdue" | "due_soon" | "ok";

/** Where one worker or provider stands: the latest current check decides. A record found outranks any date. */
export function checkState(latest: Pick<RegisterCheck, "result" | "next_check_due"> | undefined, today: string): CheckState {
  if (!latest) return "never";
  if (latest.result === "record_found") return "record_found";
  if (latest.next_check_due < today) return "overdue";
  if (latest.next_check_due <= addDays(today, DUE_SOON_DAYS)) return "due_soon";
  return "ok";
}

export const CHECK_STATE_LABEL: Record<CheckState, string> = {
  never: "Never checked",
  record_found: "Record found",
  overdue: "Recheck overdue",
  due_soon: "Recheck due soon",
  ok: "Checked",
};

export interface CheckForm {
  searched_name: string;
  checked_on: string;
  result: "" | "no_record" | "record_found";
  action_types: string[];
  infringements_checked: boolean;
  details: string;
  next_check_due: string;
  /** C18: the register searched; for an aged care register only a banning order can be found. */
  register: "ndis_act" | "aged_care_act_2024" | "acqsc_act_2018";
  /** C18: when a banning order was found, whether it is in force (the default). */
  in_force: boolean;
}

/** The database's rules, checked first so staff get a plain message. */
export function validateCheckForm(f: CheckForm, today: string): string | null {
  const name = f.searched_name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 200) return "Enter the name you searched for.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.checked_on)) return "Enter the date of the check.";
  if (f.checked_on > today) return "The date of the check can't be in the future.";
  if (f.checked_on < "2018-07-01") return "The NDIS Commission register starts in July 2018.";
  if (f.result !== "no_record" && f.result !== "record_found") return "Choose what the search found.";
  if (f.result === "record_found" && f.action_types.length === 0) return "Choose the kind of action you found.";
  if (f.result === "record_found" && !f.details.trim()) return "Say what you found (the order, its date and any conditions).";
  if (f.result === "no_record" && f.action_types.length > 0) return "Clear the action types when nothing was found.";
  if (f.register !== "ndis_act" && f.action_types.some((t) => t !== "banning_order")) return "The aged care register lists banning orders only.";
  if (f.register !== "ndis_act" && f.infringements_checked) return "The infringement notice list is the NDIS Commission's.";
  if (f.details.length > 2000) return "Keep the details under 2,000 characters.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.next_check_due)) return "Choose when to check again.";
  if (f.next_check_due <= f.checked_on) return "The next check must be after this one.";
  if (f.next_check_due > addDays(f.checked_on, 366)) return "Check again within a year.";
  return null;
}
