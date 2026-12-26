// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Worker-scoped RLS isolation suite (Module 1 — worker self-service foundation).
 *
 * The cross-tenant suite proves tenant boundaries; this proves the NEW dimension:
 * within ONE tenant, a line worker sees/writes only their OWN rows, while tenant
 * staff still see everything. Enforced by the `worker_self_scope` RESTRICTIVE
 * policies + `my_employee_id()` / `is_tenant_staff()` (migration 20260723060000).
 *
 * Seeds (service-role): tenant T; worker A + worker B (each an auth user with an
 * employees.user_id); manager M (manager role, no employees row); one client; and
 * a shift / attendance / note owned by EACH worker. Then signs in as each identity
 * (anon-key + JWT) and asserts visibility + write scoping.
 *
 * Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_ANON_KEY, pointing at
 * a TEST project — never production. No CI job sets them since the test project was
 * retired (docs/security/ci-security-scanning.md). Cleans up in afterAll.
 */

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";

const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set"
  : null;
const d = skipReason ? describe.skip : describe;

interface Ctx {
  admin: ReturnType<typeof createClient>;
  tenant: string;
  client: string;
  workerA: { id: string; email: string; pw: string; emp: string; shift: string; att: string; note: string; ps: string };
  workerB: { id: string; email: string; pw: string; emp: string; shift: string; att: string; note: string; ps: string };
  manager: { id: string; email: string; pw: string };
  srMine: string;       // service_record on a client worker A IS related to
  srUnrelated: string;  // service_record on a client worker A is NOT related to
}

const rnd = () => Math.random().toString(36).slice(2);

