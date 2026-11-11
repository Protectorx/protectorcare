// Auditor Portal (20261029130000_two_person_identity): auditor_begin_session now refuses a login that also
// holds another role (auditor_login_not_dedicated). The page used to drop any error from that call and fall
// through to the "No Active Audit Assignment" empty state, with only the app-wide toast showing the raw code.
// A refusal must be shown as what it is: the dedicated-login message for that code, an error with a retry
// for any other failure, and the empty state only when the server really answered "no assignment".
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Res = { data?: unknown; error?: { message: string; code?: string; details?: string } | null };
const { rpc, signOut, globalToast, tables } = vi.hoisted(() => ({
  rpc: vi.fn(),
  signOut: vi.fn(() => Promise.resolve()),
  globalToast: vi.fn(),
  tables: {} as Record<string, Res>,
}));

/** A PostgREST-ish builder: chainable and thenable, answering from `tables`. */
function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gte", "order", "limit", "maybeSingle"]) b[m] = () => b;
  b.then = (res: (v: Res) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(tables[table] ?? { data: [], error: null }).then(res, rej);
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => builder(t), rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: () => Promise.resolve({
    data: {
      total_shifts: 0, completed_shifts: 0, compliant_shifts: 0, non_compliant_completed: 0, late_records: 0,
      failed_syncs: 0, first_shift: null, last_shift: null,
      incidents: { open: 0, resolved: 0, reportable: 0, notification_overdue: 0 },
      overrides: 0, open_escalations: 0, computed_at: "2026-10-29T00:00:00Z", tenant_name: "Acme Care",
    },
    error: null,
  }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "aud1" }, signOut, isLoading: false }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("react-helmet-async", () => ({ Helmet: () => null }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/components/auditor/auditor-export", () => ({ exportAuditorCsv: vi.fn(), exportAuditorText: vi.fn() }));
// Tabs that are not under test here.
vi.mock("@/components/auditor/AuditorEmployeesTab", () => ({ AuditorEmployeesTab: () => null }));
vi.mock("@/components/auditor/AuditorNotes", () => ({
  AuditorSectionsTab: () => null, AuditorResultPanel: () => null, AuditNoteButton: () => null,
}));
vi.mock("@/components/auditor/AuditorAuditLogTab", () => ({ AuditorAuditLogTab: () => null }));
vi.mock("@/components/auditor/AuditorParticipantsTab", () => ({ AuditorParticipantsTab: () => null }));
vi.mock("@/components/auditor/AuditorEvidenceTab", () => ({ AuditorEvidenceTab: () => null }));
vi.mock("@/components/auditor/AuditorIncidentsTab", () => ({ AuditorIncidentsTab: () => null }));
vi.mock("@/components/auditor/AuditorShiftReview", () => ({ AuditorShiftReview: () => null }));

import AuditorPortal from "@/pages/AuditorPortal";
import { shouldToastQueryError } from "@/lib/query-errors";

const NOT_DEDICATED = {
  message: "auditor_login_not_dedicated", code: "42501",
  details: "This login holds another role, so it cannot be used as an auditor login. Use a dedicated auditor login.",
};
const LIVE_SESSION = { assignment_id: "as1", first_signed_in_at: "2026-10-29T00:00:00Z", effective_expires_at: null, expired: false, module_enabled: true };
const ASSIGNMENT = { id: "as1", tenant_id: "t1", auditor_user_id: "aud1", status: "active", assigned_at: "2026-10-28T00:00:00Z" };

let qc: QueryClient;
function renderPortal() {
  // The app's own safety net (App.tsx): a failed query is toasted unless the screen shows it itself.
  qc = new QueryClient({
    queryCache: new QueryCache({ onError: (err, query) => { if (shouldToastQueryError(query)) globalToast(err); } }),
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><AuditorPortal /></MemoryRouter>
    </QueryClientProvider>,
  );
}
const refetchSession = () => act(() => qc.refetchQueries({ queryKey: ["auditor-assignment"] }));

beforeEach(() => {
  rpc.mockReset();
  signOut.mockClear();
  globalToast.mockReset();
  for (const k of Object.keys(tables)) delete tables[k];
});

describe("Auditor Portal — a refused session is an error, not 'No Active Audit Assignment'", () => {
  it("auditor_login_not_dedicated: says this login can't be used for auditing, in words", async () => {
    rpc.mockResolvedValue({ data: null, error: NOT_DEDICATED });
    renderPortal();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This login can't be used for auditing");
    expect(alert).toHaveTextContent(/also holds another role/);
    expect(alert).toHaveTextContent(/sign in with your dedicated auditor login/);
    expect(screen.queryByText("No Active Audit Assignment")).toBeNull();
    expect(document.body).not.toHaveTextContent("auditor_login_not_dedicated");
    expect(rpc).toHaveBeenCalledWith("auditor_begin_session");
    // The page shows it itself, so the app-wide "Couldn't load some data" toast with the raw code is not added.
    expect(globalToast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("reads the code when the server adds a detail after a colon", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "auditor_login_not_dedicated: holds company_admin", code: "42501" } });
    renderPortal();
    expect(await screen.findByText("This login can't be used for auditing")).toBeInTheDocument();
    expect(screen.queryByText("No Active Audit Assignment")).toBeNull();
  });

  it("any other auditor_begin_session error is a loading error with a retry", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "canceling statement due to statement timeout", code: "57014" } });
    renderPortal();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your audit assignment");
    expect(alert).toHaveTextContent("canceling statement due to statement timeout");
    expect(alert).toHaveTextContent("This is a loading error, not an empty list.");
    expect(screen.queryByText("No Active Audit Assignment")).toBeNull();
    expect(screen.queryByText("This login can't be used for auditing")).toBeNull();
    expect(globalToast).not.toHaveBeenCalled();

    // Try again: the server now answers that there is no assignment — only then is the empty state shown.
    rpc.mockResolvedValueOnce({ data: [], error: null });
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("No Active Audit Assignment")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("a failed read of the assignment row is an error too", async () => {
    rpc.mockResolvedValue({ data: [LIVE_SESSION], error: null });
    tables.auditor_assignments = { data: null, error: { message: "permission denied for table auditor_assignments", code: "42501" } };
    renderPortal();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your audit assignment");
    expect(alert).toHaveTextContent(/You don't have access to this data \(permission denied for table auditor_assignments\)/);
    expect(screen.queryByText("No Active Audit Assignment")).toBeNull();
  });

  it("the empty state still shows when the server answers that there is no assignment", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    renderPortal();
    expect(await screen.findByText("No Active Audit Assignment")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a background re-check that is refused as not dedicated replaces the open portal", async () => {
    rpc.mockResolvedValue({ data: [LIVE_SESSION], error: null });
    tables.auditor_assignments = { data: ASSIGNMENT, error: null };
    renderPortal();
    expect(await screen.findByText(/Assignment active since/)).toBeInTheDocument();

    rpc.mockResolvedValue({ data: null, error: NOT_DEDICATED });
    await refetchSession();
    expect(await screen.findByText("This login can't be used for auditing")).toBeInTheDocument();
    expect(screen.queryByText(/Assignment active since/)).toBeNull();
  });

  it("any other failed background re-check keeps the open portal and flags the load error", async () => {
    rpc.mockResolvedValue({ data: [LIVE_SESSION], error: null });
    tables.auditor_assignments = { data: ASSIGNMENT, error: null };
    renderPortal();
    expect(await screen.findByText(/Assignment active since/)).toBeInTheDocument();
    expect(screen.queryByText(/Some audit data failed to load/)).toBeNull();

    rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } });
    await refetchSession();
    expect(await screen.findByText(/Some audit data failed to load/)).toBeInTheDocument();
    expect(screen.getByText(/Assignment active since/)).toBeInTheDocument();
    expect(screen.queryByText("No Active Audit Assignment")).toBeNull();
  });

  it("a failed re-check after a 'no assignment' answer is an error, not the stale empty state", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    renderPortal();
    expect(await screen.findByText("No Active Audit Assignment")).toBeInTheDocument();

    rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } });
    await refetchSession();
    await waitFor(() => expect(screen.queryByText("No Active Audit Assignment")).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load your audit assignment");
    expect(screen.getByRole("alert")).toHaveTextContent("The server could not be reached");
  });
});
