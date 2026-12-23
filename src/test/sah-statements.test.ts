import { describe, it, expect } from "vitest";
import {
  endedMonths, issueBy, statementState, isOverdue, blockerText, overviewSummary, emailOutcome, basisLabel,
  sahStatementError, currentMonth, carriedToNext, validAmount, sydneyToday, type StatementOverviewRow,
} from "@/lib/sah-statements";

const row = (o: Partial<StatementOverviewRow> = {}): StatementOverviewRow => ({
  client_id: "c", client_name: "Pat", services: 2, subsidy: "142.50", contribution: "17.50", to_invoice: "12.50",
  unclaimed_services: 0, unpriced_lines: 0, statement_id: null, issued_at: null, invoice_number: null,
  emailed_to: null, email_skipped_reason: null, issue_by: "2026-12-31", ...o,
});

describe("months and due dates", () => {
  it("offers only months that have ended, newest first", () => {
    expect(endedMonths(new Date(2026, 11, 23), 3)).toEqual(["2026-11-01", "2026-10-01", "2026-09-01"]);
    expect(endedMonths(new Date(2027, 0, 1), 1)).toEqual(["2026-12-01"]);
  });
  it("a month's statement is due by the last day of the following month", () => {
    expect(issueBy("2026-11-01")).toBe("2026-12-31");
    expect(issueBy("2027-01-01")).toBe("2027-02-28");
    expect(issueBy("2028-01-01")).toBe("2028-02-29");
    expect(issueBy("2026-12-01")).toBe("2027-01-31");
  });
});

describe("statement state", () => {
  it("issued, blocked, ready or nothing to state", () => {
    expect(statementState(row({ statement_id: "s" }))).toBe("issued");
    expect(statementState(row({ unclaimed_services: 1 }))).toBe("blocked");
    expect(statementState(row({ unpriced_lines: 2 }))).toBe("blocked");
    expect(statementState(row())).toBe("ready");
    expect(statementState(row({ services: 0, to_invoice: 0 }))).toBe("nothing");
    // An open adjustment alone still makes a statement worth issuing.
    expect(statementState(row({ services: 0, to_invoice: "-5.00" }))).toBe("ready");
  });
  it("overdue only when not issued, past the due date, and there is something to state", () => {
    expect(isOverdue(row(), "2027-01-01")).toBe(true);
    expect(isOverdue(row(), "2026-12-31")).toBe(false);
    expect(isOverdue(row({ statement_id: "s" }), "2027-01-01")).toBe(false);
    expect(isOverdue(row({ services: 0, to_invoice: 0 }), "2027-01-01")).toBe(false);
  });
  it("says what blocks a statement", () => {
    expect(blockerText(row())).toBeNull();
    expect(blockerText(row({ unclaimed_services: 1, unpriced_lines: 2 }))).toBe(
      "1 delivered service(s) not yet built into claims; 2 claim line(s) with no contribution worked out");
  });
  it("summarises the month", () => {
    expect(overviewSummary([row(), row({ to_invoice: "7.25" }), row({ statement_id: "s" }), row({ unpriced_lines: 1 }),
      row({ services: 0, to_invoice: 0 })])).toEqual({ ready: 2, blocked: 1, issued: 1, toInvoice: 19.75 });
  });
});

describe("round 1 helpers", () => {
  it("the current month is offered only for a final statement", () => {
    expect(currentMonth(new Date(2026, 11, 23))).toBe("2026-12-01");
  });
  it("a draft line to reprice blocks; a care-management-only month is not empty", () => {
    expect(statementState(row({ lines_need_reprice: 1 }))).toBe("blocked");
    expect(blockerText(row({ lines_need_reprice: 2 }))).toMatch(/2 draft claim line\(s\) to update/);
    expect(statementState(row({ services: 0, care_lines: 1, to_invoice: 0 }))).toBe("ready");
  });
  it("what changed after a statement was issued is carried to the next", () => {
    expect(carriedToNext(row({ statement_id: "s", to_invoice: "-10.50" }))).toBe(-10.5);
    expect(carriedToNext(row({ statement_id: "s", to_invoice: 0 }))).toBeNull();
    expect(carriedToNext(row({ statement_id: null, to_invoice: "5" }))).toBeNull();
  });
  it("amounts are positive with at most two decimals", () => {
    expect(validAmount("5")).toBe(true);
    expect(validAmount("5.25")).toBe(true);
    expect(validAmount("5.255")).toBe(false);
    expect(validAmount("0")).toBe(false);
    expect(validAmount("-5")).toBe(false);
    expect(validAmount("abc")).toBe(false);
  });
  it("the reprice refusal in plain language", () => {
    expect(sahStatementError("lines_need_reprice: 1 draft or validated claim line(s)")).toMatch(/Update drafts/);
  });
});

describe("round 2 helpers", () => {
  it("today is Sydney's date, whatever the browser's clock zone", () => {
    // 23 Dec 2026 15:30 UTC is 24 Dec 02:30 in Sydney (summer time).
    const d = sydneyToday(new Date(Date.UTC(2026, 11, 23, 15, 30)));
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 11, 24]);
    // 31 Dec 2026 14:00 UTC is already 1 Jan 2027 in Sydney: December has ended there.
    const e = sydneyToday(new Date(Date.UTC(2026, 11, 31, 14, 0)));
    expect(currentMonth(e)).toBe("2027-01-01");
  });
  it("a month with only a final statement is issued, not overdue, and carries changes", () => {
    const fin = row({ final_statement_id: "f", to_invoice: "-3.00" });
    expect(statementState(fin)).toBe("issued");
    expect(isOverdue(fin, "2030-01-01")).toBe(false);
    expect(carriedToNext(fin)).toBe(-3);
  });
  it("the new refusals in plain language", () => {
    expect(sahStatementError("final_issued")).toMatch(/final statement was issued/);
    expect(sahStatementError("charging_start_not_set: choose")).toMatch(/Choose the month/);
    expect(sahStatementError("charging_start_locked: statements")).toMatch(/cannot change/);
    expect(sahStatementError("before_charging_start: this month")).toMatch(/before the month/);
    expect(sahStatementError("figures_changed: the statement now comes to 5")).toMatch(/changed since the preview/);
  });
});

describe("wording", () => {
  it("email outcomes", () => {
    expect(emailOutcome({ emailed_to: "p@x.test", email_skipped_reason: null })).toBe("Emailed to p@x.test");
    expect(emailOutcome({ emailed_to: null, email_skipped_reason: "no_email_on_file" })).toMatch(/no email on file/);
    expect(emailOutcome({ emailed_to: null, email_skipped_reason: null })).toBe("");
  });
  it("rate basis labels", () => {
    expect(basisLabel("lifetime_cap_reached")).toMatch(/Lifetime cap/);
    expect(basisLabel("something_else")).toBe("something_else");
  });
  it("server refusals in plain language", () => {
    expect(sahStatementError("services_not_claimed: 1 delivered service(s) in the month have no claim line")).toMatch(/build them in SaH Claims/);
    expect(sahStatementError("contributions_not_worked_out: 2 claim line(s)")).toMatch(/Validate drafts/);
    expect(sahStatementError("already_issued")).toMatch(/already been issued/);
    expect(sahStatementError("month_not_ended")).toMatch(/month has ended/);
    expect(sahStatementError("not authorised")).toMatch(/managers and administrators/);
    expect(sahStatementError(undefined)).toBe("Something went wrong");
  });
});
