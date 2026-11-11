// Requests → worker-portal access (20261029130000_two_person_identity): approving links the requester to an
// employee record and gives them the employee role through grant_user_role — never a direct user_roles
// insert. The request is closed only when every step succeeded; a refused grant is said in words; and an
// auditor login (read-only for good, no other role) is never left linked to an employee record.
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Result = { data?: unknown; error?: { message: string } | null };
const { rpc, toastFns, writes, tables, updateMutation } = vi.hoisted(() => ({
  rpc: vi.fn(),
  toastFns: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  writes: [] as Array<{ table: string; op: string }>,
  tables: {} as Record<string, Result>,
  updateMutation: vi.fn(),
}));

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
vi.mock("@/lib/migrate-mutation", () => ({ updateMutation: (...a: unknown[]) => updateMutation(...a) }));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1" }, user: { id: "admin1" } }) }));
vi.mock("@/components/job-board/SendToJobBoardDialog", () => ({ SendToJobBoardDialog: () => null }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value?: string; onValueChange?: (v: string) => void; children: ReactNode }) => (
    <select aria-label="Employee record" value={value} onChange={(e) => onValueChange?.(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import Requests from "@/pages/Requests";

const REQUEST = {
  id: "req1", title: "Worker portal access", description: "User wendy@example.com is requesting worker portal access",
  status: "pending", requested_by: "w1", entity_id: null, created_at: "2026-10-28T00:00:00Z",
};
const EMPLOYEE = { id: "emp1", full_name: "Wendy Worker", email: "wendy@example.com", position: "Support worker" };

function renderRequests() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><Requests embedded /></QueryClientProvider>);
}

/** Open the request's dialog (the matching employee is pre-selected by email) and press Link & approve. */
async function linkAndApprove() {
  fireEvent.click(await screen.findByRole("button", { name: /Link & approve/ }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByRole("combobox", { name: "Employee record" });
  fireEvent.click(within(dialog).getByRole("button", { name: /Link & approve/ }));
}

/** updateMutation calls as [table, id, payload]. */
const updates = () => updateMutation.mock.calls.map((c) => [c[0], c[1], c[2]] as [string, string, Record<string, unknown>]);

beforeEach(() => {
  rpc.mockReset();
  updateMutation.mockReset();
  updateMutation.mockResolvedValue(null);
  Object.values(toastFns).forEach((f) => f.mockReset());
  writes.length = 0;
  for (const k of Object.keys(tables)) delete tables[k];
  tables.portal_requests = { data: [], error: null };
  tables.approval_requests = { data: [REQUEST], error: null };
  tables.employees = { data: [EMPLOYEE], error: null };
  tables.user_roles = { data: [], error: null };
});

describe("Requests — granting worker portal access", () => {
  it("links, grants employee through grant_user_role, then closes the request", async () => {
    rpc.mockResolvedValue({ data: { granted: true, already: false }, error: null });
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("Access granted — the worker is now linked to that employee record"));
    expect(rpc).toHaveBeenCalledWith("grant_user_role", { _user_id: "w1", _role: "employee", _reason: "Worker portal access request req1" });
    expect(updates().map(([t]) => t)).toEqual(["employees", "approval_requests"]);
    expect(updates()[0][2].user_id).toBe("w1");
    expect(updates()[1][2].status).toBe("approved");
    expect(writes).toEqual([]); // no direct user_roles insert
  });

  it("does not grant again when they already hold employee", async () => {
    tables.user_roles = { data: [{ role: "employee" }], error: null };
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled());
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a refused grant leaves the request open and says why in words", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "not_authorised", code: "42501" } });
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    const msg = String(toastFns.error.mock.calls[0][0]);
    expect(msg).toMatch(/^Linked to the employee record, but the employee role could not be granted: You don't have permission/);
    expect(msg).not.toContain("not_authorised");
    expect(updates().map(([t]) => t)).toEqual(["employees"]); // approval_requests never closed
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("an unconfirmed grant is a failure: the request stays open", async () => {
    rpc.mockResolvedValue({ data: { granted: false, already: false }, error: null });
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    expect(String(toastFns.error.mock.calls[0][0])).toMatch(/was not added/);
    expect(updates().map(([t]) => t)).toEqual(["employees"]);
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("an auditor login (by its role) is refused before anything changes", async () => {
    tables.user_roles = { data: [{ role: "auditor" }], error: null };
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    expect(String(toastFns.error.mock.calls[0][0])).toMatch(/auditor login.*Nothing was changed/);
    expect(updateMutation).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an auditor login the server refuses is unlinked again and the request stays open", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "auditor_login_cannot_hold_role", code: "P0001" } });
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    expect(String(toastFns.error.mock.calls[0][0])).toMatch(/auditor login.*link to the employee record was undone/);
    expect(updates().map(([t, id, p]) => [t, id, p.user_id])).toEqual([["employees", "emp1", "w1"], ["employees", "emp1", null]]);
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("says so when undoing an auditor's link fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "auditor_login_cannot_hold_role", code: "P0001" } });
    updateMutation.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("network down"));
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalled());
    expect(String(toastFns.error.mock.calls[0][0])).toMatch(/still linked to this login — undoing the link failed \(network down\)/);
  });

  it("a failed role read stops before linking", async () => {
    tables.user_roles = { data: null, error: { message: "timeout" } };
    renderRequests();
    await linkAndApprove();
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("Couldn't check the requester's current roles: timeout"));
    expect(updateMutation).not.toHaveBeenCalled();
  });
});
