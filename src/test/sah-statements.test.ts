import { describe, it, expect } from "vitest";
import {
  endedMonths, issueBy, statementState, isOverdue, blockerText, overviewSummary, emailOutcome, basisLabel,
  sahStatementError, type StatementOverviewRow,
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
