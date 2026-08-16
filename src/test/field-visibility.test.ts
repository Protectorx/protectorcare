import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  RESTRICTED_CLIENT_FIELDS, RULED_BUT_VISIBLE_CLIENT_FIELDS,
  isWithheld, describeWithheld, fieldLabel,
} from "@/lib/field-visibility";

/**
 * The failure this guards against is a field that is HIDDEN IN THE UI BUT SERVED BY THE API.
 *
 * That is worse than no feature at all: it tells an operator their data is compartmented when any
 * holder of a support worker's token can fetch it. So the TypeScript list of restricted fields is
 * pinned to the column revoke in the migration, and drift fails the build.
 */

const MIGRATIONS = join(process.cwd(), "supabase", "migrations");
const MIGRATION = "20260816120000_phase3_field_visibility.sql";
const sql = readFileSync(join(MIGRATIONS, MIGRATION), "utf8");

/** The `v_sensitive text[] := array[...]` list the migration actually revokes. */
function revokedColumns(): string[] {
  const m = sql.match(/v_sensitive\s+text\[\]\s*:=\s*array\[([^\]]+)\]/);
  if (!m) throw new Error("could not find the revoked-column list in " + MIGRATION);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
}

/** Fields that have a seeded visibility rule. */
function ruledFields(): string[] {
  return [...sql.matchAll(/\(null,\s*'clients',\s*'([a-z_]+)'/g)].map((x) => x[1]);
}

describe("field visibility is enforced, not decorated", () => {
  it("revokes exactly the columns the UI claims are restricted", () => {
    expect([...RESTRICTED_CLIENT_FIELDS].sort()).toEqual(revokedColumns().sort());
  });

  it("never lists a field as restricted that the database still serves", () => {
    const revoked = revokedColumns();
    for (const f of RESTRICTED_CLIENT_FIELDS) {
      expect(
        revoked,
        `"${f}" is hidden in the UI but NOT revoked in the database — any token holder can still ` +
        `read it. Either revoke the column or stop claiming it is restricted.`,
      ).toContain(f);
    }
  });

  it("rebuilds the SELECT grant instead of trying to revoke one column from a table-wide grant", () => {
    // Postgres will not let you revoke a single column while table-level SELECT stands; the revoke
    // silently accomplishes nothing. The migration must drop the table grant and re-grant per column.
    expect(sql).toMatch(/revoke select on public\.clients from authenticated/i);
    expect(sql).toMatch(/grant select \(%s\) on public\.clients to authenticated/i);
  });

  it("has a written reason for every rule", () => {
    const rules = [...sql.matchAll(/\(null,\s*'clients',\s*'([a-z_]+)',\s*\n?\s*array\[[^\]]*\],\s*\n?\s*'([^']+)'/g)];
    expect(rules.length, "no seeded rules found").toBeGreaterThan(0);
    for (const [, field, reason] of rules) {
      expect(reason.length, `rule for "${field}" has no meaningful reason`).toBeGreaterThan(20);
    }
  });

  it("keeps cultural_considerations readable — a worker needs it to give culturally safe care", () => {
    expect(ruledFields()).toContain("cultural_considerations");
    expect(revokedColumns()).not.toContain("cultural_considerations");
    expect([...RULED_BUT_VISIBLE_CLIENT_FIELDS]).toContain("cultural_considerations");
  });

  it("asserts inside the migration that the restricted columns are unreadable", () => {
    // The migration must fail loudly if a future change re-grants them.
    expect(sql).toMatch(/authenticated can still SELECT .* restricted client column/i);
  });

  it("does not leave a wildcard client select anywhere in the app", () => {
    // A `select("*")` on clients now fails for every authenticated user, so one left behind is a
    // broken screen, not a security hole — but it is still a bug this catches at build time.
    const srcFiles: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) srcFiles.push(p);
      }
    };
    walk(join(process.cwd(), "src"));

    const offenders = srcFiles.filter((f) => {
      const s = readFileSync(f, "utf8");
      return /from\("clients"\)[\s\S]{0,120}?\.select\(\s*"\*"/.test(s);
    }).map((f) => f.replace(process.cwd(), ""));

    expect(
      offenders,
      "these select(*) on clients, which now fails because authenticated lost table-wide SELECT",
    ).toEqual([]);
  });
});

describe("withheld is distinguishable from absent", () => {
  it("reports a withheld field rather than pretending it is empty", () => {
    const rec = { _withheld: ["atsi_status", "means_test_class"] };
    expect(isWithheld(rec, "atsi_status")).toBe(true);
    expect(isWithheld(rec, "gender")).toBe(false);
  });

  it("says nothing when nothing was withheld", () => {
    expect(describeWithheld([])).toBeNull();
    expect(describeWithheld(null)).toBeNull();
  });

  it("names the fields in plain language", () => {
    expect(describeWithheld(["atsi_status"]))
      .toBe("Aboriginal and/or Torres Strait Islander status is hidden by your role.");
    expect(describeWithheld(["atsi_status", "country_of_birth", "means_test_class"]))
      .toContain("2 other fields");
    expect(fieldLabel("means_test_class")).toBe("Means-test class");
  });
});
