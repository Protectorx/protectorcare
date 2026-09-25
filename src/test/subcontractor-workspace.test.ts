import { describe, expect, it } from "vitest";
import { agreedService, groupClaimsByMonth, shiftHours, type SubClaim, type SubShift } from "@/hooks/use-subcontractor-workspace";

const shift = (o: Partial<SubShift>): SubShift => ({
  id: "s", client_id: "c1", employee_id: null, shift_date: "2026-08-12", start_time: "08:00", end_time: "10:00",
  status: "completed", service_type: null, ndis_support_item_number: null, segment: "ndis",
  is_recurring: false, recurrence_pattern: null, ...o,
});

const claim = (o: Partial<SubClaim>): SubClaim => ({
  id: "k", participant_name: "Margaret Hale", shift_date: "2026-08-12", hours: 2, service_type: null,
  status: "pending_review", gross_amount: null, remittance_amount: null, remittance_status: null,
  created_at: "2026-08-12T10:00:00Z", ...o,
});

describe("shiftHours", () => {
  it("measures a same-day visit", () => expect(shiftHours("08:04", "10:02")).toBe(1.97));
  it("wraps past midnight", () => expect(shiftHours("22:00", "01:00")).toBe(3));
  it("is null without both times", () => expect(shiftHours(null, "10:00")).toBeNull());
});

describe("agreedService", () => {
  it("takes the client's most recent shift that carries a service", () => {
    const s = agreedService([
      shift({ shift_date: "2026-07-01", service_type: "old" }),
      shift({ shift_date: "2026-08-01", service_type: "garden", end_time: "11:00" }),
      shift({ shift_date: "2026-08-20" }),
      shift({ client_id: "c2", shift_date: "2026-09-01", service_type: "other" }),
    ], "c1");
    expect(s).toEqual({ service_type: "garden", ndis_support_item_number: null, hours: 3 });
  });
  it("returns null when no scope is on record", () => expect(agreedService([shift({})], "c1")).toBeNull());
});

describe("groupClaimsByMonth", () => {
  it("rolls visits up per service month, newest first, using server amounts", () => {
    const m = groupClaimsByMonth([
      claim({ id: "a", shift_date: "2026-07-07", status: "authorized", gross_amount: 162, remittance_amount: 132.84, remittance_status: "paid" }),
      claim({ id: "b", shift_date: "2026-07-20", status: "authorized", gross_amount: 162, remittance_amount: 132.84, remittance_status: "paid" }),
      claim({ id: "c", shift_date: "2026-08-12" }),
    ]);
    expect(m.map((x) => x.key)).toEqual(["2026-08", "2026-07"]);
    expect(m[0]).toMatchObject({ lines: 1, staged: 1, value: null, received: null, paid: false });
    expect(m[1]).toMatchObject({ lines: 2, staged: 0, value: 324, paid: true });
    expect(m[1].received).toBeCloseTo(265.68);
  });
  it("treats a month of only rejected visits as settled", () => {
    const [m] = groupClaimsByMonth([claim({ status: "rejected" })]);
    expect(m).toMatchObject({ rejected: 1, paid: true });
  });
});
