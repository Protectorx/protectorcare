// @vitest-environment node
// invite-entity-worker role allow-list (gap NEW-firms-25). The function used to store a caller-supplied
// free-text `role` as the business_entity_members role, so an owner or admin calling it directly could
// create another admin or owner. The rule lives in a pure helper (supabase/functions/_shared/
// entity-worker-role.ts); the source checks below pin that the function applies it, before it creates any
// account, and that the caller's role reaches nothing else. There is no Deno on the PC, so the function
// itself is not executed here.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { checkWorkerInviteRole, workerRoleFor } from "../../supabase/functions/_shared/entity-worker-role";

const ENTITY_TYPES = ["provider", "plan_management", "support_coordination"] as const;

describe("workerRoleFor mirrors _provision_entity_worker", () => {
  it("gives each entity type its worker role", () => {
    expect(workerRoleFor("provider")).toBe("provider_worker");
    expect(workerRoleFor("plan_management")).toBe("pm_worker");
    expect(workerRoleFor("support_coordination")).toBe("sc_worker");
  });
});

describe("checkWorkerInviteRole: what the app sends keeps working", () => {
  it.each(ENTITY_TYPES)("no role (the Team page and My workers send none) is accepted for %s", (t) => {
    expect(checkWorkerInviteRole(undefined, t)).toEqual({ ok: true, role: null });
    expect(checkWorkerInviteRole(null, t)).toEqual({ ok: true, role: null });
    expect(checkWorkerInviteRole("", t)).toEqual({ ok: true, role: null });
    expect(checkWorkerInviteRole("   ", t)).toEqual({ ok: true, role: null });
  });

  it("the entity type's own worker role is accepted, as that role", () => {
    expect(checkWorkerInviteRole("pm_worker", "plan_management")).toEqual({ ok: true, role: "pm_worker" });
    expect(checkWorkerInviteRole("sc_worker", "support_coordination")).toEqual({ ok: true, role: "sc_worker" });
    expect(checkWorkerInviteRole("provider_worker", "provider")).toEqual({ ok: true, role: "provider_worker" });
    expect(checkWorkerInviteRole(" PM_Worker ", "plan_management")).toEqual({ ok: true, role: "pm_worker" });
  });
});

describe("checkWorkerInviteRole: the attack is refused", () => {
  it.each(ENTITY_TYPES)("'owner' and 'admin' are refused with 403 for %s", (t) => {
    for (const r of ["owner", "admin", "Owner", " ADMIN ", "admin\n"]) {
      const res = checkWorkerInviteRole(r, t);
      expect(res.ok).toBe(false);
      if (res.ok === false) {
        expect(res.status).toBe(403);
        expect(res.error).toMatch(/can only add a worker/);
      }
    }
  });

  it("another type's worker role is refused (a PM firm can't mint an SC worker, and so on)", () => {
    expect(checkWorkerInviteRole("sc_worker", "plan_management")).toMatchObject({ ok: false, status: 400 });
    expect(checkWorkerInviteRole("pm_worker", "support_coordination")).toMatchObject({ ok: false, status: 400 });
    expect(checkWorkerInviteRole("pm_worker", "provider")).toMatchObject({ ok: false, status: 400 });
  });

  it("free text and other roles are refused with 400", () => {
    for (const r of ["member", "manager", "company_admin", "platform_admin", "owner2", "Senior coordinator", "own er"]) {
      expect(checkWorkerInviteRole(r, "plan_management")).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("a role that is not text is refused with 400 (no String() coercion)", () => {
    for (const r of [1, true, ["admin"], { role: "admin" }]) {
      expect(checkWorkerInviteRole(r, "support_coordination")).toMatchObject({ ok: false, status: 400 });
    }
  });
});

describe("invite-entity-worker applies the allow-list", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../supabase/functions/invite-entity-worker/index.ts"), "utf8");

  it("imports the shared check", () => {
    expect(src).toMatch(/import \{ checkWorkerInviteRole \} from "\.\.\/_shared\/entity-worker-role\.ts";/);
  });

  it("refuses with the check's status before creating any account", () => {
    const check = src.indexOf("checkWorkerInviteRole(body?.role, entity.entity_type");
    const refuse = src.indexOf("if (roleCheck.ok === false) return json(roleCheck.status, { error: roleCheck.error });");
    const invite = src.indexOf("inviteUserByEmail(");
    expect(check).toBeGreaterThan(-1);
    expect(refuse).toBeGreaterThan(check);
    expect(invite).toBeGreaterThan(refuse);
  });

  it("the caller's role reaches provisioning and the invitation only through the check", () => {
    // body.role is read exactly once: as the argument to the check.
    expect(src.match(/body\??\.role\b/g)).toEqual(["body?.role"]);
    expect(src.match(/body\??\.\[?["']role["']\]?/g)).toBeNull();
    expect(src).toMatch(/const workerRole = roleCheck\.role;/);
    expect(src).toMatch(/_worker_role: workerRole\b/);
    expect(src).toMatch(/worker_role: workerRole\b/);
  });

  it("the invitation email's role label no longer echoes the caller's text", () => {
    const label = src.match(/const roleLabel = [^;]+;/)?.[0] ?? "";
    expect(label).not.toBe("");
    expect(label).not.toMatch(/workerRole|body/);
  });
});
