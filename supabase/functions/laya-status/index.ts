// laya-status — Settings → "Laya decisions" connection card. verify_jwt=true.
//
// POST { action: "status" }  any manager / company admin / platform admin of a tenant (not auditors):
//                            is a Laya server configured (and if not, exactly why), which host and
//                            declared region, and what GET /health answered.
// POST { action: "probe" }   company / platform admins: also runs ONE fixed, person-free question
//                            ("Is this a test message?") through /v1/systemone so the admin sees real
//                            inference work end to end. The answer is shown as a connectivity check and
//                            is never stored as a decision about anyone.
// Never returns LAYA_API_KEY or the full LAYA_URL — the host name only.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { layaConnectionStatus } from "../_shared/laya-engine-core.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("laya-status", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearer || bearer === (Deno.env.get("SUPABASE_ANON_KEY") || "")) return json({ error: "Authentication required" }, 401);
  const { data: { user }, error: authErr } = await db.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const [{ data: staff, error: staffErr }, { data: roles, error: rolesErr }] = await Promise.all([
    db.rpc("is_tenant_staff", { _uid: user.id }),
    db.from("user_roles").select("role").eq("user_id", user.id),
  ]);
  if (staffErr || rolesErr) return json({ error: "Couldn't check your access." }, 503);
  const roleSet = new Set((roles ?? []).map((r: { role: string }) => r.role));
  if (staff !== true || roleSet.has("auditor")) return json({ error: "Only managers and admins can see the Laya connection." }, 403);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const action = body?.action === "probe" ? "probe" : "status";
  if (action === "probe" && !(roleSet.has("company_admin") || roleSet.has("platform_admin"))) {
    return json({ error: "Only a company admin can run a test decision." }, 403);
  }
  const report = await layaConnectionStatus((k) => Deno.env.get(k), { probe: action === "probe" });
  return json(report);
});
