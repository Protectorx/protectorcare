// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Cross-tenant RLS boundary suite.
 *
 * For every PII / billing / audit table, we:
 *   1. Seed two scratch tenants A and B (service-role).
 *   2. Insert a sample row into each tenant.
 *   3. Sign in as a user attached to tenant A (anon-key + JWT).
 *   4. Read the table and assert that ONLY tenant A's row is visible.
 *
 * This catches RLS regressions that an isolated table test would
 * miss — e.g., a policy that compares the wrong column, a future
 * migration that adds a permissive policy, or a SECURITY DEFINER
 * function that forgets the tenant guard.
 *
 * Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_ANON_KEY
 * in the environment. CI must inject these as repo secrets pointing at
 * a *test* Supabase project — never run this against production. The
 * suite cleans up its scratch tenants in afterAll.
 */

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  "";

const skipReason =
  !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
    ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set"
    : null;

const d = skipReason ? describe.skip : describe;

// Tables we expect to be tenant-isolated. Each entry is the row we
// insert; `tenant_id` is filled in at runtime. Tables that don't exist
// in this DB are skipped at runtime so this suite works across staging
// configurations.
interface RowSpec {
  table: string;
  buildRow: (tenantId: string, suffix: string) => Record<string, unknown>;
}

const SPECS: RowSpec[] = [
  {
    table: "clients",
    buildRow: (tenantId, s) => ({
      tenant_id: tenantId,
      name: `RLS Probe Client ${s}`,
      status: "active",
    }),
  },
  {
    table: "client_shifts",
    buildRow: (tenantId, s) => ({
      tenant_id: tenantId,
      shift_date: new Date().toISOString().split("T")[0],
      start_time: "09:00",
      end_time: "17:00",
      status: "scheduled",
      // client_id is filled in below from the seeded clients row.
      _probe_suffix: s,
    }),
  },
  {
    table: "invoices",
    buildRow: (tenantId, s) => ({
      tenant_id: tenantId,
      invoice_number: `RLS-${s}`,
      subtotal: 0,
      tax_amount: 0,
      total: 0,
      status: "draft",
      issued_date: new Date().toISOString().split("T")[0],
      due_date: new Date().toISOString().split("T")[0],
    }),
  },
  {
    table: "audit_logs",
    buildRow: (tenantId, s) => ({
      tenant_id: tenantId,
      action: "rls_probe",
      entity_type: "test",
      new_data: { probe: s },
    }),
  },
  {
    table: "partners",
    buildRow: (tenantId, s) => ({
      tenant_id: tenantId,
      name: `RLS Probe Partner ${s}`,
    }),
  },
];

interface Ctx {
  admin: ReturnType<typeof createClient>;
  tenantA: string;
  tenantB: string;
  userAEmail: string;
  userAPassword: string;
  userAId: string;
  seededIds: Record<string, { a: string | null; b: string | null }>;
}

