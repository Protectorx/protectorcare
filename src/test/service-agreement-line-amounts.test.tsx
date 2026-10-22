// E2E #8: a support line with hours and a rate but no stated amount (care_plan_supports.allocated_amount
// is NOT NULL DEFAULT 0) was offered for signature as "120 h · $67.56/h · $0.00". The amount the
// agreement uses is hours × rate (public._support_line_amount); the staff support list shows that
// amount, marked as derived, instead of "$0.00". The participant / family / register views render the
// stored agreement (fixed in 20261019120300; see supabase/tests/service_agreement_line_amounts_regression.sql).
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { linesTotal, supportAmountShown, supportLineAmount } from "@/lib/service-agreements";
import { lineDetail } from "@/lib/portal-docs";

const supports = [
  { id: "s1", support_category: "Core", item_code: "01_011_0107_1_1", description: "Self-care", allocated_amount: 0, allocated_hours: 120, unit_price: 67.56, review_status: "active" },
  { id: "s2", support_category: "Capacity", item_code: "15_056_0128_1_3", description: "Community", allocated_amount: 2500, allocated_hours: 10, unit_price: 70, review_status: "active" },
  { id: "s3", support_category: "Consumables", item_code: null, description: "Unpriced", allocated_amount: 0, allocated_hours: null, unit_price: null, review_status: "active" },
];

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t-1" }) }));
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: {
    from: (table: string) => ({
      select: () => ({
        eq: () => (table === "care_plans"
          ? { maybeSingle: () => Promise.resolve({ data: { review_status: "active" }, error: null }) }
          : { order: () => Promise.resolve({ data: supports, error: null }) }),
      }),
    }),
  },
}));

import CarePlanSupportsEditor from "@/components/client-management/CarePlanSupportsEditor";

describe("support line amounts (E2E #8)", () => {
  it("prices a line with no stated amount as hours × rate, like the database", () => {
    expect(supportLineAmount(0, 120, 67.56)).toBe(8107.2);
    expect(supportLineAmount(0, 80, 67.56)).toBe(5404.8);
    expect(supportLineAmount("0.00", "120.00", "67.56")).toBe(8107.2);
    expect(supportLineAmount(null, 120, 67.56)).toBe(8107.2);
    // a stated amount wins
    expect(supportLineAmount(5000, 10, 70)).toBe(5000);
    // nothing to price → 0, never NaN
    expect(supportLineAmount(0, null, 67.56)).toBe(0);
    expect(supportLineAmount(undefined, "x", 67.56)).toBe(0);
  });

  it("totals the E2E plan as the sum of its lines, not the plan budget", () => {
    const lines = [
      { description: "Self-care", hours: 120, unit_price: 67.56, amount: supportLineAmount(0, 120, 67.56) },
      { description: "Community", hours: 80, unit_price: 67.56, amount: supportLineAmount(0, 80, 67.56) },
    ];
    expect(linesTotal(lines)).toBe(13512);
  });

  it("says when a shown amount is derived from hours × rate", () => {
    expect(supportAmountShown(0, 120, 67.56)).toEqual({ amount: 8107.2, derived: true });
    expect(supportAmountShown(2500, 10, 70)).toEqual({ amount: 2500, derived: false });
    expect(supportAmountShown(0, null, null)).toEqual({ amount: 0, derived: false });
    expect(supportAmountShown(null, null, null)).toEqual({ amount: null, derived: false });
  });

  it("shows the priced line to the signer as hours · rate · amount", () => {
    expect(lineDetail({ description: "Self-care", item_code: "01_011_0107_1_1", category: "Core", hours: 120, unit_price: 67.56, amount: 8107.2 }))
      .toBe("120 h · $67.56/h · $8,107.20");
  });
});

describe("CarePlanSupportsEditor (E2E #8)", () => {
  it("lists a line without a stated amount at hours × rate, marked as such, not $0.00", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CarePlanSupportsEditor carePlanId="cp-1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("$8,107.20")).toBeTruthy();
    expect(screen.getAllByText("hours × rate")).toHaveLength(1);
    expect(screen.getByText("$2,500.00")).toBeTruthy();
    // the genuinely unpriced line still reads $0.00 — nothing is made up for it
    expect(screen.getByText("$0.00")).toBeTruthy();
  });

  it("opens an unstated amount blank (as its hint says), showing hours × rate as the placeholder", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CarePlanSupportsEditor carePlanId="cp-1" />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit Core" }));
    const amount = (await screen.findByLabelText("Allocated ($)")) as HTMLInputElement;
    expect(amount.value).toBe("");
    expect(amount.placeholder).toBe("8107.20");
    expect(screen.getByText("Leave blank to use hours × unit price.")).toBeTruthy();
  });

  it("opens a stated amount as stated", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CarePlanSupportsEditor carePlanId="cp-1" />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Edit Capacity" }));
    const amount = (await screen.findByLabelText("Allocated ($)")) as HTMLInputElement;
    expect(amount.value).toBe("2500");
  });
});
