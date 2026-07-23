import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 4 — worker payslips + income statement.
 * Proves: get_my_payslips returns the worker's OWN finalised payroll entries (not colleagues');
 * get_income_statement sums the worker's FY totals. Both worker-scoped.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);
const today = () => new Date().toISOString().split("T")[0];
const currentFy = () => { const n = new Date(); return n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1; };

d("Worker payslips + income statement", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `ps-${Date.now()}-${rnd()}@example.test`; const pw = `ps-${rnd()}${rnd()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw error;
    await admin.from("profiles").upsert({ id: data.user.id, tenant_id: tenant, full_name: "W" });
    return { id: data.user.id, email, pw };
  }
  const signIn = async (email: string, pw: string) => {
    const c: any = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
    const { error } = await c.auth.signInWithPassword({ email, password: pw });
    expect(error, `sign-in failed for ${email}`).toBeNull();
    return c;
  };

  beforeAll(async () => {
    const admin: any = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    ctx.admin = admin;
    const { data: t } = await admin.from("tenants").insert({ name: `PS ${Date.now()}`, slug: `ps-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.uA = await makeUser(admin, ctx.tenant);
    ctx.uB = await makeUser(admin, ctx.tenant);
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.uA.id, ctx.uA.email);
    ctx.empB = await emp(ctx.uB.id, ctx.uB.email);
    // one finalised payroll run (approved) with an entry per worker
    const { data: run } = await admin.from("payroll_runs")
      .insert({ tenant_id: ctx.tenant, run_number: `R-${rnd()}`, period_start: today(), period_end: today(), status: "approved", approved_at: new Date().toISOString() })
      .select("id").single();
    ctx.run = run.id;
    const entry = async (empId: string, gross: number, tax: number, sup: number) =>
      admin.from("payroll_entries").insert({ tenant_id: ctx.tenant, payroll_run_id: ctx.run, employee_id: empId, total_hours: 38, gross_pay: gross, tax_amount: tax, super_amount: sup, net_pay: gross - tax });
    await entry(ctx.empA, 1000, 200, 110);
    await entry(ctx.empB, 2000, 400, 220);
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.uA, ctx.uB]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("get_my_payslips returns only the worker's own entry", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { data, error } = await A.rpc("get_my_payslips");
    expect(error, "get_my_payslips errored").toBeNull();
    const rows = (data ?? []) as any[];
    expect(rows.length, "worker A should see exactly one payslip").toBe(1);
    expect(Number(rows[0].gross_pay)).toBe(1000); // A's, not B's 2000
  });

  it("get_income_statement sums the worker's FY totals", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { data } = await A.rpc("get_income_statement", { _fy_year: currentFy() });
    expect(Number((data as any)?.gross)).toBe(1000);
    expect(Number((data as any)?.tax_withheld)).toBe(200);
    expect(Number((data as any)?.super)).toBe(110);
  });
});
