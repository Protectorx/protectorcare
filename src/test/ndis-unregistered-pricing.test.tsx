import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// Registration-based price differentiation (20261223100000_ndis_unregistered_price_limits.sql): the
// plan-manager claim dialog shows the cap for the provider's registration, the server's refusals read
// as sentences, and Protector & Care records an organisation's registration groups.

const rpc = vi.fn();
const groupsResult = { data: [] as unknown[], error: null as unknown };
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (...args: unknown[]) => rpc(...args),
  dbUntyped: {
    from: () => {
      const q = { select: () => q, eq: () => q, order: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve(groupsResult).then(ok) };
      return q;
    },
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { pmClaimError, type ClaimLineInput } from "@/hooks/use-pm-ndia";
import { CapHint } from "@/components/entities/pm/PmNdiaSections";
import { RegistrationGroupsCard } from "@/components/admin/RegistrationGroupsCard";
import { RegistrationGroupsAdmin } from "@/components/admin/RegistrationGroupsAdmin";
import { describeGroupPeriod, isRegistrationGroup } from "@/lib/registration-groups";
import { SUPPORT_ITEM_RE, firstLimit, prefillForLimit, registrationLimitNote, type PriceLimit } from "@/lib/ndis-price-limit";
import { bulkRowFromClaim, validateClaimRow, type NdisClaimRow } from "@/lib/ndis-bulk-claim";
import { markThenKeep } from "@/lib/ndis-claim-export";

const wrap = (ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

const line = (patch: Partial<ClaimLineInput> = {}): ClaimLineInput => ({
  support_item_number: "04_104_0125_6_1", delivered_from: "2027-01-04", delivered_to: "2027-01-04",
  hours: 1, quantity: null, unit_price: 73.58, geography: "national", gst_code: "P2", provider_registered: false,
  ...patch,
});

describe("plan-manager price limit hint", () => {
  beforeEach(() => rpc.mockReset());

  it("asks the server for the cap for the line's provider registration", async () => {
    rpc.mockResolvedValue({ data: [{ cap: 58.86, registered_cap: 73.58, basis: "unregistered", registration_group: "0125" }], error: null });
    wrap(<CapHint line={line()} />);
    await screen.findByText(/for a provider not registered for group 0125/);
    expect(rpc).toHaveBeenCalledWith("ndis_price_limit", {
      _item_number: "04_104_0125_6_1", _geography: "national", _service_date: "2027-01-04", _provider_registered: false,
    });
    expect(screen.getByText(/over the limit/)).toBeTruthy();
    expect(screen.getByText(/registered: \$73\.58/)).toBeTruthy();
  });

  it("a registered provider's line at the registered cap is within the limit", async () => {
    rpc.mockResolvedValue({ data: [{ cap: 73.58, registered_cap: 73.58, basis: "registered", registration_group: "0125" }], error: null });
    wrap(<CapHint line={line({ provider_registered: true })} />);
    const hint = await screen.findByText(/Price limit/);
    expect(hint.textContent).not.toMatch(/not registered/);
    expect(hint.textContent).not.toMatch(/over the limit/);
    expect(rpc.mock.calls[0][1]).toMatchObject({ _provider_registered: true });
  });

  it("checks suffixed item numbers too (01_801_0138_1_1_ADL)", async () => {
    rpc.mockResolvedValue({ data: [{ cap: null, registered_cap: null, basis: "registered_only", registration_group: "0138" }], error: null });
    wrap(<CapHint line={line({ support_item_number: "01_801_0138_1_1_ADL" })} />);
    await screen.findByText(/registration group 0138/);
    expect(rpc.mock.calls[0][1]).toMatchObject({ _item_number: "01_801_0138_1_1_ADL" });
  });

  it("says so when the limit cannot be checked, rather than 'no price limit'", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "function ndis_price_limit does not exist" } });
    wrap(<CapHint line={line()} />);
    await screen.findByText(/Couldn’t check the price limit/);
    expect(screen.queryByText(/No price limit/)).toBeNull();
  });

  it("says when only a registered provider may claim the item", async () => {
    rpc.mockResolvedValue({ data: [{ cap: null, registered_cap: 73.58, basis: "registered_only", registration_group: "0138" }], error: null });
    wrap(<CapHint line={line({ support_item_number: "01_801_0138_1_1" })} />);
    await screen.findByText(/Only a provider registered with the NDIS Commission for registration group 0138/);
  });
});

