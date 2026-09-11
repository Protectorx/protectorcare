// Cancellation two-rule-set engine — addendum §5 pinned.
//
// The rules are INDEPENDENT: worker-pay follows tenant policy (48h default);
// claimability follows the PAPL short-notice rules (7 CLEAR days DSW / 2 clear
// business days otherwise + three attestable conditions). The gap between them
// — claimable but for the unpaid worker — is surfaced, never silently absorbed.
import { describe, expect, it } from "vitest";
import {
  clearBusinessDaysBetween, clearDaysBetween, evaluateCancellation,
  type CancellationInput,
} from "@/lib/cancellation-engine";

const base = (over: Partial<CancellationInput>): CancellationInput => ({
  cancelledAt: "2026-09-07T09:00:00",
  shiftDate: "2026-09-17",
  startTime: "09:00",
  deliveredByDsw: true,
  workerPayWindowHours: 48,
  conditions: { couldNotRefill: true, workerHadToBePaid: true, termInServiceAgreement: true },
  rosteredHours: 3,
  unitPrice: 73.58,
  ...over,
});

describe("clear-day arithmetic", () => {
  it("clear days are STRICTLY between — Mon cancel for Thu shift = 2", () => {
    expect(clearDaysBetween("2026-09-07T15:00:00", "2026-09-10")).toBe(2);
  });
  it("same-day cancellation = 0 clear days", () => {
    expect(clearDaysBetween("2026-09-10T06:00:00", "2026-09-10")).toBe(0);
  });
  it("business days skip the weekend — Fri cancel for Wed shift = 2 (Mon, Tue)", () => {
    expect(clearBusinessDaysBetween("2026-09-11T10:00:00", "2026-09-16")).toBe(2);
  });
});

describe("evaluateCancellation — the four outcomes", () => {
  it("inside 48h: worker paid AND claimable (rules align)", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-17T08:00:00", shiftDate: "2026-09-18", startTime: "09:00",
    }));
    expect(r.workerPay.payable).toBe(true);
    expect(r.claim.shortNotice).toBe(true);
    expect(r.claim.claimable).toBe(true);
    expect(r.outcome).toBe("payable_and_claimable");
  });

  it("THE GAP: 3 days' notice under a 48h policy — claimable but for the unpaid worker", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-14T09:00:00", shiftDate: "2026-09-18", startTime: "09:00",
      conditions: { couldNotRefill: true, workerHadToBePaid: false, termInServiceAgreement: true },
    }));
    expect(r.workerPay.payable).toBe(false);   // 96h > 48h policy
    expect(r.claim.shortNotice).toBe(true);    // 3 clear days < 7
    expect(r.claim.claimable).toBe(false);     // workerHadToBePaid failed
    expect(r.gap).toBe(true);
    expect(r.outcome).toBe("gap_absorbed");
    expect(r.revenueBasis).toBeCloseTo(3 * 73.58, 2);
  });

  it("paying the worker in the gap window makes the claim stand", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-14T09:00:00", shiftDate: "2026-09-18", startTime: "09:00",
      conditions: { couldNotRefill: true, workerHadToBePaid: true, termInServiceAgreement: true },
    }));
    expect(r.claim.claimable).toBe(true);
    expect(r.gap).toBe(false);
  });

  it("8+ clear days for DSW: not short notice, nothing claimable — a normal cancellation", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-01T09:00:00", shiftDate: "2026-09-17",
    }));
    expect(r.claim.shortNotice).toBe(false);
    expect(r.outcome).toBe("not_claimable");
  });

  it("non-DSW supports use the 2-clear-BUSINESS-day rule", () => {
    // Cancel Friday for Monday: 0 business days between → short notice.
    const r = evaluateCancellation(base({
      deliveredByDsw: false,
      cancelledAt: "2026-09-11T10:00:00", shiftDate: "2026-09-14", startTime: "09:00",
    }));
    expect(r.claim.rule).toBe("2_clear_business_days");
    expect(r.claim.shortNotice).toBe(true);
    // Same span for DSW would also be short notice, but a 5-business-day span is not:
    const far = evaluateCancellation(base({
      deliveredByDsw: false,
      cancelledAt: "2026-09-07T10:00:00", shiftDate: "2026-09-15", startTime: "09:00",
    }));
    expect(far.claim.shortNotice).toBe(false);
  });

  it("a failed attestation lists exactly what is missing", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-17T08:00:00", shiftDate: "2026-09-18",
      conditions: { couldNotRefill: false, workerHadToBePaid: true, termInServiceAgreement: false },
    }));
    expect(r.claim.claimable).toBe(false);
    expect(r.claim.missingConditions.sort()).toEqual(["couldNotRefill", "termInServiceAgreement"]);
    expect(r.gap).toBe(false); // refillable slots are not the gap — they are just not claimable
  });

  it("pay-item hours carry the SCHADS 2h minimum engagement", () => {
    const r = evaluateCancellation(base({ rosteredHours: 1.5 }));
    expect(r.payItemHours).toBe(2);
    expect(evaluateCancellation(base({ rosteredHours: 4 })).payItemHours).toBe(4);
  });

  it("claimable but not payable (worker paid outside policy) is labelled honestly", () => {
    // The operator attests the worker WAS paid even though policy said not
    // payable — the claim stands, and the outcome must never read
    // "not_claimable" while a CANC claim is being drafted.
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-14T09:00:00", shiftDate: "2026-09-18", startTime: "09:00",
      conditions: { couldNotRefill: true, workerHadToBePaid: true, termInServiceAgreement: true },
    }));
    expect(r.workerPay.payable).toBe(false);
    expect(r.claim.claimable).toBe(true);
    expect(r.outcome).toBe("claimable_not_payable");
  });

  it("notice is compared unrounded — 47.97h is inside a 48h window", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-16T09:02:00", shiftDate: "2026-09-18", startTime: "09:00",
    }));
    expect(r.workerPay.payable).toBe(true); // 47.97h < 48, despite displaying 48.0
    expect(r.noticeHours).toBe(48);
  });

  it("a wider worker-pay policy (7-day) closes the gap window entirely", () => {
    const r = evaluateCancellation(base({
      workerPayWindowHours: 7 * 24,
      cancelledAt: "2026-09-14T09:00:00", shiftDate: "2026-09-18", startTime: "09:00",
    }));
    expect(r.workerPay.payable).toBe(true);
    expect(r.outcome).toBe("payable_and_claimable");
  });
});

