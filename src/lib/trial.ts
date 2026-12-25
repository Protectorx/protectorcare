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
  /** A payment failed (the first charge after the trial or a renewal): access continues until
   *  graceEndsAt (10 days from the first failure) while Stripe retries. */
  graceEndsAt?: Date | null;
  /** Inside that 10-day grace right now (state is still 'paid'). */
  inGrace?: boolean;
  graceDaysLeft?: number | null;
  /** Locked because a payment failed and the grace ran out (or Stripe cancelled after the failure). */
  paymentLocked?: boolean;
  /** Why the account is locked: the trial ended without activation, or a payment failed. */
  lockReason?: "trial_ended" | "payment_failed" | null;
  /** Stripe trial with a payment method on file (state 'paid'): first charge on firstChargeAt. */
  stripeTrialing?: boolean;
  firstChargeAt?: Date | null;
  /** The failing charge is the first one after the trial (it gets the same 10-day grace). */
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
  in_grace?: boolean; grace_days_left?: number | null; payment_locked?: boolean; lock_reason?: string | null;
}

export function fromServerStatus(s: ServerTrialStatus | null | undefined): TrialStatus | null {
  if (!s || !s.state) return null;
  const state = (["paid", "exempt", "trial", "expired"] as const).includes(s.state as TrialState) ? (s.state as TrialState) : "exempt";
  return {
    state,
    endsAt: s.trial_ends_at ? new Date(s.trial_ends_at) : null,
    daysLeft: Number(s.days_left ?? 0),
    graceEndsAt: s.grace_ends_at ? new Date(s.grace_ends_at) : null,
    inGrace: s.in_grace === true,
    graceDaysLeft: s.grace_days_left ?? null,
    paymentLocked: s.payment_locked === true,
    lockReason: s.lock_reason === "payment_failed" ? "payment_failed" : s.lock_reason === "trial_ended" ? "trial_ended" : null,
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

/** The line shown while a failed payment is inside its 10-day grace, or null. */
export function graceBannerText(s: TrialStatus | null | undefined): string | null {
  if (!s || s.state !== "paid" || !s.inGrace || !s.graceEndsAt) return null;
  const until = s.graceEndsAt.toLocaleDateString("en-AU");
  const left = s.graceDaysLeft != null ? ` (${s.graceDaysLeft} day${s.graceDaysLeft === 1 ? "" : "s"} left)` : "";
  return s.firstPaymentFailed
    ? `The first payment after your free trial didn't go through. Everything keeps working until ${until}${left} while we retry; after that your records become read-only, and they are deleted 30 days later unless it is paid.`
    : `Your last payment didn't go through. Everything keeps working until ${until}${left} while we retry; after that your records become read-only, and they are deleted 30 days later unless it is paid.`;
}

/** Why the "Activate your subscription" wall is showing. */
export function lockedWallText(s: TrialStatus): string {
  if (s.lockReason === "payment_failed" || s.paymentLocked) {
    return s.firstPaymentFailed
      ? "The first payment after your free trial didn't go through, and the 10-day grace period has ended. "
      : "Your subscription payment didn't go through, and the 10-day grace period has ended. ";
  }
  return `Your 30-day free trial ended${s.endsAt ? ` on ${s.endsAt.toLocaleDateString("en-AU")}` : ""}. `;
}

// ── After expiry (SEC6, owner decision 25 Dec 2026) ─────────────────────────────────────────────────────────────
// An expired organisation keeps read-only access and export for 30 days (its window); then all access stops and its
// data and files are deleted unless it renews. Server truth: public.tenant_lapse_status() (the database enforces it;
// this only decides what the app shows).

export type LapseAccess = "open" | "read_only" | "closed";

export interface LapseStatus {
  access: LapseAccess;
  /** When access stops (the end of the last read-only day); null until the window has been recorded. */
  closesAt: Date | null;
  /** The last read-only day as the organisation's notices give it (its own time zone), e.g. "24 Jan 2027". */
  lastDay?: string | null;
  windowDays: number;
}

export interface ServerLapseStatus {
  access?: string | null; closes_at?: string | null; window_opened_at?: string | null; window_days?: number | null;
  last_day?: string | null;
}

export function fromServerLapse(s: ServerLapseStatus | null | undefined): LapseStatus | null {
  if (!s || !s.access) return null;
  const access: LapseAccess = s.access === "read_only" ? "read_only" : s.access === "closed" ? "closed" : "open";
  const closesAt = s.closes_at ? new Date(s.closes_at) : null;
  return {
    access,
    closesAt: closesAt && !Number.isNaN(closesAt.getTime()) ? closesAt : null,
    lastDay: s.last_day ?? null,
    windowDays: Number(s.window_days ?? 30) || 30,
  };
}

/** The last day records can be read: the day before access stops (the window ends at midnight). */
export function lapseLastDay(closesAt: Date): Date {
  return new Date(closesAt.getTime() - 1000);
}

/** The last read-only day as text: the server's, in the organisation's time zone, else the browser's reading. */
export function lapseLastDayText(l: LapseStatus): string | null {
  if (l.lastDay) return l.lastDay;
  return l.closesAt ? lapseLastDay(l.closesAt).toLocaleDateString("en-AU") : null;
}

/** The banner while the organisation is read-only. */
export function readOnlyBannerText(l: LapseStatus, isAdmin: boolean): string {
  const last = lapseLastDayText(l);
  const until = last ? `until the end of ${last}` : `for ${l.windowDays} days`;
  return isAdmin
    ? `Your organisation's subscription has ended, so its records are read-only ${until}: you can view everything and download it all (Download all your data, Download your files; this needs your second factor), but nothing can be created or changed. After that, access stops, and your organisation's data and files will be deleted unless you renew. Renew to keep everything and carry on.`
    : `Your organisation's subscription has ended, so its records are read-only ${until}: you can view them, but nothing can be created or changed. After that, access stops, and your organisation's data and files will be deleted unless your organisation renews. Ask your organisation's admin to renew, or to download what you need.`;
}

/** The wall once the read-only window has ended. */
export function closedWallText(l: LapseStatus, isAdmin: boolean): string {
  const last = lapseLastDayText(l);
  const ended = last ? ` on ${last}` : "";
  const what = `The read-only period for your organisation's records ended${ended}, and its data and files are due to be deleted.`;
  return isAdmin
    ? `${what} Renew now to restore everything before that happens.`
    : `${what} Ask your organisation's admin to renew now.`;
}
