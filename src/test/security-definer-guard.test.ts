// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect, beforeAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * CI GATE — SECURITY DEFINER exposure guard (operationalises ADR-001).
 *
 * Fails the build if any SECURITY DEFINER function in `public` is executable by
 * the `anon` role OUTSIDE the explicit token-auth allowlist below. This stops a
 * future migration from silently re-opening the anon RPC surface that the
 * remediation (docs/security/security-definer-triage.md) just closed.
 *
 * Runs only when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are present (pointing at a
 * *test/staging* project that has the remediation migrations applied). Without them it
 * self-skips — same pattern as cross-tenant-rls.test.ts. No CI job sets them since the
 * test project was retired (docs/security/ci-security-scanning.md).
 *
 * The same checks run on every pull request, on a database built from that branch's own migrations, as
 * supabase/tests/security_catalogue_gate_regression.sql. That suite holds the allowlists; this file reads them from
 * between its `/* allowlist:<name>:begin *\/` and `:end` markers, so there is one copy of each. When adding a genuinely-anon function (e.g. a new pre-auth token flow), add it there *and* to the
 * triage doc with a written justification — that review is the point of the gate.
 */

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const skip = !SUPABASE_URL || !SERVICE_KEY;
const d = skip ? describe.skip : describe;

/**
 * One allowlist from a SQL regression suite: the string literals between its
 * `/* allowlist:<name>:begin *\/` and `/* allowlist:<name>:end *\/` markers (comments skipped). Throws if the markers
 * are missing or doubled, or if anything but literals, commas and comments sits between them, so a malformed list
 * fails loudly instead of reading as empty.
 */
function sqlAllowlist(suite: string, name: string): Set<string> {
  const src = readFileSync(join(process.cwd(), "supabase", "tests", suite), "utf8");
  const begin = `/* allowlist:${name}:begin */`;
  const end = `/* allowlist:${name}:end */`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end);
  if (i < 0 || j < i || src.indexOf(begin, i + 1) >= 0 || src.indexOf(end, j + 1) >= 0) {
    throw new Error(`${suite}: expected one ${begin} ... ${end} block`);
  }
  const body = src.slice(i + begin.length, j).replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const literal = /'((?:[^']|'')*)'/g;
  if (body.replace(literal, "").replace(/[\s,]/g, "") !== "") {
    throw new Error(`${suite}: the ${name} allowlist holds something other than string literals`);
  }
  return new Set([...body.matchAll(literal)].map((m) => m[1].replace(/''/g, "'")));
}

const GATE_SUITE = "security_catalogue_gate_regression.sql";

// Functions that are anon-executable BY DESIGN (token/PIN-secured worker app RPCs, the public Knowledge Hub and
// careers feeds, policy-context helpers). Everything else must NOT be anon-executable. The justified list is in
// GATE_SUITE; keep docs/security/security-definer-triage.md in step with it.
const ANON_ALLOWLIST = sqlAllowlist(GATE_SUITE, "anon_definer");

// Tables the auditor workflow legitimately writes, or that every user writes, each justified in GATE_SUITE. Adding one
// means "an auditor may write this table".
const AUDITOR_WRITABLE_ALLOWLIST = sqlAllowlist(GATE_SUITE, "auditor_writable");

// '<table>:<policy>' entries allowed a `true` write predicate, justified in GATE_SUITE. Empty on main: the two this
// list once held (demo_requests' and family_verification_attempts' public inserts) were dropped by 20260929070000 and
// 20261029150000, so a project that still has them lags the migrations.
const TRUE_WRITE_ALLOWLIST = sqlAllowlist(GATE_SUITE, "permissive_true_write");

// The write-tie helpers of 20261029150000 (task #12). They run inside RESTRICTIVE policies that apply TO
// authenticated only, so anon never needs them; the migration revokes them from anon and PUBLIC. They must never
// join ANON_ALLOWLIST: as an anon RPC they would tell anyone whether a row belongs to a tenant (each also refuses
// a relation outside the migration's reference map, so authenticated cannot use them on any other table).
const NEVER_ANON = ["ref_in_tenant", "ref_in_tenant_of", "person_in_tenant_scope"];

// The CI gate helpers are service-role RPCs that take no arguments and return rows. This suite builds its client without
// the generated Database type (it runs against a separate CI project), so every call goes through this one typed
// wrapper rather than a cast to any.
type GateRow = Record<string, string>;
async function gateRpc(
  client: ReturnType<typeof createClient>,
  fn: string,
): Promise<{ data: GateRow[] | null; error: { message: string } | null }> {
  const { data, error } = await client.rpc(fn);
  return { data: (data ?? null) as GateRow[] | null, error };
}

describe("allowlists read from the SQL suites (static)", () => {
  it("are found and well formed", () => {
    expect(ANON_ALLOWLIST.size).toBeGreaterThan(0);
    expect(ANON_ALLOWLIST.has("worker_mobile_validate_session")).toBe(true);
    expect(AUDITOR_WRITABLE_ALLOWLIST.has("audit_logs")).toBe(true);
    expect([...TRUE_WRITE_ALLOWLIST].filter((e) => !/^[^:]+:.+$/.test(e))).toEqual([]);
  });
});

