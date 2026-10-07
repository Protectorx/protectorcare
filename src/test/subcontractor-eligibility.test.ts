import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  COORDINATION_UNLOCK_AT, REGISTERED_ROUTE_DECLARED, REGISTERED_ROUTE_REGISTER, REGISTRATION_FIELDS, SUBCONTRACTOR_RULE_TEXT,
  coordinationProgress, declaredRegistration, readSignupPrefill, saveSignupPrefill, transitionStep,
} from "@/lib/subcontractor-eligibility";

// BR-1 (docs/business-rules.md): care-provider subcontractors are non-registered and operate under PRTCAS.
describe("declaredRegistration — a registration number routes the applicant away, it is never required", () => {
  it("no number = the normal subcontractor case", () => {
    expect(declaredRegistration({})).toBeNull();
    expect(declaredRegistration(null)).toBeNull();
    expect(declaredRegistration({ ndis_registration_id: "   " })).toBeNull();
  });
  it.each(REGISTRATION_FIELDS)("any registration number (%s) means a registered provider", (field) => {
    expect(declaredRegistration({ [field]: " 4050012345 " })).toBe("4050012345");
  });
  it("an explicit 'registered' answer also routes away", () => {
    expect(declaredRegistration({ registration_status: "Registered" })).toBe("");
  });
});

describe("prefill handed to plan choice and sign-up", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  it("round-trips the details the applicant typed", () => {
    const kv = mem();
    saveSignupPrefill({ legal_name: "Harbour Care Pty Ltd", contact_email: "a@b.co", registration_number: "4050012345" }, kv);
    expect(readSignupPrefill(kv)).toMatchObject({ legal_name: "Harbour Care Pty Ltd", contact_email: "a@b.co" });
  });
  it("ignores missing, corrupt or blocked storage", () => {
    const kv = mem();
    expect(readSignupPrefill(kv)).toBeNull();
    kv.setItem("protectorcare:signup_prefill", "{not json");
    expect(readSignupPrefill(kv)).toBeNull();
    expect(readSignupPrefill(null)).toBeNull();
    expect(() => saveSignupPrefill({ legal_name: "x", contact_email: "y" }, { getItem: () => null, setItem: () => { throw new Error("blocked"); }, removeItem: () => {} })).not.toThrow();
  });
});

describe("in-house coordination unlock", () => {
  it("shows progress below 5 and unlocks at 5", () => {
    expect(COORDINATION_UNLOCK_AT).toBe(5);
    expect(coordinationProgress(3)).toEqual({ unlocked: false, remaining: 2, label: "3 of 5 clients onboarded — in-house coordination unlocks at 5" });
    expect(coordinationProgress(5).unlocked).toBe(true);
    expect(coordinationProgress(7).label).toBe("In-house coordination unlocked — 7 clients onboarded");
    expect(coordinationProgress(-1).remaining).toBe(5);
  });
});

