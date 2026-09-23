import { describe, it, expect } from "vitest";
import { trialStatus, isTrialPathAllowed, fromServerStatus, TRIAL_DAYS } from "@/lib/trial";

const NOW = new Date("2026-09-23T12:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();

describe("30-day trial rule", () => {
  it("is a 30-day trial", () => {
    expect(TRIAL_DAYS).toBe(30);
  });

  it("counts days left, rounding up, while the trial runs", () => {
    const s = trialStatus({ trial_ends_at: days(29.2), plan: "starter" }, false, NOW);
    expect(s.state).toBe("trial");
    expect(s.daysLeft).toBe(30);
    expect(trialStatus({ trial_ends_at: days(0.1), plan: "free" }, false, NOW).daysLeft).toBe(1);
  });

  it("expires the moment the clock passes, with zero days left", () => {
    const s = trialStatus({ trial_ends_at: days(-0.01), plan: "professional" }, false, NOW);
    expect(s.state).toBe("expired");
    expect(s.daysLeft).toBe(0);
  });

  it("a live Stripe subscription always wins, even after the clock", () => {
    expect(trialStatus({ trial_ends_at: days(-40), plan: "business" }, true, NOW).state).toBe("paid");
  });

  it("exempts the platform tenant, Enterprise, and tenants with no clock", () => {
    expect(trialStatus({ trial_ends_at: days(-40), plan: "free", is_platform: true }, false, NOW).state).toBe("exempt");
    expect(trialStatus({ trial_ends_at: days(-40), plan: "enterprise" }, false, NOW).state).toBe("exempt");
    expect(trialStatus({ trial_ends_at: null, plan: "starter" }, false, NOW).state).toBe("exempt");
    expect(trialStatus(null, false, NOW).state).toBe("exempt");
  });

  it("only the paywall and MFA stay reachable after expiry", () => {
    expect(isTrialPathAllowed("/settings/subscription")).toBe(true);
    expect(isTrialPathAllowed("/settings/subscription?checkout=success")).toBe(true);
    expect(isTrialPathAllowed("/mfa")).toBe(true);
    expect(isTrialPathAllowed("/dashboard")).toBe(false);
    expect(isTrialPathAllowed("/settings")).toBe(false);
    expect(isTrialPathAllowed("/settings/subscriptions-x")).toBe(false);
  });

  it("prefers the server verdict and maps its shape", () => {
    const s = fromServerStatus({ state: "expired", trial_ends_at: days(-1), days_left: 0 });
    expect(s?.state).toBe("expired");
    expect(fromServerStatus({ state: "weird" })?.state).toBe("exempt");
    expect(fromServerStatus(null)).toBeNull();
  });
});
