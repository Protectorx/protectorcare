import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MFA_REQUIRED_ROLES, mfaReason, mfaStepRequired, normaliseTenantMfaPolicy, rolesRequireMfa, tenantPolicyCovers } from "@/lib/mfa";

const aal1 = { current: "aal1", next: "aal1" };
const aal1WithFactor = { current: "aal1", next: "aal2" };
const aal2 = { current: "aal2", next: "aal2" };

describe("MFA is optional (owner decision 2026-10-01)", () => {
  it("a new signup (company_admin, no factor) is NOT forced to enrol", () => {
    expect(rolesRequireMfa(["company_admin"])).toBe(false);
    expect(mfaStepRequired({ roles: ["company_admin"], aal: aal1 })).toBe(false);
    expect(mfaStepRequired({ roles: ["company_admin"], aal: aal1, tenantPolicy: "off" })).toBe(false);
  });

  it("managers, workers and viewers without a factor are not forced", () => {
    for (const r of ["manager", "employee", "viewer", "auditor"]) expect(mfaStepRequired({ roles: [r], aal: aal1 })).toBe(false);
  });

  it("platform_admin stays required (the existing requirement is kept)", () => {
    expect(MFA_REQUIRED_ROLES).toEqual(["platform_admin"]);
    expect(mfaStepRequired({ roles: ["platform_admin"], aal: aal1 })).toBe(true);
    expect(mfaReason({ roles: ["platform_admin"], aal: aal1 })).toBe("platform");
  });

  it("someone who turned MFA on is challenged for their code at sign-in", () => {
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1WithFactor })).toBe(true);
    expect(mfaReason({ roles: ["employee"], aal: aal1WithFactor })).toBe("challenge");
  });

  it("a verified (AAL2) session is never stepped up", () => {
    for (const roles of [["platform_admin"], ["company_admin"], ["employee"]]) {
      expect(mfaStepRequired({ roles, aal: aal2, tenantPolicy: "everyone" })).toBe(false);
    }
  });

  it("fails open when the assurance level can't be read", () => {
    expect(mfaStepRequired({ roles: ["platform_admin"], aal: null })).toBe(false);
  });
});

describe("organisation MFA policy (explicit opt-in, default off)", () => {
  it("'admins' covers company admins only", () => {
    expect(tenantPolicyCovers("admins", ["company_admin"])).toBe(true);
    expect(tenantPolicyCovers("admins", ["manager"])).toBe(false);
    expect(mfaStepRequired({ roles: ["company_admin"], aal: aal1, tenantPolicy: "admins" })).toBe(true);
    expect(mfaReason({ roles: ["company_admin"], aal: aal1, tenantPolicy: "admins" })).toBe("tenant");
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1, tenantPolicy: "admins" })).toBe(false);
  });

  it("'everyone' covers all staff logins but never auditors, participants or family", () => {
    for (const r of ["company_admin", "manager", "employee", "viewer"]) expect(tenantPolicyCovers("everyone", [r])).toBe(true);
    for (const r of ["auditor", "client", "family"]) expect(tenantPolicyCovers("everyone", [r])).toBe(false);
  });

  it("unknown values read as off", () => {
    expect(normaliseTenantMfaPolicy(undefined)).toBe("off");
    expect(normaliseTenantMfaPolicy("sometimes")).toBe("off");
    expect(normaliseTenantMfaPolicy("everyone")).toBe("everyone");
  });

  it("the migration defaults the policy to off and gates changes on AAL2", () => {
    const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20261001020000_mfa_policy_help_feedback.sql"), "utf8");
    expect(sql).toContain("add column if not exists mfa_policy text not null default 'off'");
    expect(sql).toMatch(/if not public\._is_aal2\(\) then raise exception 'mfa_required'/);
  });
});