describe("plan-manager claim errors", () => {
  it("explains the unregistered cap and registered-only refusals", () => {
    expect(pmClaimError(new Error("over_unregistered_price_cap:04_104_0125_6_1:58.86")))
      .toBe("Line for 04_104_0125_6_1 is over the price limit for a provider not registered for this support ($58.86). If the provider is registered with the NDIS Commission for it, mark the line as registered.");
    expect(pmClaimError(new Error("registered_provider_only:01_801_0138_1_1")))
      .toBe("Only a provider registered with the NDIS Commission for this support can claim 01_801_0138_1_1.");
    expect(pmClaimError(new Error("provider_recorded_unregistered:04_104_0125_6_1")))
      .toMatch(/^This provider is recorded as not registered with the NDIS Commission, so 04_104_0125_6_1 can’t be claimed at the registered price/);
    expect(pmClaimError(new Error("over_price_cap:04_104_0125_6_1:73.58")))
      .toBe("Line for 04_104_0125_6_1 is over the NDIS price limit ($73.58).");
    // The amounts are the captured values, not a literal "$1"/"$2" (a "$$2" replacement printed "$2").
    expect(pmClaimError(new Error("claims_exceed_invoice:600.50:500")))
      .toBe("Lines total $600.50, more than the invoice ($500).");
  });
});

