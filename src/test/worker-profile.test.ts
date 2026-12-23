import { describe, it, expect } from "vitest";
import { complianceSummary, employmentLabel, fyLabel, qualCheckRow, qualRow, suburbOf } from "@/lib/worker-profile";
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

  it("shows the manager's check for every certificate on file, AI read or not", () => {
    // a certificate replaced from the phone: its check was cleared, and this stack writes no AI read
    expect(qualCheckRow(q({ has_file: true, verified: false, ai_read: null }))).toEqual({ k: "↳ Certificate on file", v: "", tag: "Awaiting manager check", cls: "tag-outline" });
    expect(qualCheckRow(q({ has_file: true, verified: true, ai_read: null }))).toEqual({ k: "↳ Certificate on file", v: "", tag: "Verified", cls: "tag-neutral" });
    // beside an AI read, as before
    expect(qualCheckRow(q({ verified: false, ai_read: { expiry_date: "2028-02-03" } }))).toEqual({ k: "↳ AI read from upload", v: "expires 3 Feb 2028", tag: "Awaiting manager check", cls: "tag-outline" });
    expect(qualCheckRow(q({ verified: true, ai_read: {} }))).toEqual({ k: "↳ AI read from upload", v: "no expiry found", tag: "Verified", cls: "tag-neutral" });
    // nothing on file: nothing to check
    expect(qualCheckRow(q({ has_file: false, verified: true, ai_read: null }))).toBeNull();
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
