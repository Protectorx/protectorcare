import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 6 Part B — bank/super change review. Proves a worker cannot approve any change request
 * (staff-only, no self-review), an admin can approve (queues bank/super for the 24h cooling-off
 * without touching employees yet), and the worker can cancel their own queued change.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);

d("Worker profile change review (cooling-off)", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `pc-${Date.now()}-${rnd()}@example.test`; const pw = `pc-${rnd()}${rnd()}`;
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
    const { data: t } = await admin.from("tenants").insert({ name: `PC ${Date.now()}`, slug: `pc-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.adminU = await makeUser(admin, ctx.tenant);
    ctx.worker = await makeUser(admin, ctx.tenant);
    await admin.from("user_roles").insert({ user_id: ctx.adminU.id, role: "company_admin" });
    const { data: e } = await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: ctx.worker.id, full_name: "W", email: ctx.worker.email, is_active: true, bank_bsb: "000-000" }).select("id").single();
    ctx.emp = e.id;
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    if (ctx.policyBefore !== undefined && ctx.policyBefore !== false) {
      await ctx.admin.from("platform_policies").update({ value: ctx.policyBefore ?? true }).eq("key", "dual_factor_override");
    }
    await ctx.admin.from("user_roles").delete().eq("user_id", ctx.adminU?.id);
    for (const u of [ctx.adminU, ctx.worker]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("worker cannot review; admin approves → queued without touching employees; worker cancels", async () => {
    const W = await signIn(ctx.worker.email, ctx.worker.pw);
    const { data: req, error: insErr } = await W.from("profile_change_requests").insert({
      tenant_id: ctx.tenant, employee_id: ctx.emp, requested_by: ctx.worker.id, field_section: "bank",
      requested_changes: { bank_bsb: "123-456", bank_account_number: "98765432", bank_account_name: "W Payroll" }, status: "pending",
    }).select("id").single();
    expect(insErr, "worker could not raise own change request").toBeNull();
    const reqId = (req as any).id;

    // worker cannot approve (staff-only)
    const { error: selfErr } = await W.rpc("review_profile_change", { p_id: reqId, p_approve: true, p_note: null });
    expect(selfErr, "worker was allowed to review a change request").not.toBeNull();

    // Tier 2 rule (20261002050000): with the dual-factor override on, a password-only (aal1) approval of
    // a bank change is refused. The two-approver MFA path is pinned in tier2_dual_approval_regression.sql;
    // the rest of this test runs the single-approver path with the override off, then restores it.
    const A = await signIn(ctx.adminU.email, ctx.adminU.pw);
    const { data: pol } = await ctx.admin.from("platform_policies").select("value").eq("key", "dual_factor_override").maybeSingle();
    ctx.policyBefore = pol ? (pol as any).value : null;
    if (ctx.policyBefore !== false) {
      const { error: aal1Err } = await A.rpc("review_profile_change", { p_id: reqId, p_approve: true, p_note: null });
      expect(aal1Err?.message, "aal1 approval of a bank change was accepted with dual-factor on").toBe("mfa_required");
      await ctx.admin.from("platform_policies").update({ value: false }).eq("key", "dual_factor_override");
    }

    // admin approves → queued, bank NOT yet changed
    const { error: apprErr } = await A.rpc("review_profile_change", { p_id: reqId, p_approve: true, p_note: "ok" });
    expect(apprErr, "admin could not approve the change request").toBeNull();

    const { data: emp } = await ctx.admin.from("employees").select("bank_bsb").eq("id", ctx.emp).single();
    expect((emp as any).bank_bsb, "bank details changed during the cooling-off window").toBe("000-000");

    const { data: row } = await ctx.admin.from("profile_change_requests").select("status, effective_at").eq("id", reqId).single();
    expect((row as any).status, "request was not queued").toBe("approved");
    expect((row as any).effective_at, "no cooling-off effective_at set").not.toBeNull();

    // worker cancels their own queued change
    const { error: cancErr } = await W.rpc("cancel_profile_change", { p_id: reqId, p_reason: null });
    expect(cancErr, "worker could not cancel own queued change").toBeNull();
    const { data: after } = await ctx.admin.from("profile_change_requests").select("status").eq("id", reqId).single();
    expect((after as any).status, "queued change was not cancelled").toBe("cancelled");
  });
});
