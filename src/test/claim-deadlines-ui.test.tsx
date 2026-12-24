// NDIS claim deadlines through the UI (board task C03): the Billing Ops panel, the dashboard card and the
// NDIS Claims list. The data comes from public.ndis_claim_ageing, mocked here as a PostgREST-ish chain.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgeingRow } from "@/lib/claim-deadline";

type Res = { data: unknown; error: { message: string } | null };
let tables: Record<string, Res>;
let calls: Array<{ table: string; method: string; args: unknown[] }>;
function chain(table: string) {
  const c: Record<string, unknown> = {};
  // A query filtered on .is("payment_status", null) reads tables["<table>:unlodged"] when the test sets one, so
  // two queries on one table can return different rows.
  let key = table;
  for (const m of ["select", "is", "order", "limit", "in", "eq", "neq", "gte", "lte", "or"]) {
    c[m] = (...args: unknown[]) => {
      calls.push({ table, method: m, args });
      if (m === "is" && args[0] === "payment_status" && tables[`${table}:unlodged`]) key = `${table}:unlodged`;
      return c;
    };
  }
  const res = () => tables[key] ?? { data: [], error: null };
  c.maybeSingle = () => Promise.resolve({ data: (res().data as unknown[] | null)?.[0] ?? null, error: res().error });
  c.single = c.maybeSingle;
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res()).then(ok, bad);
  return c;
}
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => chain(t), rpc: vi.fn(),
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }), getSession: async () => ({ data: { session: null } }) },
  },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => chain(t) }, dbRpc: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t1", name: "Harbour Care" }, user: { id: "u1" }, roles: ["manager"] }),
}));
vi.mock("@/components/ModuleHeader", () => ({
  ModuleHeader: ({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) =>
    <div><h2>{title}</h2><p>{description}</p>{actions}</div>,
}));
vi.mock("@/components/registration/ClaimingGate", () => ({
  ClaimingGateBanner: () => null,
  useCanClaimDirectly: () => ({ canClaim: true, isLoading: false, ctx: null }),
}));
vi.mock("@/lib/client-pii", () => ({ getClientsNdis: vi.fn(async () => ({})) }));
vi.mock("@/lib/ndis-claim-repo", () => ({
  loadCurrentPriceGuide: vi.fn(), loadProviderProfile: vi.fn(), logClaimEvent: vi.fn(),
  deriveClaimReference: (id: string) => id, previewClaimPricingRegion: vi.fn(async () => null),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import ClaimDeadlinesPanel from "@/components/finance/ClaimDeadlinesPanel";
import { ClaimDeadlinesCard } from "@/components/dashboard/ClaimDeadlinesCard";
import NDISClaimsManager from "@/components/client-management/NDISClaimsManager";
import { setOrgTimeZone } from "@/lib/org-date";

function row(over: Partial<AgeingRow>): AgeingRow {
  return {
    source_kind: "claim", source_id: `id-${Math.random().toString(36).slice(2)}`, tenant_id: "t1", client_id: "c1",
    shift_id: null, client_name: "Sam Lee", stage: "claim_draft", delivered_on: "2026-12-01",
    support_item_number: "01_011_0107_1_1", amount: 120, claim_route: null, claim_reference: null, note: null,
    today: "2027-01-30", age_days: 60, statutory_window_days: 90, window_days: 90, warn_window_days: 90,
    warn_deadline: "2027-03-01", deadline: "2027-03-01", days_left: 30, level: "due_soon", work_order: 3,
    ...over,
  };
}

function show(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

beforeEach(() => { tables = {}; calls = []; });

describe("Billing Ops: claim deadlines panel", () => {
  it("reads the ageing view for the signed-in organisation only", async () => {
    tables.ndis_claim_ageing = { data: [], error: null };
    show(<ClaimDeadlinesPanel />);
    await screen.findByText(/Nothing is waiting to be claimed/);
    expect(calls).toContainEqual({ table: "ndis_claim_ageing", method: "eq", args: ["tenant_id", "t1"] });
    // sorted by the work order first, so a cut-off at the row limit keeps the most urgent rows
    const orders = calls.filter((c) => c.table === "ndis_claim_ageing" && c.method === "order").map((c) => c.args[0]);
    expect(orders).toEqual(["work_order", "days_left", "delivered_on"]);
  });

  it("shows tiles per level and, by default, only what needs action, most urgent first", async () => {
    tables.ndis_claim_ageing = {
      data: [
        row({ client_name: "On Track", level: "ok", days_left: 70, amount: 10 }),
        row({ client_name: "Due Soon", level: "due_soon", days_left: 25, amount: 20 }),
        row({ client_name: "Last Days", level: "final", days_left: 2, amount: 30 }),
        row({ client_name: "Lapsed", level: "expired", days_left: -3, amount: 40, source_kind: "shift", stage: "not_invoiced", note: "Shift not billed: no price set" }),
      ],
      error: null,
    };
    show(<ClaimDeadlinesPanel />);
    await screen.findByText("Last Days");
    const items = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("Last Days");
    expect(items[1]).toContain("Due Soon");
    expect(items[2]).toContain("Lapsed");
    expect(screen.queryByText("On Track")).toBeNull();
    // the shift that is not billed yet says why, and what to do
    expect(items[2]).toContain("Shift not billed: no price set");
    expect(items[2]).toContain("Not billed yet");
    // tile counts and amounts
    const finalTile = screen.getByRole("button", { name: /^5 days or fewer left/ });
    expect(finalTile.textContent).toContain("1");
    expect(finalTile.textContent).toContain("$30.00");
    // the over-90-days tile only shows when there is something in it
    expect(screen.queryByRole("button", { name: /Over 90 days old/ })).toBeNull();
    // a missed deadline explains the only way left to be paid
    expect(screen.getByText(/Claim and Payment Enquiry/)).toBeTruthy();
  });

  it("filters to one level from its tile, and back", async () => {
    tables.ndis_claim_ageing = {
      data: [row({ client_name: "On Track", level: "ok", days_left: 70 }), row({ client_name: "Due Soon" })],
      error: null,
    };
    show(<ClaimDeadlinesPanel />);
    await screen.findByText("Due Soon");
    fireEvent.click(screen.getByRole("button", { name: /More than 30 days left/ }));
    expect(screen.getByText("On Track")).toBeTruthy();
    expect(screen.queryByText("Due Soon")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show what needs action/ }));
    expect(screen.getByText("Due Soon")).toBeTruthy();
  });

  it("explains supports delivered before 1 Dec 2026 that are past 90 days", async () => {
    tables.ndis_claim_ageing = {
      data: [row({ client_name: "Old One", level: "past_90_days", days_left: -40, delivered_on: "2026-09-01", window_days: 730 })],
      error: null,
    };
    show(<ClaimDeadlinesPanel />);
    await screen.findByText("Old One");
    expect(screen.getByRole("button", { name: /Over 90 days old/ })).toBeTruthy();
    expect(screen.getByText(/increasing its scrutiny of older claims/)).toBeTruthy();
    expect(screen.getByText("40 days past the 90-day mark")).toBeTruthy();
  });

  it("a load failure is an error, never 'nothing waiting'", async () => {
    tables.ndis_claim_ageing = { data: null, error: { message: "permission denied for view ndis_claim_ageing" } };
    show(<ClaimDeadlinesPanel />);
    expect((await screen.findByRole("alert")).textContent).toContain("permission denied");
    expect(screen.queryByText(/Nothing is waiting/)).toBeNull();
  });

  it("a support delivered before 1 Dec 2026 shows its 90-day date and how long the gate still accepts it", async () => {
    tables.ndis_claim_ageing = {
      data: [row({ client_name: "Pre Dec", level: "urgent", days_left: 7, delivered_on: "2026-10-01", statutory_window_days: 730,
                   window_days: 730, warn_deadline: "2026-12-30", deadline: "2028-09-30", work_order: 1 })],
      error: null,
    };
    show(<ClaimDeadlinesPanel />);
    const li = (await screen.findByText("Pre Dec")).closest("li")!;
    expect(within(li).getByTitle("Claim by 2026-12-30, 90 days after delivery (the claim gate still accepts it until 2028-09-30)")).toBeTruthy();
  });

  it("says when only the first rows are shown", async () => {
    tables.ndis_claim_ageing = { data: Array.from({ length: 2000 }, (_, i) => row({ client_name: `P${i}`, level: "final", days_left: 1, work_order: 0 })), error: null };
    show(<ClaimDeadlinesPanel />);
    expect(await screen.findByText(/Only the first 2000 supports are shown and counted, in the order above/)).toBeTruthy();
  });
});

describe("Dashboard: claim deadlines card", () => {
  it("counts what needs claiming soon and names the next deadline", async () => {
    tables.ndis_claim_ageing = {
      data: [
        row({ client_name: "Next Up", level: "final", days_left: 1 }),
        row({ level: "urgent", days_left: 9 }),
        row({ level: "urgent", days_left: 12 }),
        row({ level: "ok", days_left: 80 }),
      ],
      error: null,
    };
    show(<ClaimDeadlinesCard />);
    await screen.findByText("3 delivered supports need claiming soon");
    expect(screen.getByText("5 days or fewer left").parentElement?.textContent).toContain("1");
    expect(screen.getByText("15 days or fewer left").parentElement?.textContent).toContain("2");
    expect(screen.getByText(/Next: Next Up/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open claim deadlines" }).getAttribute("href")).toBe("/admin/billing-ops#claim-deadlines");
  });

  it("counts a support with 30 days left, not only the last few days", async () => {
    tables.ndis_claim_ageing = { data: [row({ level: "due_soon", days_left: 30 }), row({ level: "ok", days_left: 80 })], error: null };
    show(<ClaimDeadlinesCard />);
    expect(await screen.findByText("1 delivered support needs claiming soon")).toBeTruthy();
    expect(screen.getByText("30 days or fewer left").parentElement?.textContent).toContain("1");
  });

  it("says nothing is close when every support has more than 30 days", async () => {
    tables.ndis_claim_ageing = { data: [row({ level: "ok", days_left: 80 })], error: null };
    show(<ClaimDeadlinesCard />);
    expect(await screen.findByText("Nothing is within 30 days of the 90-day claiming deadline")).toBeTruthy();
  });

  it("says 'at least' when the row limit was reached", async () => {
    tables.ndis_claim_ageing = { data: Array.from({ length: 2000 }, () => row({ level: "final", days_left: 2, work_order: 0 })), error: null };
    show(<ClaimDeadlinesCard />);
    expect(await screen.findByText("at least 2000 delivered supports need claiming soon")).toBeTruthy();
  });

  it("is not computable when the view fails to load", async () => {
    tables.ndis_claim_ageing = { data: null, error: { message: "boom" } };
    show(<ClaimDeadlinesCard />);
    expect(await screen.findByText(/Not computable: claim deadlines failed to load/)).toBeTruthy();
  });
});

describe("NDIS Claims: lodge-by deadlines", () => {
  beforeEach(() => {
    // Only Date is faked, so react-query's timers still run. 30 Jan 2027, 9 am local time.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 0, 30, 9, 0, 0));
  });
  afterEach(() => { vi.useRealTimers(); });

  function claim(over: Record<string, unknown>) {
    return {
      id: `c-${Math.random().toString(36).slice(2)}`, client_id: "p1", clients: { name: "Pat" }, support_item_number: "01_011_0107_1_1",
      quantity: 2, unit_price: 60, total: 120, status: "draft", payment_status: null, claim_date: "2026-12-01",
      supports_delivered_from: "2026-12-01", pricing_region: "national", pricing_region_detail: null,
      ...over,
    };
  }

  it("badges each claim from the ageing view and warns when any is within 30 days", async () => {
    tables.ndis_claims = {
      data: [
        claim({ id: "c-due", clients: { name: "Draft Due" } }),
        claim({ id: "c-exp", clients: { name: "Pat Exported" }, payment_status: "pending" }),
        claim({ id: "c-sub", clients: { name: "Pat Submitted" }, status: "submitted" }),
        claim({ id: "c-rej", clients: { name: "Rejected" }, status: "rejected", payment_status: "rejected" }),
        claim({ id: "c-gone", clients: { name: "Replaced Rejection" }, status: "rejected", payment_status: "rejected" }),
      ],
      error: null,
    };
    // the view lists the draft, the rejection, and the export with no outcome; not the replaced rejection
    tables.ndis_claim_ageing = {
      data: [
        row({ source_id: "c-due", level: "due_soon", days_left: 30 }),
        row({ source_id: "c-rej", stage: "claim_rejected", level: "final", days_left: 0, work_order: 0 }),
        row({ source_id: "c-exp", stage: "awaiting_outcome", level: "urgent", days_left: 9, work_order: 1 }),
        row({ source_kind: "shift", source_id: "s-1", stage: "not_invoiced", level: "final", days_left: 1, work_order: 0 }),
      ],
      error: null,
    };
    show(<NDISClaimsManager />);
    const draftRow = (await screen.findByText("Draft Due")).closest("tr")!;
    expect(await within(draftRow).findByText("Due soon")).toBeTruthy();
    expect(within(draftRow).getByText("30 days left")).toBeTruthy();
    const rejectedRow = screen.getByText("Rejected").closest("tr")!;
    expect(within(rejectedRow).getByText("Final days")).toBeTruthy();
    expect(within(rejectedRow).getByText("Last day")).toBeTruthy();
    expect(within(screen.getByText("Pat Exported").closest("tr")!).getByText("9 days left")).toBeTruthy();
    for (const lodged of ["Pat Submitted", "Replaced Rejection"]) {
      const tr = screen.getByText(lodged).closest("tr")!;
      expect(within(tr).queryByText(/days? left|Last day|Due soon/)).toBeNull();
    }
    // claims only: the shift row in the view is not counted here
    expect(screen.getByRole("status").textContent).toContain("3 claims have 30 days or fewer left");
  });

  it("loads drafts never exported even when they are not among the newest 200", async () => {
    tables.ndis_claims = { data: [claim({ id: "c-new", clients: { name: "Newest" }, created_at: "2027-01-25T00:00:00Z" })], error: null };
    tables["ndis_claims:unlodged"] = { data: [claim({ id: "c-old", clients: { name: "Old Draft" }, created_at: "2026-12-01T00:00:00Z" })], error: null };
    tables.ndis_claim_ageing = { data: [row({ source_id: "c-old" })], error: null };
    show(<NDISClaimsManager />);
    const tr = (await screen.findByText("Old Draft")).closest("tr")!;
    expect(await within(tr).findByText("30 days left")).toBeTruthy();
    expect(screen.getByText("Newest")).toBeTruthy();
    expect(calls).toContainEqual({ table: "ndis_claims", method: "is", args: ["payment_status", null] });
    expect(calls.some((c) => c.table === "ndis_claims" && c.method === "or")).toBe(false);
  });

  it("no banner when nothing is close", async () => {
    tables.ndis_claims = { data: [claim({ id: "c-fresh", clients: { name: "Fresh" } })], error: null };
    tables.ndis_claim_ageing = { data: [row({ source_id: "c-fresh", level: "ok", days_left: 85, work_order: 4 })], error: null };
    show(<NDISClaimsManager />);
    const tr = (await screen.findByText("Fresh")).closest("tr")!;
    expect(await within(tr).findByText("On track")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the new-claim form says when the service date is close to, or past, the deadline", async () => {
    tables.ndis_claims = { data: [], error: null };
    show(<NDISClaimsManager />);
    fireEvent.click(await screen.findByRole("button", { name: /New Claim/ }));
    const from = (await screen.findByText("Service from *")).parentElement!.querySelector("input")!;
    fireEvent.change(from, { target: { value: "2026-12-26" } });   // 35 days: on track, no message
    expect(screen.queryByTestId("claim-form-deadline")).toBeNull();
    fireEvent.change(from, { target: { value: "2026-12-05" } });   // 56 days: 34 left, still on track
    expect(screen.queryByTestId("claim-form-deadline")).toBeNull();
    fireEvent.change(from, { target: { value: "2026-12-01" } });   // 60 days: 30 left
    expect(screen.getByTestId("claim-form-deadline").textContent).toContain("Lodge this claim by 2027-03-01: 30 days left");
    fireEvent.change(from, { target: { value: "2026-11-30" } });   // before 1 Dec 2026, 61 days: the 90-day date, not 2028
    expect(screen.getByTestId("claim-form-deadline").textContent).toContain("Lodge this claim by 2027-02-28: 29 days left");
    fireEvent.change(from, { target: { value: "2026-10-01" } });   // before 1 Dec 2026, 121 days
    expect(screen.getByTestId("claim-form-deadline").textContent).toContain("before 1 Dec 2026. It can still be saved until 2028-09-30");
    fireEvent.change(from, { target: { value: "2024-12-01" } });   // past the 730-day window
    const text = screen.getByTestId("claim-form-deadline").textContent;
    expect(text).toContain("past the 730-day claiming timeframe, so the claim will be refused here");
    expect(text).toContain("Claim and Payment Enquiry");
    expect(text).toContain("Do not change the service date");
  });

  it("the form says when only the organisation's own window has passed", async () => {
    tables.claim_gate_config = { data: [{ price_cap_mode: "warn", claim_window_days: 30, require_attendance: false }], error: null };
    tables.ndis_claims = { data: [], error: null };
    show(<NDISClaimsManager />);
    fireEvent.click(await screen.findByRole("button", { name: /New Claim/ }));
    const from = (await screen.findByText("Service from *")).parentElement!.querySelector("input")!;
    fireEvent.change(from, { target: { value: "2026-12-21" } });   // 40 days, statutory 90, organisation 30
    await waitFor(() => expect(screen.getByTestId("claim-form-deadline").textContent)
      .toContain("past your organisation's own 30-day claim window"));
    expect(screen.getByTestId("claim-form-deadline").textContent).not.toContain("Claim and Payment Enquiry");
  });
});

describe("NDIS Claims: a new claim's service dates (Q10)", () => {
  // 00:54 on 24 Dec 2026 in Sydney, when the UTC date is still 23 Dec
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T13:54:00Z"));
    setOrgTimeZone("Australia/Sydney");
  });
  afterEach(() => { vi.useRealTimers(); setOrgTimeZone("UTC"); });

  it("default to the organisation's today, not the UTC date", async () => {
    tables.ndis_claims = { data: [], error: null };
    tables.ndis_claim_ageing = { data: [], error: null };
    show(<NDISClaimsManager />);
    fireEvent.click(await screen.findByRole("button", { name: /New Claim/ }));
    const from = (await screen.findByText("Service from *")).parentElement!.querySelector("input") as HTMLInputElement;
    const to = screen.getByText("Service to *").parentElement!.querySelector("input") as HTMLInputElement;
    expect(from.value).toBe("2026-12-24");
    expect(to.value).toBe("2026-12-24");
  });
});
