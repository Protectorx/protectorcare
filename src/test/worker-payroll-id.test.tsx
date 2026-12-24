// P13: staff set a worker's payroll ID (employees.external_id) on the worker profile. It is checked the way the payroll
// export checks it (payroll-export.ts), so an ID the export would refuse is never saved; a duplicate within the
// organisation gets a plain message. Who may write the column is pinned by supabase/tests/worker_payroll_id_regression.sql.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MYOB_CARD_ID_MAX, PAYROLL_ID_MAX, checkPayrollId, payrollIdSaveError } from "@/lib/payroll-id";
import { buildPayrollFile } from "@/lib/payroll-export";

describe("checkPayrollId", () => {
  it("trims, and saves a blank as no ID", () => {
    expect(checkPayrollId("  EMP-1 ")).toEqual({ value: "EMP-1", error: null, warning: null });
    expect(checkPayrollId("   ")).toEqual({ value: null, error: null, warning: null });
  });
  it("refuses what the export refuses", () => {
    expect(checkPayrollId("A\tB").error).toMatch(/tab or line break/);
    expect(checkPayrollId("A\nB").error).toMatch(/tab or line break/);
    for (const c of ["=", "+", "-", "@"]) expect(checkPayrollId(`${c}123`).error).toMatch(/formula/);
    expect(checkPayrollId("x".repeat(PAYROLL_ID_MAX + 1)).error).toMatch(/50 characters/);
    expect(checkPayrollId("x".repeat(PAYROLL_ID_MAX)).error).toBeNull();
  });
  it("warns past MYOB's 15-character card ID, without refusing", () => {
    expect(checkPayrollId("x".repeat(MYOB_CARD_ID_MAX)).warning).toBeNull();
    const long = checkPayrollId("x".repeat(MYOB_CARD_ID_MAX + 1));
    expect(long.error).toBeNull();
    expect(long.warning).toMatch(/MYOB/);
  });
  it("says plainly when another worker has the ID", () => {
    expect(payrollIdSaveError('duplicate key value violates unique constraint "idx_employees_tenant_external_id"', "EMP-1"))
      .toMatch(/Another worker in your organisation already has payroll ID "EMP-1"/);
    expect(payrollIdSaveError("permission denied", "EMP-1")).toBe("permission denied");
    // Only that index: another unique refusal keeps its own message.
    expect(payrollIdSaveError('duplicate key value violates unique constraint "employees_pkey"', "EMP-1")).toMatch(/employees_pkey/);
  });
});

describe("the profile and the export agree", () => {
  it("on MYOB's 15-character card ID: a warning on the profile, a refusal in a MYOB file", () => {
    const id = "x".repeat(MYOB_CARD_ID_MAX + 1);
    expect(checkPayrollId(id).warning).toMatch(/MYOB/);
    const myob = buildPayrollFile("myob_business", [{
      worker: { employeeId: "e1", fullName: "Alex Citizen", payrollId: id, email: null, isCasual: false, weeks: [] },
      lines: [{ date: "2026-07-06", category: "ordinary", units: 7.6 }],
      workedHours: 7.6, topUp: 0, notices: [],
    }] as never, { ordinary: { item: "Base Hourly" } } as never, { start: "2026-07-06", end: "2026-07-12" });
    expect(myob.errors.some((e) => /Employee Card ID of Alex Citizen .* longer than the 15 characters/.test(e))).toBe(true);
  });
  // Every ID the profile accepts, the export writes; every one it refuses, the export would refuse too.
  const fileFor = (payrollId: string) => buildPayrollFile("employment_hero", [{
    worker: { employeeId: "e1", fullName: "Alex Citizen", payrollId, email: null, isCasual: false, weeks: [] },
    lines: [{ date: "2026-07-06", category: "ordinary", units: 7.6 }],
    workedHours: 7.6, topUp: 0, notices: [],
  }] as never, { ordinary: { item: "ORD" } } as never, { start: "2026-07-06", end: "2026-07-12" });
  it("on accepted and refused IDs", () => {
    for (const id of ["EMP-1", "12345", "A B C", "x".repeat(40)]) {
      expect(checkPayrollId(id).error).toBeNull();
      expect(fileFor(id).errors.filter((e) => /external ID of Alex/.test(e))).toEqual([]);
    }
    for (const id of ["=1+1", "@SUM", "-5", "+61", "A\tB"]) {
      expect(checkPayrollId(id).error).not.toBeNull();
      expect(fileFor(id).errors.some((e) => /external ID of Alex/.test(e))).toBe(true);
    }
  });
});

