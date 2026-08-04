// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * `files` bucket tenant isolation (security fix). Proves a user in tenant B cannot read or write a
 * file under tenant A's path, while tenant A can read its own — closing the previously wide-open
 * `bucket_id='files'` read/delete policies.
 */
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const skipReason = !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
  ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set" : null;
const d = skipReason ? describe.skip : describe;

const rnd = () => Math.random().toString(36).slice(2);

d("files bucket tenant isolation", () => {
  const ctx: any = {};
  async function makeUser(admin: any, tenant: string) {
    const email = `fb-${Date.now()}-${rnd()}@example.test`; const pw = `fb-${rnd()}${rnd()}`;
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
    const { data: a } = await admin.from("tenants").insert({ name: `FBA ${Date.now()}`, slug: `fba-${Date.now()}` }).select("id").single();
    const { data: b } = await admin.from("tenants").insert({ name: `FBB ${Date.now()}`, slug: `fbb-${Date.now()}` }).select("id").single();
    ctx.tenantA = a.id; ctx.tenantB = b.id;
    ctx.uA = await makeUser(admin, ctx.tenantA);
    ctx.uB = await makeUser(admin, ctx.tenantB);
    ctx.path = `${ctx.tenantA}/test/probe-${rnd()}.txt`;
  });

  afterAll(async () => {
    if (!ctx.admin) return;
    try { await ctx.admin.storage.from("files").remove([ctx.path]); } catch { /* ignore */ }
    for (const u of [ctx.uA, ctx.uB]) { if (u?.id) { try { await ctx.admin.auth.admin.deleteUser(u.id); } catch { /* ignore */ } } }
    for (const t of [ctx.tenantA, ctx.tenantB]) { if (t) await ctx.admin.from("tenants").delete().eq("id", t); }
  });

  it("tenant A uploads to its own path; tenant B cannot read or write it", async () => {
    const A = await signIn(ctx.uA.email, ctx.uA.pw);
    const { error: upErr } = await A.storage.from("files").upload(ctx.path, new Blob(["probe"]));
    expect(upErr, "tenant A could not upload to its own path").toBeNull();

    const B = await signIn(ctx.uB.email, ctx.uB.pw);
    const { data: read, error: readErr } = await B.storage.from("files").download(ctx.path);
    expect(read && !readErr, "tenant B was able to read tenant A's file").toBeFalsy();

    const { error: bUpErr } = await B.storage.from("files").upload(`${ctx.tenantA}/test/hack-${rnd()}.txt`, new Blob(["x"]));
    expect(bUpErr, "tenant B was able to write into tenant A's folder").not.toBeNull();

    const { data: own, error: ownErr } = await A.storage.from("files").download(ctx.path);
    expect(own && !ownErr, "tenant A could not read its own file").toBeTruthy();
  });
});
