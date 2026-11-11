// Admin → Users & Roles (20261029130000_two_person_identity): adding and removing a role goes through the
// audited grant_user_role / revoke_user_role RPCs — never a direct user_roles write, which signed-in users
// no longer have. A change is reported only when the server confirms it; every refusal is shown in words;
// an auditor login is offered no role at all; and a failed user load is an error, not "No users yet".
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Result = { data?: unknown; error?: { message: string } | null; count?: number };
const { rpc, toastFns, writes, tables, auth } = vi.hoisted(() => ({
  rpc: vi.fn(),
  toastFns: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  writes: [] as Array<{ table: string; op: string }>,
  tables: {} as Record<string, Result>,
  auth: { roles: ["company_admin"] as string[] },
}));

/** A PostgREST-ish builder: chainable, thenable, records any write so the test can assert there is none. */
function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "range", "limit", "is", "maybeSingle", "single"]) b[m] = () => b;
  for (const op of ["insert", "update", "upsert", "delete"]) b[op] = () => { writes.push({ table, op }); return b; };
  b.then = (res: (v: Result) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(tables[table] ?? { data: [], error: null }).then(res, rej);
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => builder(t), rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    tenant: { id: "t1", plan: "professional" },
    user: { id: "me" },
    hasRole: (r: string) => auth.roles.includes(r),
  }),
}));
// Panels on other tabs: not under test here.
vi.mock("@/components/admin/AuditorAssignmentManager", () => ({ AuditorAssignmentManager: () => null }));
vi.mock("@/components/admin/FairnessOverviewPanel", () => ({ default: () => null }));
vi.mock("@/components/admin/DisclosureRegisterPanel", () => ({ default: () => null }));
vi.mock("@/components/admin/ScAuditQueuePanel", () => ({ default: () => null }));
vi.mock("@/components/admin/TenantRegistrationPanel", () => ({ TenantRegistrationPanel: () => null }));
vi.mock("@/components/subcontractor/SubcontractorRulePanels", () => ({
  ReferSubcontractorCard: () => null, SubcontractorTransitionPanel: () => null, SubcontractorTransitionsQueue: () => null,
}));
vi.mock("@/components/admin/RegistrationWorkflowPanel", () => ({ RegistrationWorkflowPanel: () => null }));
vi.mock("@/components/admin/ProdaSetupPanel", () => ({ ProdaSetupPanel: () => null }));
vi.mock("@/components/PermissionsMatrix", () => ({ PermissionsMatrix: () => null }));
// Radix Select needs layout APIs jsdom lacks; a native <select> keeps the same contract (value/onValueChange).
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, disabled, children }: { value?: string; onValueChange?: (v: string) => void; disabled?: boolean; children: ReactNode }) => (
    <select aria-label="Add role" value={value} disabled={disabled} onChange={(e) => onValueChange?.(e.target.value)}>
      <option value="">Add role...</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import Admin from "@/pages/Admin";

const PROFILES = [
  { id: "me", full_name: "Ada Admin", tenant_id: "t1", created_at: "2026-10-01T00:00:00Z" },
  { id: "u2", full_name: "Ben Colleague", tenant_id: "t1", created_at: "2026-10-02T00:00:00Z" },
  { id: "aud", full_name: "Ivy Auditor", tenant_id: "t1", created_at: "2026-10-03T00:00:00Z" },
];
const ROLES = [
  { id: "r1", user_id: "me", role: "company_admin" },
  { id: "r2", user_id: "u2", role: "employee" },
  { id: "r3", user_id: "aud", role: "auditor" },
];

function renderAdmin() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><Admin /></MemoryRouter>
    </QueryClientProvider>,
  );
}

const rowOf = async (name: string) => (await screen.findByText(name)).closest("tr") as HTMLElement;
const pick = (row: HTMLElement, role: string) =>
  fireEvent.change(within(row).getByRole("combobox", { name: "Add role" }), { target: { value: role } });

beforeEach(() => {
  rpc.mockReset();
  Object.values(toastFns).forEach((f) => f.mockReset());
  writes.length = 0;
  auth.roles = ["company_admin"];
  for (const k of Object.keys(tables)) delete tables[k];
  tables.profiles = { data: PROFILES, error: null };
  tables.user_roles = { data: ROLES, error: null };
  tables.tenant_modules = { data: [], error: null };
  tables.workflows = { data: null, error: null, count: 0 };
});

