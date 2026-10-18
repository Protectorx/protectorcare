// E2E #1: /group-reporting. A failed read of tenant_groups (it answered 500 "infinite recursion
// detected in policy") must show as an ERROR, never as "Create a group"; a group this organisation was
// only invited to shows the invitation and is never sent to group_rollup (which refuses non-members).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { pickReportingGroup, type GroupRow, type MembershipRow } from "@/lib/groupReporting";

type Res = { data: unknown; error: { message: string } | null };
let groupsRes: Res;
let membershipsRes: Res;
const rpc = vi.fn();

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t-me" }, hasRole: (r: string) => r === "company_admin" }),
}));
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: {
    from: (table: string) => ({
      select: () => (table === "tenant_groups"
        ? Promise.resolve(groupsRes)
        : { eq: () => Promise.resolve(membershipsRes) }),
    }),
  },
  dbRpc: (fn: string, args: unknown) => rpc(fn, args),
}));

import GroupReporting from "@/pages/GroupReporting";

const renderPage = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <HelmetProvider><MemoryRouter><GroupReporting /></MemoryRouter></HelmetProvider>
  </QueryClientProvider>,
);

beforeEach(() => {
  rpc.mockReset();
  groupsRes = { data: [], error: null };
  membershipsRes = { data: [], error: null };
});

describe("pickReportingGroup", () => {
  const groups: GroupRow[] = [
    { id: "g-invited", name: "Invited Group", owner_tenant_id: "t-other" },
    { id: "g-joined", name: "Joined Group", owner_tenant_id: "t-other2" },
  ];
  it("never picks a group the tenant was only invited to", () => {
    const m: MembershipRow[] = [{ group_id: "g-invited", tenant_id: "t-me", status: "invited" }];
    expect(pickReportingGroup(groups, m, "t-me")).toBeNull();
  });
  it("picks the joined group even when an invited one is listed first", () => {
    const m: MembershipRow[] = [
      { group_id: "g-invited", tenant_id: "t-me", status: "invited" },
      { group_id: "g-joined", tenant_id: "t-me", status: "active" },
    ];
    expect(pickReportingGroup(groups, m, "t-me")?.id).toBe("g-joined");
  });
  it("prefers the group the tenant owns", () => {
    const owned: GroupRow = { id: "g-own", name: "Own", owner_tenant_id: "t-me" };
    expect(pickReportingGroup([...groups, owned], [], "t-me")?.id).toBe("g-own");
  });
});

describe("GroupReporting page", () => {
  it("shows a failed group read as an error, not as 'Create a group'", async () => {
    groupsRes = { data: null, error: { message: "infinite recursion detected in policy for relation \"tenant_groups\"" } };
    renderPage();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Couldn't load your group reporting/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
    expect(screen.queryByText("Create a group")).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an invited organisation sees the invitation and no rollup is requested", async () => {
    groupsRes = { data: [{ id: "g1", name: "Northern Franchise", owner_tenant_id: "t-owner" }], error: null };
    membershipsRes = { data: [{ group_id: "g1", tenant_id: "t-me", status: "invited" }], error: null };
    renderPage();
    expect(await screen.findByText("Invitation pending")).toBeTruthy();
    expect(screen.getByText("Northern Franchise")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(rpc).not.toHaveBeenCalledWith("group_rollup", expect.anything());
  });

  it("the owner sees its group's rollup", async () => {
    groupsRes = { data: [{ id: "g1", name: "Northern Franchise", owner_tenant_id: "t-me" }], error: null };
    membershipsRes = { data: [{ group_id: "g1", tenant_id: "t-me", status: "active" }], error: null };
    rpc.mockResolvedValue({
      data: {
        group_id: "g1", viewer_is_owner: true, shared_metrics: ["Active clients (count)"],
        members: [{ tenant_id: "t-me", tenant_name: "Me Care", is_self: true, clients: 4, staff: 3, shifts: 10, hours: 20, invoiced: 1500 }],
      },
      error: null,
    });
    renderPage();
    expect(await screen.findByText("Me Care")).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("group_rollup", { _group_id: "g1", _from: null, _to: null });
  });
});
