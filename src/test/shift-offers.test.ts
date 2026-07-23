import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 7 Part A — shift offers. Proves: a worker sees only their own offers and cannot write offers
 * directly; a manager broadcasts; the first worker to accept wins the shift and the sibling offer
 * expires; a late accept on the filled shift is rejected.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);
const futureDate = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

d("Shift offers (targeted broadcast, first-accept-wins)", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `sf-${Date.now()}-${rnd()}@example.test`; const pw = `sf-${rnd()}${rnd()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw error;
    await admin.from("profiles").upsert({ id: data.user.id, tenant_id: tenant, full_name: "U" });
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
    const { data: t } = await admin.from("tenants").insert({ name: `SF ${Date.now()}`, slug: `sf-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.adminU = await makeUser(admin, ctx.tenant);
    ctx.a = await makeUser(admin, ctx.tenant);
    ctx.b = await makeUser(admin, ctx.tenant);
    await admin.from("user_roles").insert({ user_id: ctx.adminU.id, role: "company_admin" });
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.a.id, ctx.a.email);
    ctx.empB = await emp(ctx.b.id, ctx.b.email);
    const { data: c } = await admin.from("clients").insert({ tenant_id: ctx.tenant, name: "Test Client" }).select("id").single();
    ctx.client = c.id;
    const { data: sh } = await admin.from("client_shifts").insert({
      tenant_id: ctx.tenant, client_id: ctx.client, shift_date: futureDate(10), start_time: "09:00", end_time: "12:00", status: "open", segment: "ndis",
    }).select("id").single();
    ctx.shift = sh.id;
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    await ctx.admin.from("shift_offers").delete().eq("shift_id", ctx.shift);
    await ctx.admin.from("client_shifts").delete().eq("id", ctx.shift);
    await ctx.admin.from("clients").delete().eq("id", ctx.client);
    await ctx.admin.from("user_roles").delete().eq("user_id", ctx.adminU?.id);
    for (const u of [ctx.adminU, ctx.a, ctx.b]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("broadcast → worker sees only own offer, can't write it directly, first accept wins", async () => {
    const AD = await signIn(ctx.adminU.email, ctx.adminU.pw);
    const { data: bcast, error: bErr } = await AD.rpc("broadcast_shift_offer", { p_shift_id: ctx.shift, p_employee_ids: [ctx.empA, ctx.empB], p_note: "cover", p_expires_at: null });
    expect(bErr, "admin could not broadcast").toBeNull();
    expect((bcast as any).offered, "expected 2 offers created").toBe(2);

    const A = await signIn(ctx.a.email, ctx.a.pw);
    const { data: seen } = await A.from("shift_offers").select("id, offered_to_employee_id");
    expect(seen?.every((o: any) => o.offered_to_employee_id === ctx.empA), "worker A saw another worker's offer").toBe(true);
    const offerA = (seen ?? [])[0]?.id;
    expect(offerA, "worker A has an offer").toBeTruthy();

    // direct write is filtered by RLS to 0 rows (no effect)
    await A.from("shift_offers").update({ status: "accepted" }).eq("id", offerA);
    const { data: still } = await ctx.admin.from("shift_offers").select("status").eq("id", offerA).single();
    expect((still as any).status, "worker A wrote the offer directly").toBe("pending");

    // A accepts via the RPC → shift assigned to A
    const { error: accErr } = await A.rpc("respond_shift_offer", { p_offer_id: offerA, p_accept: true });
    expect(accErr, "worker A could not accept").toBeNull();
    const { data: shift } = await ctx.admin.from("client_shifts").select("employee_id, status").eq("id", ctx.shift).single();
    expect((shift as any).employee_id, "shift not assigned to worker A").toBe(ctx.empA);

    // B's sibling offer expired; B accepting it fails
    const { data: offB } = await ctx.admin.from("shift_offers").select("id, status").eq("shift_id", ctx.shift).eq("offered_to_employee_id", ctx.empB).single();
    expect((offB as any).status, "sibling offer not expired after fill").toBe("expired");
    const B = await signIn(ctx.b.email, ctx.b.pw);
    const { error: lateErr } = await B.rpc("respond_shift_offer", { p_offer_id: (offB as any).id, p_accept: true });
    expect(lateErr, "worker B was allowed to accept a filled shift").not.toBeNull();
  });
});
