// Staff-triggered portal invite. Given an existing record (a family_portal_users
// row for kind="family", or a clients row for kind="client"), creates/links a
// Supabase auth account via the admin API, emails the set-password invite, grants
// the matching portal role, and (family) activates the record. Portal users are
// intentionally left tenant-less (no profiles.tenant_id) for RLS isolation.
//
// Caller MUST be staff (manager / company_admin / platform_admin) in the same
// tenant as the record.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { appUrlOrResponse } from "../_shared/app-url.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const STAFF_ROLES = ["manager", "company_admin", "platform_admin"];
const CONFIG: Record<string, { table: string; role: string; restore: string }> = {
  // `restore`: the columns step 5 changes besides user_id, read first so a refused role grant can put
  // the record back exactly as it was.
  family: { table: "family_portal_users", role: "family", restore: "is_active, verified_at" },
  client: { table: "clients", role: "client", restore: "portal_access_removed_at" },
};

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

    // 2. Caller must be staff in a tenant.
    const { data: roleRows } = await admin.from("user_roles").select("role").eq("user_id", callerId);
    const callerRoles = (roleRows || []).map((r: any) => r.role);
    if (!callerRoles.some((r: string) => STAFF_ROLES.includes(r))) return json(403, { error: "Not authorised" });
    const { data: callerProfile } = await admin.from("profiles").select("tenant_id").eq("id", callerId).maybeSingle();
    const callerTenant = callerProfile?.tenant_id;
    if (!callerTenant) return json(403, { error: "No tenant for caller" });
    // SEC6: not while the organisation's subscription has ended (read-only or closed)
    const writable = await checkTenantWritable(admin, callerTenant);
    if (!writable.ok) return json(writable.status, writable.body);

    // 3. Load the record (family record or client record) in the caller's tenant.
    const body = await req.json().catch(() => ({} as any));
    const kind = body?.kind === "client" ? "client" : "family";
    const cfg = CONFIG[kind];
    const recordId: string | undefined = body?.record_id;
    if (!recordId) return json(400, { error: "record_id required" });

    const { data: rec } = await admin.from(cfg.table)
      .select(`id, tenant_id, email, name, user_id, ${cfg.restore}`)
      .eq("id", recordId).maybeSingle();
    if (!rec || rec.tenant_id !== callerTenant) return json(404, { error: "Record not found" });
    if (!rec.email) return json(400, { error: "Record has no email" });

    // 4. Invite (or find existing) auth account.
    let invitedId: string | null = rec.user_id ?? null;
    let invited = false;
    let inviteFailure = "";
    if (!invitedId) {
      // The set-password link returns to the app (APP_URL; no fallback: board task CFG2). Checked before the invite.
      const app = appUrlOrResponse(corsHeaders);
      if (app instanceof Response) return app;
      const redirectTo = `${app}/reset-password`;
      const { data: inv, error: invErr } = await admin.auth.admin.inviteUserByEmail(rec.email, { redirectTo });
      if (!invErr && inv?.user?.id) { invitedId = inv.user.id; invited = true; }
      else {
        inviteFailure = invErr?.message ?? "";
        console.error("portal-invite: inviteUserByEmail failed", rec.email, inviteFailure);
        // Invite failed (usually: email already registered). listUsers has no
        // server-side email filter, so page through (bounded) to find the id
        // instead of only checking the default first page.
        const target = rec.email.toLowerCase();
        const perPage = 1000;
        for (let page = 1; page <= 50 && !invitedId; page++) {
          const { data: list } = await admin.auth.admin.listUsers({ page, perPage });
          const users = list?.users ?? [];
          const existing = users.find((x: any) => (x.email || "").toLowerCase() === target);
          if (existing?.id) { invitedId = existing.id; break; }
          if (users.length < perPage) break;
        }
      }
    }
    if (!invitedId) {
      return json(400, {
        error: "invite_failed",
        detail: inviteFailure
          ? `Supabase Auth could not invite ${rec.email}: ${inviteFailure}`
          : `Could not invite or locate an account for ${rec.email}`,
      });
    }

    // 5. Provision: link, grant role. Family records also activate.
    const update: Record<string, unknown> = { user_id: invitedId };
    if (kind === "family") { update.is_active = true; update.verified_at = new Date().toISOString(); }
    // A client whose portal access was removed (Portals → Remove) is linked again only by a new invite.
    if (kind === "client") update.portal_access_removed_at = null;
    const { error: linkErr } = await admin.from(cfg.table).update(update).eq("id", rec.id);
    if (linkErr) return json(500, { error: `The account was invited but could not be linked to the record: ${linkErr.message}` });
    // The role grant can be refused (20261029130000: an auditor login is read-only for good and can hold
    // no other role). This error used to be ignored, so an auditor's email got "invite sent" and a record
    // linked to — and readable by — the auditor login. Check it, and on a refusal put the record back.
    const { error: roleErr } = await admin.from("user_roles")
      .upsert({ user_id: invitedId, role: cfg.role }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });
    if (roleErr) {
      const roleMsg = roleErr.message || "unknown error";
      console.error("portal-invite: role grant failed", cfg.role, roleMsg);
      const restore: Record<string, unknown> = { user_id: rec.user_id ?? null };
      for (const col of cfg.restore.split(",").map((c) => c.trim())) restore[col] = (rec as Record<string, unknown>)[col] ?? null;
      const { error: undoErr } = await admin.from(cfg.table).update(restore).eq("id", rec.id);
      if (undoErr) console.error("portal-invite: could not undo the record link", undoErr.message);
      const undone = undoErr
        ? ` The record is still linked to that login (undoing the link failed: ${undoErr.message}) — it needs to be unlinked by hand.`
        : " The record was left as it was.";
      if (roleMsg.split(":")[0].trim() === "auditor_login_cannot_hold_role") {
        return json(409, {
          error: "auditor_login_cannot_hold_role",
          detail: `${rec.email} belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address.${undone}`,
        });
      }
      return json(500, {
        error: "role_not_granted",
        detail: `${rec.email} was ${invited ? "invited" : "found"}, but their portal access could not be set up (${roleMsg}).${undone}`,
      });
    }
    // Do NOT set profiles.tenant_id for portal users. Migration 20260630000200
    // deliberately keeps portal users tenant-less: a profile tenant would make
    // them satisfy broad tenant-scoped RLS and read ALL of the tenant's data.
    // Their tenant is resolved on demand via portal_user_tenant(). Only set the
    // display name.
    await admin.from("profiles")
      .update({ full_name: rec.name, updated_at: new Date().toISOString() })
      .eq("id", invitedId);

    return json(200, { ok: true, user_id: invitedId, email: rec.email, kind, invited });
  } catch (_err) {
    return json(500, { error: "Internal server error" });
  }
});
