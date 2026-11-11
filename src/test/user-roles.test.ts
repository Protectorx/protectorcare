// Staff role changes go through grant_user_role / revoke_user_role (20261029130000_two_person_identity).
// The helper must send the RPC contract exactly, report a change only when the server confirms it, and put
// every refusal code into plain words (never an empty or raw-code message).
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
// The real setReadOnlyMode lazy-loads the auditor download guard (and sonner) with an un-awaited import().
// When this file finished first, vitest tore the environment down mid-import and the run failed with
// EnvironmentTeardownError unhandled rejections although every test passed. Keep the real flag semantics
// and READ_ONLY_MESSAGE, without the guard (as auth-employee-link.test.tsx does).
vi.mock("@/lib/readonly-mode", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/readonly-mode")>();
  let readOnly = false;
  return {
    ...real,
    setReadOnlyMode: (v: boolean) => { readOnly = v; },
    isReadOnlyMode: () => readOnly,
  };
});

import {
  grantUserRole, revokeUserRole, roleChangeMessage, roleChangeCode, RoleChangeError, ROLE_CHANGE_ERRORS,
} from "@/lib/user-roles";
import { setReadOnlyMode, READ_ONLY_MESSAGE } from "@/lib/readonly-mode";

const ok = (data: unknown) => ({ data, error: null });
const refused = (message: string, code = "P0001") => ({ data: null, error: { message, code } });

beforeEach(() => { rpc.mockReset(); });
afterEach(() => { setReadOnlyMode(false); });