describe("database-shaped HH:MM:SS times", () => {
  // Regression: ISSUE-001 — client_shifts.start_time comes back from postgres
  // as "09:00:00"; the engine appended ":00" and built an invalid timestamp,
  // so noticeHours was NaN and EVERY cancellation evaluated "not payable"
  // (NaN < window is false) — workers silently lost cancellation pay.
  // Found by /qa on 2026-09-11.
  // Report: .gstack/qa-reports/qa-report-localhost-2026-09-11.md
  it("a 25h-notice cancellation with HH:MM:SS start_time is payable, not NaN", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-17T08:00:00", shiftDate: "2026-09-18", startTime: "09:00:00",
    }));
    expect(Number.isNaN(r.noticeHours)).toBe(false);
    expect(r.noticeHours).toBeCloseTo(25, 1);
    expect(r.workerPay.payable).toBe(true);
  });

  it("HH:MM:SS and HH:MM inputs evaluate identically", () => {
    const a = evaluateCancellation(base({ startTime: "09:00" }));
    const b = evaluateCancellation(base({ startTime: "09:00:00" }));
    expect(b.noticeHours).toBe(a.noticeHours);
    expect(b.outcome).toBe(a.outcome);
  });
});

describe("zero-length shifts never trigger the min-engagement floor", () => {
  // Regression: final-audit finding — a degenerate start==end shift produced a
  // 2h pay item via the floor even though the dialog valued the shift at 0h.
  it("rosteredHours 0 yields a 0h pay item, not the 2h floor", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-17T08:00:00", shiftDate: "2026-09-18", rosteredHours: 0,
    }));
    expect(r.payItemHours).toBe(0);
  });
  it("a real 1h engagement still floors to the 2h minimum", () => {
    const r = evaluateCancellation(base({
      cancelledAt: "2026-09-17T08:00:00", shiftDate: "2026-09-18", rosteredHours: 1,
    }));
    expect(r.payItemHours).toBe(2);
  });
});
