import { describe, expect, it } from "vitest";
import { periodOptions, planStart, statementBlocks, type StatementData } from "@/lib/pm-statement";

const data: StatementData = {
  participant: { id: "p", name: "Sarah Mitchell", ndis_number: null, plan_management_type: "plan_managed" },
  period: { from: "2026-07-01", to: "2026-09-26" },
  generated_at: "2026-09-26T00:00:00Z",
  totals: { allocated: 10000, spent: 6900, committed: 0, remaining: 3100, invoiced_in_period: 1200, paid_in_period: 900 },
  categories: [
    { category_name: "Core — Community Participation", category_code: "04", allocated: 4000, spent: 3000, committed: 0, remaining: 1000, effective_from: "2026-03-01", effective_until: "2027-02-28" },
    { category_name: "Core — Daily Activities", category_code: "01", allocated: 6000, spent: 3900, committed: 0, remaining: 2100, effective_from: "2026-03-01", effective_until: "2027-02-28" },
  ],
  providers: [],
  transactions: [
    { invoice_id: "a", invoice_number: "1", date: "2026-07-10", provider_name: "Harbour Care", budget_category: "Core — Daily Activities", amount: 900, status: "paid", paid_at: "2026-07-20" },
    { invoice_id: "b", invoice_number: "2", date: "2026-08-10", provider_name: "Harbour Care", budget_category: null, amount: 300, status: "approved", paid_at: null },
  ],
  uncategorised_invoice_count: 1,
};

describe("periodOptions", () => {
  it("offers this quarter, last quarter and the full plan", () => {
    const o = periodOptions(new Date(2026, 8, 26));
    expect(o.map((x) => x.label)).toEqual(["Jul – Sep 2026", "Apr – Jun 2026", "Full plan to date"]);
    expect(o[1]).toMatchObject({ from: "2026-04-01", to: "2026-06-30" });
    expect(o[2].from).toBeNull();
  });
});

describe("statementBlocks", () => {
  it("words the real figures in plain language", () => {
    expect(planStart(data)).toBe("2026-03-01");
    const [spent, stands, handled] = statementBlocks(data, new Date(2026, 8, 1));
    expect(spent.body).toContain("Core — Daily Activities: 1 invoice");
    expect(spent.body).toContain("Total this period:");
    expect(stands.body).toMatch(/^Your plan budget is 69% used with 51% of the plan year passed\./);
    expect(stands.body).toContain("Core — Community Participation is the most used at 75%");
    expect(handled.body).toBe("2 invoices received for you in this period and checked before payment. 1 paid to the provider, 1 still being processed. 1 invoice not yet charged to a budget category.");
  });
});
