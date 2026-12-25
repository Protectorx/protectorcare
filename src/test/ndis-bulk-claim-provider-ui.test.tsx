// M04 through the UI: NDIS Claims -> Bulk Claim CSV builds the NDIA file with the organisation's NDIS registration
// number and ABN on every row (tenant_registrations, tenants), shows them in the review dialog, and says plainly when
// either is missing. The database is mocked as a PostgREST-ish chain.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Res = { data: unknown; error: { message: string } | null };
let tables: Record<string, Res>;
let writes: Array<{ table: string; method: string; values: unknown }>;
function chain(table: string) {
  const c: Record<string, unknown> = {};
  // After .update(), the chain answers with tables["<table>:update"] when the test sets one.
  let key = table;
  for (const m of ["select", "is", "not", "order", "limit", "in", "eq", "neq", "gte", "lte", "or"]) c[m] = () => c;
  for (const m of ["insert", "update", "upsert"]) {
    c[m] = (values: unknown) => {
      writes.push({ table, method: m, values });
      if (m === "update" && tables[`${table}:update`]) key = `${table}:update`;
      return c;
    };
  }
  const res = () => tables[key] ?? { data: [], error: null };
  c.maybeSingle = () => Promise.resolve(res());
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
// mark_ndis_claims_exported answers rpcAnswer when a test sets one, else accepts every row it was given.
let rpcCalls: Array<{ fn: string; args: Record<string, unknown>; blobsAtCall: number }>;
let rpcAnswer: Res | null;
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: { from: (t: string) => chain(t) },
  dbRpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args, blobsAtCall: blobs.length });
    if (fn === "mark_ndis_claims_exported") {
      return rpcAnswer ?? { data: { accepted: (args._rows as Array<{ id: string }>).map((r) => r.id), refused: [] }, error: null };
    }
    return { data: null, error: null };
  }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t1", name: "Harbour Care" }, user: { id: "u1" }, roles: ["manager"] }),
}));
vi.mock("@/components/registration/ClaimingGate", () => ({
  ClaimingGateBanner: () => null,
  useCanClaimDirectly: () => ({ canClaim: true, isLoading: false, ctx: null }),
}));
vi.mock("@/lib/client-pii", () => ({ getClientsNdis: vi.fn(async () => ({ p1: "430000001" })) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import NDISClaimsManager from "@/components/client-management/NDISClaimsManager";

const draft = {
  id: "c1", client_id: "p1", clients: { name: "Pat" }, support_item_number: "01_011_0107_1_1", quantity: 2, hours: 2,
  unit_price: 60, total: 120, status: "draft", payment_status: null, claim_date: "2026-12-10",
  supports_delivered_from: "2026-12-10", supports_delivered_to: "2026-12-10", gst_code: "P2", claim_type: null,
  registration_number: null, abn: null, pricing_region: "national", pricing_region_detail: null,
  created_at: "2026-12-11T00:00:00Z",
};

let blobs: Blob[];
beforeEach(() => {
  tables = {
    ndis_claims: { data: [draft], error: null },
    ndis_price_guide: {
      data: [{ support_item_number: "01_011_0107_1_1", unit: "H", price_national: 67.56, price_remote: 94.58,
               price_very_remote: 101.34, effective_from: "2026-07-01", effective_to: null, support_item_name: "Assistance" }],
      error: null,
    },
    tenant_registrations: { data: { registration_number: "4050012345" }, error: null },
    tenants: { data: { abn: "51 824 753 556" }, error: null },
  };
  writes = [];
  blobs = [];
  rpcCalls = [];
  rpcAnswer = null;
  (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b: Blob) => { blobs.push(b); return "blob:x"; };
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter><NDISClaimsManager /></MemoryRouter></QueryClientProvider>);
}

async function blobText(b: Blob): Promise<string> {
  if (typeof b.text === "function") return b.text();
  return new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsText(b); });
}

async function openBulk() {
  show();
  await screen.findAllByText("Pat");
  fireEvent.click(screen.getByRole("button", { name: /Bulk Claim CSV/ }));
}

describe("NDIS Claims: the bulk claim file's provider columns", () => {
  it("shows and exports the organisation's registration number and ABN", async () => {
    await openBulk();
    const provider = await screen.findByTestId("bulk-provider");
    expect(provider.textContent).toBe("On every row: registration number 4050012345 · ABN 51 824 753 556");
    fireEvent.click(screen.getByRole("button", { name: /Export 1 to NDIA CSV/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const [header, row] = (await blobText(blobs[0])).trim().split(/\r?\n/);
    const cols = header.split(",").map((c) => c.replace(/^"|"$/g, ""));
    const cells = row.split(",").map((c) => c.replace(/^"|"$/g, ""));
    expect(cells[cols.indexOf("RegistrationNumber")]).toBe("4050012345");
    expect(cells[cols.indexOf("ABN of Support Provider")]).toBe("51824753556");
    // the claims were marked, in one call, BEFORE the file was handed over, with what the file carries
    const mark = rpcCalls.filter((c) => c.fn === "mark_ndis_claims_exported");
    expect(mark).toHaveLength(1);
    expect(mark[0].blobsAtCall).toBe(0);
    expect(mark[0].args._rows).toEqual([expect.objectContaining({
      id: "c1", claim_reference: "CLM-C1", registration_number: "4050012345", abn: "51824753556",
      ndis_number: "430000001", supports_delivered_from: "2026-12-10", supports_delivered_to: "2026-12-10", gst_code: "P2",
    })]);
    // and no claim row is written one by one any more
    expect(writes.some((w) => w.table === "ndis_claims" && w.method === "update")).toBe(false);
  });

  it("marks every claim of a file in the one call", async () => {
    tables.ndis_claims = { data: [draft, { ...draft, id: "c2", created_at: "2026-12-12T00:00:00Z" }], error: null };
    await openBulk();
    await screen.findByTestId("bulk-provider");
    fireEvent.click(screen.getByRole("button", { name: /Export 2 to NDIA CSV/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const mark = rpcCalls.filter((c) => c.fn === "mark_ndis_claims_exported");
    expect(mark).toHaveLength(1);
    expect((mark[0].args._rows as Array<{ id: string }>).map((r) => r.id).sort()).toEqual(["c1", "c2"]);
  });

  it("with no registration number on record, says where to add it and exports nothing", async () => {
    tables.tenant_registrations = { data: null, error: null };
    await openBulk();
    expect((await screen.findByRole("alert")).textContent).toContain("NDIS registration number is not on record, or not verified yet");
    // the notice, and the row's own error, both say where to add it
    expect(screen.getAllByText(/Admin, Registration/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: /Export 0 to NDIA CSV/ }).hasAttribute("disabled")).toBe(true);
  });

  it("with no ABN on record, warns but still exports", async () => {
    tables.tenants = { data: { abn: null }, error: null };
    await openBulk();
    expect(await screen.findByText(/no ABN on record \(Settings, Company\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Export 1 to NDIA CSV/ }).hasAttribute("disabled")).toBe(false);
  });

  it("downloads nothing when the call to mark the claims fails", async () => {
    rpcAnswer = { data: null, error: { message: "Only a manager or admin of the organisation can mark its claims as exported." } };
    const { toast } = await import("sonner");
    await openBulk();
    await screen.findByTestId("bulk-provider");
    fireEvent.click(screen.getByRole("button", { name: /Export 1 to NDIA CSV/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
      "The claims could not be marked as exported: Only a manager or admin of the organisation can mark its claims as exported. No file was downloaded; fix this and export again."));
    expect(blobs).toHaveLength(0);
  });

  it("downloads nothing when the server refuses every claim, and says why", async () => {
    rpcAnswer = { data: { accepted: [], refused: [{ id: "c1", claim_reference: "CLM-C1", message: "Price cap exceeded: capped at $67.56" }] }, error: null };
    const { toast } = await import("sonner");
    await openBulk();
    await screen.findByTestId("bulk-provider");
    fireEvent.click(screen.getByRole("button", { name: /Export 1 to NDIA CSV/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("No claim could be exported", { description: "Price cap exceeded: capped at $67.56" }));
    expect(blobs).toHaveLength(0);
  });

  it("puts only the claims the server accepted in the file, and names a refused one", async () => {
    tables.ndis_claims = { data: [draft, { ...draft, id: "c2", created_at: "2026-12-12T00:00:00Z" }], error: null };
    rpcAnswer = { data: { accepted: ["c2"], refused: [{ id: "c1", claim_reference: "CLM-C1", message: "Price cap exceeded" }] }, error: null };
    const { toast } = await import("sonner");
    await openBulk();
    await screen.findByTestId("bulk-provider");
    fireEvent.click(screen.getByRole("button", { name: /Export 2 to NDIA CSV/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const [, ...lines] = (await blobText(blobs[0])).trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("CLM-C2");
    expect(lines[0]).not.toContain("CLM-C1");
    expect(toast.warning).toHaveBeenCalledWith("Exported 1 claim line(s); 1 refused and left as drafts", { description: "CLM-C1: Price cap exceeded" });
  });

  it("a failed lookup opens no file and reports the error", async () => {
    tables.tenants = { data: null, error: { message: "timeout" } };
    const { toast } = await import("sonner");
    await openBulk();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't read your organisation's ABN: timeout"));
    expect(screen.queryByTestId("bulk-provider")).toBeNull();
  });
});

// Q21 / Q20 through the UI: a claim already in a file is left out unless the user chooses to send it again (and the
// server is told so), and a claim for supports not yet delivered is not exported.
describe("NDIS Claims: a claim goes into a file once, and only once delivered", () => {
  const SENT = "2026-12-20T01:02:03.456789+00:00";
  const rowsSent = () => rpcCalls.find((c) => c.fn === "mark_ndis_claims_exported")?.args._rows as Array<Record<string, unknown>>;

  it("leaves out a claim already in a file, and sends it again only when chosen, naming the export seen", async () => {
    tables.ndis_claims = { data: [{ ...draft, payment_status: "pending", claim_reference: "CLM-C1" }], error: null };
    tables.ndis_claim_events = { data: [{ claim_id: "c1", created_at: SENT }], error: null };
    await openBulk();
    expect((await screen.findByTestId("bulk-resend")).textContent).toContain("1 claim(s) are already in a bulk claim file");
    expect(screen.getByText(/Already in a bulk claim file \(sent 20\/12\/2026\) and awaiting its outcome/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Export 0 to NDIA CSV/ }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Send CLM-C1 again" }));
    fireEvent.click(await screen.findByRole("button", { name: /Export 1 to NDIA CSV/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    expect(rowsSent()).toEqual([expect.objectContaining({ id: "c1", claim_reference: "CLM-C1", resend: true, resend_of: SENT })]);
    expect(rpcCalls.find((c) => c.fn === "mark_ndis_claims_exported")?.args).not.toHaveProperty("_resend");
  });

  it("treats a claim with an export on record as already sent, even with no payment status", async () => {
    tables.ndis_claims = { data: [{ ...draft, claim_reference: "CLM-C1" }], error: null };
    tables.ndis_claim_events = { data: [{ claim_id: "c1", created_at: SENT }], error: null };
    await openBulk();
    expect(await screen.findByText(/Already in a bulk claim file \(sent 20\/12\/2026\)/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Send CLM-C1 again" })).toBeTruthy();
  });

  it("unticking leaves the claim out again", async () => {
    tables.ndis_claims = { data: [{ ...draft, payment_status: "pending", claim_reference: "CLM-C1" }], error: null };
    await openBulk();
    const box = await screen.findByRole("checkbox", { name: "Send CLM-C1 again" });
    fireEvent.click(box);
    await screen.findByRole("button", { name: /Export 1 to NDIA CSV/ });
    fireEvent.click(box);
    expect((await screen.findByRole("button", { name: /Export 0 to NDIA CSV/ })).hasAttribute("disabled")).toBe(true);
  });

  it("chooses claim by claim: ticking one sends only that one again", async () => {
    tables.ndis_claims = { data: [{ ...draft, payment_status: "pending", claim_reference: "CLM-C1" },
                                  { ...draft, id: "c2", payment_status: "pending", claim_reference: "CLM-C2", created_at: "2026-12-12T00:00:00Z" },
                                  { ...draft, id: "c3", created_at: "2026-12-13T00:00:00Z" },
                                  { ...draft, id: "c4", payment_status: "partial", claim_reference: "CLM-C4", created_at: "2026-12-14T00:00:00Z" }], error: null };
    await openBulk();
    // a claim with an outcome offers no choice at all
    expect(await screen.findByText(/its payment outcome is recorded: it is not sent again/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Send CLM-C4 again" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Send CLM-C2 again" }));
    fireEvent.click(await screen.findByRole("button", { name: /Export 2 to NDIA CSV/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const rows = rowsSent();
    expect(rows.map((r) => r.id).sort()).toEqual(["c2", "c3"]);
    expect(rows.find((r) => r.id === "c2")).toHaveProperty("resend", true);
    expect(rows.find((r) => r.id === "c3")).not.toHaveProperty("resend");
  });

  it("does not ask the server to resend when no claim was already in a file", async () => {
    await openBulk();
    await screen.findByTestId("bulk-provider");
    expect(screen.queryByTestId("bulk-resend")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Export 1 to NDIA CSV/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    expect(rowsSent()).toHaveLength(1);
    expect(rowsSent()[0]).not.toHaveProperty("resend");
  });

  it("a failed read of the export history opens no review", async () => {
    tables.ndis_claim_events = { data: null, error: { message: "timeout" } };
    const { toast } = await import("sonner");
    await openBulk();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't read which claims were already sent: timeout"));
    expect(screen.queryByTestId("bulk-provider")).toBeNull();
  });

  it("never sends again a claim whose outcome is recorded", async () => {
    tables.ndis_claims = { data: [{ ...draft, payment_status: "paid", claim_reference: "CLM-C1" }], error: null };
    await openBulk();
    expect(await screen.findByText(/its payment outcome is recorded: it is not sent again/)).toBeTruthy();
    expect(screen.queryByTestId("bulk-resend")).toBeNull();
    expect(screen.getByRole("button", { name: /Export 0 to NDIA CSV/ }).hasAttribute("disabled")).toBe(true);
  });

  it("marks a claim for supports not yet delivered as an error and exports nothing", async () => {
    const later = new Date(Date.now() + 3 * 86400000);
    const iso = `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, "0")}-${String(later.getDate()).padStart(2, "0")}`;
    tables.ndis_claims = { data: [{ ...draft, claim_date: iso, supports_delivered_from: iso, supports_delivered_to: iso }], error: null };
    await openBulk();
    expect(await screen.findByText(/after today: a support can only be claimed once it has been delivered/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Export 0 to NDIA CSV/ }).hasAttribute("disabled")).toBe(true);
    expect(rpcCalls.some((c) => c.fn === "mark_ndis_claims_exported")).toBe(false);
  });

  it("shows a claim already in a file as exported in the list", async () => {
    tables.ndis_claims = { data: [{ ...draft, payment_status: "pending", claim_reference: "CLM-C1" }], error: null };
    show();
    await screen.findAllByText("Pat");
    expect(screen.getByTitle("In a bulk claim file, awaiting its outcome").textContent).toBe("exported");
  });

  it("shows a draft whose outcome is recorded as sent, with the outcome", async () => {
    tables.ndis_claims = { data: [{ ...draft, payment_status: "partial", claim_reference: "CLM-C1" }], error: null };
    show();
    await screen.findAllByText("Pat");
    expect(screen.getByTitle("Sent; outcome: partial").textContent).toBe("sent: partial");
  });
});
