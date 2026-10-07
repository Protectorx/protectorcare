// PRTCAS → Tenant billing: classify each tenant's billing lifecycle from tenant_trial_status()
// (the same JSON that drives the tenant's own banners). Pure; unit-tested.

export type TrialStatus = {
  state: "trial" | "expired" | "paid" | "exempt";
  lock_reason: "trial_ended" | "payment_failed" | null;
  payment_locked: boolean; in_grace: boolean;
  trial_ends_at: string | null; days_left: number | null;
  grace_ends_at: string | null; grace_days_left: number | null;
  stripe_status: string | null; stripe_trialing: boolean; first_paid_at: string | null;
};

export type TenantBillingRow = {
  tenant_id: string; tenant_name: string; plan: string; is_platform: boolean; created_at: string;
  billing: TrialStatus; subscription_status: string | null; billing_cycle: string | null; stripe_linked: boolean;
  pending_plan_code: string | null; pending_plan_effective_at: string | null; current_period_end: string | null;
  billable_workers: number; seats_synced_at: string | null;
};

export type Lifecycle = "trial" | "trial_ending" | "grace" | "locked" | "trial_ended" | "paid" | "exempt";

export const LIFECYCLE_LABEL: Record<Lifecycle, string> = {
  trial: "In trial", trial_ending: "Trial ends ≤ 7 days", grace: "Payment grace", locked: "Locked — payment failed",
  trial_ended: "Trial ended — not activated", paid: "Paying", exempt: "Exempt",
};

export function lifecycle(b: TrialStatus): Lifecycle {
  if (b.state === "paid") return b.in_grace ? "grace" : "paid";
  if (b.state === "exempt") return "exempt";
  if (b.state === "expired") return b.lock_reason === "payment_failed" || b.payment_locked ? "locked" : "trial_ended";
  return (b.days_left ?? 99) <= 7 ? "trial_ending" : "trial";
}

export function lifecycleDetail(b: TrialStatus): string {
  const d = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-AU") : "—");
  switch (lifecycle(b)) {
    case "trial": case "trial_ending": return `${b.days_left ?? "?"} day${b.days_left === 1 ? "" : "s"} left · ends ${d(b.trial_ends_at)}`;
    case "grace": return `${b.grace_days_left ?? "?"} day${b.grace_days_left === 1 ? "" : "s"} of grace left · locks ${d(b.grace_ends_at)}`;
    case "locked": return `Stripe ${b.stripe_status ?? "—"} · workspace locked until paid`;
    case "trial_ended": return `Ended ${d(b.trial_ends_at)} · no paid plan`;
    case "paid": return b.stripe_trialing ? `Card on file · first charge ${d(b.trial_ends_at)}` : `Stripe ${b.stripe_status ?? "—"}`;
    default: return "Platform or enterprise agreement";
  }
}
