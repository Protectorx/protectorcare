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
import { describeGroupPeriod, isRegistrationGroup } from "@/lib/registration-groups";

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
