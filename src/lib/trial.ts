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
export interface ServerTrialStatus { state?: string; trial_ends_at?: string | null; days_left?: number; grace_ends_at?: string | null }

export function fromServerStatus(s: ServerTrialStatus | null | undefined): TrialStatus | null {
  if (!s || !s.state) return null;
  const state = (["paid", "exempt", "trial", "expired"] as const).includes(s.state as TrialState) ? (s.state as TrialState) : "exempt";
  return {
    state,
    endsAt: s.trial_ends_at ? new Date(s.trial_ends_at) : null,
    daysLeft: Number(s.days_left ?? 0),
    graceEndsAt: s.grace_ends_at ? new Date(s.grace_ends_at) : null,
  };
}
