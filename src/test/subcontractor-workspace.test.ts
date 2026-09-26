import { describe, expect, it } from "vitest";
import {
  agreedService, bookingService, docHealth, invoiceLine, invoiceState, invoiceTitle, messageWhen, nextVisitDate, onboardProblems, parseLatLng,
  scopeLabel, shiftHours, subNavBadges, threadFrom,
  type OnboardDraft, type SubClientScope, type SubInvoice, type SubShift, type SubVisit,
} from "@/hooks/use-subcontractor-workspace";

const shift = (o: Partial<SubShift>): SubShift => ({
  id: "s", client_id: "c1", employee_id: null, shift_date: "2026-08-12", start_time: "08:00", end_time: "10:00",
  status: "completed", service_type: null, ndis_support_item_number: null, segment: "ndis",
  is_recurring: false, recurrence_pattern: null, ...o,
});

const inv = (o: Partial<SubInvoice>): SubInvoice => ({
  id: "i", invoice_number: "INV-SC-118", period_month: "2026-08-01", status: "draft", lines: 2, billable_lines: 2,
  unverified_lines: 0, in_review: 0, authorised: 0, rejected: 0, paid_lines: 0, value: 324, retained: 58.32, receive: 265.68,
  value_is_estimate: true, unpriced_lines: 0, submitted_at: null, paid_at: null, paid_amount: null, ...o,
});

const visit = (o: Partial<SubVisit>): SubVisit => ({
  shift_id: "s", checked_in_at: null, checked_out_at: null, geofence: "verified", claim_status: "draft",
  invoice_number: "INV-SC-118", invoice_status: "draft", amount: 162, amount_is_estimate: true, ...o,
});

const fmt = (n: number | null) => (n == null ? "—" : `$${n.toFixed(2)}`);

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

describe("invoiceState", () => {
  it("offers Submit on a draft with verified visits", () =>
    expect(invoiceState(inv({}))).toEqual({ label: "Draft — auto-built", tone: "outline", canSubmit: true }));
  it("holds a draft whose visits have no verified check-in", () =>
    expect(invoiceState(inv({ billable_lines: 0, unverified_lines: 2 }))).toMatchObject({ label: "Held — no verified check-in", canSubmit: false }));
  it("is with PRTCAS once submitted", () =>
    expect(invoiceState(inv({ status: "submitted", in_review: 2 })).label).toBe("Submitted to PRTCAS"));
  it("shows the paid date", () =>
    expect(invoiceState(inv({ status: "submitted", paid_at: "2026-07-31T02:00:00Z", paid_lines: 2 })).label).toBe("Paid 31 Jul"));
  it("waits for remittance after approval", () =>
    expect(invoiceState(inv({ status: "submitted", authorised: 2 })).label).toBe("Approved — remittance pending"));
  it("reports a fully rejected invoice", () =>
    expect(invoiceState(inv({ status: "submitted", billable_lines: 0, rejected: 2 })).label).toBe("Rejected by PRTCAS"));
});

describe("invoiceTitle", () => {
  it("names the month and marks drafts", () => expect(invoiceTitle(inv({}))).toBe("INV-SC-118 · Aug (draft from shifts)"));
  it("drops the draft note once submitted", () => expect(invoiceTitle(inv({ status: "submitted", period_month: "2026-07-01" }))).toBe("INV-SC-118 · Jul"));
});

describe("invoiceLine", () => {
  it("links a verified visit to its invoice", () => expect(invoiceLine("completed", visit({}), false, fmt)).toBe("$162.00 → INV-SC-118"));
  it("marks a paid invoice", () => expect(invoiceLine("completed", visit({ invoice_status: "submitted" }), true, fmt)).toBe("$162.00 → INV-SC-118 (paid)"));
  it("never bills an unverified visit", () =>
    expect(invoiceLine("completed", visit({ geofence: "outside" }), false, fmt)).toBe("Not billable — no geofence-verified check-in"));
  it("bills on completion for a booked visit", () => expect(invoiceLine("scheduled", undefined, false, fmt)).toBe("Will bill on completion"));
  it("shows a rejection", () => expect(invoiceLine("completed", visit({ claim_status: "rejected" }), false, fmt)).toBe("Rejected by PRTCAS · INV-SC-118"));
});

describe("subNavBadges", () => {
  it("counts only what needs action", () => {
    const b = subNavBadges({
      today: "2026-08-20",
      shifts: [shift({ status: "scheduled", shift_date: "2026-08-26" }), shift({ status: "scheduled", shift_date: "2026-08-26", employee_id: "w" }), shift({ status: "scheduled", shift_date: "2026-08-01" })],
      offers: [{ offer_status: "offered" }, { offer_status: "offered" }, { offer_status: "declined" }],
      docs: [{ label: "46 days — renew soon", tone: "accent", daysLeft: 46 }, { label: "Current", tone: "neutral", daysLeft: 200 }],
      invoices: [inv({}), inv({ status: "submitted", in_review: 2 })],
      workers: [
        { id: "a", full_name: "A", position: null, screening: "current", screening_expiry: null, check_number: null, user_id: null },
        { id: "b", full_name: "B", position: null, screening: "pending", screening_expiry: null, check_number: null, user_id: null },
      ],
      threads: [
        { id: "t1", from_name: "PRTCAS operations", from_kind: "prtcas", last_message: "x", last_at: "", unread: 1, awaiting_reply: true },
        { id: "t2", from_name: "Sam", from_kind: "worker", last_message: "y", last_at: "", unread: 0, awaiting_reply: false },
      ],
    });
    expect(b).toEqual({ "sub-shifts": 1, "sub-jobs": 2, "sub-compliance": 1, "sub-invoices": 1, "sub-workers": 1, "sub-messages": 1 });
  });
});