describe("write-tie helpers (static)", () => {
  it("are not in ANON_ALLOWLIST", () => {
    expect(NEVER_ANON.filter((name) => ANON_ALLOWLIST.has(name))).toEqual([]);
  });
});

d("SECURITY DEFINER anon-exposure gate", () => {
  let admin: ReturnType<typeof createClient>;

  beforeAll(() => {
    admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  });

  it("no SECURITY DEFINER function is anon-executable outside the allowlist", async () => {
    // `_anon_definer_functions()` (migration 20260718170000, service-role only)
    // returns the non-trigger definer functions anon can currently execute.
    const { data, error } = await gateRpc(admin, "_anon_definer_functions");

    if (error) {
      // Fail loudly rather than pass silently if the helper isn't deployed.
      throw new Error(
        "CI gate helper _anon_definer_functions() missing — apply migration " +
          "20260718170000. Underlying error: " + error.message,
      );
    }

    const offenders = (data as { proname: string }[])
      .map((r) => r.proname)
      .filter((name) => !ANON_ALLOWLIST.has(name))
      .sort();

    expect(
      offenders,
      `Anon-executable SECURITY DEFINER functions outside the allowlist:\n  ${offenders.join(
        "\n  ",
      )}\nRevoke anon EXECUTE, or add to the anon_definer allowlist in ${GATE_SUITE} + the triage doc with justification.`,
    ).toEqual([]);
  });

  it("the write-tie helpers are not anon-executable", async () => {
    const { data, error } = await gateRpc(admin, "_anon_definer_functions");
    if (error) throw new Error("CI gate helper _anon_definer_functions() missing: " + error.message);
    const exposed = (data as { proname: string }[]).map((r) => r.proname).filter((name) => NEVER_ANON.includes(name));
    expect(exposed, "20261029150000 revokes these from anon and PUBLIC").toEqual([]);
  });

  it("every public base table has RLS enabled", async () => {
    const { data, error } = await gateRpc(admin, "_rls_disabled_public_tables");
    if (error) {
      throw new Error(
        "CI gate helper _rls_disabled_public_tables() missing — apply migration " +
          "20260718200000. Underlying error: " + error.message,
      );
    }
    const offenders = (data as { tablename: string }[]).map((r) => r.tablename).sort();
    expect(
      offenders,
      `Public tables with RLS DISABLED:\n  ${offenders.join("\n  ")}\nEnable RLS + add a policy.`,
    ).toEqual([]);
  });

  it("every RLS-enabled public table carries the auditor read-only write-block", async () => {
    const { data, error } = await gateRpc(admin, "_tables_missing_auditor_block");
    if (error) {
      throw new Error(
        "CI gate helper _tables_missing_auditor_block() missing — apply migration " +
          "20260804100000. Underlying error: " + error.message,
      );
    }

    const offenders = (data as { tablename: string }[])
      .map((r) => r.tablename)
      .filter((name) => !AUDITOR_WRITABLE_ALLOWLIST.has(name))
      .sort();

    expect(
      offenders,
      `RLS tables an auditor can still WRITE (neither the trg_auditor_read_only trigger nor auditor_no_insert/update/delete):\n  ${offenders.join(
        "\n  ",
      )}\n` +
        `A read-only auditor must never be able to alter the data they audit.\n` +
        `FIX: end the migration that CREATED the table with \`select public._attach_auditor_write_block();\`\n` +
        `(it installs the trg_auditor_read_only trigger), or add the three restrictive policies:\n` +
        `  create policy auditor_no_insert on public.<t> as restrictive for insert to authenticated\n` +
        `    with check (not public.current_user_is_auditor());\n` +
        `  create policy auditor_no_update on public.<t> as restrictive for update to authenticated\n` +
        `    using (not public.current_user_is_auditor());\n` +
        `  create policy auditor_no_delete on public.<t> as restrictive for delete to authenticated\n` +
        `    using (not public.current_user_is_auditor());\n` +
        `Do NOT edit the already-applied sweep migration. If the auditor legitimately writes this\n` +
        `table, add it to the auditor_writable allowlist in ${GATE_SUITE} with a written justification instead.`,
    ).toEqual([]);
  });

  it("no PERMISSIVE write policy uses a `true` predicate outside the allowlist", async () => {
    const { data, error } = await gateRpc(admin, "_permissive_true_write_policies");
    if (error) {
      throw new Error(
        "CI gate helper _permissive_true_write_policies() missing — apply migration " +
          "20260718200000. Underlying error: " + error.message,
      );
    }
    const offenders = (data as { tablename: string; policyname: string; cmd: string }[])
      .filter((r) => !TRUE_WRITE_ALLOWLIST.has(`${r.tablename}:${r.policyname}`))
      .map((r) => `${r.tablename}.${r.policyname} (${r.cmd})`)
      .sort();
    expect(
      offenders,
      `PERMISSIVE write policies with USING/WITH CHECK (true):\n  ${offenders.join(
        "\n  ",
      )}\nReplace with a scoped predicate, or add <table>:<policy> to the permissive_true_write allowlist in ${GATE_SUITE} with justification.`,
    ).toEqual([]);
  });
});
