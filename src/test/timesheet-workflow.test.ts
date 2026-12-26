import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 2 — weekly timesheet submit→approve workflow.
 * Proves: a worker submits (hours aggregated from client_attendance); a worker CANNOT self-approve
 * (no write policy on worker_timesheets) nor call review_timesheet (staff-gated); staff approve;
 * and a worker cannot see another worker's timesheet.
 *
 * Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_ANON_KEY (a test project; no CI job sets them).
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);
function mondayOf(dt: Date): string {
  const x = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().split("T")[0];
}

d("Timesheet submit→approve workflow", () => {
  const ctx: any = {};

  async function makeUser(admin: any, tenant: string, name: string) {
    const email = `ts-${Date.now()}-${rnd()}@example.test`;
    const pw = `ts-${rnd()}${rnd()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw error;
    await admin.from("profiles").upsert({ id: data.user.id, tenant_id: tenant, full_name: name });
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
    ctx.week = mondayOf(new Date());

    const { data: t } = await admin.from("tenants").insert({ name: `TS ${Date.now()}`, slug: `ts-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;

    ctx.uA = await makeUser(admin, ctx.tenant, "Worker A");
    ctx.uB = await makeUser(admin, ctx.tenant, "Worker B");
    ctx.uM = await makeUser(admin, ctx.tenant, "Manager M");
    await admin.from("user_roles").upsert({ user_id: ctx.uM.id, role: "manager" }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });

    const emp = async (uid: string, email: string) => {
      const { data } = await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single();
      return data.id as string;
    };
    ctx.empA = await emp(ctx.uA.id, ctx.uA.email);
    ctx.empB = await emp(ctx.uB.id, ctx.uB.email);

    const { data: cli } = await admin.from("clients").insert({ tenant_id: ctx.tenant, name: "TS Probe Client", status: "active" }).select("id").single();
    // two attendance rows for worker A this week: 4 + 3 = 7h
    const nowIso = new Date().toISOString();
    for (const h of [4, 3]) {
      await admin.from("client_attendance").insert({ tenant_id: ctx.tenant, client_id: cli.id, employee_id: ctx.empA, check_in: nowIso, check_out: nowIso, worked_hours: h });
    }
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    for (const u of [ctx.uA, ctx.uB, ctx.uM]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("worker submits, cannot self-approve, staff approves", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { data: sub, error: subErr } = await A.rpc("submit_timesheet", { _week_start: ctx.week });
    expect(subErr, "submit_timesheet errored").toBeNull();
    expect((sub as any)?.status).toBe("submitted");
    expect(Number((sub as any)?.total_hours)).toBe(7);

    const { data: hdr } = await ctx.admin.from("worker_timesheets").select("id,status").eq("employee_id", ctx.empA).single();

    // worker self-approve via direct write → blocked (no write policy)
    await A.from("worker_timesheets").update({ status: "approved" }).eq("id", hdr.id);
    const { data: afterSelf } = await ctx.admin.from("worker_timesheets").select("status").eq("id", hdr.id).single();
    expect(afterSelf.status, "worker self-approved their timesheet").toBe("submitted");

    // worker calling the staff RPC → not authorised
    const { error: revErr } = await A.rpc("review_timesheet", { _timesheet_id: hdr.id, _approve: true });
    expect(revErr, "worker was allowed to review their own timesheet").not.toBeNull();

    // manager approves
    const M = await signIn(ctx.uM.email, ctx.uM.pw);
    const { error: mErr } = await M.rpc("review_timesheet", { _timesheet_id: hdr.id, _approve: true, _note: "ok" });
    expect(mErr, "manager review failed").toBeNull();
    const { data: fin } = await ctx.admin.from("worker_timesheets").select("status").eq("id", hdr.id).single();
    expect(fin.status).toBe("approved");

    // approval locks the week's attendance — the worker can no longer edit it
    await A.from("client_attendance").update({ notes: "tamper" }).eq("employee_id", ctx.empA);
    const { data: att } = await ctx.admin.from("client_attendance").select("notes, is_locked").eq("employee_id", ctx.empA).limit(1).single();
    expect(att.is_locked, "attendance not locked after approval").toBe(true);
    expect(att.notes, "worker edited locked attendance after approval").not.toBe("tamper");
  });

  it("worker B cannot see worker A's timesheet", async () => {
    const B = await signIn(ctx.uB.email, ctx.uB.pw);
    const { data } = await B.from("worker_timesheets").select("id").eq("employee_id", ctx.empA);
    expect((data ?? []).length, "worker A's timesheet leaked to worker B").toBe(0);
  });
});
