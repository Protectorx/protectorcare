import { describe, expect, it } from "vitest";
import {
  fmtHours, formatAbn, INCIDENT_TYPES, noticeWindow, pct, planLabel, profileChangeStep, registerAlert, registerRight,
  remittancePayStep, requiredAfterMistake, rpcMessage, schadsSummary, type RegisterRow, type RosterFlag,
} from "@/lib/admin-design";

const row = (o: Partial<RegisterRow>): RegisterRow => ({
  key: "k", name: "n", tier: "train", sort: 1, supervised_hours: 0, required_hours: 5000, mistakes: 0,
  last_mistake_at: null, samples: 0, confidence: null, auto_act_eligible: false, ...o,
});

describe("reportable incidents", () => {
  it("lists the six NDIS categories in the design's order", () => {
    expect(INCIDENT_TYPES.map((t) => t.label)).toEqual([
      "Death", "Serious injury", "Abuse or neglect", "Unlawful contact", "Sexual misconduct", "Unauthorised restrictive practice",
    ]);
    expect(INCIDENT_TYPES.filter((t) => t.priority === 2).map((t) => t.code)).toEqual(["unauthorised_restrictive_practice"]);
  });
  it("states the statutory window for the chosen type", () => {
    expect(noticeWindow(null)).toMatch(/Select a type/);
    expect(noticeWindow(1)).toBe("Notify within 24 hours; full report within 5 business days.");
    expect(noticeWindow(2)).toBe("Notify within 5 business days of being aware.");
  });
});

describe("AI & automations register", () => {
  it("never lets an auto-act mistake lower the requirement", () => {
    expect(requiredAfterMistake(800, 5000)).toBe(10800);
    expect(requiredAfterMistake(0, 5000)).toBe(10000);
    expect(requiredAfterMistake(100, 20000)).toBe(20000);
  });
  it("says 'not measured' rather than inventing a confidence", () => {
    expect(registerRight(row({ supervised_hours: 1200 }))).toBe("Confidence not measured yet · 1,200 h — below 5,000 h minimum");
    expect(registerRight(row({ supervised_hours: 6000, confidence: 99.1, samples: 40 }))).toBe("99.1% (40 reviewed) · 6,000 h supervised");
  });
  it("explains eligibility per the README rules", () => {
    expect(registerAlert(row({}))).toMatch(/Under minimum supervised hours/);
    expect(registerAlert(row({ auto_act_eligible: true, supervised_hours: 5000, confidence: 100 }))).toMatch(/Eligible for auto-act/);
    expect(registerAlert(row({ mistakes: 1, supervised_hours: 800, required_hours: 10800 }))).toMatch(/10,000 more supervised hours/);
    expect(registerAlert(row({ tier: "excluded" }))).toBeNull();
    expect(registerAlert(row({ supervised_hours: 6000, confidence: 97 }))).toBeNull();
  });
});

describe("timesheet SCHADS column", () => {
  const f = (o: Partial<RosterFlag>): RosterFlag => ({ shift_id: "s", employee_id: "e1", shift_date: "2026-09-21", code: "rest_break", severity: "block", message: "Only 8 h rest.", ...o });
  it("passes a worker with no award findings (rostering gaps don't count)", () => {
    expect(schadsSummary([f({ code: "unassigned", employee_id: null }), f({ code: "compliance", employee_id: "e1" })], "e1")).toEqual({ pass: true, label: "Pass" });
  });
  it("leads with a blocking finding and counts the rest", () => {
    const flags = [f({ code: "min_engagement", severity: "warn", message: "1.5 h shift." }), f({}), f({ employee_id: "e2" })];
    expect(schadsSummary(flags, "e1")).toEqual({ pass: false, label: "Check: Only 8 h rest (+1)" });
  });
  it("formats hours as the design does", () => {
    expect(fmtHours(3.0333)).toBe("3 h 02 m");
    expect(fmtHours(2.999)).toBe("3 h 00 m");
    expect(fmtHours(0)).toBe("0 h 00 m");
  });
});

describe("misc", () => {
  it("maps RPC error codes to plain words and passes unknown text through", () => {
    expect(rpcMessage("second_approver_required")).toMatch(/second Tier 2 approver/);
    expect(rpcMessage("boom")).toBe("boom");
    expect(rpcMessage(null)).toBe("Something went wrong.");
  });
  it("formats ABNs and percentages", () => {
    expect(formatAbn("51824753556")).toBe("51 824 753 556");
    expect(formatAbn("123")).toBe("123");
    expect(pct(97, 100)).toBe(97);
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(0, 0)).toBeNull();
  });
  it("names plans as the pricing page does", () => {
    expect(planLabel("professional")).toBe("Growth");
    expect(planLabel("business")).toBe("Business");
  });
});

describe("Tier 2 dual approval (20261002050000)", () => {
  it("remittance: single click with the override off; request → a different approver with it on", () => {
    expect(remittancePayStep({ dual: false, requestedBy: null, me: "a" })).toBe("pay");
    expect(remittancePayStep({ dual: true, requestedBy: null, me: "a" })).toBe("request");
    expect(remittancePayStep({ dual: true, requestedBy: "a", me: "a" })).toBe("awaiting_other");
    expect(remittancePayStep({ dual: true, requestedBy: "a", me: "b" })).toBe("approve");
  });
  it("profile change: bank and super need two approvers; emergency contact never does", () => {
    expect(profileChangeStep({ section: "emergency_contact", dual: true, firstApprovedBy: null, me: "a" })).toBe("approve");
    expect(profileChangeStep({ section: "bank", dual: false, firstApprovedBy: null, me: "a" })).toBe("approve");
    expect(profileChangeStep({ section: "bank", dual: true, firstApprovedBy: null, me: "a" })).toBe("first_approval");
    expect(profileChangeStep({ section: "super", dual: true, firstApprovedBy: "a", me: "a" })).toBe("awaiting_other");
    expect(profileChangeStep({ section: "super", dual: true, firstApprovedBy: "a", me: "b" })).toBe("second_approval");
  });
  it("explains the new refusals", () => {
    expect(rpcMessage("payment_request_required")).toMatch(/Request the payment first/);
    expect(rpcMessage("second_approver_required")).toMatch(/not the person who requested or first approved/);
  });
});