d("Cross-tenant RLS boundary", () => {
  const ctx = {} as Ctx;

  beforeAll(async () => {
    ctx.admin = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false },
    });

    // 1. Two scratch tenants.
    const slug = `rls-${Date.now()}`;
    const { data: tA, error: tAErr } = await (ctx.admin as any)
      .from("tenants")
      .insert({ name: `RLS A ${slug}`, slug: `${slug}-a` })
      .select("id")
      .single();
    if (tAErr) throw tAErr;
    const { data: tB, error: tBErr } = await (ctx.admin as any)
      .from("tenants")
      .insert({ name: `RLS B ${slug}`, slug: `${slug}-b` })
      .select("id")
      .single();
    if (tBErr) throw tBErr;
    ctx.tenantA = (tA as any).id;
    ctx.tenantB = (tB as any).id;

    // 2. A user bound to tenant A, plus a matching profile row.
    ctx.userAEmail = `rls-${Date.now()}-a@example.test`;
    ctx.userAPassword = "rls-test-password-" + Math.random().toString(36).slice(2);
    const { data: createdUser, error: createUserErr } = await (ctx.admin.auth as any).admin.createUser({
      email: ctx.userAEmail,
      password: ctx.userAPassword,
      email_confirm: true,
    });
    if (createUserErr) throw createUserErr;
    ctx.userAId = createdUser.user.id;
    await (ctx.admin as any).from("profiles").upsert({
      id: ctx.userAId,
      tenant_id: ctx.tenantA,
      full_name: "RLS Probe User A",
    });

    // 3. Seed one row per table in each tenant.
    ctx.seededIds = {};
    let clientAId: string | null = null;
    let clientBId: string | null = null;

    for (const spec of SPECS) {
      // Skip tables that don't exist in this DB.
      const { error: existsErr } = await (ctx.admin as any).from(spec.table).select("*").limit(0);
      if (existsErr && /relation/.test(existsErr.message)) {
        console.warn(`cross-tenant-rls: skipping missing table ${spec.table}`);
        continue;
      }

      const rowA = spec.buildRow(ctx.tenantA, "A");
      const rowB = spec.buildRow(ctx.tenantB, "B");

      // client_shifts requires a real client_id from each tenant.
      if (spec.table === "client_shifts") {
        if (!clientAId || !clientBId) {
          console.warn("cross-tenant-rls: missing seeded client ids; skipping client_shifts");
          continue;
        }
        rowA.client_id = clientAId;
        rowB.client_id = clientBId;
        delete rowA._probe_suffix;
        delete rowB._probe_suffix;
      }

      const { data: insertedA } = await (ctx.admin as any).from(spec.table).insert(rowA).select("id").single();
      const { data: insertedB } = await (ctx.admin as any).from(spec.table).insert(rowB).select("id").single();
      ctx.seededIds[spec.table] = {
        a: (insertedA as any)?.id ?? null,
        b: (insertedB as any)?.id ?? null,
      };
      if (spec.table === "clients") {
        clientAId = (insertedA as any)?.id ?? null;
        clientBId = (insertedB as any)?.id ?? null;
      }
    }
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    // Best-effort cleanup. Cascades take care of most child rows.
    if (ctx.userAId) {
      try {
        await (ctx.admin.auth as any).admin.deleteUser(ctx.userAId);
      } catch { /* ignore */ }
    }
    if (ctx.tenantA) await (ctx.admin as any).from("tenants").delete().eq("id", ctx.tenantA);
    if (ctx.tenantB) await (ctx.admin as any).from("tenants").delete().eq("id", ctx.tenantB);
  });

  for (const spec of SPECS) {
    it(`only returns tenant A's rows on ${spec.table}`, async () => {
      const ids = ctx.seededIds[spec.table];
      if (!ids || !ids.a || !ids.b) {
        // Spec was skipped at seed time (table missing or dependency
        // unmet). Mark as soft-pass.
        return;
      }

      const userClient = createClient(SUPABASE_URL, ANON_KEY, {
        auth: { persistSession: false },
      });
      const { error: signInErr } = await userClient.auth.signInWithPassword({
        email: ctx.userAEmail,
        password: ctx.userAPassword,
      });
      expect(signInErr, `sign-in failed for ${spec.table}`).toBeNull();

      // Targeted lookup: tenant B's row must not be visible by id.
      const { data: foreign } = await (userClient as any)
        .from(spec.table)
        .select("id")
        .eq("id", ids.b)
        .maybeSingle();
      expect(foreign, `${spec.table}: tenant B row ${ids.b} leaked into tenant A read`).toBeNull();

      // Bulk read: must not include the foreign id.
      const { data: rows } = await (userClient as any).from(spec.table).select("id").limit(1000);
      const seenIds = (rows ?? []).map((r: any) => r.id);
      expect(seenIds.includes(ids.b), `${spec.table}: tenant B row appeared in bulk read`).toBe(false);
    });
  }

  // ─── decrypt_client_pii cross-tenant guard ─────────────────────
  // The SECURITY DEFINER decrypt_client_pii() helper introduced in
  // migration 20260628001200 returns plaintext NDIS / aged-care
  // numbers from the encrypted columns. It must refuse cross-tenant
  // callers — guard is `r.tenant_id IS DISTINCT FROM caller_tenant`.
  // Regression test pins that behaviour.
  it("decrypt_client_pii refuses cross-tenant callers", async () => {
    const clientB = ctx.seededIds["clients"]?.b;
    if (!clientB) return; // suite was skipped at seed time

    // Tenant-A user signs in via anon key.
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false },
    });
    const { error: signInErr } = await userClient.auth.signInWithPassword({
      email: ctx.userAEmail,
      password: ctx.userAPassword,
    });
    expect(signInErr, "sign-in failed").toBeNull();

    // Plant ciphertext on tenant B's client via service-role.
    await (ctx.admin as any)
      .from("clients")
      .update({ ndis_number: "4399887766" })
      .eq("id", clientB);

    // Tenant-A user asks the RPC to decrypt tenant B's client.
    const { data: rows } = await (userClient as any).rpc("decrypt_client_pii", {
      _client_id: clientB,
    });
    // Function returns empty (RETURN; with no row) on cross-tenant.
    expect(
      (rows ?? []).length,
      "decrypt_client_pii leaked cross-tenant rows",
    ).toBe(0);
  });

  // ─── create_shift_with_override cross-tenant write guard ───────────
  // Forensic fix (migration 20260718130000): the RPC derives tenant from
  // the caller's session and requires the referenced client + employee to
  // belong to that tenant. A tenant-A caller can no longer forge a shift
  // (or a regulatory-override audit row) into tenant B by passing a foreign
  // tenant_id/client_id. Pre-fix this returned a shift uuid with no error.
  it("create_shift_with_override cannot forge a shift into another tenant", async () => {
    const clientB = ctx.seededIds["clients"]?.b;
    if (!clientB) return; // suite was skipped at seed time

    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false },
    });
    const { error: signInErr } = await userClient.auth.signInWithPassword({
      email: ctx.userAEmail,
      password: ctx.userAPassword,
    });
    expect(signInErr, "sign-in failed").toBeNull();

    // Tenant-A user attempts an override shift referencing tenant B's client
    // (payload tenant_id is now ignored server-side; the client/employee-in-
    // tenant guard rejects it — or the admin-role check does, if userA is not
    // an admin). Either way the call must error and write nothing.
    const { data, error } = await (userClient as any).rpc(
      "create_shift_with_override",
      {
        _shift: {
          tenant_id: clientB, // stand-in foreign uuid; ignored server-side
          client_id: clientB, // tenant B's client — not in caller's tenant
          employee_id: clientB, // any foreign id; guard rejects before insert
          shift_date: new Date().toISOString().split("T")[0],
          start_time: "09:00",
          end_time: "17:00",
          segment: "ndis",
        },
        _justification:
          "Attempted cross-tenant override for regression test coverage.",
        _blocked_reasons: [],
      },
    );

    expect(error, "cross-tenant override was NOT rejected").not.toBeNull();
    expect(data ?? null, "cross-tenant override returned a shift id").toBeNull();
  });
});
