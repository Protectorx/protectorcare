import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DECLARATION_REQUIRED, REGISTERED_PROVIDER_REFUSAL, REGISTRATION_FIELDS, SUBCONTRACTOR_RULE_TEXT,
  subcontractorRegistrationProblem,
} from "@/lib/subcontractor-eligibility";

// BR-1 (docs/business-rules.md): a subcontractor signs up and operates only under PRTCAS, as a provider
// that is NOT NDIS- or aged-care-registered. No exceptions.
describe("subcontractorRegistrationProblem", () => {
  it("accepts an explicit non-registered declaration", () => {
    expect(subcontractorRegistrationProblem({ registration_status: "unregistered" })).toBeNull();
    expect(subcontractorRegistrationProblem({ registration_status: " Unregistered ", ndis_registration_id: "  " })).toBeNull();
  });

  it("refuses an applicant who declares registration", () => {
    expect(subcontractorRegistrationProblem({ registration_status: "registered" })).toBe(REGISTERED_PROVIDER_REFUSAL);
  });

  it.each(REGISTRATION_FIELDS)("refuses any registration number (%s), even alongside 'unregistered'", (field) => {
    expect(subcontractorRegistrationProblem({ registration_status: "unregistered", [field]: "4050012345" })).toBe(REGISTERED_PROVIDER_REFUSAL);
  });

  it("requires the declaration — silence is not 'unregistered'", () => {
    expect(subcontractorRegistrationProblem({})).toBe(DECLARATION_REQUIRED);
    expect(subcontractorRegistrationProblem(null)).toBe(DECLARATION_REQUIRED);
    expect(subcontractorRegistrationProblem({ registration_status: "maybe" })).toBe(DECLARATION_REQUIRED);
  });

  it("states the rule in words a registrant can act on", () => {
    expect(SUBCONTRACTOR_RULE_TEXT).toMatch(/not registered with the NDIS Quality and Safeguards Commission/);
    expect(SUBCONTRACTOR_RULE_TEXT).toMatch(/not approved aged care providers/);
    expect(SUBCONTRACTOR_RULE_TEXT).toMatch(/no exceptions/i);
    expect(REGISTERED_PROVIDER_REFUSAL).toMatch(/own tenancy/);
  });
});

describe("the three copies of BR-1 stay in step", () => {
  const root = resolve(__dirname, "../..");
  const edge = readFileSync(resolve(root, "supabase/functions/register-business-entity/index.ts"), "utf8");

  it("the public signup edge function refuses with the same sentence and never stores a registration", () => {
    expect(edge.replace(/"\s*\+\s*"/g, "")).toContain(REGISTERED_PROVIDER_REFUSAL);
    expect(edge).toContain(DECLARATION_REQUIRED);
    for (const f of REGISTRATION_FIELDS) expect(edge).toContain(`"${f}"`);
    expect(edge).not.toMatch(/ndis_registration_id:\s*\(/);
  });

  it("the database migration enforces it", () => {
    const sql = readFileSync(resolve(root, "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql"), "utf8");
    expect(sql).toContain("check (ndis_registration_id is null)");
    expect(sql).toContain("create trigger business_entities_prtcas_only");
    expect(sql).toContain("create trigger tenant_registrations_subcontractor_unregistered");
  });

  it("the rule is written down", () => {
    const doc = readFileSync(resolve(root, "docs/business-rules.md"), "utf8");
    expect(doc).toMatch(/BR-1/);
    expect(doc).toMatch(/no acception/);
  });
});
