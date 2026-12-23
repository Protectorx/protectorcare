// A certificate replaced from the worker's phone has its manager's check cleared (the check was of the previous
// file) and, on the Rust service, no AI read. The employee page must still offer "Tick off" for it, or a replaced
// certificate could never be checked again: Tick off showed only beside an AI read.
// The tick names the file the row's View button opens (verify_employee_qualification(_qualification_id, _document_url)):
// a file uploaded since the page loaded is refused with certificate_changed, and the page says so and fetches again.
// That the employee page passes the list row's file (not the checks query's) is pinned in employee-profile-tick.test.tsx.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, renderHook, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const dbRpc = vi.fn(async (_name: string, _args: Record<string, unknown>): Promise<{ data: null; error: { message: string; code?: string } | null }> => ({ data: null, error: null }));
const select = vi.fn((_columns: string) => ({
  eq: (_column: string, _value: unknown) => ({
    is: async (_c: string, _v: unknown) => ({ data: [{ id: "q1", ai_read: null, verified_at: "2026-12-01T00:00:00Z" }], error: null }),
  }),
}));
const from = vi.fn((_table: string) => ({ select }));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (name: string, args: Record<string, unknown>) => dbRpc(name, args),
  dbUntyped: { from: (table: string) => from(table) },
}));
const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastFns }));

import { QualificationCheck, useQualificationChecks } from "@/components/employees/QualificationCheck";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FILE = "t/e/q/1-cert.pdf";
type Row = Parameters<typeof QualificationCheck>[0]["row"];

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function show(row: Row, documentUrl: string | null, qc = client()) {
  return render(
    <QueryClientProvider client={qc}>
      <QualificationCheck row={row} documentUrl={documentUrl} employeeId="e1" />
    </QueryClientProvider>,
  );
}

describe("QualificationCheck", () => {
  beforeEach(() => {
    dbRpc.mockClear();
    toastFns.success.mockClear();
    toastFns.error.mockClear();
    select.mockClear();
    from.mockClear();
  });

  it("reads each qualification's check, and not its file: the file a tick names is the list row's", async () => {
    const qc = client();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useQualificationChecks("e1"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(from).toHaveBeenCalledWith("employee_qualifications");
    const columns = select.mock.calls[0][0].split(",").map((c) => c.trim());
    expect(columns).toEqual(["id", "ai_read", "verified_at"]);
    expect(result.current.data?.q1.verified_at).toBe("2026-12-01T00:00:00Z");
  });

  it("offers Tick off for an unchecked certificate with a file and no AI read, naming that file", async () => {
    const qc = client();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    show({ id: ID, ai_read: null, verified_at: null }, FILE, qc);
    expect(screen.getByText(/Certificate on file/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Tick off/ }));
    await waitFor(() => expect(dbRpc).toHaveBeenCalledWith("verify_employee_qualification", { _qualification_id: ID, _document_url: FILE }));
    await waitFor(() => expect(toastFns.success).toHaveBeenCalledWith("Details ticked off"));
    // both the list (the file View opens) and the checks are fetched again, so neither is left behind the other
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["qualification_checks", "e1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["employee_qualifications", "e1"] });
  });

  it("names no file for an AI read with no file", async () => {
    show({ id: ID, ai_read: { expiry_date: "2028-01-01" }, verified_at: null }, null);
    fireEvent.click(screen.getByRole("button", { name: /Tick off/ }));
    await waitFor(() => expect(dbRpc).toHaveBeenCalledWith("verify_employee_qualification", { _qualification_id: ID, _document_url: null }));
  });

  it("a certificate replaced since the page loaded: says so and fetches the qualification again", async () => {
    dbRpc.mockResolvedValueOnce({ data: null, error: { message: "certificate_changed", code: "P0001" } });
    const qc = client();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    show({ id: ID, ai_read: null, verified_at: null }, FILE, qc);
    fireEvent.click(screen.getByRole("button", { name: /Tick off/ }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("The certificate changed — reload to see the new file."));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["qualification_checks", "e1"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["employee_qualifications", "e1"] });
    expect(toastFns.success).not.toHaveBeenCalled();
  });

  it("any other refusal is shown as it is", async () => {
    dbRpc.mockResolvedValueOnce({ data: null, error: { message: "not allowed" } });
    show({ id: ID, ai_read: null, verified_at: null }, FILE);
    fireEvent.click(screen.getByRole("button", { name: /Tick off/ }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("not allowed"));
  });

  it("says ticked off once checked, and still shows an AI read where there is one", () => {
    show({ id: ID, ai_read: { expiry_date: "2028-01-01", number: "123" }, verified_at: "2026-12-01T00:00:00Z" }, FILE);
    expect(screen.getByText(/AI read: expires/)).toBeTruthy();
    expect(screen.getByText(/no\. 123/)).toBeTruthy();
    expect(screen.getByText("ticked off")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Tick off/ })).toBeNull();
  });

  it("shows nothing for a qualification with neither a file nor an AI read", () => {
    const { container } = show({ id: ID, ai_read: null, verified_at: null }, null);
    expect(container.textContent).toBe("");
  });
});