d("Worker-scoped RLS isolation (within a tenant)", () => {
  const ctx = {} as Ctx;

  async function makeUser(admin: any, tenant: string, name: string) {
    const email = `wrls-${Date.now()}-${rnd()}@example.test`;
    const pw = `wrls-${rnd()}${rnd()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw error;
    const id = data.user.id;
    await admin.from("profiles").upsert({ id, tenant_id: tenant, full_name: name });
    return { id, email, pw };
  }

  beforeAll(async () => {
    const admin: any = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    ctx.admin = admin;

    const slug = `wrls-${Date.now()}`;
    const { data: t, error: tErr } = await (admin as any).from("tenants").insert({ name: `WRLS ${slug}`, slug }).select("id").single();
    if (tErr) throw tErr;
    ctx.tenant = (t as any).id;

    const uA = await makeUser(admin, ctx.tenant, "Worker A");
    const uB = await makeUser(admin, ctx.tenant, "Worker B");
    const uM = await makeUser(admin, ctx.tenant, "Manager M");
    await (admin as any).from("user_roles").upsert({ user_id: uM.id, role: "manager" }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });

    const emp = async (u: { id: string; email: string }, name: string) => {
      const { data, error } = await (admin as any).from("employees")
        .insert({ tenant_id: ctx.tenant, user_id: u.id, full_name: name, email: u.email, is_active: true }).select("id").single();
      if (error) throw error;
      return (data as any).id as string;
    };
    const empA = await emp(uA, "Worker A");
    const empB = await emp(uB, "Worker B");

    const { data: cli, error: cErr } = await (admin as any).from("clients")
      .insert({ tenant_id: ctx.tenant, name: "WRLS Probe Client", status: "active" }).select("id").single();
    if (cErr) throw cErr;
    ctx.client = (cli as any).id;

    // Each worker gets their own window: a client can only have one shift at a time, and a worker
    // can't be on two shifts at once (client_shifts_no_client_overlap / client_shift_worker_no_overlap).
    const seedFor = async (empId: string, start: string, end: string, checkIn: string) => {
      const today = new Date().toISOString().split("T")[0];
      const { data: s, error: sErr } = await (admin as any).from("client_shifts")
        .insert({ tenant_id: ctx.tenant, client_id: ctx.client, employee_id: empId, shift_date: today, start_time: start, end_time: end, status: "scheduled" }).select("id").single();
      if (sErr) throw sErr;
      const { data: a } = await (admin as any).from("client_attendance")
        // Check-in must sit inside the shift's window (tenant timezone, Australia/Sydney by default).
        .insert({ tenant_id: ctx.tenant, client_id: ctx.client, employee_id: empId, shift_id: (s as any).id, check_in: `${today}T${checkIn}:00+10:00` }).select("id").single();
      const { data: n } = await (admin as any).from("shift_notes")
        .insert({ tenant_id: ctx.tenant, client_id: ctx.client, employee_id: empId, shift_id: (s as any).id, note_type: "progress", content: "probe note" }).select("id").single();
      const { data: p } = await (admin as any).from("payslips")
        .insert({ tenant_id: ctx.tenant, employee_id: empId, period_start: today, period_end: today, gross_salary: 1000, deductions: 100, net_salary: 900, status: "paid" }).select("id").single();
      return { shift: (s as any).id, att: (a as any).id, note: (n as any).id, ps: (p as any).id };
    };
    const sa = await seedFor(empA, "09:00", "12:30", "10:00");
    const sb = await seedFor(empB, "13:00", "17:00", "14:00");
    ctx.workerA = { ...uA, emp: empA, ...sa };
    ctx.workerB = { ...uB, emp: empB, ...sb };
    ctx.manager = uM;

    // Clinical client-relationship scope: worker A is rostered to ctx.client (related). Seed an
    // UNRELATED client that only worker B touches, plus a service_record on each.
    const today = new Date().toISOString().split("T")[0];
    const { data: cX } = await (admin as any).from("clients")
      .insert({ tenant_id: ctx.tenant, name: "WRLS Unrelated Client", status: "active" }).select("id").single();
    const { data: shX, error: shXErr } = await (admin as any).from("client_shifts")
      .insert({ tenant_id: ctx.tenant, client_id: (cX as any).id, employee_id: empB, shift_date: today, start_time: "07:00", end_time: "08:30", status: "scheduled" }).select("id").single();
    if (shXErr) throw shXErr;
    const sr = async (clientId: string, empId: string, shiftId: string) => {
      const { data } = await (admin as any).from("service_records")
        .insert({ tenant_id: ctx.tenant, client_id: clientId, employee_id: empId, shift_id: shiftId, service_date: today, service_type: "personal_care", hours: 2, rate: 50, total: 100, status: "draft" }).select("id").single();
      return (data as any).id as string;
    };
    ctx.srMine = await sr(ctx.client, empA, ctx.workerA.shift);       // worker A's client → related
    ctx.srUnrelated = await sr((cX as any).id, empB, (shX as any).id); // unrelated client
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.workerA, ctx.workerB, ctx.manager]) {
      if (u?.id) { try { await (ctx.admin.auth as any).admin.deleteUser(u.id); } catch { /* ignore */ } }
    }
    if (ctx.tenant) await (ctx.admin as any).from("tenants").delete().eq("id", ctx.tenant);
  });

  const signIn = async (email: string, pw: string) => {
    const c = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    const { error } = await c.auth.signInWithPassword({ email, password: pw });
    expect(error, `sign-in failed for ${email}`).toBeNull();
    return c;
  };

  for (const tbl of ["client_shifts", "client_attendance", "shift_notes", "payslips"] as const) {
    const key = tbl === "client_shifts" ? "shift" : tbl === "client_attendance" ? "att" : tbl === "shift_notes" ? "note" : "ps";
    it(`worker A sees only their own ${tbl}, not worker B's`, async () => {
      const A = await signIn(ctx.workerA.email, ctx.workerA.pw);
      const mineId = (ctx.workerA as any)[key];
      const foreignId = (ctx.workerB as any)[key];

      const { data: mine } = await (A as any).from(tbl).select("id").eq("id", mineId).maybeSingle();
      expect(mine, `${tbl}: worker A cannot see own row`).not.toBeNull();

      const { data: foreign } = await (A as any).from(tbl).select("id").eq("id", foreignId).maybeSingle();
      expect(foreign, `${tbl}: worker B's row leaked to worker A`).toBeNull();

      const { data: bulk } = await (A as any).from(tbl).select("id").limit(1000);
      const ids = (bulk ?? []).map((r: any) => r.id);
      expect(ids.includes(foreignId), `${tbl}: worker B's row in A's bulk read`).toBe(false);
    });
  }

  it("worker A cannot modify worker B's shift", async () => {
    const A = await signIn(ctx.workerA.email, ctx.workerA.pw);
    await (A as any).from("client_shifts").update({ notes: "tampered" }).eq("id", ctx.workerB.shift);
    // Verify via service-role that B's row is unchanged.
    const { data } = await (ctx.admin as any).from("client_shifts").select("notes").eq("id", ctx.workerB.shift).single();
    expect((data as any)?.notes ?? null, "worker A modified worker B's shift").not.toBe("tampered");
  });

  it("worker cannot delete even their OWN shift (delete-block)", async () => {
    const A = await signIn(ctx.workerA.email, ctx.workerA.pw);
    await (A as any).from("client_shifts").delete().eq("id", ctx.workerA.shift);
    const { data } = await (ctx.admin as any).from("client_shifts").select("id").eq("id", ctx.workerA.shift).maybeSingle();
    expect(data, "worker deleted their own shift despite the delete-block").not.toBeNull();
  });

  it("worker sees clinical records only for clients they are related to", async () => {
    const A = await signIn(ctx.workerA.email, ctx.workerA.pw);
    const { data: mine } = await (A as any).from("service_records").select("id").eq("id", ctx.srMine).maybeSingle();
    expect(mine, "worker A cannot see a clinical record for their own client").not.toBeNull();
    const { data: foreign } = await (A as any).from("service_records").select("id").eq("id", ctx.srUnrelated).maybeSingle();
    expect(foreign, "clinical record for an UNRELATED client leaked to worker A").toBeNull();
  });

  it("manager sees BOTH workers' shifts (staff not narrowed)", async () => {
    const M = await signIn(ctx.manager.email, ctx.manager.pw);
    const { data } = await (M as any).from("client_shifts").select("id").in("id", [ctx.workerA.shift, ctx.workerB.shift]);
    const ids = (data ?? []).map((r: any) => r.id);
    expect(ids.includes(ctx.workerA.shift) && ids.includes(ctx.workerB.shift), "manager could not see both shifts").toBe(true);
  });
});
