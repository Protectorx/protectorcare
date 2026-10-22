// Billing runs by funding type (pure helpers for the Billing Ops tab and its tests).

export type RunType = "ndia_claim" | "plan_managed_invoices" | "self_managed_invoices" | "aged_care_statements";
export type RunStatus = "queued" | "sent" | "completed" | "exceptions" | "cancelled";
export type Route = "ndia_managed" | "plan_managed" | "self_managed" | "aged_care" | "other";

export const RUN_TYPES: { type: RunType; label: string; route: Route; cadence: "week" | "month"; where: string | null; whereLabel: string }[] = [
  { type: "ndia_claim", label: "NDIA bulk claim", route: "ndia_managed", cadence: "week", where: "/client-management?tab=ndis_claims", whereLabel: "Claims" },
  // Plan- and self-managed shifts become invoices on Finance → From Shifts (bill_selected_shifts).
  { type: "plan_managed_invoices", label: "Plan-managed invoices", route: "plan_managed", cadence: "week", where: "/finance?tab=shifts", whereLabel: "From Shifts" },
  { type: "self_managed_invoices", label: "Self-managed invoices", route: "self_managed", cadence: "week", where: "/finance?tab=shifts", whereLabel: "From Shifts" },
  { type: "aged_care_statements", label: "Aged-care statements", route: "aged_care", cadence: "month", where: "/client-management?tab=aged_care_claims", whereLabel: "SaH claims" },
];

export const ROUTE_LABEL: Record<Route, string> = {
  ndia_managed: "NDIA-managed", plan_managed: "Plan-managed", self_managed: "Self-managed",
  aged_care: "Aged care", other: "Other",
};

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: "Queued", sent: "Sent", completed: "Completed", exceptions: "Exceptions", cancelled: "Cancelled",
};

/** Next statuses a run can move to. */
export function nextStatuses(s: RunStatus): RunStatus[] {
  switch (s) {
    case "queued": return ["sent", "cancelled"];
    case "sent": return ["completed", "exceptions"];
    case "exceptions": return ["sent", "completed"];
    default: return [];
  }
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Default period: last full week (Mon–Sun) or last full month, relative to `today`. */
export function defaultPeriod(cadence: "week" | "month", today = new Date()): { from: string; to: string } {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (cadence === "month") {
    const from = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    const to = new Date(t.getFullYear(), t.getMonth(), 0);
    return { from: iso(from), to: iso(to) };
  }
  const dow = (t.getDay() + 6) % 7; // Mon = 0
  const thisMonday = new Date(t); thisMonday.setDate(t.getDate() - dow);
  const from = new Date(thisMonday); from.setDate(thisMonday.getDate() - 7);
  const to = new Date(thisMonday); to.setDate(thisMonday.getDate() - 1);
  return { from: iso(from), to: iso(to) };
}

const ERRORS: Record<string, string> = {
  nothing_to_bill: "Nothing ready to bill for that period.",
  period_in_future: "The period can’t end in the future.",
  invalid_period: "Check the period dates.",
  only_queued_can_be_cancelled: "Only a queued run can be cancelled.",
  run_closed: "This run is closed.",
  not_authorised: "Only managers can run billing.",
  read_only: "Your access is read-only.",
};
export function billingError(msg?: string): string {
  const m = (msg ?? "").trim();
  return ERRORS[m] ?? (m || "Something went wrong.");
}
