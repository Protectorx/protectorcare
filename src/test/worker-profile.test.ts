import { describe, it, expect } from "vitest";
import { complianceSummary, employmentLabel, fyLabel, qualRow, suburbOf } from "@/lib/worker-profile";
import type { ProfileQual } from "@/hooks/use-worker-profile";

const q = (over: Partial<ProfileQual>): ProfileQual => ({ id: "x", type: "first_aid", number: null, issue_date: null, expiry_date: "2027-01-01", has_file: true, days: 400, verified: false, ai_read: null, ...over });

describe("employee file wording", () => {
  it("tags qualifications like the design", () => {
    expect(qualRow(q({ days: 500, expiry_date: "2028-02-03" }))).toEqual({ v: "to 03 Feb 2028", tag: "Valid", cls: "tag-neutral" });
    expect(qualRow(q({ days: 31, expiry_date: "2026-09-12" }))).toEqual({ v: "exp 12 Sep 2026", tag: "31 days", cls: "tag-accent" });
    expect(qualRow(q({ days: 60, expiry_date: "2026-10-25" })).tag).toBe("Expiring");
    expect(qualRow(q({ days: -2 })).tag).toBe("Expired");
    expect(qualRow(q({ has_file: false })).tag).toBe("Upload needed");
  });

  it("summarises compliance", () => {
    const s = complianceSummary([q({}), q({ days: 20, expiry_date: "2026-10-15" }), q({ days: -1 }), q({ days: 200 })]);
    expect(s.line).toBe("2 valid · 1 expiring · 1 action needed");
    expect(s.next).toBe("First Aid expires 15 Oct — reminders at 90/30/7 days");
    expect(s.expiring).toBe(2);
  });

  it("reads suburbs, employment and financial years", () => {
    expect(suburbOf("3/44 Marion St, Harris Park NSW 2150")).toBe("Harris Park");
    expect(suburbOf("Somewhere")).toBeNull();
    expect(employmentLabel({ employment_type: "part_time", schads: "SCHADS L3.2" })).toBe("Part-time · SCHADS L3.2");
    expect(fyLabel(2025)).toBe("FY 2025–26");
  });
});