describe("Admin — adding a role", () => {
  it("grants through grant_user_role and says so only when the server confirms it", async () => {
    rpc.mockResolvedValue({ data: { granted: true, already: false }, error: null });
    renderAdmin();
    pick(await rowOf("Ben Colleague"), "manager");
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("Role added"));
    expect(rpc).toHaveBeenCalledWith("grant_user_role", { _user_id: "u2", _role: "manager" });
    expect(writes).toEqual([]); // no direct user_roles write
  });

  it("a role they already had is not reported as added", async () => {
    rpc.mockResolvedValue({ data: { granted: false, already: true }, error: null });
    renderAdmin();
    pick(await rowOf("Ben Colleague"), "manager");
    await waitFor(() => expect(toastFns.info).toHaveBeenCalledWith("They already have the manager role."));
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it.each([
    ["not_authorised", /don't have permission/],
    ["role_requires_tenant", /doesn't belong to an organisation/],
    ["auditor_login_cannot_hold_role", /auditor login/],
    ["cannot_grant_platform_admin", /Only a platform admin/],
  ])("shows the %s refusal in words and never 'Role added'", async (code, words) => {
    rpc.mockResolvedValue({ data: null, error: { message: code, code: "P0001" } });
    renderAdmin();
    pick(await rowOf("Ben Colleague"), "manager");
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    expect(String(toastFns.error.mock.calls[0][0])).toMatch(words);
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("an unconfirmed answer is a failure, not 'Role added'", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    renderAdmin();
    pick(await rowOf("Ben Colleague"), "manager");
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    expect(String(toastFns.error.mock.calls[0][0])).toMatch(/was not added/);
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("the picker goes back to its placeholder after a refusal, and is locked while a grant is in flight", async () => {
    let answer: (v: unknown) => void = () => {};
    rpc.mockReturnValue(new Promise((r) => { answer = r; }));
    renderAdmin();
    const row = await rowOf("Ben Colleague");
    pick(row, "manager");
    const picker = within(row).getByRole("combobox", { name: "Add role" }) as HTMLSelectElement;
    await waitFor(() => expect(picker.disabled).toBe(true));
    answer({ data: null, error: { message: "not_authorised" } });
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    await waitFor(() => expect(picker.disabled).toBe(false));
    expect(picker.value).toBe(""); // not left showing "manager" as if it had been added
  });

  it("offers an auditor login no role at all", async () => {
    renderAdmin();
    const row = await rowOf("Ivy Auditor");
    expect(within(row).queryByRole("combobox", { name: "Add role" })).toBeNull();
    expect(within(row).getByText(/Auditor login — can't hold other roles/)).toBeTruthy();
    // Everyone else still gets the picker, without the auditor role or (for a tenant admin) platform_admin.
    const picker = within(await rowOf("Ben Colleague")).getByRole("combobox", { name: "Add role" });
    const offered = within(picker).getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    expect(offered).not.toContain("auditor");
    expect(offered).not.toContain("platform_admin");
    expect(offered).toContain("manager");
  });

  it("a failed user load is shown as an error, not as 'No users yet'", async () => {
    tables.user_roles = { data: null, error: { message: "permission denied for table user_roles" } };
    renderAdmin();
    expect(await screen.findByText(/Couldn.t load users/)).toBeTruthy();
    expect(screen.queryByText("No users yet")).toBeNull();
  });
});

describe("Admin — removing a role", () => {
  const removeBensEmployeeRole = async () => {
    const row = await rowOf("Ben Colleague");
    fireEvent.click(within(row).getByRole("button", { name: "Remove employee role from Ben Colleague" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove role" }));
  };

  it("revokes through revoke_user_role by person and role", async () => {
    rpc.mockResolvedValue({ data: { revoked: true, missing: false }, error: null });
    renderAdmin();
    await removeBensEmployeeRole();
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("Role removed"));
    expect(rpc).toHaveBeenCalledWith("revoke_user_role", { _user_id: "u2", _role: "employee" });
    expect(writes).toEqual([]);
  });

  it("a role that was already gone is not reported as removed", async () => {
    rpc.mockResolvedValue({ data: { revoked: false, missing: true }, error: null });
    renderAdmin();
    await removeBensEmployeeRole();
    await waitFor(() => expect(toastFns.info).toHaveBeenCalledWith("They no longer had the employee role."));
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in words", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { message: "LAST_COMPANY_ADMIN: this is the organisation's only company admin. Make someone else a company admin first." },
    });
    renderAdmin();
    await removeBensEmployeeRole();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("This is the organisation's only company admin. Make someone else a company admin first."));
    expect(toastFns.success).not.toHaveBeenCalled();
  });
});
