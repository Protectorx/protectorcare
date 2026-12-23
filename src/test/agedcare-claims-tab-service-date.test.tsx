// C02: the Support at Home claims tab prices every line on the server, at its SERVICE DATE. Personal care
// delivered from 1 Oct 2026 is a Clinical support with no participant contribution (health.gov.au,
// "Personal care contribution change"). Before, the tab priced lines in the browser with today's caps and
// whichever means-test class's rate it found first. These tests render the tab with the database mocked and
// pin that: (1) a built claim carries exactly the server quote's numbers, never a browser-computed
// contribution, and an unpriceable line is written with no contribution (null), never 0; (2) validation
// refuses a draft whose contribution the server says is wrong for its service date and offers the reprice;
// (3) claims already sent with too high a contribution raise the overcharge warning.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SR_OCT = "aaaaaaaa-0001-4aaa-8aaa-aaaaaaaaaaaa";
const SR_NOCLASS = "aaaaaaaa-0002-4aaa-8aaa-aaaaaaaaaaaa";

type Res = { data: unknown; error: { message: string; code?: string } | null };
let tables: Record<string, unknown[]> = {};
const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
const updates: Array<{ table: string; patch: Record<string, unknown> }> = [];

function chain(table: string) {
  let mode: "select" | "insert" | "update" = "select";
  const c: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "eq", "in", "lte", "or", "single", "maybeSingle"]) c[m] = () => c;
  c.insert = (row: Record<string, unknown>) => { mode = "insert"; inserts.push({ table, row }); return c; };
  c.update = (patch: Record<string, unknown>) => { mode = "update"; updates.push({ table, patch }); return c; };
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => {
    const r: Res = mode === "insert" ? { data: { id: `new-${inserts.length}` }, error: null }
      : mode === "update" ? { data: null, error: null }
      : { data: tables[table] ?? [], error: null };
    return Promise.resolve(r).then(ok, bad);
  };
  return c;
}
const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: { from: (t: string) => chain(t) },
  dbRpc: (...args: unknown[]) => rpc(...args),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: TENANT }, user: { id: "u1" }, hasRole: (r: string) => r === "company_admin" }),
}));
vi.mock("@/components/registration/ClaimingGate", () => ({
  ClaimingGateBanner: () => null,
  useCanClaimDirectly: () => ({ canClaim: true }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { AgedCareClaimsTab } from "@/components/client-management/AgedCareClaimsTab";

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><AgedCareClaimsTab /></QueryClientProvider>);
}

const quoteOct = {
  service_record_id: SR_OCT, service_code: "SAH-PC", service_type: "personal_care", contribution_category: "clinical",
  unit: "Hour", price_cap: "80", unit_price: "80", quantity: "2", total: "160.00", contribution_percent: "0",
  participant_contribution: "0.00", subsidy_amount: "160.00", problem: null,
};
const quoteNoClass = {
  service_record_id: SR_NOCLASS, service_code: "SAH-DA", service_type: null, contribution_category: "everyday_living",
  unit: "Hour", price_cap: "75", unit_price: "70", quantity: "1", total: "70.00", contribution_percent: null,
  participant_contribution: null, subsidy_amount: null, problem: "no_means_test_class",
};

beforeEach(() => {
  inserts.length = 0;
  updates.length = 0;
  rpc.mockReset();
  tables = {
    aged_care_claims: [],
    sah_price_guide: [{ service_code: "SAH-PC", service_name: "Self-care", service_category: "independence", unit: "Hour",
      price_cap: 80, effective_from: "2025-11-01", effective_to: null, is_active: true }],
    service_records: [
      { id: SR_OCT, client_id: CLIENT, service_date: "2026-10-01", service_type: "SAH-PC", hours: 2, rate: 80, total: 160,
        status: "approved", clients: { name: "Pat" } },
      { id: SR_NOCLASS, client_id: CLIENT, service_date: "2026-10-06", service_type: "SAH-DA", hours: 1, rate: 70, total: 70,
        status: "approved", clients: { name: "Pat" } },
    ],
  };
});

describe("AgedCareClaimsTab prices at the service date (C02)", () => {
  it("builds claims from the server quote: personal care from 1 Oct 2026 has no contribution; an unpriceable line has none at all", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_quote_service_records") return { data: [quoteOct, quoteNoClass], error: null };
      return { data: [], error: null };
    });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Build claims \(2\)/ }));
    const dialog = await screen.findByRole("dialog");
    // The dialog shows the server's view: Clinical, $0.00 for the 1 Oct personal care line.
    await within(dialog).findByText(/\(clinical\)/);
    fireEvent.click(within(dialog).getAllByRole("checkbox")[0]); // select all
    fireEvent.click(within(dialog).getByRole("button", { name: /Build 2 claim\(s\)/ }));
    await waitFor(() => expect(inserts.filter((i) => i.table === "aged_care_claims")).toHaveLength(2));

    const claims = inserts.filter((i) => i.table === "aged_care_claims").map((i) => i.row);
    const oct = claims.find((r) => r.service_record_id === SR_OCT)!;
    expect(oct).toMatchObject({
      service_code: "SAH-PC", service_category: "clinical", sah_service_type: "personal_care",
      unit_price: 80, quantity: 2, total: 160, contribution_percent: 0, participant_contribution: 0, subsidy_amount: 160,
    });
    const noClass = claims.find((r) => r.service_record_id === SR_NOCLASS)!;
    expect(noClass.participant_contribution).toBeNull();
    expect(noClass.subsidy_amount).toBeNull();
    expect(noClass.contribution_percent).toBeNull();
    // The build asked the server for exactly the selected records.
    const call = rpc.mock.calls.filter((c) => c[0] === "sah_quote_service_records").at(-1)!;
    expect(new Set((call[1] as { _service_record_ids: string[] })._service_record_ids)).toEqual(new Set([SR_OCT, SR_NOCLASS]));
  });

  it("refuses a draft still charging the Independence rate for personal care on 1 Oct 2026, and offers the reprice", async () => {
    tables.aged_care_claims = [{
      id: "claim-1", status: "draft", claim_reference: "SAH-1", service_record_id: SR_OCT, service_code: "SAH-PC",
      service_category: "independence", service_date_from: "2026-10-01", service_date_to: "2026-10-01", quantity: 2,
      unit: "Hour", unit_price: 80, participant_contribution: 11.2, subsidy_amount: 148.8, total: 160,
      clients: { name: "Pat", aged_care_number_mask: "AC1" },
    }];
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_recheck_claims") return { data: [{
        claim_id: "claim-1", status: "draft", service_date: "2026-10-01", contribution_category: "clinical", price_cap: "80",
        stored_contribution: "11.20", expected_contribution: "0.00", contribution_mismatch: true, problem: null,
      }], error: null };
      if (fn === "sah_reprice_draft_claims") return { data: { repriced: 1, unchanged: 0, not_draft: 0 }, error: null };
      return { data: [], error: null };
    });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Validate drafts \(1\)/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/ParticipantContribution should be \$0 \(clinical on the service date\)/);
    expect(within(dialog).getByRole("button", { name: /Mark 0 validated/ })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: /Update drafts to the service-date rules/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_reprice_draft_claims", { _claim_ids: ["claim-1"] }));
    // Nothing was marked validated.
    expect(updates.some((u) => u.patch.status === "validated")).toBe(false);
  });

  it("warns when claims already sent charged participants more than the service-date rules allow", async () => {
    tables.aged_care_claims = [{
      id: "claim-2", status: "submitted", claim_reference: "SAH-2", service_record_id: null, service_code: "SAH-PC",
      service_category: "independence", service_date_from: "2026-10-01", service_date_to: "2026-10-01", quantity: 2,
      unit: "Hour", unit_price: 80, participant_contribution: 11.2, subsidy_amount: 148.8, total: 160,
      clients: { name: "Pat", aged_care_number_mask: "AC1" },
    }];
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_recheck_claims") return { data: [{
        claim_id: "claim-2", status: "submitted", service_date: "2026-10-01", contribution_category: "clinical", price_cap: "80",
        stored_contribution: "11.20", expected_contribution: "0.00", contribution_mismatch: true, problem: null,
      }], error: null };
      return { data: [], error: null };
    });
    renderTab();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/1 claim\(s\) already sent charged participants \$11\.20 more/);
    expect(rpc).toHaveBeenCalledWith("sah_recheck_claims", { _claim_ids: ["claim-2"] });
  });
});