// ── the profile page ────────────────────────────────────────────────────────────────────────────────────────────────
let employeeRow: Record<string, unknown>;
const update = vi.fn();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1" }, user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: employeeRow, error: null }) }) }) }) },
}));
vi.mock("@/lib/migrate-mutation", () => ({ updateMutation: (...a: unknown[]) => update(...a) }));
vi.mock("@/hooks/use-employee-qualifications", () => ({
  useEmployeeQualifications: () => ({ data: [], isLoading: false }),
  useDeleteEmployeeQualification: () => ({ mutate: vi.fn(), isPending: false }),
  QUALIFICATION_LABELS: {},
}));
vi.mock("@/components/employees/QualificationCheck", () => ({ QualificationCheck: () => null, useQualificationChecks: () => ({ data: {} }) }));
vi.mock("@/components/employees/QualificationDialog", () => ({ QualificationDialog: () => null }));
vi.mock("@/components/employees/QualificationStatusBadge", () => ({ QualificationStatusBadge: () => null }));
vi.mock("@/components/employees/EmployeeDocumentsTab", () => ({ EmployeeDocumentsTab: () => null }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import EmployeeProfile from "@/pages/EmployeeProfile";
import { toast } from "sonner";

const at = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={["/hr/employees/e1"]}>
      <Routes><Route path="/hr/employees/:id" element={<EmployeeProfile />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  employeeRow = { id: "e1", full_name: "Alex Citizen", email: null, phone: null, is_active: true, external_id: "EMP-1" };
  update.mockReset();
  update.mockResolvedValue({});
  vi.mocked(toast.error).mockReset();
});

describe("worker profile: payroll ID", () => {
  it("shows the saved ID and saves a change, trimmed, with the rest of the profile", async () => {
    at();
    const input = await screen.findByLabelText("Payroll ID") as HTMLInputElement;
    expect(input.value).toBe("EMP-1");
    fireEvent.change(input, { target: { value: "  KP-2048 " } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const [table, id, payload] = update.mock.calls[0];
    expect([table, id]).toEqual(["employees", "e1"]);
    expect(payload).toMatchObject({ external_id: "KP-2048", full_name: "Alex Citizen" });
  });
  it("clearing the field saves no ID", async () => {
    at();
    fireEvent.change(await screen.findByLabelText("Payroll ID"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][2]).toMatchObject({ external_id: null });
  });
  it("never saves an ID the export would refuse, and says why", async () => {
    at();
    fireEvent.change(await screen.findByLabelText("Payroll ID"), { target: { value: "=HYPERLINK(1)" } });
    expect(screen.getByText(/spreadsheets read that as a formula/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/formula/)));
    expect(update).not.toHaveBeenCalled();
  });
  it("warns, but saves, an ID too long for MYOB", async () => {
    at();
    fireEvent.change(await screen.findByLabelText("Payroll ID"), { target: { value: "EMPLOYEE-0000123456" } });
    expect(screen.getByText(/MYOB Employee Card IDs are at most 15 characters/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
  });
  it("an ID saved earlier that the check would refuse never blocks other edits, and is left as it is", async () => {
    employeeRow = { ...employeeRow, external_id: "=OLD-1" };
    at();
    await screen.findByLabelText("Payroll ID");
    fireEvent.change(screen.getByDisplayValue("Alex Citizen"), { target: { value: "Alex J Citizen" } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const payload = update.mock.calls[0][2] as Record<string, unknown>;
    expect(payload.full_name).toBe("Alex J Citizen");
    expect("external_id" in payload).toBe(false);
  });
  it("an unchanged ID is not sent at all", async () => {
    at();
    await screen.findByLabelText("Payroll ID");
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect("external_id" in (update.mock.calls[0][2] as Record<string, unknown>)).toBe(false);
  });
  it("turns the database's duplicate refusal into a plain message", async () => {
    update.mockRejectedValue(new Error('duplicate key value violates unique constraint "idx_employees_tenant_external_id"'));
    at();
    fireEvent.change(await screen.findByLabelText("Payroll ID"), { target: { value: "EMP-9" } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Another worker in your organisation already has payroll ID "EMP-9"/)));
  });
});
