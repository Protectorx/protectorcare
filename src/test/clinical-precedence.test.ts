import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLINICAL_SOURCES, sourceRank, canOverwrite, severityRank } from "@/lib/clinical";
import { CONSENT_SCOPES, isConsentActive, describeConsent } from "@/lib/consent";

/**
 * The UI explains WHY a clinical value held; the database decides whether it holds. If those two
 * disagree the UI becomes a confident liar — telling a reviewer their care-plan extraction will
 * apply when the database is about to reject it, or worse, the reverse.
 *
 * These tests read the migration and pin the TypeScript ranking to the SQL one.
 */

const MIGRATIONS = join(process.cwd(), "supabase", "migrations");

function sql(file: string): string {
  return readFileSync(join(MIGRATIONS, file), "utf8");
}

describe("clinical source precedence", () => {
  const baseline = sql("20260816110000_phase3_clinical_baseline.sql");

  it("mirrors clinical_source_rank() in the database exactly", () => {
    // Parse the SQL CASE arms: when 'manual' then 4::smallint
    const arms = [...baseline.matchAll(/when\s+'(\w+)'\s+then\s+(\d+)::smallint/g)]
      .map(([, source, rank]) => ({ source, rank: Number(rank) }));

    expect(arms.length, "could not parse clinical_source_rank from the migration").toBeGreaterThan(3);

    for (const { source, rank } of arms) {
      expect(sourceRank(source), `source "${source}" ranks differently in TS than in SQL`).toBe(rank);
    }
    // And no TS source is missing from the SQL.
    for (const s of CLINICAL_SOURCES) {
      expect(arms.some((a) => a.source === s.value), `"${s.value}" exists in TS but not in SQL`).toBe(true);
    }
  });

  it("keeps the ordering the spec requires: manual > medical summary > care plan > intake", () => {
    expect(sourceRank("manual")).toBeGreaterThan(sourceRank("medical_summary"));
    expect(sourceRank("medical_summary")).toBeGreaterThan(sourceRank("care_plan"));
    expect(sourceRank("care_plan")).toBeGreaterThan(sourceRank("intake"));
  });

  it("will not let a care plan overwrite the medical summary", () => {
    expect(canOverwrite("medical_summary", "care_plan")).toBe(false);
    expect(canOverwrite("medical_summary", "intake")).toBe(false);
    // But a person correcting the record does win, and an equal source may refresh itself.
    expect(canOverwrite("medical_summary", "manual")).toBe(true);
    expect(canOverwrite("care_plan", "care_plan")).toBe(true);
  });

  it("treats an unknown source as the weakest, never as trusted", () => {
    expect(sourceRank("something_new")).toBe(0);
    expect(canOverwrite("intake", "something_new")).toBe(false);
  });

  it("orders allergy severity so anaphylaxis sorts above everything", () => {
    expect(severityRank("anaphylaxis")).toBeGreaterThan(severityRank("severe"));
    expect(severityRank("severe")).toBeGreaterThan(severityRank("moderate"));
    expect(severityRank("unknown")).toBe(0);
  });
});

describe("consent vocabulary", () => {
  const consentSql = sql("20260816100000_phase3_consent_to_share.sql");

  it("documents every scope the UI offers", () => {
    // The scope list is prose in a COMMENT rather than a constraint (a person consents to categories,
    // and a hard enum would need a migration every time one is added). So the pin is that the comment
    // names each value the UI can send — otherwise the two silently diverge.
    const comment = consentSql.match(/comment on column public\.client_consents\.scope is([\s\S]*?);/)?.[1] ?? "";
    for (const s of CONSENT_SCOPES) {
      expect(comment, `scope "${s.value}" is offered in the UI but undocumented in SQL`)
        .toContain(s.value);
    }
  });

  it("treats a withdrawn or expired consent as inactive", () => {
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(isConsentActive({ revoked_at: null, expires_at: null })).toBe(true);
    expect(isConsentActive({ revoked_at: null, expires_at: future })).toBe(true);
    expect(isConsentActive({ revoked_at: null, expires_at: past })).toBe(false);
    expect(isConsentActive({ revoked_at: past, expires_at: null })).toBe(false);
  });

  it("states plainly that nothing outside the ticked categories is covered", () => {
    const text = describeConsent("Jo", "share_information", ["health_information"], "plan_manager");
    expect(text).toContain("health information");
    expect(text.toLowerCase()).toContain("nothing outside");
  });
});
