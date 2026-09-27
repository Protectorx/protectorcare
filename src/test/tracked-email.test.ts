import { describe, it, expect } from "vitest";
import { priorOutcome, trackedEmailKey, emailDeliveryConfigured } from "../../supabase/functions/_shared/tracked-email";

describe("tracked email keys (manual re-send vs automatic dedupe)", () => {
  it("the automatic send uses the base key; a re-send adds its nonce so the #37 dedupe lets it through", () => {
    expect(trackedEmailKey("payslip-abc")).toBe("payslip-abc");
    expect(trackedEmailKey("payslip-abc", null)).toBe("payslip-abc");
    const a = trackedEmailKey("payslip-abc", "n1");
    const b = trackedEmailKey("payslip-abc", "n2");
    expect(a).toBe("payslip-abc:resend:n1");
    expect(a).not.toBe(b);
    expect(a).not.toBe("payslip-abc");
  });

  it("refuses an empty base key", () => {
    expect(() => trackedEmailKey("")).toThrow();
  });

  it("delivery is configured only with both SES credentials", () => {
    const env = (m: Record<string, string>) => ({ get: (k: string) => m[k] });
    expect(emailDeliveryConfigured(env({}))).toBe(false);
    expect(emailDeliveryConfigured(env({ SES_AWS_ACCESS_KEY_ID: "a" }))).toBe(false);
    expect(emailDeliveryConfigured(env({ SES_AWS_ACCESS_KEY_ID: "a", SES_AWS_SECRET_ACCESS_KEY: "b" }))).toBe(true);
  });
});

describe("priorOutcome — what already happened to an email key", () => {
  const row = (message_id: string, status: string, created_at: string) => ({ message_id, status, created_at });

  it("nothing on record → send", () => {
    expect(priorOutcome([])).toEqual({ status: null, messageId: null });
  });

  it("a sent message wins", () => {
    expect(priorOutcome([row("m1", "pending", "2026-09-29T00:00:00Z"), row("m1", "sent", "2026-09-29T00:01:00Z")]))
      .toEqual({ status: "sent", messageId: "m1" });
  });

  it("pending, retrying and rate-limited messages are still in flight", () => {
    expect(priorOutcome([row("m1", "pending", "2026-09-29T00:00:00Z")]).status).toBe("in_flight");
    expect(priorOutcome([row("m1", "pending", "2026-09-29T00:00:00Z"), row("m1", "failed", "2026-09-29T00:02:00Z")]).status).toBe("in_flight");
    expect(priorOutcome([row("m1", "pending", "2026-09-29T00:00:00Z"), row("m1", "rate_limited", "2026-09-29T00:02:00Z")]).status).toBe("in_flight");
  });

  it("a dead-lettered, suppressed or duplicate message is not on its way", () => {
    for (const final of ["dlq", "suppressed", "duplicate", "bounced"]) {
      expect(priorOutcome([row("m1", "pending", "2026-09-29T00:00:00Z"), row("m1", final, "2026-09-29T00:05:00Z")]).status).toBeNull();
    }
  });

  it("on a timestamp tie the non-pending row is the later state", () => {
    expect(priorOutcome([row("m1", "dlq", "2026-09-29T00:00:00Z"), row("m1", "pending", "2026-09-29T00:00:00Z")]).status).toBeNull();
  });
});
