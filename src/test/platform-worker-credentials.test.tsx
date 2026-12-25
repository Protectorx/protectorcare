// C19: the worker's clearance and credentials, and how they were checked, shown to participants, family and
// coordinators (s 13D(6)(d)-(f)); staff record how they checked each one. The database rules are pinned by
// supabase/tests/platform_worker_credentials_regression.sql; this pins the display and the staff control.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  credentialCheckError, credentialLine, credentialSummary, HOW_CREDENTIALS_ARE_CHECKED, type CredentialRow,
} from "@/lib/credentials";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));
import WorkerCredentials from "@/components/WorkerCredentials";
import { CredentialCheckControl } from "@/components/employees/CredentialCheckControl";

const row = (over: Partial<CredentialRow>): CredentialRow => ({
  kind: "qualification", code: "first_aid", status: "verified", checked_on: "2026-12-12", checked_by: "Mia Manager",
  method: "sighted_original", expires_on: "2028-03-03", ...over,
});
const clearance = (over: Partial<CredentialRow> = {}) =>
  row({ kind: "clearance", code: "ndis_worker_screening", status: "cleared", method: "screening_database", expires_on: "2031-01-31", ...over });

describe("credential lines", () => {
  it("say who checked a credential, how and when, and when it expires", () => {
    expect(credentialLine(row({}))).toBe("First Aid: checked 12 Dec 2026 by Mia Manager (sighted the original); expires 3 Mar 2028");
    expect(credentialLine(row({ kind: "document", code: "ahpra_registration", method: "issuer_register", expires_on: null })))
      .toBe("AHPRA registration: checked 12 Dec 2026 by Mia Manager (looked up on the issuer's register)");
    expect(credentialLine(row({ method: null }))).toBe("First Aid: checked 12 Dec 2026 by Mia Manager; expires 3 Mar 2028");
  });
  it("never call a credential checked unless the database says so", () => {
    expect(credentialLine(row({ status: "not_verified", checked_on: null, checked_by: null, method: null })))
      .toBe("First Aid: recorded, not checked yet; expires 3 Mar 2028");
    expect(credentialLine(row({ status: "expired", checked_on: null, checked_by: null, method: null, expires_on: "2026-12-01" })))
      .toBe("First Aid: expired 1 Dec 2026");
    // a stray checker on a row the database did not mark verified is not shown as a check
    expect(credentialLine(row({ status: "not_verified" }))).not.toMatch(/checked 12 Dec/);
  });
  it("give the clearance's state without detail", () => {
    expect(credentialLine(clearance())).toBe("NDIS worker screening clearance: cleared, in force until 31 Jan 2031 (confirmed on the NDIS Worker Screening Database on 12 Dec 2026 by Mia Manager)");
    expect(credentialLine(clearance({ method: null, checked_by: null }))).toBe("NDIS worker screening clearance: cleared, in force until 31 Jan 2031 (recorded on 12 Dec 2026)");
    expect(credentialLine(clearance({ status: "not_cleared", checked_on: null, checked_by: null, method: null, expires_on: null })))
      .toBe("NDIS worker screening clearance: no current clearance on record");
    expect(credentialLine(clearance({ status: "expired", checked_on: null, expires_on: "2026-12-19" }))).toBe("NDIS worker screening clearance: expired 19 Dec 2026");
    // imported from a document, or recorded by the worker: on record, never shown as confirmed
    expect(credentialLine(clearance({ status: "unconfirmed", checked_on: null, checked_by: null, method: null })))
      .toBe("NDIS worker screening clearance: a clearance is on record (expiry recorded as 31 Jan 2031), but it hasn't been confirmed on the NDIS Worker Screening Database");
  });
  it("sum up: the clearance first, then how many are checked", () => {
    expect(credentialSummary([clearance(), row({})])).toEqual({ text: "clearance in force; 1 of 1 credential checked", tone: "ok" });
    expect(credentialSummary([clearance(), row({}), row({ code: "cpr", status: "not_verified" })]))
      .toEqual({ text: "clearance in force; 1 of 2 credentials checked", tone: "warn" });
    expect(credentialSummary([clearance({ status: "not_cleared" })])).toEqual({ text: "no current clearance; no credentials recorded", tone: "bad" });
    expect(credentialSummary([clearance({ status: "expired" }), row({})]).tone).toBe("bad");
    expect(credentialSummary([clearance({ status: "unconfirmed" }), row({})])).toEqual({ text: "clearance not confirmed; 1 of 1 credential checked", tone: "warn" });
    expect(credentialSummary([row({})]).tone).toBe("bad");
  });
  it("put the database's refusals in plain words", () => {
    expect(credentialCheckError("own_credential: another staff member checks your own credentials")).toBe("Another staff member needs to check your own credentials.");
    expect(credentialCheckError("credential_expired: record the renewed credential instead")).toBe("It has expired: record the renewed one, then check that.");
    expect(credentialCheckError("not allowed")).toBe("Only office staff of the worker's organisation can check credentials.");
    expect(credentialCheckError("credential_changed: it changed after you opened it")).toBe("It changed after you opened it. Reload, look at it again, then check it.");
  });
});

const at = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WorkerCredentials shiftId="s1" /></QueryClientProvider>);

describe("the worker's credentials on a visit", () => {
  beforeEach(() => rpc.mockReset());
  it("lists them with how Protector & Care checks credentials", async () => {
    rpc.mockResolvedValue({ data: [clearance(), row({}), row({ code: "cpr", status: "not_verified", checked_on: null, checked_by: null, method: null })], error: null });
    at();
    expect(await screen.findByText("Clearance and credentials: clearance in force; 1 of 2 credentials checked")).toBeTruthy();
    expect(screen.getByText("First Aid: checked 12 Dec 2026 by Mia Manager (sighted the original); expires 3 Mar 2028")).toBeTruthy();
    expect(screen.getByText("CPR: recorded, not checked yet; expires 3 Mar 2028")).toBeTruthy();
    expect(screen.getByText("How Protector & Care checks credentials")).toBeTruthy();
    for (const t of HOW_CREDENTIALS_ARE_CHECKED) expect(screen.getByText(t)).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("worker_credentials", { _shift: "s1" });
  });
  it("says so when they cannot be loaded, and shows nothing when there is no worker", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "network" } });
    const first = at();
    expect(await screen.findByText("Credentials could not be loaded.")).toBeTruthy();
    first.unmount();
    rpc.mockReset();
    rpc.mockResolvedValue({ data: [], error: null });
    const { container } = at();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("staff recording a check", () => {
  it("asks how it was checked before it can be marked checked", () => {
    const onCheck = vi.fn();
    render(<CredentialCheckControl checkedAt={null} method={null} expired={false} pending={false} onCheck={onCheck} />);
    const button = screen.getByRole("button", { name: /Mark checked/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("How you checked it"), { target: { value: "issuer_confirmed" } });
    fireEvent.click(button);
    expect(onCheck).toHaveBeenCalledWith("issuer_confirmed");
  });
  it("shows a recorded check, and offers no check for an expired credential", () => {
    const { unmount } = render(<CredentialCheckControl checkedAt="2026-12-12T03:00:00Z" method="issuer_register" expired={false} pending={false} onCheck={vi.fn()} />);
    expect(screen.getByText("Checked 12 Dec 2026, looked up on the issuer's register")).toBeTruthy();
    unmount();
    render(<CredentialCheckControl checkedAt={null} method={null} expired pending={false} onCheck={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Mark checked/ })).toBeNull();
    expect(screen.getByText("Expired: record the renewed one, then check it")).toBeTruthy();
  });
});