describe("roleChangeMessage", () => {
  it.each([
    ["not_authorised", /don't have permission/],
    ["cannot_grant_platform_admin", /Only a platform admin/],
    ["auditor_login_cannot_hold_role", /auditor login/],
    ["role_requires_tenant", /doesn't belong to an organisation/],
    ["auditor_role_via_create_auditor_only", /Create a new auditor login/],
    ["cannot_revoke_platform_admin", /Only a platform admin/],
    ["auditor_login_not_dedicated", /dedicated auditor login/],
    ["user_not_found", /no longer exists/],
    ["invalid_request", /Choose a person and a role/],
  ])("puts %s into words", (code, words) => {
    expect(roleChangeMessage(code)).toMatch(words);
    expect(roleChangeMessage(code)).not.toContain(code);
    expect(roleChangeCode(code)).toBe(code);
  });

  it("reads a code that carries a detail after a colon (the existing trigger messages)", () => {
    const last = "LAST_COMPANY_ADMIN: this is the organisation's only company admin. Make someone else a company admin first.";
    expect(roleChangeCode(last)).toBe("LAST_COMPANY_ADMIN");
    expect(roleChangeMessage(last)).toBe(ROLE_CHANGE_ERRORS.LAST_COMPANY_ADMIN);
    expect(roleChangeCode("auditor_read_only: Tier 1 auditor access is read-only — user_roles cannot be changed")).toBe("auditor_read_only");
  });

  it("an unknown code falls back to the server's detail sentence", () => {
    expect(roleChangeMessage("some_new_code", "Roles are frozen during the migration window.")).toBe("Roles are frozen during the migration window.");
    expect(roleChangeMessage("not_authorised", "You can change roles only for people in your organisation.")).toBe(ROLE_CHANGE_ERRORS.not_authorised);
  });

  it("shows an unknown message as it is, and never an empty one", () => {
    expect(roleChangeMessage("permission denied for table user_roles")).toBe("permission denied for table user_roles");
    expect(roleChangeCode("permission denied for table user_roles")).toBeNull();
    expect(roleChangeMessage("")).toBe("The role change failed.");
    expect(roleChangeMessage(null)).toBe("The role change failed.");
  });
});

describe("grantUserRole", () => {
  it("calls grant_user_role with the contract's arguments", async () => {
    rpc.mockResolvedValue(ok({ granted: true, already: false }));
    await expect(grantUserRole("u1", "manager")).resolves.toEqual({ already: false });
    expect(rpc).toHaveBeenCalledWith("grant_user_role", { _user_id: "u1", _role: "manager" });
  });

  it("passes a reason when one is given", async () => {
    rpc.mockResolvedValue(ok({ granted: true, already: false }));
    await grantUserRole("u1", "employee", "Worker portal access request r1");
    expect(rpc).toHaveBeenCalledWith("grant_user_role", { _user_id: "u1", _role: "employee", _reason: "Worker portal access request r1" });
  });

  it("reports a role the person already held as already, not as added", async () => {
    rpc.mockResolvedValue(ok({ granted: false, already: true }));
    await expect(grantUserRole("u1", "manager")).resolves.toEqual({ already: true });
  });

  it.each([
    ["null data", null],
    ["neither granted nor already", { granted: false, already: false }],
    ["a truthy non-boolean", { granted: "yes" }],
    ["an empty object", {}],
  ])("throws when the server does not confirm the change (%s)", async (_label, data) => {
    rpc.mockResolvedValue(ok(data));
    await expect(grantUserRole("u1", "manager")).rejects.toThrow(/was not added/);
  });

  it("throws the refusal in words, keeping the code", async () => {
    rpc.mockResolvedValue(refused("auditor_login_cannot_hold_role"));
    const err = await grantUserRole("aud", "manager").catch((e) => e);
    expect(err).toBeInstanceOf(RoleChangeError);
    expect(err.code).toBe("auditor_login_cannot_hold_role");
    expect(err.message).toBe(ROLE_CHANGE_ERRORS.auditor_login_cannot_hold_role);
  });

  it("an unknown refusal shows the server's detail, not the bare code", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "some_new_code", code: "42501", details: "Roles are frozen during the migration window." } });
    const err = await grantUserRole("u1", "manager").catch((e) => e);
    expect(err.message).toBe("Roles are frozen during the migration window.");
    expect(err.code).toBeNull();
  });

  it("names a missing function (database not updated yet) instead of PostgREST's text", async () => {
    rpc.mockResolvedValue(refused("Could not find the function public.grant_user_role(_role, _user_id) in the schema cache", "PGRST202"));
    await expect(grantUserRole("u1", "manager")).rejects.toThrow(/unavailable until the latest server update/);
  });

  it("is refused without a call in read-only (auditor) mode", async () => {
    setReadOnlyMode(true);
    await expect(grantUserRole("u1", "manager")).rejects.toThrow(READ_ONLY_MESSAGE);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("revokeUserRole", () => {
  it("calls revoke_user_role with the contract's arguments", async () => {
    rpc.mockResolvedValue(ok({ revoked: true, missing: false }));
    await expect(revokeUserRole("u1", "company_admin")).resolves.toEqual({ missing: false });
    expect(rpc).toHaveBeenCalledWith("revoke_user_role", { _user_id: "u1", _role: "company_admin" });
  });

  it("reports a role that was already gone as missing", async () => {
    rpc.mockResolvedValue(ok({ revoked: false, missing: true }));
    await expect(revokeUserRole("u1", "manager")).resolves.toEqual({ missing: true });
  });

  it.each([
    ["null data", null],
    ["neither revoked nor missing", { revoked: false, missing: false }],
  ])("throws when the server does not confirm the change (%s)", async (_label, data) => {
    rpc.mockResolvedValue(ok(data));
    await expect(revokeUserRole("u1", "manager")).rejects.toThrow(/was not removed/);
  });

  it("throws the last-company-admin refusal in words", async () => {
    rpc.mockResolvedValue(refused("LAST_COMPANY_ADMIN: this is the organisation's only company admin. Make someone else a company admin first."));
    const err = await revokeUserRole("u1", "company_admin").catch((e) => e);
    expect(err).toBeInstanceOf(RoleChangeError);
    expect(err.code).toBe("LAST_COMPANY_ADMIN");
    expect(err.message).toBe(ROLE_CHANGE_ERRORS.LAST_COMPANY_ADMIN);
  });

  it("is refused without a call in read-only (auditor) mode", async () => {
    setReadOnlyMode(true);
    await expect(revokeUserRole("u1", "manager")).rejects.toThrow(READ_ONLY_MESSAGE);
    expect(rpc).not.toHaveBeenCalled();
  });
});
