import { describe, expect, it } from "vitest";
import { addDays, flagCounts, flagsByShift, mondayOf, publishError, shiftHours, weekDays } from "@/lib/roster";

describe("roster week helpers", () => {
  it("finds the Monday of a week", () => {
    expect(mondayOf(new Date(2026, 8, 25))).toBe("2026-09-21"); // Friday → Monday
    expect(mondayOf(new Date(2026, 8, 27))).toBe("2026-09-21"); // Sunday → same week's Monday
    expect(mondayOf(new Date(2026, 8, 21))).toBe("2026-09-21");
  });
  it("lists seven days and moves across months", () => {
    expect(weekDays("2026-09-28")).toEqual(["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
    expect(addDays("2026-09-21", -7)).toBe("2026-09-14");
  });
  it("computes shift hours incl. overnight", () => {
    expect(shiftHours("09:00", "11:30")).toBe(2.5);
    expect(shiftHours("22:00", "06:00")).toBe(8);
    expect(shiftHours(null, "06:00")).toBe(0);
  });
  it("groups and counts flags", () => {
    const f = [
      { shift_id: "a", employee_id: "e", shift_date: "2026-09-21", code: "rest_break", severity: "block" as const, message: "" },
      { shift_id: "a", employee_id: "e", shift_date: "2026-09-21", code: "min_engagement", severity: "warn" as const, message: "" },
      { shift_id: "b", employee_id: null, shift_date: "2026-09-22", code: "unassigned", severity: "warn" as const, message: "" },
    ];
    expect(flagsByShift(f).get("a")).toHaveLength(2);
    expect(flagCounts(f)).toEqual({ block: 1, warn: 2 });
    expect(publishError("roster_has_blocking_flags:3")).toMatch(/3 blocking/);
  });
});
