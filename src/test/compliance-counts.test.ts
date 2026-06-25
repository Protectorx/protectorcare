import { describe, it, expect } from "vitest";
import { isQipActionOverdue, evaluateCanRoster } from "@/lib/childcare-schemas";

// In-process aggregator that mirrors what the edge function does in SQL.
// Pure unit on fixture rows.
type Qual = Parameters<typeof evaluateCanRoster>[0][number];
type Health = {
  immunisation_status: string;
  immunisation_next_due?: string | null;
  asthma_action_plan_expiry?: string | null;
  anaphylaxis_action_plan_expiry?: string | null;
};
type Qip = { due_date?: string | null; status: string };

function aggregate(today: Date, fixtures: {
  quals: Qual[]; health: Health[]; qips: Qip[];
}) {
  const todayStr = today.toISOString().slice(0, 10);
  const in90 = new Date(today.getTime() + 90 * 86400_000).toISOString().slice(0, 10);

  const qualsExpiring = fixtures.quals.filter(
    (q) => q.status === "active" && !q.deleted_at &&
      q.expiry_date >= todayStr && q.expiry_date <= in90,
  ).length;

  const immunOverdue = fixtures.health.filter(
    (h) => h.immunisation_status === "overdue" || h.immunisation_status === "unknown" ||
      (h.immunisation_next_due && h.immunisation_next_due < todayStr),
  ).length;

  const planExpiring = fixtures.health.reduce((acc, h) => {
    if (h.asthma_action_plan_expiry && h.asthma_action_plan_expiry <= in90) acc++;
    if (h.anaphylaxis_action_plan_expiry && h.anaphylaxis_action_plan_expiry <= in90) acc++;
    return acc;
  }, 0);

  const qipOverdue = fixtures.qips.filter((q) =>
    isQipActionOverdue({ due_date: q.due_date ?? undefined, status: q.status }, today),
  ).length;

  return { qualsExpiring, immunOverdue, planExpiring, qipOverdue };
}

describe("compliance daily-check aggregation", () => {
  const today = new Date("2026-04-27T00:00:00Z");

  it("aggregates each category from fixtures", () => {
    const r = aggregate(today, {
      quals: [
        { qualification_type: "wwcc", status: "active", deleted_at: null, expiry_date: "2026-05-15" },
        { qualification_type: "cpr", status: "active", deleted_at: null, expiry_date: "2027-12-01" },
        { qualification_type: "first_aid", status: "expired", deleted_at: null, expiry_date: "2026-05-15" },
      ],
      health: [
        { immunisation_status: "overdue" },
        { immunisation_status: "up_to_date", immunisation_next_due: "2027-01-01" },
        { immunisation_status: "up_to_date", asthma_action_plan_expiry: "2026-06-01", anaphylaxis_action_plan_expiry: "2026-06-15" },
      ],
      qips: [
        { due_date: "2026-04-01", status: "open" },
        { due_date: "2026-04-01", status: "complete" },
        { due_date: "2027-01-01", status: "open" },
      ],
    });
    expect(r.qualsExpiring).toBe(1);
    expect(r.immunOverdue).toBe(1);
    expect(r.planExpiring).toBe(2);
    expect(r.qipOverdue).toBe(1);
  });

  it("dedup by daily_run_id (simulated)", () => {
    const seen = new Set<string>();
    const dailyRunId = "2026-04-27";
    function emit(eventName: string, ident: string) {
      const key = `${eventName}:${dailyRunId}:${ident}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }
    expect(emit("qualification_expiring", "qual-1")).toBe(true);
    expect(emit("qualification_expiring", "qual-1")).toBe(false); // dup same day
    expect(emit("qualification_expiring", "qual-2")).toBe(true);
  });
});