describe("leaving PRTCAS — step wording", () => {
  it("says what happens at each step", () => {
    expect(transitionStep("declared")).toMatch(/PRTCAS to verify/);
    expect(transitionStep("verified")).toMatch(/choose a plan/);
    expect(transitionStep("notice", "2026-11-01T00:00:00Z")).toMatch(/can't claim on your own/);
    expect(transitionStep(null)).toMatch(/under PRTCAS/);
  });
  it("states the rule in words a registrant can act on", () => {
    expect(SUBCONTRACTOR_RULE_TEXT).toMatch(/not registered with the NDIS Quality and Safeguards/);
    expect(SUBCONTRACTOR_RULE_TEXT).toMatch(/30 days' notice/);
  });
});

describe("the copies of BR-1 stay in step", () => {
  const root = resolve(__dirname, "../..");
  const read = (p: string) => readFileSync(resolve(root, p), "utf8");
  const joined = (s: string) => s.replace(/"\s*\+\s*"/g, "");

  it("the public signup routes registered applicants (no 422 dead end) and only stores PM/SC registrations", () => {
    const edge = joined(read("supabase/functions/register-business-entity/index.ts"));
    expect(edge).toContain(REGISTERED_ROUTE_DECLARED);
    expect(edge).toContain(REGISTERED_ROUTE_REGISTER);
    for (const f of REGISTRATION_FIELDS) expect(edge).toContain(`"${f}"`);
    expect(edge).toContain('route: "registered_provider"');
    expect(edge).toContain("provider_register_screen");
    expect(edge).toMatch(/ndis_registration_id: \(!isProvider/);
    expect(edge).not.toMatch(/json\(422/);
  });

  it("the database scopes BR-1 to care providers and enforces it", () => {
    const sql = read("supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql");
    expect(sql).toContain("check (entity_type <> 'provider' or ndis_registration_id is null)");
    expect(sql).toContain("create trigger business_entities_prtcas_only");
    expect(sql).toContain("create trigger provider_allocations_onboarded");
    expect(sql).toContain("interval '30 days'");
    expect(sql).toContain("subcontractor_coordination_locked");
    expect(sql).not.toMatch(/function public\.pm_export_ndia_claims/);   // PM firms keep claiming under their own registration
  });

  it("the rule is written down, including the PM / SC and in-house coordination answers", () => {
    const doc = read("docs/business-rules.md");
    expect(doc).toMatch(/BR-1/);
    expect(doc).toMatch(/no acception/);
    expect(doc).toMatch(/Plan manager has their dedicated portal/);
    expect(doc).toMatch(/Support coordinator is the same/);
    expect(doc).toMatch(/in-house coordination/i);
  });
});

describe("BR-1 space (owner decision 2: PRTCAS-managed space, no own tenant)", () => {
  const root = resolve(__dirname, "../..");
  const read = (p: string) => readFileSync(resolve(root, p), "utf8");
  it("approval opens a space and never mints a tenant for a care provider; the exit creates it", () => {
    const sql = read("supabase/migrations/20261002020700_subcontractor_prtcas_space.sql");
    expect(sql).toContain("perform public.activate_subcontractor_space(_entity_id)");
    expect(sql).toContain("subcontractor_space_no_tenant");
    expect(sql).toMatch(/A space subcontractor gets its tenant now/);
    expect(sql).toContain("clients stay with PRTCAS");
    expect(sql).toContain("create trigger subcontractor_space_rows");
  });
  it("the owner's answers are recorded", () => {
    const doc = read("docs/business-rules.md");
    expect(doc).toMatch(/keep prtcas managed space no own tenant/);
    expect(doc).toMatch(/"3 no"/);
    expect(doc).toMatch(/"1 yes"/);
    expect(doc).toMatch(/"4 subcontractor"/);
    expect(doc).toMatch(/Space rework — status/);
  });
});

describe("space workspace reads (step 1)", () => {
  it("maps screening state the same way for both kinds of subcontractor", async () => {
    const { workerScreening } = await import("@/hooks/use-subcontractor-workspace");
    expect(workerScreening({ screening_state: null, screening_expiry: null }, "2026-10-07")).toBe("none");
    expect(workerScreening({ screening_state: "pending", screening_expiry: null }, "2026-10-07")).toBe("pending");
    expect(workerScreening({ screening_state: "cleared", screening_expiry: "2026-10-01" }, "2026-10-07")).toBe("expired");
    expect(workerScreening({ screening_state: "cleared", screening_expiry: "2027-01-01" }, "2026-10-07")).toBe("current");
  });
  it("the workspace hooks read through subcontractor-scoped functions, not tenant tables", () => {
    const root = resolve(__dirname, "../..");
    const hooks = readFileSync(resolve(root, "src/hooks/use-subcontractor-workspace.ts"), "utf8");
    for (const fn of ["get_my_sub_clients", "get_my_sub_shifts", "get_my_sub_workers", "get_my_subcontractor_context"]) expect(hooks).toContain(fn);
    expect(hooks).not.toMatch(/from\("clients"\)|from\("client_shifts"\)|from\("employees"\)/);
  });
});

describe("space rework steps 2-6 are wired", () => {
  const root = resolve(__dirname, "../..");
  const read = (p: string) => readFileSync(resolve(root, p), "utf8");
  it("workers, shifts, money, messages and coordination each have their migration and client wiring", () => {
    expect(read("supabase/migrations/20261002020900_subcontractor_space_workers.sql")).toContain("'space_worker'");
    expect(read("supabase/migrations/20261002021000_subcontractor_space_shifts.sql")).toContain("subcontractor_space_worker_not_prtcas_payroll");
    expect(read("supabase/migrations/20261002021100_subcontractor_space_money.sql")).toContain("accounting_connections_one_owner");
    expect(read("supabase/migrations/20261002021200_subcontractor_space_messages.sql")).toContain("message_threads add column if not exists subcontractor_entity_id");
    expect(read("supabase/migrations/20261002021300_subcontractor_space_coordination.sql")).toContain("space_assign_coordinator");
    expect(read("src/pages/subcontractor/SubShifts.tsx")).toContain("sub_book_shift");
    expect(read("supabase/functions/_shared/accounting/owner.ts")).toContain("resolveAccountingOwner");
    expect(read("src/App.tsx")).toContain('path="/provider-portal/coordination"');
    expect(read("src/lib/payroll-engine.ts")).toContain("subcontractor_entity_id");
  });
});

describe("space coordinators amend care plans (owner: Yes)", () => {
  it("sends only changed fields", async () => {
    const { changedFields } = await import("@/lib/space-coordination");
    expect(changedFields<Record<string, unknown>>({ a: "x", b: 1, c: null }, { a: "x", b: "2", c: "" })).toEqual({ b: "2" });
    expect(changedFields({ notes: "old" }, { notes: "" })).toEqual({ notes: "" });
  });
  it("the database gates writes to the coordinator's own space clients, keeps the approval chain and never deletes", () => {
    const sql = readFileSync(resolve(__dirname, "../..", "supabase/migrations/20261002021400_space_coordinator_plan_writes.sql"), "utf8");
    expect(sql).toContain("pa.participant_id = ca.client_id");
    expect(sql).toContain("care_plan_review_requires_manager");
    expect(sql).toContain("current_user_is_auditor()");
    expect(sql).not.toMatch(/delete from public\.care_plan/);
  });
});
