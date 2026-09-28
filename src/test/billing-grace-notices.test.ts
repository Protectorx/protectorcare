import { describe, expect, it } from "vitest";
import { fromServerStatus, graceBannerText, lockedWallText } from "@/lib/trial";
import { smsOutcome } from "../../supabase/functions/_shared/billing-grace-sms";

describe("failed-payment grace: what the app says", () => {
  const graceEnds = "2026-10-07T00:00:00.000Z";

  it("maps the server's grace / lock fields", () => {
    const s = fromServerStatus({ state: "paid", in_grace: true, grace_ends_at: graceEnds, grace_days_left: 4, first_payment_failed: true, activation: "pay_invoice" });
    expect(s?.inGrace).toBe(true);
    expect(s?.graceDaysLeft).toBe(4);
    expect(s?.graceEndsAt?.toISOString()).toBe(graceEnds);
    const locked = fromServerStatus({ state: "expired", payment_locked: true, lock_reason: "payment_failed" });
    expect(locked?.paymentLocked).toBe(true);
    expect(locked?.lockReason).toBe("payment_failed");
    expect(fromServerStatus({ state: "expired", lock_reason: "trial_ended" })?.lockReason).toBe("trial_ended");
    expect(fromServerStatus({ state: "expired", lock_reason: "bogus" })?.lockReason).toBeNull();
  });

  it("a failed FIRST charge is in grace with its own wording", () => {
    const first = fromServerStatus({ state: "paid", in_grace: true, grace_ends_at: graceEnds, grace_days_left: 1, first_payment_failed: true });
    expect(graceBannerText(first)).toMatch(/^The first payment after your free trial didn't go through\. Everything keeps working until .* \(1 day left\)/);
    const renewal = fromServerStatus({ state: "paid", in_grace: true, grace_ends_at: graceEnds, grace_days_left: 6 });
    expect(graceBannerText(renewal)).toMatch(/^Your last payment didn't go through\..*\(6 days left\)/);
  });

  it("no grace banner outside the grace", () => {
    expect(graceBannerText(fromServerStatus({ state: "paid" }))).toBeNull();
    expect(graceBannerText(fromServerStatus({ state: "expired", payment_locked: true, grace_ends_at: graceEnds }))).toBeNull();
    expect(graceBannerText(null)).toBeNull();
  });

  it("the lock wall says why it is locked", () => {
    expect(lockedWallText(fromServerStatus({ state: "expired", payment_locked: true, lock_reason: "payment_failed", first_payment_failed: true })!))
      .toMatch(/first payment after your free trial didn't go through, and the 10-day grace period has ended/);
    expect(lockedWallText(fromServerStatus({ state: "expired", payment_locked: true, lock_reason: "payment_failed" })!))
      .toMatch(/^Your subscription payment didn't go through/);
    expect(lockedWallText(fromServerStatus({ state: "expired", lock_reason: "trial_ended", trial_ends_at: "2026-09-20T00:00:00.000Z" })!))
      .toMatch(/^Your 30-day free trial ended on/);
  });
});

describe("billing-grace-sms: send-sms outcome → notice status", () => {
  it("Twilio accepted = sent (never 'delivered')", () => {
    expect(smsOutcome({ ok: true, status: 200, data: { success: true, status: "queued", sid: "SM1" }, error: null }))
      .toEqual({ status: "sent", detail: "twilio queued SM1" });
    expect(smsOutcome({ ok: true, status: 200, data: { success: true, replayed: true }, error: null }).status).toBe("sent");
  });
  it("an opted-out number is suppressed", () => {
    expect(smsOutcome({ ok: true, status: 200, data: { success: false, skipped: true, reason: "suppressed" }, error: null }).status).toBe("suppressed");
  });
  it("permanent errors fail; transient ones stay pending for a retry", () => {
    expect(smsOutcome({ ok: false, status: 400, data: { error: "invalid_to" }, error: "send-sms returned HTTP 400: invalid_to" }).status).toBe("failed");
    expect(smsOutcome({ ok: false, status: 409, data: { error: "recipient_opted_out_at_twilio" }, error: "x" }).status).toBe("failed");
    const t = smsOutcome({ ok: false, status: 502, data: { error: "send_failed" }, error: "send-sms returned HTTP 502: send_failed" });
    expect(t).toEqual({ status: "pending", detail: "send-sms returned HTTP 502: send_failed" });
    expect(smsOutcome({ ok: false, status: 0, data: null, error: "send-sms call failed: timeout" }).status).toBe("pending");
    expect(smsOutcome({ ok: false, status: 429, data: { error: "rate_limited" }, error: "x" }).status).toBe("pending");
  });
});
