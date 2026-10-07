import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MFA_REQUIRED_ROLES, mfaReason, mfaStepRequired, normaliseMfaOptIn, normaliseTenantMfaPolicy, orgRequiresMfa, rolesRequireMfa, tenantPolicyCovers } from "@/lib/mfa";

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

  it("no role is forced — not even platform_admin (owner decision, PR #47)", () => {
    expect(MFA_REQUIRED_ROLES).toEqual([]);
    expect(rolesRequireMfa(["platform_admin"])).toBe(false);
    expect(mfaStepRequired({ roles: ["platform_admin"], aal: aal1 })).toBe(false);
    expect(mfaStepRequired({ roles: ["platform_admin"], aal: aal1, optIn: { enabled: false, orgRequires: false } })).toBe(false);
    expect(mfaReason({ roles: ["platform_admin"], aal: aal1 })).toBe("none");
  });

  it("someone who turned MFA on is challenged for their code at sign-in", () => {
    const optIn = { enabled: true, orgRequires: false };
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1WithFactor, optIn })).toBe(true);
    expect(mfaReason({ roles: ["employee"], aal: aal1WithFactor, optIn })).toBe("challenge");
  });

  it("an authenticator from earlier forced enrolment is NOT challenged unless the user opted in", () => {
    const off = { enabled: false, orgRequires: false };
    for (const roles of [["company_admin"], ["platform_admin"], ["employee"]]) {
      expect(mfaStepRequired({ roles, aal: aal1WithFactor, optIn: off })).toBe(false);
      expect(mfaReason({ roles, aal: aal1WithFactor, optIn: off })).toBe("none");
    }
  });

  it("opted in but no authenticator left → no challenge (nothing to verify against)", () => {
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1, optIn: { enabled: true, orgRequires: false } })).toBe(false);
  });

  it("when the opt-in can't be read, an enrolled authenticator is still challenged (fail closed for MFA users)", () => {
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1WithFactor, optIn: null })).toBe(true);
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1, optIn: null })).toBe(false);
  });

  it("normaliseMfaOptIn reads my_mfa_status() and rejects junk", () => {
    expect(normaliseMfaOptIn({ enabled: true, org_requires: false })).toEqual({ enabled: true, orgRequires: false });
    expect(normaliseMfaOptIn({ enabled: false, org_requires: true })).toEqual({ enabled: false, orgRequires: true });
    expect(normaliseMfaOptIn(null)).toBeNull();
    expect(normaliseMfaOptIn({ enabled: "yes" })).toBeNull();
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

  it("the org policy applies regardless of the personal opt-in", () => {
    const off = { enabled: false, orgRequires: false };
    expect(mfaStepRequired({ roles: ["company_admin"], aal: aal1WithFactor, tenantPolicy: "admins", optIn: off })).toBe(true);
    expect(mfaReason({ roles: ["company_admin"], aal: aal1WithFactor, tenantPolicy: "admins", optIn: off })).toBe("challenge");
    // The server's answer (my_mfa_status().org_requires) counts even if the client's tenant row is stale.
    expect(orgRequiresMfa({ roles: ["employee"], tenantPolicy: "off", optIn: { enabled: false, orgRequires: true } })).toBe(true);
    expect(mfaStepRequired({ roles: ["employee"], aal: aal1, tenantPolicy: "off", optIn: { enabled: false, orgRequires: true } })).toBe(true);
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

describe("per-user MFA opt-in migration", () => {
  const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20261001040000_user_mfa_opt_in.sql"), "utf8");
  it("stores the choice per user, RLS on, written only via an AAL2-gated VOLATILE definer RPC", () => {
    expect(sql).toContain("create table if not exists public.user_mfa_settings");
    expect(sql).toContain("alter table public.user_mfa_settings enable row level security");
    expect(sql).toMatch(/set_my_mfa_enabled\(_enabled boolean\)[\s\S]*volatile[\s\S]*security definer[\s\S]*set search_path/);
    expect(sql).toMatch(/if not public\._is_aal2\(\) then raise exception 'mfa_required'/);
    expect(sql).toContain("select public._attach_auditor_write_block();");
  });
  it("does not backfill: existing authenticators start as MFA off", () => {
    expect(sql).not.toMatch(/insert into public\.user_mfa_settings[\s\S]*select[\s\S]*from auth\.mfa_factors/);
  });
});
