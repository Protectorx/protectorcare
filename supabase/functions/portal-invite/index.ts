import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

// Staff-triggered invite for a family-portal user. Given an existing
// family_portal_users record, creates (or links) a Supabase auth account via the
// admin API, sends the set-password invite email, grants the 'family' role,
// provisions a profile scoped to the client's tenant, and activates the record.
//
// Caller MUST be staff (manager / company_admin / platform_admin) in the same
// tenant as the record.

const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://protectorcare.com.au")
  .split(",").map((s) => s.trim()).filter(Boolean);

function buildCors(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? "";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

const STAFF_ROLES = ["manager", "company_admin", "platform_admin"];

serveWithSentry("portal-invite", async (req: Request) => {
  const corsHeaders = buildCors(req.headers.get("origin"));
  const json = (status: number, obj: unknown) =>
    new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // 1. Identify the caller from their JWT (ignore the anon/publishable key).
  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!jwt || jwt === anonKey) return json(401, { error: "Not authenticated" });

  const { data: userData } = await admin.auth.getUser(jwt);
  const callerId = userData?.user?.id;
  if (!callerId) return json(401, { error: "Not authenticated" });

  // 2. Caller must be staff in a tenant.
  const { data: roleRows } = await admin.from("user_roles").select("role").eq("user_id", callerId);
  const callerRoles = (roleRows || []).map((r: any) => r.role);
  if (!callerRoles.some((r: string) => STAFF_ROLES.includes(r))) {
    return json(403, { error: "Not authorised" });
  }
  const { data: callerProfile } = await admin.from("profiles").select("tenant_id").eq("id", callerId).maybeSingle();
  const callerTenant = callerProfile?.tenant_id;
  if (!callerTenant) return json(403, { error: "No tenant for caller" });

  // 3. Load the record to invite; must be in the caller's tenant.
  const body = await req.json().catch(() => ({} as any));
  const recordId: string | undefined = body?.record_id;
  if (!recordId) return json(400, { error: "record_id required" });

  const { data: fpu } = await admin
    .from("family_portal_users")
    .select("id, tenant_id, client_id, email, name, user_id")
    .eq("id", recordId).maybeSingle();
  if (!fpu || fpu.tenant_id !== callerTenant) return json(404, { error: "Record not found" });
  if (!fpu.email) return json(400, { error: "Record has no email" });

  // 4. Invite (or find existing) auth account.
  let invitedId: string | null = fpu.user_id ?? null;
  let invited = false;
  if (!invitedId) {
    const redirectTo = (Deno.env.get("APP_URL") ?? "https://protectorcare.com.au") + "/reset-password";
    const { data: inv, error: invErr } = await admin.auth.admin.inviteUserByEmail(fpu.email, { redirectTo });
    if (!invErr && inv?.user?.id) {
      invitedId = inv.user.id;
      invited = true;
    } else {
      // Already has an account — link to it (small user base; listUsers is paginated).
      const { data: list } = await admin.auth.admin.listUsers();
      const existing = list?.users?.find((x: any) => (x.email || "").toLowerCase() === fpu.email.toLowerCase());
      if (existing?.id) invitedId = existing.id;
    }
  }
  if (!invitedId) return json(400, { error: "Could not invite or locate an account for this email" });

  // 5. Provision: activate record + link, grant family role, profile in client's tenant.
  await admin.from("family_portal_users")
    .update({ user_id: invitedId, is_active: true, verified_at: new Date().toISOString() })
    .eq("id", fpu.id);
  // Grant the family role now so the post-login redirect already knows to send
  // them to /family (claim_family_access on first portal load is the safety net).
  await admin.from("user_roles").upsert({ user_id: invitedId, role: "family" }, { onConflict: "user_id,role", ignoreDuplicates: true });
  // Set the profile tenant if the row already exists (auth trigger creates it on
  // invite). If it doesn't yet, claim_family_access provisions it on login.
  await admin.from("profiles")
    .update({ tenant_id: fpu.tenant_id, full_name: fpu.name, updated_at: new Date().toISOString() })
    .eq("id", invitedId);

  return json(200, { ok: true, user_id: invitedId, email: fpu.email, invited });
});
