// The employee page reads a qualification twice: the list (list_employee_qualifications), whose document_url the
// View button opens, and the checks (employee_qualifications: verified_at, ai_read), which the Tick off line reads.
// The two can disagree: a file uploaded from the phone after the page loaded shows in a refetched checks query while
// the list (staleTime 30 s, no refetch on focus) still names the file the manager viewed. The tick must name the file
// View opens, so that verify_employee_qualification refuses it (certificate_changed) once the row names another one;
// it named the checks query's file, which is the new one, and so ticked a certificate the manager never saw.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const TENANT = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const QUAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** The file the list names: the one the manager opened with View. */
const VIEWED = `${TENANT}/${EMPLOYEE}/${QUAL}/1-police.pdf`;
/** The file the checks query names: uploaded from the phone since. */
const NEWER = `${TENANT}/${EMPLOYEE}/${QUAL}/2-police.pdf`;

const dbRpc = vi.fn(async (name: string, _args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }> => {
  if (name === "list_employee_qualifications") {
    return {
      data: [{
        id: QUAL, qualification_type: "police_check", qualification_number: null, issuing_state: null, issue_date: null,
        expiry_date: "2028-01-01", document_url: VIEWED, notes: null, created_at: "2026-12-01T00:00:00Z", is_expired: false,
        days_until_expiry: 400,
      }],
      error: null,
    };
  }
  return { data: null, error: null };
});
const checks = [{ id: QUAL, ai_read: null, verified_at: null, document_url: NEWER }];
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (name: string, args: Record<string, unknown>) => dbRpc(name, args),
  dbUntyped: {
    from: (_table: string) => ({
      select: (_columns: string) => ({ eq: () => ({ is: async () => ({ data: checks, error: null }) }) }),
    }),
  },
}));
const createSignedUrl = vi.fn(async (path: string, _expires: number) => ({ data: { signedUrl: `https://signed.test/${path}` }, error: null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (_table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { id: EMPLOYEE, full_name: "WUP Alice", is_active: true, compliance_grace_until: null }, error: null }),
        }),
      }),
    }),
    storage: { from: (_bucket: string) => ({ createSignedUrl: (path: string, expires: number) => createSignedUrl(path, expires) }) },
  },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: TENANT }, user: { id: "u1" } }) }));
vi.mock("@/lib/migrate-mutation", () => ({ updateMutation: vi.fn() }));
vi.mock("@/components/employees/QualificationDialog", () => ({ QualificationDialog: () => null }));
vi.mock("@/components/employees/EmployeeDocumentsTab", () => ({ EmployeeDocumentsTab: () => null }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastFns }));

import EmployeeProfile from "@/pages/EmployeeProfile";

describe("the employee page's Tick off", () => {
  beforeEach(() => {
    dbRpc.mockClear();
    createSignedUrl.mockClear();
  });

  it("names the file View opens, not a newer one the checks query has since read", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/hr/employees/${EMPLOYEE}?tab=qualifications`]}>
          <Routes>
            <Route path="/hr/employees/:id" element={<EmployeeProfile />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const tickOff = await screen.findByRole("button", { name: /Tick off/ });

    fireEvent.click(screen.getByRole("button", { name: /View/ }));
    await waitFor(() => expect(createSignedUrl).toHaveBeenCalledWith(VIEWED, 900));
    expect(open).toHaveBeenCalledWith(`https://signed.test/${VIEWED}`, "_blank", "noopener");

    fireEvent.click(tickOff);
    await waitFor(() =>
      expect(dbRpc).toHaveBeenCalledWith("verify_employee_qualification", { _qualification_id: QUAL, _document_url: VIEWED }),
    );
    expect(dbRpc).not.toHaveBeenCalledWith("verify_employee_qualification", expect.objectContaining({ _document_url: NEWER }));
    open.mockRestore();
  });
});
