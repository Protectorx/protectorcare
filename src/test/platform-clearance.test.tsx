// C17: from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform needs a current NDIS
// worker screening clearance. The database enforces it (supabase/tests/platform_worker_clearance_regression.sql); this
// pins that the app's date matches the migration's, and the staff card.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PLATFORM_CLEARANCE_FROM, broadcastResultMessage, platformScreeningLabel, type PlatformWorkerRow } from "@/lib/platform-clearance";

const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations/20261223235300_platform_worker_clearance.sql"), "utf8");

describe("platform clearance rule", () => {
  it("starts on the day the migration enforces", () => {
    expect(MIGRATION).toContain(`create or replace function public._platform_clearance_from()\nreturns date language sql immutable set search_path to 'pg_catalog' as $$ select date '${PLATFORM_CLEARANCE_FROM.iso}' $$;`);
  });
  it("labels screening states", () => {
    expect(platformScreeningLabel({ screening_state: null, expiry_date: null })).toBe("No screening record");
    expect(platformScreeningLabel({ screening_state: "in_process_s14", expiry_date: null })).toBe("Application in process");
    expect(platformScreeningLabel({ screening_state: "cleared", expiry_date: "2028-06-30" }, "2027-01-01")).toBe("Cleared until 30 Jun 2028");
    expect(platformScreeningLabel({ screening_state: "cleared", expiry_date: "2027-01-15" }, "2027-01-15")).toBe("Cleared until 15 Jan 2027");
    expect(platformScreeningLabel({ screening_state: "cleared", expiry_date: "2027-01-15" }, "2027-01-16")).toBe("Clearance expired on 15 Jan 2027");
  });
  it("normalises CRLF before patching functions in place (production stores many with CRLF)", () => {
    // The SQL suite's P probes run a copy of these steps on CRLF functions; this pins the migration's own lines.
    expect(MIGRATION).toContain("d := replace(pg_get_functiondef('public._roster_flags(uuid,date)'::regprocedure), E'\\r\\n', E'\\n');");
    expect(MIGRATION).toContain("d := replace(pg_get_functiondef(r.sig::regprocedure), E'\\r\\n', E'\\n');");
  });
  it("says how many a broadcast held back, and why", () => {
    expect(broadcastResultMessage({ offered: 2 })).toEqual({ text: "Offer sent to 2 workers.", heldBack: 0 });
    expect(broadcastResultMessage({ offered: 1, held_back: 0 }).text).toBe("Offer sent to 1 worker.");
    const m = broadcastResultMessage({ offered: 0, held_back: 3 });
    expect(m.heldBack).toBe(3);
    expect(m.text).toBe("Offer sent to 0 workers. 3 not offered: from 1 January 2027 a worker providing NDIS supports through the"
      + " Protector & Care platform needs a current NDIS worker screening clearance (an application in process is not enough).");
    expect(broadcastResultMessage(null).text).toBe("Offer sent to 0 workers.");
    // C18: banned workers are held back too, and said so
    expect(broadcastResultMessage({ offered: 1, held_back: 0, held_back_banned: 1 })).toEqual({
      text: "Offer sent to 1 worker. 1 not offered: a banning order is in force against them.", heldBack: 1 });
  });
  it("the broadcast dialog shows that message, and the migration returns held_back", () => {
    const dialog = readFileSync(join(process.cwd(), "src/components/schedule/BroadcastDialog.tsx"), "utf8");
    expect(dialog).toContain("const m = broadcastResultMessage(d);");
    expect(dialog).toContain("if (m.heldBack > 0) toast.warning(m.text); else toast.success(m.text);");
    expect(MIGRATION).toContain("''held_back'', v_held");
  });
});

let tenant: { id: string; name: string; is_platform?: boolean };
const roles = new Set<string>();
let rows: PlatformWorkerRow[];
const rpc = vi.fn();
const updates: Array<{ values: unknown; id: unknown }> = [];
let updateRows: Array<{ id: string }> = [];
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant, hasRole: (r: string) => roles.has(r) }) }));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (...a: unknown[]) => rpc(...a),
  dbUntyped: {
    from: () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order"]) b[m] = () => b;
      b.limit = async () => ({ data: [{ id: "e9", full_name: "Ivy Independent" }], error: null });
      b.update = (values: unknown) => ({
        eq: (_c: string, id: unknown) => ({
          select: async () => { updates.push({ values, id }); return { data: updateRows, error: null }; },
        }),
      });
      return b;
    },
  },
}));
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) } }));

import PlatformClearancePanel from "@/components/PlatformClearancePanel";

const at = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlatformClearancePanel /></QueryClientProvider>);
const row = (over: Partial<PlatformWorkerRow>): PlatformWorkerRow => ({
  employee_id: "e1", full_name: "Sam Space", platform_worker: true, marked: false, screening_state: "in_process_s14",
  expiry_date: null, ready: false, reason: "from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform needs a current NDIS worker screening clearance; an application in process is not enough", ...over,
});

beforeEach(() => {
  roles.clear();
  updates.length = 0;
  updateRows = [{ id: "e2" }];
  toastSuccess.mockReset();
  toastError.mockReset();
  tenant = { id: "tp", name: "Protector & Care", is_platform: true };
  rows = [row({}), row({ employee_id: "e2", full_name: "Mia Marked", marked: true, screening_state: "cleared", expiry_date: "2099-01-01", ready: true, reason: null })];
  rpc.mockReset();
  rpc.mockImplementation(async () => ({ data: rows, error: null }));
});

describe("platform workers card", () => {
  it("says who is not ready on 1 January 2027, and why", async () => {
    roles.add("manager");
    at();
    expect(await screen.findByText("1 of 2 can't be rostered from 1 January 2027.")).toBeTruthy();
    expect(screen.getByText(/an application in process is not enough/)).toBeTruthy();
    expect(screen.getByText("Application in process")).toBeTruthy();
    expect(screen.getByText("Cleared until 1 Jan 2099")).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("platform_worker_clearance", {});
  });
  it("Protector & Care staff mark and unmark workers", async () => {
    roles.add("company_admin");
    at();
    await screen.findByText("Mia Marked");
    fireEvent.click(screen.getByRole("button", { name: "Unmark Mia Marked as a platform worker" }));
    await waitFor(() => expect(updates).toEqual([{ values: { platform_worker: false }, id: "e2" }]));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("No longer marked as a platform worker"));
  });
  it("says so when the database changed nothing", async () => {
    roles.add("company_admin");
    updateRows = [];
    at();
    await screen.findByText("Mia Marked");
    fireEvent.click(screen.getByRole("button", { name: "Unmark Mia Marked as a platform worker" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("That worker could not be changed. Refresh and try again."));
    expect(toastSuccess).not.toHaveBeenCalled();
  });
  it("is not shown to an auditor", async () => {
    roles.add("auditor");
    const { container } = at();
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("another organisation's staff see their workers but cannot mark anyone", async () => {
    tenant = { id: "tl", name: "Legacy Sub", is_platform: false };
    roles.add("company_admin");
    at();
    await screen.findByText("Sam Space");
    expect(screen.queryByRole("button", { name: /Unmark/ })).toBeNull();
    expect(screen.queryByText("Mark as platform worker")).toBeNull();
  });
  it("shows nothing to an organisation with no platform workers", async () => {
    tenant = { id: "to", name: "Ordinary", is_platform: false };
    roles.add("company_admin");
    rows = [];
    const { container } = at();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