describe("messages", () => {
  it("labels who a thread is with", () => {
    expect(threadFrom({ from_name: "Margaret Hale", from_kind: "client" })).toBe("Margaret Hale (client)");
    expect(threadFrom({ from_name: "PRTCAS operations", from_kind: "prtcas" })).toBe("PRTCAS operations");
  });
  it("says when, relative to now", () => {
    const now = new Date(2026, 7, 21, 15, 0);
    expect(messageWhen(new Date(2026, 7, 21, 9, 12).toISOString(), now)).toBe("Today 09:12");
    expect(messageWhen(new Date(2026, 7, 20, 18, 0).toISOString(), now)).toBe("Yesterday");
    expect(messageWhen(new Date(2026, 7, 3, 9, 0).toISOString(), now)).toBe("3 Aug");
  });
});

describe("onboardProblems", () => {
  const d: OnboardDraft = { name: "Robert Ellis", funding: "ndis", fundingDetail: "", service: "Lawns", schedule: "", email: "", phone: "", dob: "", address: "", notes: "" };
  it("accepts the minimum", () => expect(onboardProblems(d)).toEqual([]));
  it("needs a name, funding and service", () =>
    expect(onboardProblems({ ...d, name: "", funding: "", service: "" })).toHaveLength(3));
  it("checks the email", () => expect(onboardProblems({ ...d, email: "not-an-email" })).toEqual(["The email address doesn’t look right."]));
});

describe("docHealth", () => {
  const today = "2026-08-15";
  const doc = (o: Partial<{ status: string; expires_at: string | null; file_path: string | null }>) =>
    ({ status: "verified", expires_at: null, file_path: "e/x.pdf", ...o });
  it("flags a missing document", () => expect(docHealth(undefined, today).label).toBe("Missing"));
  it("counts down inside the 90-day reminder window", () =>
    expect(docHealth(doc({ expires_at: "2026-09-30" }), today)).toMatchObject({ label: "46 days — renew soon", tone: "accent", daysLeft: 46 }));
  it("is current outside the window", () => expect(docHealth(doc({ expires_at: "2027-02-14" }), today).label).toBe("Current"));
  it("blocks delivery once expired, even if verified", () =>
    expect(docHealth(doc({ expires_at: "2026-08-01" }), today).label).toBe("Expired — cannot deliver"));
  it("waits on PRTCAS for an unverified upload", () =>
    expect(docHealth(doc({ status: "pending", expires_at: "2027-01-01" }), today).label).toBe("Awaiting PRTCAS verification"));
});

describe("service scope", () => {
  const scope: SubClientScope = { client_id: "c1", service: "Garden maintenance", funding: "HCP L2", schedule: "Fortnightly · Tue am", hours: 2, source: "onboarding" };
  it("labels the service with its funding", () => {
    expect(scopeLabel(scope)).toBe("Garden maintenance (HCP L2)");
    expect(scopeLabel({ service: "Lawns", funding: null })).toBe("Lawns");
  });
  it("books a newly onboarded client from the agreement alone", () =>
    expect(bookingService(scope, [], "c1")).toEqual({ service_type: "Garden maintenance", ndis_support_item_number: null, hours: 2 }));
  it("keeps the agreed service but the last visit's item and length", () =>
    expect(bookingService(scope, [shift({ service_type: "Old", ndis_support_item_number: "01_011", start_time: "09:00", end_time: "10:30" })], "c1"))
      .toEqual({ service_type: "Garden maintenance", ndis_support_item_number: "01_011", hours: 1.5 }));
  it("falls back to the last visit without a scope", () =>
    expect(bookingService(undefined, [shift({ service_type: "Lawns" })], "c1")?.service_type).toBe("Lawns"));
});

describe("nextVisitDate", () => {
  const today = "2026-08-20";
  it("is today with no repeating visit", () => expect(nextVisitDate([shift({ shift_date: "2026-08-12" })], "c1", today)).toBe(today));
  it("follows a fortnightly pattern", () =>
    expect(nextVisitDate([shift({ shift_date: "2026-08-12", is_recurring: true, recurrence_pattern: "fortnightly" })], "c1", today)).toBe("2026-08-26"));
  it("catches up a weekly pattern to the future", () =>
    expect(nextVisitDate([shift({ shift_date: "2026-07-01", is_recurring: true, recurrence_pattern: "weekly" })], "c1", today)).toBe("2026-08-26"));
  it("keeps month-end dates valid", () =>
    expect(nextVisitDate([shift({ shift_date: "2026-01-31", is_recurring: true, recurrence_pattern: "monthly" })], "c1", "2026-02-01")).toBe("2026-02-28"));
  it("ignores cancelled visits and other clients", () =>
    expect(nextVisitDate([shift({ client_id: "c2", shift_date: "2026-08-19", is_recurring: true, recurrence_pattern: "weekly" }),
      shift({ status: "cancelled", shift_date: "2026-08-19", is_recurring: true, recurrence_pattern: "weekly" })], "c1", today)).toBe(today));
});

describe("parseLatLng", () => {
  it("reads a pair copied from a map", () => expect(parseLatLng("-33.7901, 150.9901")).toEqual({ lat: -33.7901, lng: 150.9901 }));
  it("accepts a space separator", () => expect(parseLatLng("-33.79 150.99")).toEqual({ lat: -33.79, lng: 150.99 }));
  it("rejects out-of-range or partial input", () => {
    expect(parseLatLng("-95, 150")).toBeNull();
    expect(parseLatLng("-33.79")).toBeNull();
    expect(parseLatLng("Northmead")).toBeNull();
  });
});
