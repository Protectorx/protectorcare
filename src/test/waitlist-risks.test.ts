import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLOSED_REASONS, FUNDING, PRIORITIES, RISK_CATEGORIES, RISK_SEVERITIES, RISK_STATUSES, WAITLIST_SERVICES, WAITLIST_STATUSES,
  daysBetween, sortRisks, sortWaitlist, waitlistProblems,
} from "@/lib/waitlist";

const sql = readFileSync(join(__dirname, "../../supabase/migrations/20261224105400_waitlist_and_coordination_risks.sql"), "utf8");
const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");
const flat = (s: string) => s.replace(/\s+/g, " ");

describe("lists match the migration", () => {
  it("waitlist", () => {
    expect(flat(sql)).toContain(`check (services <@ array[ ${list(WAITLIST_SERVICES)}]::text[])`);
    expect(sql).toContain(`check (funding in (${list(FUNDING)}))`);
    expect(sql).toContain(`check (priority in (${list(PRIORITIES)}))`);
    expect(sql).toContain(`check (status in (${list(WAITLIST_STATUSES)}))`);
    expect(sql).toContain(`check (closed_reason in (${list(CLOSED_REASONS)}))`);
  });
  it("register", () => {
    expect(flat(sql)).toContain(`check (category in ( ${list(RISK_CATEGORIES)}))`);
    expect(sql).toContain(`check (severity in (${list(RISK_SEVERITIES)}))`);
    expect(sql).toContain(`check (status in (${list(RISK_STATUSES)}))`);
  });
});

describe("helpers", () => {
  it("days between", () => {
    expect(daysBetween("2026-12-01", "2026-12-24")).toBe(23);
  });
  it("waitlist order: open first, urgent first, then the longest waiting", () => {
    const rows = [
      { id: "a", priority: "normal" as const, added_on: "2026-11-01", status: "waiting" as const },
      { id: "b", priority: "urgent" as const, added_on: "2026-12-01", status: "waiting" as const },
      { id: "c", priority: "urgent" as const, added_on: "2026-10-01", status: "closed" as const },
      { id: "d", priority: "normal" as const, added_on: "2026-10-01", status: "offered" as const },
    ];
    expect(sortWaitlist(rows).map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
  });
  it("register order: escalated, then severity, resolved last", () => {
    const rows = [
      { id: "a", status: "open" as const, severity: "high" as const, raised_at: "2026-12-01" },
      { id: "b", status: "resolved" as const, severity: "critical" as const, raised_at: "2026-11-01" },
      { id: "c", status: "escalated" as const, severity: "medium" as const, raised_at: "2026-12-02" },
      { id: "d", status: "monitoring" as const, severity: "critical" as const, raised_at: "2026-12-03" },
    ];
    expect(sortRisks(rows).map((r) => r.id)).toEqual(["c", "d", "a", "b"]);
  });
  it("form problems", () => {
    expect(waitlistProblems({ person_name: "", email: "x", postcode: "123", follow_up_on: "2026-12-01" }, "2026-12-24"))
      .toEqual(["Enter the person's name.", "The email address is not valid.", "A postcode is four digits.", "A follow-up is today or later."]);
    expect(waitlistProblems({ person_name: "Lou", email: "", postcode: "2150", follow_up_on: "" }, "2026-12-24")).toEqual([]);
  });
});
