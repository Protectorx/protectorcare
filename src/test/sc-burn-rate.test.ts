import { describe, expect, it } from "vitest";
import { burnRows } from "@/lib/sc-burn-rate";

const plan = { planStartDate: "2026-03-01", planEndDate: "2027-02-28", asOf: "2026-08-13" }; // ~45% elapsed
const bucket = (name: string, allocated: number, spent: number, committed = 0) => ({
  category_name: name, allocated_amount: allocated, spent_amount: spent, committed_amount: committed,
});

describe("burnRows", () => {
  it("flags a category burning faster than the plan with weeks-early and pace multiple", () => {
    const [r] = burnRows([bucket("Core — Community Participation", 14200, 9860)], plan);
    expect(r.usedPct).toBe(69);
    expect(r.elapsedPct).toBe(45);
    expect(r.paceMultiple).toBe(1.5);
    expect(r.alert).toMatch(/^Burn rate 1\.5× plan pace — funds run out ~\d+ weeks before plan end/);
    expect(r.hot).toBe(true);
  });

  it("leaves an on-pace category alone", () => {
    const [r] = burnRows([bucket("Core — Daily Activities", 32400, 14000)], plan);
    expect(r.alert).toBeNull();
    expect(r.hot).toBe(false);
  });

  it("counts committed funds as used", () => {
    const [r] = burnRows([bucket("Transport", 2400, 400, 600)], plan);
    expect(r.used).toBe(1000);
  });

  it("calls out a fully used category", () => {
    const [r] = burnRows([bucket("Consumables", 1000, 1000)], plan);
    expect(r.alert).toMatch(/^Fully used with \d+ weeks of the plan left/);
  });

  it("makes no pace claim without plan dates", () => {
    const [r] = burnRows([bucket("Core", 1000, 900)], { planStartDate: null, planEndDate: null, asOf: plan.asOf });
    expect(r.elapsedPct).toBeNull();
    expect(r.paceMultiple).toBeNull();
    expect(r.alert).toBeNull();
    expect(r.hot).toBe(true); // 90% used still draws hot, just without a pace claim
  });
});
