// M04: an NDIS registration number the bulk claim file would refuse is refused where it is entered (Admin,
// Registration), so an organisation is never verified with a number its claims cannot use. Stored as digits.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PROGRAM_NUMBER_LABEL } from "@/lib/registration";

type Res = { data: unknown; error: { message: string } | null };
let tables: Record<string, Res>;
function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "is", "not", "order", "limit", "in", "eq", "neq", "gte", "lte", "or"]) c[m] = () => c;
  const res = () => tables[table] ?? { data: [], error: null };
  c.maybeSingle = () => Promise.resolve(res());
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res()).then(ok, bad);
  return c;
}
const rpc = vi.fn(async (..._args: unknown[]) => ({ data: null, error: null }));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => chain(t) }, dbRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t1" }, user: { id: "u1" }, hasRole: (r: string) => r === "company_admin" }),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { TenantRegistrationPanel } from "@/components/admin/TenantRegistrationPanel";
import { ndisRegistrationNumberProblem } from "@/lib/ndis-bulk-claim";

beforeEach(() => { tables = { tenant_registrations: { data: [], error: null } }; rpc.mockClear(); });

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><TenantRegistrationPanel /></QueryClientProvider>);
}

describe("ndisRegistrationNumberProblem", () => {
  it("accepts 9 or 10 digits starting 405, with spaces or dashes", () => {
    for (const ok of ["405001234", "4050012345", "4050 012 345", "4-050-012-345", " 405 001 2345 "]) {
      expect(ndisRegistrationNumberProblem(ok)).toBeNull();
    }
  });
  it("refuses anything else, and says what the number looks like", () => {
    for (const bad of ["4051", "40500123456", "3050012345", "NDIS4050012345", "4050O12345"]) {
      expect(ndisRegistrationNumberProblem(bad)).toBe(
        "An NDIS registration number is your NDIA provider number: 9 or 10 digits starting 405 (spaces and dashes are fine).");
    }
    expect(ndisRegistrationNumberProblem("  ")).toBe("Enter your NDIS registration number.");
  });
});

async function declare(programLabel: RegExp, number: string) {
  show();
  const buttons = await screen.findAllByRole("button", { name: /Declare registration/ });
  const index = programLabel.source.includes("Aged") ? 1 : 0;
  fireEvent.click(buttons[index]);
  const input = await screen.findByPlaceholderText(PROGRAM_NUMBER_LABEL[programLabel.source.includes("Aged") ? "aged_care" : "ndis"]);
  fireEvent.change(input, { target: { value: number } });
}

describe("Admin, Registration: declaring an NDIS number", () => {
  it("refuses a number the bulk claim file would refuse", async () => {
    await declare(/NDIS/, "4-123");
    expect(screen.getByText(/9 or 10 digits starting 405/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  });

  it("stores a valid number as digits only", async () => {
    await declare(/NDIS/, "4050 012-345");
    expect(screen.queryByText(/9 or 10 digits starting 405/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("set_tenant_registration", {
      _program: "ndis", _status: "registered", _registration_number: "4050012345",
    }));
  });

  it("leaves aged care numbers alone", async () => {
    await declare(/Aged/, "AP-12 345");
    expect(screen.queryByText(/9 or 10 digits starting 405/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("set_tenant_registration", {
      _program: "aged_care", _status: "registered", _registration_number: "AP-12 345",
    }));
  });
});
