import { describe, it, expect } from "vitest";
import { burnLine, kicker, primaryAction } from "@/lib/plan-reviews";

describe("plan reviews", () => {
  it("writes the kicker by distance to plan end", () => {
    expect(kicker({ plan_end_date: "2026-12-31", days_left: 140, trigger_date: "2026-11-01" })).toBe("Plan ends 31 Dec 2026 · 140 days · review opens 1 Nov 2026");
    expect(kicker({ plan_end_date: "2026-12-31", days_left: 1, trigger_date: "2026-11-01" })).toMatch(/1 day left$/);
    expect(kicker({ plan_end_date: "2026-12-31", days_left: -3, trigger_date: "2026-11-01" })).toMatch(/ended 3 days ago$/);
  });

  it("describes spending pace", () => {
    expect(burnLine(null)).toBe("No funding recorded yet");
    expect(burnLine({ used_pct: 69, elapsed_pct: 46, pace: 1.5, exhausts_on: "2027-01-05" })).toMatch(/runs out around 5 Jan 2027/);
    expect(burnLine({ used_pct: 10, elapsed_pct: 50, pace: 0.2 })).toMatch(/underspending/);
  });

  it("picks the main action", () => {
    expect(primaryAction({ review_id: null, review_status: null, stage: "watching" })).toBeNull();
    expect(primaryAction({ review_id: null, review_status: null, stage: "due" })).toBe("start");
    expect(primaryAction({ review_id: "r", review_status: "suggested", stage: "early_review" })).toBe("start");
    expect(primaryAction({ review_id: "r", review_status: "preparing", stage: "due" })).toBe("view");
  });
});
