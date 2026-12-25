// Admin-triggered entity member invite. Given an ACTIVE business_entities row and an email, creates/links
// a Supabase auth account, emails the set-password invite, links the user to the entity via
// business_entity_members, and grants the portal role through grant_entity_member_access():
//   * PM / SC firm members, and applicants still onboarding → "partner" (the entity portal, /entity);
//   * the owner/admin of an APPROVED care-provider subcontractor (BR-1) → linked to its NDIS provider, so
//     "provider" (its PRTCAS-managed space at /provider-portal) — never "partner" (E2E bug #2).
// Members are intentionally left tenant-less (no profiles.tenant_id) for RLS isolation — their only data
// window is the scoped definer RPCs.
//
// Caller MUST be company_admin / platform_admin in the SAME tenant that owns the entity.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { appUrlOrResponse } from "../_shared/app-url.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ADMIN_ROLES = ["company_admin", "platform_admin"];

Deno.serve(async (req) => {
  const json = (status: number, obj: unknown) =>
    new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // 1. Identify the caller from their JWT.
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!jwt || jwt === anonKey) return json(401, { error: "Not authenticated" });

    const { data: userData } = await admin.auth.getUser(jwt);
    const callerId = userData?.user?.id;
    if (!callerId) return json(401, { error: "Not authenticated" });

    // 2. Caller must be an admin in a tenant.
    const { data: roleRows } = await admin.from("user_roles").select("role").eq("user_id", callerId);
    const callerRoles = (roleRows || []).map((r: any) => r.role);
    if (!callerRoles.some((r: string) => ADMIN_ROLES.includes(r))) return json(403, { error: "Not authorised" });
    const { data: callerProfile } = await admin.from("profiles").select("tenant_id").eq("id", callerId).maybeSingle();
    const callerTenant = callerProfile?.tenant_id;
    if (!callerTenant) return json(403, { error: "No tenant for caller" });
    // SEC6: not while the organisation's subscription has ended (read-only or closed)
    const writable = await checkTenantWritable(admin, callerTenant);
    if (!writable.ok) return json(writable.status, writable.body);

    // 3. Validate input + entity (must be active and in the caller's tenant).
    const body = await req.json().catch(() => ({} as any));
    const entityId: string | undefined = body?.entity_id;
    const email = String(body?.email || "").trim().toLowerCase();
    const fullName = body?.full_name ? String(body.full_name).trim() : null;
    const requestedRole = body?.role ? String(body.role).trim().slice(0, 40) : null;
    if (!entityId) return json(400, { error: "entity_id required" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "valid email required" });

    const { data: entity } = await admin.from("business_entities")
      .select("id, tenant_id, status, legal_name, trading_name").eq("id", entityId).maybeSingle();
    if (!entity || entity.tenant_id !== callerTenant) return json(404, { error: "Entity not found" });
    if (entity.status !== "active") return json(400, { error: "Entity must be active before inviting members" });

    // 4. Invite (or find existing) auth account.
    let invitedId: string | null = null;
    let invited = false;
    // The set-password link returns to the app (APP_URL; no fallback: board task CFG2). Checked before anything is
    // created or sent.
    const app = appUrlOrResponse(corsHeaders);
    if (app instanceof Response) return app;
    const redirectTo = `${app}/reset-password`;
    const { data: inv, error: invErr } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
    let inviteFailure = "";
    if (!invErr && inv?.user?.id) { invitedId = inv.user.id; invited = true; }
    else {
      inviteFailure = invErr?.message ?? "";
      console.error("invite-entity-member: inviteUserByEmail failed", email, inviteFailure);
      const perPage = 1000;
      for (let page = 1; page <= 50 && !invitedId; page++) {
        const { data: list } = await admin.auth.admin.listUsers({ page, perPage });
        const users = list?.users ?? [];
        const existing = users.find((x: any) => (x.email || "").toLowerCase() === email);
        if (existing?.id) { invitedId = existing.id; break; }
        if (users.length < perPage) break;
      }
    }
    if (!invitedId) {
      return json(400, {
        error: "invite_failed",
        detail: inviteFailure
          ? `Supabase Auth could not invite ${email}: ${inviteFailure}`
          : `Could not invite or locate an account for ${email}`,
      });
    }

    // 5. Provision: link to entity, then the portal role for this kind of entity. Keep tenant-less (firewall).
    // A re-invite (e.g. to resend the set-password email) keeps the member's existing role unless a role was
    // asked for: the admin screen sends none, and overwriting it with "member" demoted an approved
    // subcontractor's owner/admin, which cut them off its PRTCAS space (owners/admins only).
    const { data: existingMember, error: existingErr } = await admin.from("business_entity_members")
      .select("role").eq("entity_id", entityId).eq("user_id", invitedId).maybeSingle();
    if (existingErr) return json(500, { error: "Could not read the entity's existing members", detail: existingErr.message });
    const memberRole = requestedRole ?? existingMember?.role ?? "member";
    const { error: memErr } = await admin.from("business_entity_members")
      .upsert({ entity_id: entityId, user_id: invitedId, role: memberRole, active: true }, { onConflict: "entity_id,user_id" });
    if (memErr) return json(500, { error: "Could not link member" });
    const { data: portal, error: roleErr } = await admin.rpc("grant_entity_member_access", { _entity_id: entityId, _user_id: invitedId });
    if (roleErr) {
      console.error("invite-entity-member: grant_entity_member_access failed", roleErr.message);
      return json(500, {
        error: "access_not_granted",
        detail: `${email} was ${invited ? "invited" : "found"} and linked to the entity, but their portal access could not be set up (${roleErr.message}). Send the invite again.`,
      });
    }
    if (fullName) {
      await admin.from("profiles").update({ full_name: fullName, updated_at: new Date().toISOString() }).eq("id", invitedId);
    }

    return json(200, { ok: true, user_id: invitedId, email, invited, portal });
  } catch (_err) {
    return json(500, { error: "Internal server error" });
  }
});
