// 30-day trial rule (2026-09-23). The server truth is public.tenant_trial_status(); this mirrors it
// for the client so the gate can render from the tenant row before the RPC answers, and so the
// rule is unit-testable. Keep the two in lockstep.

export type TrialState = "paid" | "exempt" | "trial" | "expired";

export const TRIAL_DAYS = 30;

/** Routes still reachable once the trial has expired (the paywall itself, MFA, sign-out). */
export const TRIAL_EXPIRED_ALLOWED_PATHS = ["/settings/subscription", "/mfa"];

export interface TrialInput {
  trial_ends_at?: string | null;
  trial_expired_at?: string | null;
  plan?: string | null;
  is_platform?: boolean | null;
}

export interface TrialStatus {
  state: TrialState;
  endsAt: Date | null;
  daysLeft: number;
  /** A renewal payment failed: access continues until graceEndsAt while Stripe retries. */
  graceEndsAt?: Date | null;
  /** Stripe trial with a payment method on file (state 'paid'): first charge on firstChargeAt. */
  stripeTrialing?: boolean;
  firstChargeAt?: Date | null;
  /** The first charge after the trial failed: locked (no grace) until it is paid. */
  firstPaymentFailed?: boolean;
  /** How an admin activates when locked: pay the open invoice, or start Stripe Checkout. */
  activation?: "checkout" | "pay_invoice";
}

export function trialStatus(t: TrialInput | null | undefined, hasPaidSubscription: boolean, now: Date = new Date()): TrialStatus {
  const endsAt = t?.trial_ends_at ? new Date(t.trial_ends_at) : null;
  const daysLeft = endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / 86_400_000)) : 0;
  if (hasPaidSubscription) return { state: "paid", endsAt, daysLeft };
  if (!t || t.is_platform || t.plan === "enterprise" || !endsAt || Number.isNaN(endsAt.getTime())) {
    return { state: "exempt", endsAt: null, daysLeft: 0 };
  }
  if (endsAt.getTime() < now.getTime()) return { state: "expired", endsAt, daysLeft: 0 };
  return { state: "trial", endsAt, daysLeft };
}

export function isTrialPathAllowed(pathname: string): boolean {
  // Tolerate a full path with query/hash (Stripe returns to /settings/subscription?checkout=…).
  const path = pathname.split(/[?#]/)[0];
  return TRIAL_EXPIRED_ALLOWED_PATHS.some((p) => path === p || path.startsWith(p + "/"));
}

/** Server RPC payload → the same shape, so callers can prefer the server answer when present. */
export interface ServerTrialStatus {
  state?: string; trial_ends_at?: string | null; days_left?: number; grace_ends_at?: string | null;
  stripe_trialing?: boolean; first_charge_at?: string | null; first_payment_failed?: boolean; activation?: string | null;
}

export function fromServerStatus(s: ServerTrialStatus | null | undefined): TrialStatus | null {
  if (!s || !s.state) return null;
  const state = (["paid", "exempt", "trial", "expired"] as const).includes(s.state as TrialState) ? (s.state as TrialState) : "exempt";
  return {
    state,
    endsAt: s.trial_ends_at ? new Date(s.trial_ends_at) : null,
    daysLeft: Number(s.days_left ?? 0),
    graceEndsAt: s.grace_ends_at ? new Date(s.grace_ends_at) : null,
    stripeTrialing: s.stripe_trialing === true,
    firstChargeAt: s.first_charge_at ? new Date(s.first_charge_at) : null,
    firstPaymentFailed: s.first_payment_failed === true,
    activation: s.activation === "pay_invoice" ? "pay_invoice" : "checkout",
  };
}

/** The line the app shows while a trial runs (card-less or Stripe-trialing), or null. */
export function trialBannerText(s: TrialStatus | null | undefined): string | null {
  if (!s) return null;
  const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  const date = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-AU") : "");
  if (s.state === "trial") {
    return `Free trial: ${days(s.daysLeft)} left${s.endsAt ? ` (ends ${date(s.endsAt)})` : ""}.`;
  }
  if (s.state === "paid" && s.stripeTrialing) {
    const on = s.firstChargeAt ?? s.endsAt;
    return `Free trial: ${days(s.daysLeft)} left. Your subscription starts${on ? ` on ${date(on)}` : " when the trial ends"} — the card on file is charged then.`;
  }
  return null;
}
