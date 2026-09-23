import { describe, it, expect } from "vitest";
import {
  addDays,
  formatDayEnAu,
  formatWeekRange,
  mondayOf,
  todayIso,
  weekDays,
} from "@/lib/rn-coverage-week";

// Weekday anchors used below: 2026-09-21, 2026-03-02 and 2025-12-29 are Mondays.

describe("addDays", () => {
  it("is pure calendar arithmetic — no local-timezone round trip", () => {
    // The old impl returned 2026-09-22 for +0 on any UTC+ machine (all of Australia).
    expect(addDays("2026-09-23", 0)).toBe("2026-09-23");
    expect(addDays("2026-09-23", 1)).toBe("2026-09-24");
    expect(addDays("2026-09-23", -6)).toBe("2026-09-17");
  });

  it("crosses month and year boundaries, including leap day", () => {
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("prev/next week round-trips to the same start (nav regression)", () => {
    expect(addDays(addDays("2026-09-21", -7), 7)).toBe("2026-09-21");
  });

  it("returns unparseable input unchanged instead of throwing", () => {
    expect(addDays("not-a-date", 3)).toBe("not-a-date");
  });
});

describe("todayIso", () => {
  const instant = new Date("2026-09-22T20:00:00Z"); // 06:00 on the 23rd in Sydney (AEST, +10)

  it("gives the calendar date in the requested zone, not the UTC date", () => {
    expect(todayIso(instant, "Australia/Sydney")).toBe("2026-09-23");
    expect(todayIso(instant, "UTC")).toBe("2026-09-22");
    expect(todayIso(instant, "America/Los_Angeles")).toBe("2026-09-22");
  });

  it("is a YYYY-MM-DD string in the runtime zone by default", () => {
    expect(todayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("mondayOf", () => {
  it("returns the Monday of the Mon–Sun week containing the date", () => {
    expect(mondayOf("2026-09-21")).toBe("2026-09-21"); // Monday → itself
    expect(mondayOf("2026-09-23")).toBe("2026-09-21"); // Wednesday
    expect(mondayOf("2026-09-26")).toBe("2026-09-21"); // Saturday
    expect(mondayOf("2026-09-27")).toBe("2026-09-21"); // Sunday closes the week that started Mon 21
    expect(mondayOf("2026-09-28")).toBe("2026-09-28"); // next Monday
  });

  it("crosses month and year boundaries", () => {
    expect(mondayOf("2026-10-01")).toBe("2026-09-28");
    expect(mondayOf("2026-01-01")).toBe("2025-12-29");
  });
});

describe("weekDays", () => {
  it("lists the 7 consecutive dates from the start", () => {
    const w = weekDays("2026-09-21");
    expect(w).toHaveLength(7);
    expect(w[0]).toBe("2026-09-21");
    expect(w[6]).toBe("2026-09-27");
    expect(new Set(w).size).toBe(7);
  });
});

describe("formatDayEnAu / formatWeekRange", () => {
  it("formats en-AU day-first without a comma", () => {
    expect(formatDayEnAu("2026-03-02")).toBe("Mon 2 Mar");
    expect(formatDayEnAu("2026-03-02", true)).toBe("Mon 2 Mar 2026");
  });

  it("labels exactly the displayed Mon–Sun range", () => {
    const w = weekDays(mondayOf("2026-03-04"));
    expect(formatWeekRange(w[0], w[6])).toBe("Mon 2 Mar – Sun 8 Mar 2026");
  });

  it("shows both years when the week straddles New Year", () => {
    expect(formatWeekRange("2025-12-29", "2026-01-04")).toBe("Mon 29 Dec 2025 – Sun 4 Jan 2026");
  });

  it("passes unparseable input through", () => {
    expect(formatDayEnAu("junk")).toBe("junk");
  });
});
