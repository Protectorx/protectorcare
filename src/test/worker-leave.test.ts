import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 3B — leave request→approve.
 * Proves: a worker requests leave (pending); cannot self-approve (write status='approved' blocked)
 * nor call review_leave (staff-gated); staff approve; and a worker can't see another's leave.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400000).toISOString().split("T")[0];

d("Worker leave request→approve", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `lv-${Date.now()}-${rnd()}@example.test`; const pw = `lv-${rnd()}${rnd()}`;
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
    const { data: t } = await admin.from("tenants").insert({ name: `LV ${Date.now()}`, slug: `lv-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.uA = await makeUser(admin, ctx.tenant);
    ctx.uB = await makeUser(admin, ctx.tenant);
    ctx.uM = await makeUser(admin, ctx.tenant);
    await admin.from("user_roles").upsert({ user_id: ctx.uM.id, role: "manager" }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.uA.id, ctx.uA.email);
    ctx.empB = await emp(ctx.uB.id, ctx.uB.email);
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.uA, ctx.uB, ctx.uM]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("worker requests leave, cannot self-approve, staff approves", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { data: req, error: reqErr } = await A.rpc("request_leave", { _type: "fdv", _start: iso(1), _end: iso(3), _reason: "safety" });
    expect(reqErr, "request_leave errored").toBeNull();
    expect((req as any)?.status).toBe("pending");
    const id = (req as any).id;

    // worker self-approve via direct write → blocked (leave_no_self_approve)
    await A.from("leave_requests").update({ status: "approved" }).eq("id", id);
    const { data: afterSelf } = await ctx.admin.from("leave_requests").select("status").eq("id", id).single();
    expect(afterSelf.status, "worker self-approved their leave").toBe("pending");

    // worker calling the staff RPC → not authorised
    const { error: revErr } = await A.rpc("review_leave", { _leave_id: id, _approve: true });
    expect(revErr, "worker was allowed to review their own leave").not.toBeNull();

    // manager approves
    const M = await signIn(ctx.uM.email, ctx.uM.pw);
    const { error: mErr } = await M.rpc("review_leave", { _leave_id: id, _approve: true, _note: "ok" });
    expect(mErr, "manager review failed").toBeNull();
    const { data: fin } = await ctx.admin.from("leave_requests").select("status").eq("id", id).single();
    expect(fin.status).toBe("approved");
  });

  it("worker B cannot see worker A's leave", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    await A.rpc("request_leave", { _type: "annual", _start: iso(10), _end: iso(12) });
    const B = await signIn(ctx.uB.email, ctx.uB.pw);
    const { data } = await B.from("leave_requests").select("id").eq("employee_id", ctx.empA);
    expect((data ?? []).length, "worker A's leave leaked to worker B").toBe(0);
  });
});
