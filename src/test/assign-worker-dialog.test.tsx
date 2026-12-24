// Q26: the QA scenario through the dialog itself: assign a worker, remove them, assign them again. The table holds one
// row per (client, employee), so the second assignment must re-activate the ended row, not insert a duplicate.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", user: { id: "u-mgr" } }) }));

type Row = { id: string; client_id: string; employee_id: string; is_active: boolean };
const db = vi.hoisted(() => ({ rows: [] as Row[], inserts: 0, updates: [] as { id: string; payload: Record<string, unknown>; match?: Record<string, unknown> }[], refuseUpdates: false }));
const EMPLOYEES = [{ id: "e1", full_name: "Erin Employee" }, { id: "e2", full_name: "Sam Other" }];

// a tiny stand-in for the PostgREST builder: filters by eq(), ends in maybeSingle() or await
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    const result = () => {
      if (table === "employees") return { data: EMPLOYEES, error: null };
      const rows = db.rows.filter((r) => Object.entries(filters).every(([k, v]) => (r as Record<string, unknown>)[k] === v))
        .map((r) => ({ ...r, employees: { full_name: EMPLOYEES.find((e) => e.id === r.employee_id)?.full_name } }));
      return { data: rows, error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (k: string, v: unknown) => { filters[k] = v; return b; },
      maybeSingle: async () => { const r = result(); return { data: r.data[0] ?? null, error: null }; },
      then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
    };
    return b;
  };
  return { supabase: { from } };
});

vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: vi.fn(async (_t: string, p: Row & { tenant_id: string }) => {
    db.inserts++;
    if (db.rows.some((r) => r.client_id === p.client_id && r.employee_id === p.employee_id)) {
      throw { code: "23505", message: 'duplicate key value violates unique constraint "client_assignments_client_id_employee_id_key"' };
    }
    db.rows.push({ id: `a${db.rows.length + 1}`, client_id: p.client_id, employee_id: p.employee_id, is_active: true });
  }),
  migrateMutation: vi.fn(async (_t: string, _a: string, payload: Record<string, unknown>, o: { id: string; match?: Record<string, unknown> }) => {
    db.updates.push({ id: o.id, payload, match: o.match });
    if (db.refuseUpdates) return [];
    const hit = db.rows.filter((r) => r.id === o.id && Object.entries(o.match ?? {}).every(([k, v]) => (r as Record<string, unknown>)[k] === v));
    hit.forEach((r) => Object.assign(r, { is_active: payload.is_active }));
    return hit.map((r) => ({ id: r.id }));
  }),
}));

Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
Element.prototype.releasePointerCapture = vi.fn();

import AssignWorkerDialog from "@/components/client-management/AssignWorkerDialog";

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><AssignWorkerDialog open onOpenChange={() => {}} clientId="c1" /></QueryClientProvider>);
}
async function assign(name: string) {
  const trigger = await screen.findByRole("combobox", { name: "Worker to assign" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("option", { name }), { key: "Enter" });
  fireEvent.click(screen.getByRole("button", { name: "Assign" }));
}

describe("Assign Workers dialog", () => {
  beforeEach(() => {
    db.rows = []; db.inserts = 0; db.updates = []; db.refuseUpdates = false;
    toast.success.mockReset(); toast.error.mockReset(); toast.info.mockReset();
  });

  it("assigns, removes and assigns the same worker again without a duplicate", async () => {
    renderDialog();
    await assign("Erin Employee");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Worker assigned"));
    const remove = await screen.findByRole("button", { name: "Remove Erin Employee from this client" });
    fireEvent.click(remove);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Worker removed"));
    expect(db.updates.at(-1)?.match).toEqual({ is_active: true });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove Erin Employee from this client" })).toBeNull());
    await assign("Erin Employee");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Worker assigned again"));
    expect(db.inserts).toBe(1);
    expect(db.rows).toEqual([expect.objectContaining({ employee_id: "e1", is_active: true })]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a removal that changes nothing says so instead of 'Worker removed'", async () => {
    db.rows = [{ id: "a1", client_id: "c1", employee_id: "e1", is_active: true }];
    db.refuseUpdates = true;
    renderDialog();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Erin Employee from this client" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalledWith("Worker removed");
    expect(String(toast.error.mock.calls[0][0])).not.toMatch(/duplicate key|constraint/);
  });
});
