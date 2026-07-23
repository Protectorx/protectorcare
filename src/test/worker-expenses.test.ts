import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 5 — worker expense claims RLS. Proves: a worker submits their OWN claim; cannot forge an
 * approved claim or file for another employee; another worker can't see it.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);
const today = () => new Date().toISOString().split("T")[0];

d("Worker expense claims RLS", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `ex-${Date.now()}-${rnd()}@example.test`; const pw = `ex-${rnd()}${rnd()}`;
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
    const { data: t } = await admin.from("tenants").insert({ name: `EX ${Date.now()}`, slug: `ex-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.uA = await makeUser(admin, ctx.tenant);
    ctx.uB = await makeUser(admin, ctx.tenant);
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.uA.id, ctx.uA.email);
    ctx.empB = await emp(ctx.uB.id, ctx.uB.email);
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.uA, ctx.uB]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("worker submits own; can't forge approved or file for another employee", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const base = { tenant_id: ctx.tenant, created_by: ctx.uA.id, category: "travel", amount: 12, expense_date: today() };

    const { error: okErr } = await A.from("expenses").insert({ ...base, employee_id: ctx.empA, status: "submitted" });
    expect(okErr, "worker could not submit own expense").toBeNull();

    const { error: approvedErr } = await A.from("expenses").insert({ ...base, employee_id: ctx.empA, status: "approved", approved_by: ctx.uA.id, approved_at: new Date().toISOString() });
    expect(approvedErr, "worker was allowed to self-approve an expense").not.toBeNull();

    const { error: foreignErr } = await A.from("expenses").insert({ ...base, employee_id: ctx.empB, status: "submitted" });
    expect(foreignErr, "worker was allowed to file for another employee").not.toBeNull();
  });

  it("worker B cannot see worker A's expenses", async () => {
    const B = await signIn(ctx.uB.email, ctx.uB.pw);
    const { data } = await B.from("expenses").select("id").eq("employee_id", ctx.empA);
    expect((data ?? []).length, "worker A's expenses leaked to worker B").toBe(0);
  });
});
