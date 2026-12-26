import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 3A — worker unavailability + roster conflict check.
 * Proves: a worker manages ONLY their own unavailability (create/read/delete); another worker can't
 * see it; and worker_roster_conflicts flags an unavailable day for staff (not other days).
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);
// next date (from today, UTC) whose getUTCDay() === dow (0=Sun..6=Sat)
function nextDow(dow: number): string {
  const t = new Date();
  const x = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  x.setUTCDate(x.getUTCDate() + ((dow - x.getUTCDay() + 7) % 7));
  return x.toISOString().split("T")[0];
}

d("Worker unavailability + roster conflict", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `wu-${Date.now()}-${rnd()}@example.test`; const pw = `wu-${rnd()}${rnd()}`;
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
    const { data: t } = await admin.from("tenants").insert({ name: `WU ${Date.now()}`, slug: `wu-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.uA = await makeUser(admin, ctx.tenant);
    ctx.uB = await makeUser(admin, ctx.tenant);
    ctx.uM = await makeUser(admin, ctx.tenant);
    await admin.from("user_roles").upsert({ user_id: ctx.uM.id, role: "manager" }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.uA.id, ctx.uA.email);
    ctx.empB = await emp(ctx.uB.id, ctx.uB.email);
    // worker A: recurring Monday (day_of_week=1) unavailability
    const { data: row } = await admin.from("worker_unavailability").insert({ tenant_id: ctx.tenant, employee_id: ctx.empA, is_recurring: true, day_of_week: 1, reason: "study" }).select("id").single();
    ctx.rowA = row.id;
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.uA, ctx.uB, ctx.uM]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("worker A sees own unavailability; worker B cannot", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { data: mine } = await A.from("worker_unavailability").select("id").eq("id", ctx.rowA).maybeSingle();
    expect(mine, "worker A cannot see own unavailability").not.toBeNull();
    const B = await signIn(ctx.uB.email, ctx.uB.pw);
    const { data: foreign } = await B.from("worker_unavailability").select("id").eq("id", ctx.rowA).maybeSingle();
    expect(foreign, "worker A's unavailability leaked to worker B").toBeNull();
  });

  it("worker can add and delete their own unavailability", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { data: added, error: addErr } = await A.from("worker_unavailability")
      .insert({ tenant_id: ctx.tenant, employee_id: ctx.empA, is_recurring: true, day_of_week: 3 }).select("id").single();
    expect(addErr, "worker could not add own unavailability").toBeNull();
    const { error: delErr } = await A.from("worker_unavailability").delete().eq("id", (added as any).id);
    expect(delErr, "worker could not delete own unavailability").toBeNull();
    const { data: gone } = await ctx.admin.from("worker_unavailability").select("id").eq("id", (added as any).id).maybeSingle();
    expect(gone, "row not deleted").toBeNull();
  });

  it("roster conflict check flags the unavailable day for staff", async () => {
    const M = await signIn(ctx.uM.email, ctx.uM.pw);
    const { data: mon } = await M.rpc("worker_roster_conflicts", { _employee_id: ctx.empA, _date: nextDow(1) });
    const { data: tue } = await M.rpc("worker_roster_conflicts", { _employee_id: ctx.empA, _date: nextDow(2) });
    expect((mon as any)?.unavailable, "Monday should be flagged unavailable").toBe(true);
    expect((tue as any)?.unavailable, "Tuesday should not be flagged").toBe(false);
  });
});
