// Task #12 G4: the database refuses a client audit_logs row whose user_id is not auth.uid(). logAudit (and so
// logAuditAction) records the user of the session the insert goes out with, whatever the call site passes.
// The fake supabase refuses rows naming anyone else, as the database does.
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));

import { afterEachGetSession, resetFakeSupabase, sent, signInAs, swapSessionSilently } from "./helpers/fake-supabase-session";
import { logAudit, logAuditAction } from "@/lib/audit-log";

const auditRows = () => sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows);

beforeEach(() => {
  resetFakeSupabase();
  vi.restoreAllMocks();
});

describe("client audit writers record the signed-in user", () => {
  it("logAudit writes user_id = the session's user, and the row is accepted", async () => {
    signInAs("user-a");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await logAudit("tenant-1", "user-a", "exported", "report", "r-1", undefined, { rows: 3 });
    expect(auditRows()).toEqual([expect.objectContaining({ tenant_id: "tenant-1", user_id: "user-a", action: "exported", entity_id: "r-1" })]);
    expect(err).not.toHaveBeenCalled();
  });

  it("a call site naming another user still records the signed-in user (never a forged actor)", async () => {
    signInAs("user-a");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await logAudit("tenant-1", "user-b", "approved", "payroll_run", "run-1");
    expect(auditRows().map((r) => r.user_id)).toEqual(["user-a"]);
    expect(warn).toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
  });

  it("the row goes out with the token of the session its actor was read from (another tab signing in between)", async () => {
    signInAs("user-a");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    afterEachGetSession((call) => { if (call === 1) swapSessionSilently("user-b"); });
    await logAudit("tenant-1", "user-a", "exported", "report");
    expect(sent().map((r) => [r.as, r.pinned, r.rows[0].user_id])).toEqual([["user-a", true, "user-a"]]);
    expect(err).not.toHaveBeenCalled();
  });

  it("with no session nothing is sent", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await logAudit("tenant-1", "user-a", "exported", "report");
    expect(sent()).toEqual([]);
  });

  it("logAuditAction goes through the same path", async () => {
    signInAs("user-a");
    logAuditAction("tenant-1", "user-a", "declared_registered", "tenant_registration");
    await vi.waitFor(() => expect(auditRows().map((r) => [r.user_id, r.action])).toEqual([["user-a", "declared_registered"]]));
  });

  it("a refused insert is reported, not swallowed", async () => {
    signInAs("user-a");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { refuseTable } = await import("./helpers/fake-supabase-session");
    refuseTable("audit_logs", { code: "42501", message: "refused" });
    await logAudit("tenant-1", "user-a", "exported", "report");
    expect(err).toHaveBeenCalledWith("Audit log failed:", "refused");
  });
});
