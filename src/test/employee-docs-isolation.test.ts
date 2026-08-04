// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Module 6 Part C — employee-docs worker isolation. Proves a worker can upload/read their own
 * {tenant}/employee-docs/{employee}/… files, but a DIFFERENT worker in the SAME tenant can neither
 * read nor write into their folder, while tenant staff can. Closes cross-worker access to the
 * otherwise tenant-wide `files` bucket for the employee-docs subtree.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);

d("employee-docs worker isolation", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `ed-${Date.now()}-${rnd()}@example.test`; const pw = `ed-${rnd()}${rnd()}`;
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
    const { data: t } = await admin.from("tenants").insert({ name: `ED ${Date.now()}`, slug: `ed-${Date.now()}` }).select("id").single();
    ctx.tenant = t.id;
    ctx.wA = await makeUser(admin, ctx.tenant);
    ctx.wB = await makeUser(admin, ctx.tenant);
    ctx.staff = await makeUser(admin, ctx.tenant);
    await admin.from("user_roles").insert({ user_id: ctx.staff.id, role: "company_admin" });
    const emp = async (uid: string, email: string) => (await admin.from("employees").insert({ tenant_id: ctx.tenant, user_id: uid, full_name: "W", email, is_active: true }).select("id").single()).data.id;
    ctx.empA = await emp(ctx.wA.id, ctx.wA.email);
    ctx.empB = await emp(ctx.wB.id, ctx.wB.email);
    ctx.pathA = `${ctx.tenant}/employee-docs/${ctx.empA}/doc-${rnd()}.txt`;
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    try { await ctx.admin.storage.from("files").remove([ctx.pathA]); } catch { /* ignore */ }
    await ctx.admin.from("user_roles").delete().eq("user_id", ctx.staff?.id);
    for (const u of [ctx.wA, ctx.wB, ctx.staff]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    if (ctx.tenant) await ctx.admin.from("tenants").delete().eq("id", ctx.tenant);
  });

  it("owner uploads/reads; other worker is blocked; staff can read", async () => {
    const A = await signIn(ctx.wA.email, ctx.wA.pw);
    const { error: upErr } = await A.storage.from("files").upload(ctx.pathA, new Blob(["cert"]));
    expect(upErr, "worker A could not upload to own employee-docs folder").toBeNull();

    const { data: own, error: ownErr } = await A.storage.from("files").download(ctx.pathA);
    expect(own && !ownErr, "worker A could not read own document").toBeTruthy();

    const B = await signIn(ctx.wB.email, ctx.wB.pw);
    const { data: read, error: readErr } = await B.storage.from("files").download(ctx.pathA);
    expect(read && !readErr, "worker B was able to read worker A's document").toBeFalsy();

    const { error: bUpErr } = await B.storage.from("files").upload(`${ctx.tenant}/employee-docs/${ctx.empA}/hack-${rnd()}.txt`, new Blob(["x"]));
    expect(bUpErr, "worker B was able to write into worker A's employee-docs folder").not.toBeNull();

    const S = await signIn(ctx.staff.email, ctx.staff.pw);
    const { data: staffRead, error: staffErr } = await S.storage.from("files").download(ctx.pathA);
    expect(staffRead && !staffErr, "tenant staff could not read the worker's document").toBeTruthy();
  });
});
