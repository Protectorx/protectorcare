import { describe, it, expect } from "vitest";
import { capacityNote, hoursLine, teamTotals, type CapacityRow } from "@/lib/capacity";

const row = (p: Partial<CapacityRow>): CapacityRow => ({
  employee_id: p.full_name ?? "x", full_name: "X", employment_type: null, capacity_hours: 30, capacity_is_default: false,
  rostered_hours: 0, open_hours: 30, utilisation_pct: 0, leave_days: 0, blocked_reason: null, status: "idle", ...p,
});

describe("capacity", () => {
  const alice = row({ full_name: "Alice Johnson", rostered_hours: 26.5, open_hours: 3.5, status: "near" });
  const bob = row({ full_name: "Bob Martinez", capacity_hours: 32, rostered_hours: 21, open_hours: 11, status: "ok" });
  const dana = row({ full_name: "Dana Kaur", capacity_hours: 20, status: "blocked", blocked_reason: "Compliance: police check expired" });

  it("formats hours", () => {
    expect(hoursLine(alice)).toBe("26.5 of 30 h");
    expect(hoursLine(bob)).toBe("21 of 32 h");
  });

  it("suggests who to give new work to", () => {
    expect(capacityNote(alice, [alice, bob, dana])).toBe("Near capacity. Consider Bob (11 h open) for new work.");
    expect(capacityNote(dana, [alice, bob, dana])).toMatch(/^Compliance: police check expired — unavailable/);
    expect(capacityNote(bob, [alice, bob, dana])).toBeNull();
    expect(capacityNote(row({ full_name: "Z", rostered_hours: 34, status: "over" }), [bob])).toMatch(/^Over capacity by 4 h\. Consider Bob/);
  });

  it("totals the team excluding blocked workers", () => {
    expect(teamTotals([alice, bob, dana])).toEqual({ capacity: 62, rostered: 47.5, open: 14.5, pct: 77, blocked: 1 });
  });
});
