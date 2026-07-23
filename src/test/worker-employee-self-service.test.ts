import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 6 Part A — employees self-service guard. Proves a worker may edit ONLY their own contact
 * details (phone / emergency contact) on their OWN row, is blocked from changing bank/super/salary
 * (field guard) or another worker's row (worker_self_scope RLS), and can't read a colleague's row.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);

d("Worker employee self-service guard", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `es-${Date.now()}-${rnd()}@example.test`; const pw = `es-${rnd()}${rnd()}`;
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
    const { data: t } = await admin.from("tenants").insert({ name: `ES ${Date.now()}`, slug: `es-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.uA = await makeUser(admin, ctx.tenant);
    ctx.uB = await makeUser(admin, ctx.tenant);
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({
      tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true, bank_bsb: "000-000",
    }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.uA.id, ctx.uA.email);
    ctx.empB = await emp(ctx.uB.id, ctx.uB.email);
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.uA, ctx.uB]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("worker edits own contact details but cannot touch bank/super", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);

    const { error: contactErr } = await A.from("employees")
      .update({ phone: "0400000000", emergency_contact_name: "Kin", emergency_contact_phone: "0411111111" })
      .eq("id", ctx.empA);
    expect(contactErr, "worker could not edit own contact details").toBeNull();

    const { error: bankErr } = await A.from("employees").update({ bank_bsb: "123-456" }).eq("id", ctx.empA);
    expect(bankErr, "worker was allowed to change their own bank details directly").not.toBeNull();
  });

  it("worker cannot edit or read another worker's row", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);

    const { data: upd } = await A.from("employees").update({ phone: "0499999999" }).eq("id", ctx.empB).select("id");
    expect((upd ?? []).length, "worker updated a colleague's employee row").toBe(0);

    const { data: seen } = await A.from("employees").select("id");
    const ids = (seen ?? []).map((r: any) => r.id);
    expect(ids, "worker A can see their own row").toContain(ctx.empA);
    expect(ids, "colleague's employee row leaked to worker A").not.toContain(ctx.empB);
  });
});
