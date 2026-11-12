// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect, beforeAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * CI GATE — SECURITY DEFINER exposure guard (operationalises ADR-001).
 *
 * Fails the build if any SECURITY DEFINER function in `public` is executable by
 * the `anon` role OUTSIDE the explicit token-auth allowlist below. This stops a
 * future migration from silently re-opening the anon RPC surface that the
 * remediation (docs/security/security-definer-triage.md) just closed.
 *
 * Runs only when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are present (CI secrets
 * pointing at a *test/staging* project that has the remediation migrations applied).
 * Locally, without secrets, it self-skips — same pattern as cross-tenant-rls.test.ts.
 *
 * When adding a genuinely-anon function (e.g. a new pre-auth token flow), add it to
 * ANON_ALLOWLIST *and* to the triage doc with a written justification — that review
 * is the point of the gate.
 */

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const skip = !SUPABASE_URL || !SERVICE_KEY;
const d = skip ? describe.skip : describe;

// Functions that are anon-executable BY DESIGN (token/PIN-secured pre-auth flows +
// RLS helper functions referenced by {public} policies). Everything else must NOT
// be anon-executable. Keep in sync with docs/security/security-definer-triage.md.
const ANON_ALLOWLIST = new Set<string>([
  // Worker-mobile token surface (custom session token, called with the anon key):
  "worker_mobile_validate_session",
  "worker_mobile_get_self",
  "worker_mobile_get_today_shifts",
  "worker_mobile_list_qualifications",
  "worker_mobile_clock_in",
  "worker_mobile_clock_out",
  "worker_mobile_get_payslips",
  // Family portal (token/JWT — pending final confirm):
  "family_portal_update_health_record",
  // Public SEO Knowledge Hub read feeds (definer; return ONLY whitelisted public+published columns,
  // no PII/tenant internals; the public /knowledge pages call these instead of touching the table):
  "list_public_knowledge_articles",
  "get_public_knowledge_article",
  // Knowledge Hub view beacon (G12): counts a view for a PUBLISHED public article only, rate-limited
  // per client IP via rate_limit_log; writes nothing but a per-day counter; returns a boolean.
  "knowledge_article_record_view",
  // RLS helpers referenced by {public} policies (revoking anon would error, not deny):
  "has_role",
  "get_user_tenant_id",
  "is_childcare_manager",
  // Policy-context helpers (phase A4 review): tenant_tz is called inside
  // RLS/trigger expressions; upload_read_allowed is the storage quarantine
  // read gate evaluated under whatever role reads storage.objects. Both are
  // read-only and leak nothing tenant-identifiable beyond what the calling
  // policy already scopes.
  "tenant_tz",
  "upload_read_allowed",
]);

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
      )}\nRevoke anon EXECUTE, or add to ANON_ALLOWLIST + the triage doc with justification.`,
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
    // Tables the auditor workflow legitimately writes, or that every user writes. Adding an entry
    // here means "an auditor may write this table" — justify it before you do.
    //   audit_logs            : app-wide view/action logging (logAudit runs for every user)
    //   audit_results         : auditor records their own audit outcome
    //   audit_section_reviews : auditor's per-section findings
    //   auditor_assignments   : assignment lifecycle (admin-managed; no permissive auditor write)
    // Keep in sync with the `exempt` array in 20260804100000_auditor_write_block_resweep.sql.
    const AUDITOR_WRITABLE_ALLOWLIST = new Set<string>([
      "audit_logs",
      "audit_results",
      "audit_section_reviews",
      "auditor_assignments",
    ]);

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
        `table, add it to AUDITOR_WRITABLE_ALLOWLIST above with a written justification instead.`,
    ).toEqual([]);
  });

  it("no PERMISSIVE write policy uses a `true` predicate outside the allowlist", async () => {
    // Risk-accepted public-form INSERTs (rate-limited by triggers). Any new entry here
    // needs a written justification in docs/security/.
    const ALLOW = new Set<string>([
      // Dropped by 20260929070000_resend_sms_trial (asserted by release_review_regression V9). Kept here only
      // because this job runs against the persistent ci-test project, which lags the migration chain.
      "demo_requests:Anyone can submit demo request",
      // Dropped by 20261029150000_cross_tenant_write_ties (asserted by cross_tenant_write_ties_regression N3); kept
      // here for the same lagging-project reason. Its only writer is the service-role family-verify function.
      "family_verification_attempts:Public can insert verification attempts (rate-limited via trigg",
    ]);
    const { data, error } = await gateRpc(admin, "_permissive_true_write_policies");
    if (error) {
      throw new Error(
        "CI gate helper _permissive_true_write_policies() missing — apply migration " +
          "20260718200000. Underlying error: " + error.message,
      );
    }
    const offenders = (data as { tablename: string; policyname: string; cmd: string }[])
      .filter((r) => !ALLOW.has(`${r.tablename}:${r.policyname}`))
      .map((r) => `${r.tablename}.${r.policyname} (${r.cmd})`)
      .sort();
    expect(
      offenders,
      `PERMISSIVE write policies with USING/WITH CHECK (true):\n  ${offenders.join(
        "\n  ",
      )}\nReplace with a scoped predicate, or add to ALLOW with justification.`,
    ).toEqual([]);
  });
});
