import { describe, expect, it } from "vitest";
import { groupedTierModules, moduleDiff, newAtTier, quoteSwitch, switchDirection, tierForCode, tierModules } from "@/lib/plan-change";
import type { SubscriptionPlanRow } from "@/lib/plan-schemas";

const plan = (code: SubscriptionPlanRow["code"], monthly: number | null, annual: number | null = monthly == null ? null : monthly * 10): SubscriptionPlanRow => ({
  id: code, code, display_name: code, monthly_price_cents: monthly, annual_price_cents: annual,
  max_capabilities: 2, max_active_clients_per_capability: null, billing_unit: "worker", min_seats: 5,
  features: [], is_public: true, display_order: 0,
});

describe("plan-change", () => {
  it("maps billing codes to tiers (multi_segment is retired → business)", () => {
    expect(tierForCode("professional")).toBe("professional");
    expect(tierForCode("multi_segment")).toBe("business");
    expect(tierForCode(null)).toBe("free");
  });

  it("classifies switches", () => {
    expect(switchDirection("starter", "business")).toBe("upgrade");
    expect(switchDirection("business", "professional")).toBe("downgrade");
    expect(switchDirection("multi_segment", "business")).toBe("downgrade"); // same tier, lower billing code rank is never "upgrade"
    expect(switchDirection("business", "business")).toBe("current");
    expect(switchDirection("starter", "enterprise")).toBe("sales");
    expect(switchDirection(null, "starter")).toBe("upgrade");
  });

  it("tier module sets exclude the platform and nest", () => {
    const s = new Set(tierModules("starter"));
    expect(s.has("dashboard")).toBe(false);
    expect(s.has("planning")).toBe(true);
    expect(tierModules("professional").every((id) => tierModules("business").includes(id))).toBe(true);
  });

  it("module diff names what a switch adds and removes", () => {
    const up = moduleDiff("starter", "professional");
    expect(up.lost).toEqual([]);
    expect(up.gained.length).toBe(tierModules("professional").length - tierModules("starter").length);
    const down = moduleDiff("business", "starter");
    expect(down.gained).toEqual([]);
    expect(down.lost.length).toBe(tierModules("business").length - tierModules("starter").length);
  });

  it("plan cards list only what is new at each tier", () => {
    expect(newAtTier("starter").length).toBe(tierModules("starter").length);
    expect(newAtTier("professional")).toEqual(moduleDiff("starter", "professional").gained);
  });

  it("groups a tier's modules by category without losing any", () => {
    const total = groupedTierModules("business").reduce((n, g) => n + g.modules.length, 0);
    expect(total).toBe(tierModules("business").length);
  });

  it("quotes a per-worker switch with the minimum applied", () => {
    const q = quoteSwitch(plan("starter", 700), plan("business", 1800), 3, "monthly");
    expect(q.direction).toBe("upgrade");
    expect(q.fromBillCents).toBe(700 * 5);
    expect(q.toBillCents).toBe(1800 * 5);
    const a = quoteSwitch(plan("business", 1800), plan("starter", 700), 12, "annual");
    expect(a.direction).toBe("downgrade");
    expect(a.toUnitCents).toBe(7000);
    expect(a.toBillCents).toBe(7000 * 12);
  });
});