describe("registration groups", () => {
  beforeEach(() => { rpc.mockReset(); groupsResult.data = []; });

  it("helpers", () => {
    expect(isRegistrationGroup("0107")).toBe(true);
    expect(isRegistrationGroup(" 0107 ")).toBe(true);
    expect(isRegistrationGroup("107")).toBe(false);
    expect(isRegistrationGroup("01070")).toBe(false);
    expect(describeGroupPeriod({ registered_from: "2026-07-01", registered_to: null })).toBe("From 1 July 2026");
    expect(describeGroupPeriod({ registered_from: "2026-07-01", registered_to: "2027-06-30" })).toBe("1 July 2026 to 30 June 2027");
  });

  it("an organisation with none recorded is told its supports are capped at the unregistered limit", async () => {
    wrap(<RegistrationGroupsCard tenantId="t1" canEdit={false} />);
    await screen.findByText(/No registration groups recorded/);
    expect(screen.queryByRole("button", { name: /Record/ })).toBeNull();
  });

  it("lists groups read-only for the organisation", async () => {
    groupsResult.data = [{ id: "g1", registration_group: "0107", registered_from: "2026-07-01", registered_to: null, note: null }];
    wrap(<RegistrationGroupsCard tenantId="t1" canEdit={false} />);
    await screen.findByText(/Assistance with daily personal activities/);
    expect(screen.getByText("From 1 July 2026")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove registration group/ })).toBeNull();
  });

  it("Protector & Care records a group through the RPC", async () => {
    rpc.mockResolvedValue({ data: "g2", error: null });
    wrap(<RegistrationGroupsCard tenantId="t1" canEdit />);
    await screen.findByText(/No registration groups recorded/);
    const record = screen.getByRole("button", { name: /Record/ }) as HTMLButtonElement;
    expect(record.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Group"), { target: { value: "0125" } });
    fireEvent.change(screen.getByLabelText("Registered from"), { target: { value: "2026-07-01" } });
    expect(record.disabled).toBe(false);
    fireEvent.click(record);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("set_tenant_registration_group", {
      _tenant_id: "t1", _registration_group: "0125", _registered_from: "2026-07-01", _registered_to: null, _note: null,
    }));
  });

  it("will not record a period that ends before it starts", async () => {
    wrap(<RegistrationGroupsCard tenantId="t1" canEdit />);
    await screen.findByText(/No registration groups recorded/);
    fireEvent.change(screen.getByLabelText("Group"), { target: { value: "0125" } });
    fireEvent.change(screen.getByLabelText("Registered from"), { target: { value: "2027-02-01" } });
    fireEvent.change(screen.getByLabelText("Until (optional)"), { target: { value: "2027-01-01" } });
    expect((screen.getByRole("button", { name: /Record/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("price limit helpers (provider claims screen)", () => {
  const unreg: PriceLimit = { cap: 58.86, registered_cap: 73.58, basis: "unregistered", registration_group: "0125" };

  it("item numbers", () => {
    expect(SUPPORT_ITEM_RE.test("04_104_0125_6_1")).toBe(true);
    expect(SUPPORT_ITEM_RE.test("01_801_0138_1_1_ADL")).toBe(true);
    expect(SUPPORT_ITEM_RE.test("01_801_0138_1")).toBe(false);
  });

  it("moves a pre-filled registered price down to the unregistered cap", () => {
    expect(prefillForLimit(unreg, "73.58", [73.58, 103.01, 110.37])).toBe("58.86");
    expect(prefillForLimit({ ...unreg, cap: 82.4, registered_cap: 103.01 }, "103.01", [73.58, 103.01, 110.37])).toBe("82.4");
  });

  it("leaves a typed price, a price within the cap, and registered or exempt items alone", () => {
    expect(prefillForLimit(unreg, "70", [73.58, 103.01, 110.37])).toBeNull();
    expect(prefillForLimit(unreg, "", [73.58])).toBeNull();
    expect(prefillForLimit({ ...unreg, cap: 80 }, "73.58", [73.58])).toBeNull();
    expect(prefillForLimit({ ...unreg, basis: "registered", cap: 73.58 }, "73.58", [73.58])).toBeNull();
    expect(prefillForLimit({ ...unreg, basis: "not_differentiated", cap: 73.58 }, "73.58", [73.58])).toBeNull();
    expect(prefillForLimit(null, "73.58", [73.58])).toBeNull();
  });

  it("explains a lower or absent cap", () => {
    expect(registrationLimitNote(unreg)).toMatch(/^Capped at \$58\.86 \(registered \$73\.58\): this organisation is not recorded as registered for registration group 0125/);
    expect(registrationLimitNote({ ...unreg, basis: "registered_only", cap: null, registration_group: "0138" }))
      .toMatch(/^Only a provider registered with the NDIS Commission for registration group 0138/);
    expect(registrationLimitNote({ ...unreg, basis: "registered" })).toBeNull();
    expect(registrationLimitNote({ ...unreg, basis: "not_differentiated" })).toBeNull();
    expect(firstLimit([unreg])).toBe(unreg);
    expect(firstLimit(null)).toBeNull();
  });
});

describe("registration groups by organisation (Protector & Care)", () => {
  beforeEach(() => { rpc.mockReset(); groupsResult.data = []; });

  it("lists every verified NDIS organisation and flags those with no groups", async () => {
    rpc.mockResolvedValue({
      data: [
        { tenant_id: "t2", tenant_name: "Blue Care Co", registration_number: "4050011111", verified_at: "2026-08-01", groups: [] },
        { tenant_id: "t1", tenant_name: "Protector & Care", registration_number: "4050000000", verified_at: "2026-08-01",
          groups: [{ id: "g1", registration_group: "0107", registered_from: "2026-07-01", registered_to: null, note: null }] },
      ],
      error: null,
    });
    wrap(<RegistrationGroupsAdmin />);
    await screen.findByText("Blue Care Co");
    expect(rpc.mock.calls[0][0]).toBe("list_ndis_registration_groups");
    expect(screen.getByText("1 with none recorded")).toBeTruthy();
    expect(screen.getByText("No groups recorded")).toBeTruthy();
    expect(screen.getByText("0107")).toBeTruthy();
    // Opening an organisation shows its editable groups card.
    fireEvent.click(screen.getByRole("button", { name: /Blue Care Co/ }));
    await screen.findByRole("button", { name: /Record/ });
  });
});

describe("NDIA bulk file and the registration cap stamped on the claim", () => {
  const guide = new Map([["04_104_0125_6_1", { priceNational: 73.58, priceRemote: 103.01, priceVeryRemote: 110.37, unit: "H" }],
                         ["01_801_0138_1_1", { priceNational: 73.58, priceRemote: 103.01, priceVeryRemote: 110.37, unit: "H" }]]);
  const row = (o: Partial<NdisClaimRow> = {}): NdisClaimRow => ({
    registrationNumber: "4050001234", ndisNumber: "430000001", supportsDeliveredFrom: "04/01/2027",
    supportsDeliveredTo: "04/01/2027", supportNumber: "04_104_0125_6_1", claimReference: "CLM-1", quantity: 1,
    hours: 1, unitPrice: 73.58, gstCode: "P2", claimType: "", ...o,
  });

  it("refuses a row above the unregistered cap even though the price guide allows it", () => {
    const r = validateClaimRow(row({ capBasis: "unregistered", capAtClaim: 58.86 }), guide);
    expect(r.valid).toBe(false);
    expect(r.errors.map((e) => e.message).join(" ")).toMatch(/exceeds the limit of 58\.86 for 04_104_0125_6_1 for a provider not registered for registration group 0125/);
    expect(validateClaimRow(row({ capBasis: "unregistered", capAtClaim: 58.86, unitPrice: 58.86 }), guide).valid).toBe(true);
  });

  it("refuses a registered-only item for an organisation without the group, at any price", () => {
    const r = validateClaimRow(row({ supportNumber: "01_801_0138_1_1", unitPrice: 10, capBasis: "registered_only", capAtClaim: 73.58 }), guide);
    expect(r.valid).toBe(false);
    expect(r.errors[0].message).toMatch(/registration group 0138/);
  });

  it("leaves registered, exempt and older claims to the price guide", () => {
    expect(validateClaimRow(row({ capBasis: "registered", capAtClaim: 73.58 }), guide).valid).toBe(true);
    expect(validateClaimRow(row({ capBasis: "not_differentiated", capAtClaim: 73.58 }), guide).valid).toBe(true);
    expect(validateClaimRow(row(), guide).valid).toBe(true);
  });

  it("the bulk row carries the stamped cap and basis from the claim", () => {
    const b = bulkRowFromClaim({ id: "c1", unit_price: 73.58, support_item_number: "04_104_0125_6_1", supports_delivered_from: "2027-01-04",
                                 price_cap_at_claim: "58.86", price_cap_basis: "unregistered" },
                               { registrationNumber: "4050001234", abn: "", ndisNumber: "430000001", claimReference: "CLM-1" });
    expect(b.capAtClaim).toBe(58.86);
    expect(b.capBasis).toBe("unregistered");
    expect(validateClaimRow(b, guide).valid).toBe(false);
  });
});

describe("export marks claims first and keeps only what the database accepted", () => {
  it("splits accepted and refused claims, including thrown errors", async () => {
    const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const { accepted, refused } = await markThenKeep(rows, async (r) => {
      if (r.id === "b") return { error: { message: "This claim was priced for a provider registered for registration group 0107" } };
      if (r.id === "c") throw new Error("network");
      return { error: null };
    });
    expect(accepted.map((r) => r.id)).toEqual(["a"]);
    expect(refused.map((r) => [r.row.id, r.message])).toEqual([
      ["b", "This claim was priced for a provider registered for registration group 0107"], ["c", "network"],
    ]);
  });
});

describe("pre-filled price follows the registration cap across region changes", () => {
  const nat: PriceLimit = { cap: 58.86, registered_cap: 73.58, basis: "unregistered", registration_group: "0125" };
  const rem: PriceLimit = { cap: 82.4, registered_cap: 103.01, basis: "unregistered", registration_group: "0125" };
  const published = [73.58, 103.01, 110.37];

  it("an earlier pre-filled cap follows the new region's cap", () => {
    expect(prefillForLimit(rem, "58.86", published, "58.86")).toBe("82.4");
    expect(prefillForLimit(nat, "82.4", published, "82.4")).toBe("58.86");
  });

  it("an earlier pre-filled cap goes back to the registered cap when the cap is no longer lower", () => {
    expect(prefillForLimit({ ...nat, basis: "registered", cap: 73.58 }, "58.86", published, "58.86")).toBe("73.58");
    expect(prefillForLimit({ ...nat, basis: "registered_only", cap: null }, "58.86", published, "58.86")).toBeNull();
  });

  it("a price the user typed is never moved", () => {
    expect(prefillForLimit(rem, "60", published, "58.86")).toBeNull();
    expect(prefillForLimit({ ...nat, basis: "registered", cap: 73.58 }, "60", published, "58.86")).toBeNull();
  });

  it("capital and other long item numbers are item numbers", () => {
    expect(SUPPORT_ITEM_RE.test("05_221203111_0103_1_2")).toBe(true);
    expect(SUPPORT_ITEM_RE.test("03_040000111_0103_1_1")).toBe(true);
  });
});
