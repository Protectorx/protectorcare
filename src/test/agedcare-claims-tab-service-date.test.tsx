// C02: the Support at Home claims tab prices every line on the server, at its SERVICE DATE. Personal care
// delivered from 1 Oct 2026 is a Clinical support with no participant contribution (health.gov.au,
// "Personal care contribution change"). Before, the tab priced lines in the browser with today's caps and
// whichever means-test class's rate it found first. These tests render the tab with the database mocked and
// pin that: (1) a built claim carries exactly the server quote's numbers, never a browser-computed
// contribution, and an unpriceable line is written with no contribution (null), never 0; (2) validation
// refuses a draft whose contribution the server says is wrong for its service date and offers the reprice;
// (3) claims already sent with too high a contribution raise the overcharge warning; (4) export goes through
// the server, which rechecks under lock, and the file holds only the claims it exported, with its figures;
// (5) SEC12: a payment outcome line the server refuses is counted as refused, not reconciled; marking claims
// submitted logs and counts only those the server still held as exported.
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
const updates: Array<{ table: string; patch: Record<string, unknown>; ids: string[]; eqs: Record<string, unknown> }> = [];
// Claim ids whose update the server refuses (SEC12's trigger).
const refuseUpdate = new Set<string>();

function chain(table: string) {
  let mode: "select" | "insert" | "update" = "select";
  let upd: { table: string; patch: Record<string, unknown>; ids: string[]; eqs: Record<string, unknown> } | null = null;
  const c: Record<string, unknown> = {};
  const sel: Record<string, unknown> = {};
  let one = false;
  for (const m of ["select", "order", "limit", "lte", "or", "single"]) c[m] = () => c;
  c.maybeSingle = () => { one = true; return c; };
  c.eq = (col: string, v: unknown) => { if (upd) upd.eqs[col] = v; else sel[col] = v; return c; };
  c.in = (col: string, v: string[]) => { if (upd && col === "id") upd.ids = v; return c; };
  c.insert = (row: Record<string, unknown>) => { mode = "insert"; inserts.push({ table, row }); return c; };
  c.update = (patch: Record<string, unknown>) => { mode = "update"; upd = { table, patch, ids: [], eqs: {} }; updates.push(upd); return c; };
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => {
    // An update reports the rows it moved: those named whose status still matches the .eq("status") guard.
    const moved = () => (upd!.ids).filter((id) => {
      const row = (tables[table] ?? []).find((x) => (x as { id: string }).id === id) as { status?: string } | undefined;
      return row && (upd!.eqs.status === undefined || row.status === upd!.eqs.status);
    }).map((id) => ({ id }));
    const refused = mode === "update" && refuseUpdate.has(String(upd!.eqs.id));
    const r: Res = mode === "insert" ? { data: { id: `new-${inserts.length}` }, error: null }
      : refused ? { data: null, error: { message: "claim_status_move: a Support at Home claim cannot go from draft to paid", code: "23514" } }
      : mode === "update" ? { data: moved(), error: null }
      : one ? { data: (tables[table] ?? []).find((x) => Object.entries(sel).every(([k, v]) => (x as Record<string, unknown>)[k] === v)) ?? null, error: null }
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
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a), info: vi.fn() } }));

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
  toastError.mockReset();
  toastSuccess.mockReset();
  refuseUpdate.clear();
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

  it("refuses a draft still charging the Independence rate for personal care on 1 Oct 2026, reprices it, then validates it", async () => {
    tables.aged_care_claims = [{
      id: "claim-1", status: "draft", claim_reference: "SAH-1", service_record_id: SR_OCT, service_code: "SAH-PC",
      service_category: "independence", service_date_from: "2026-10-01", service_date_to: "2026-10-01", quantity: 2,
      unit: "Hour", unit_price: 80, participant_contribution: 11.2, subsidy_amount: 148.8, total: 160,
      clients: { name: "Pat", aged_care_number_mask: "AC1" },
    }];
    // The server's view follows the claim as it is stored now (expected: clinical, no contribution).
    const recheckFromTable = () => (tables.aged_care_claims as Array<Record<string, unknown>>).map((c) => ({
      claim_id: c.id, status: c.status, service_date: "2026-10-01", contribution_category: "clinical",
      stored_category: c.service_category, price_cap: "80", total: String(c.total),
      stored_contribution: String(c.participant_contribution), stored_subsidy: String(c.subsidy_amount),
      expected_contribution: "0.00", contribution_mismatch: Number(c.participant_contribution) !== 0,
      category_mismatch: c.service_category !== "clinical", problem: null,
    }));
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_recheck_claims") return { data: recheckFromTable(), error: null };
      if (fn === "sah_reprice_draft_claims") {
        tables.aged_care_claims = (tables.aged_care_claims as Array<Record<string, unknown>>).map((c) => ({
          ...c, service_category: "clinical", participant_contribution: 0, subsidy_amount: 160 }));
        return { data: { repriced: 1, unchanged: 0, not_draft: 0 }, error: null };
      }
      return { data: [], error: null };
    });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Validate drafts \(1\)/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/ParticipantContribution should be \$0 \(clinical on the service date\)/);
    expect(within(dialog).getByRole("button", { name: /Mark 0 validated/ })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: /Update drafts to the service-date rules/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_reprice_draft_claims", { _claim_ids: ["claim-1"] }));
    // After the reprice the draft is checked again and now passes: only then can it be validated.
    const markOne = await within(dialog).findByRole("button", { name: /Mark 1 validated/ });
    expect(updates.some((u) => u.patch.status === "validated")).toBe(false);
    fireEvent.click(markOne);
    await waitFor(() => expect(updates.some((u) => u.patch.status === "validated")).toBe(true));
    const v = updates.find((u) => u.patch.status === "validated")!;
    expect(v.ids).toEqual(["claim-1"]);
    expect(v.eqs.status).toBe("draft");
  });

  it("refuses a draft the server no longer holds as a draft (another user moved it)", async () => {
    tables.aged_care_claims = [{
      id: "claim-6", status: "draft", claim_reference: "SAH-6", service_record_id: null, service_code: "SAH-PC",
      service_category: "clinical", service_date_from: "2026-10-01", service_date_to: "2026-10-01", quantity: 2,
      unit: "Hour", unit_price: 80, participant_contribution: 0, subsidy_amount: 160, total: 160,
      clients: { name: "Pat", aged_care_number_mask: "AC1" },
    }];
    // Same figures, but on the server it is already validated: this page's draft copy must not be acted on.
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_recheck_claims") return { data: [{
        claim_id: "claim-6", status: "validated", service_date: "2026-10-01", contribution_category: "clinical",
        stored_category: "clinical", price_cap: "80", total: "160", stored_contribution: "0", stored_subsidy: "160",
        expected_contribution: "0", contribution_mismatch: false, category_mismatch: false, problem: null,
      }], error: null };
      return { data: [], error: null };
    });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Validate drafts \(1\)/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Could not be checked against the rules on its service date/);
    expect(within(dialog).getByRole("button", { name: /Mark 0 validated/ })).toBeDisabled();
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

  it("export goes through the server: a claim it returns to draft writes no file and is not marked by the page", async () => {
    tables.aged_care_claims = [{
      id: "claim-3", status: "validated", claim_reference: "SAH-3", service_record_id: SR_OCT, service_code: "SAH-PC",
      service_category: "independence", service_date_from: "2026-10-01", service_date_to: "2026-10-01", quantity: 2,
      unit: "Hour", unit_price: 80, participant_contribution: 11.2, subsidy_amount: 148.8, total: 160,
      clients: { name: "Pat", aged_care_number_mask: "AC1" },
    }];
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_export_validated_claims") return { data: [
        { claim_id: "claim-3", outcome: "returned_to_draft", reason: "contribution_mismatch", batch_id: null },
      ], error: null };
      return { data: [], error: null };
    });
    const createUrl = vi.fn(() => "blob:x");
    URL.createObjectURL = createUrl as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Export CSV \(1\)/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(String(toastError.mock.calls[0][0])).toMatch(/1 returned to draft/);
    expect(rpc).toHaveBeenCalledWith("sah_export_validated_claims", { _claim_ids: ["claim-3"] });
    expect(createUrl).not.toHaveBeenCalled();
    // The page writes no claim status itself: the server decides what is exported or returned.
    expect(updates.filter((u) => u.table === "aged_care_claims")).toHaveLength(0);
  });

  it("export writes only the claims the server exported, with the server's figures (not the page's copy)", async () => {
    const base = {
      service_record_id: null, service_code: "SAH-PC", service_category: "independence", service_date_from: "2026-10-01",
      service_date_to: "2026-10-01", quantity: 2, unit: "Hour", unit_price: 80, participant_contribution: 11.2,
      subsidy_amount: 148.8, total: 160, clients: { name: "Pat", aged_care_number_mask: "AC1" },
    };
    // The page still holds an old 11.20 copy of both.
    tables.aged_care_claims = [
      { ...base, id: "claim-4", status: "validated", claim_reference: "SAH-4" },
      { ...base, id: "claim-5", status: "validated", claim_reference: "SAH-5" },
    ];
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_export_validated_claims") return { data: [
        { claim_id: "claim-4", outcome: "exported", reason: null, batch_id: "b1", claim_reference: "SAH-4", aged_care_id: "AC1",
          service_code: "SAH-PC", service_category: "clinical", service_date_from: "2026-10-01", service_date_to: "2026-10-01",
          quantity: "2", unit: "Hour", unit_price: "80", participant_contribution: "0.00", subsidy_amount: "160.00", total: "160.00" },
        { claim_id: "claim-5", outcome: "not_validated", reason: "draft", batch_id: null },
      ], error: null };
      return { data: [], error: null };
    });
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return "blob:x"; }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = vi.fn();
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Export CSV \(2\)/ }));
    await waitFor(() => expect(blobs.length + toastError.mock.calls.length).toBeGreaterThan(0));
    HTMLAnchorElement.prototype.click = realClick;
    expect(toastError).not.toHaveBeenCalled();
    const csvText = await new Promise<string>((resolve) => {
      const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blobs[0]);
    });
    const lines = csvText.split("\n");
    expect(lines).toHaveLength(2); // header + claim-4 only
    expect(lines[1]).toBe("SAH-4,AC1,SAH-PC,clinical,01/10/2026,01/10/2026,2,Hour,80,0,160,160");
    expect(updates.filter((u) => u.table === "aged_care_claims")).toHaveLength(0);
  });

  it("downloads the exported claims again from their stored figures", async () => {
    tables.aged_care_claims = [{
      id: "claim-7", status: "exported", claim_reference: "SAH-7", service_record_id: null, service_code: "SAH-PC",
      service_category: "clinical", service_date_from: "2026-10-01", service_date_to: "2026-10-01", quantity: 2,
      unit: "Hour", unit_price: 80, participant_contribution: 0, subsidy_amount: 160, total: 160,
      clients: { name: "Pat", aged_care_number_mask: "AC1" },
    }];
    rpc.mockImplementation(async () => ({ data: [], error: null }));
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return "blob:x"; }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = vi.fn();
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: /Download exported again \(1\)/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    HTMLAnchorElement.prototype.click = realClick;
    const csvText = await new Promise<string>((resolve) => {
      const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blobs[0]);
    });
    expect(csvText.split("\n")[1]).toBe("SAH-7,AC1,SAH-PC,clinical,01/10/2026,01/10/2026,2,Hour,80,0,160,160");
  });
  it("payment outcome import: a line the server refuses is counted as refused, and logs no outcome event (SEC12)", async () => {
    tables.aged_care_claims = [
      { id: "k-ok", tenant_id: TENANT, claim_reference: "SAH-OK", status: "exported", total: 140, client_id: CLIENT },
      { id: "k-no", tenant_id: TENANT, claim_reference: "SAH-NO", status: "draft", total: 70, client_id: CLIENT },
    ];
    refuseUpdate.add("k-no");
    const { container } = renderTab();
    const input = await waitFor(() => {
      const el = container.querySelector('input[type="file"]');
      if (!el) throw new Error("no outcome input yet");
      return el as HTMLInputElement;
    });
    const csv = "claim_reference,payment_status,paid_amount\nSAH-OK,paid,140\nSAH-NO,paid,70\nSAH-GONE,paid,10\n";
    fireEvent.change(input, { target: { files: [{ name: "outcome.csv", text: async () => csv }] } });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(toastSuccess.mock.calls[0][0]).toBe(
      "Reconciled 1 outcome(s) · 1 reference(s) not found · 1 refused by the server (the claim is not awaiting an outcome, or the amount paid is missing, below nil or more than the claim)");
    const outcomeEvents = inserts.filter((i) => i.table === "aged_care_claim_events" && i.row.event_type === "payment_outcome");
    expect(outcomeEvents.map((e) => e.row.claim_id)).toEqual(["k-ok"]);
    expect(updates.filter((u) => u.table === "aged_care_claims").map((u) => u.eqs.id)).toEqual(["k-ok", "k-no"]);
  });
  it("mark submitted logs and counts only the claims the server still held as exported (SEC12)", async () => {
    tables.aged_care_claims = [
      { id: "k-a", tenant_id: TENANT, claim_reference: "SAH-A", status: "exported", total: 70, client_id: CLIENT },
      { id: "k-b", tenant_id: TENANT, claim_reference: "SAH-B", status: "exported", total: 70, client_id: CLIENT },
    ];
    renderTab();
    const button = await screen.findByRole("button", { name: /Mark submitted \(staged\) \(2\)/ });
    // Another user moved k-b on before this click: the server's copy changes, the page still shows it as exported.
    const rows = tables.aged_care_claims as Array<Record<string, unknown>>;
    tables.aged_care_claims = [rows[0], { ...rows[1], status: "submitted" }];
    fireEvent.click(button);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(toastSuccess.mock.calls[0][0]).toMatch(/^1 claim\(s\) marked submitted/);
    const staged = inserts.filter((i) => i.table === "aged_care_claim_events" && i.row.event_type === "submitted_staged");
    expect(staged.map((e) => e.row.claim_id)).toEqual(["k-a"]);
    const upd = updates.find((u) => u.table === "aged_care_claims" && u.patch.status === "submitted");
    expect(upd?.eqs.status).toBe("exported");
    expect(upd?.patch).not.toHaveProperty("submitted_at");
  });
});
