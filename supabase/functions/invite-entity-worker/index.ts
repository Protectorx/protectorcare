// Delegated worker invite — a subcontractor's OWNER invites their own workers, no PRTCAS approval.
// Provider owners add support workers (employees linked to the provider); PM/SC owners add scoped
// portal workers (business_entity_members). Caller must be an active owner/admin of an ACTIVE entity.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  const json = (status: number, obj: unknown) =>
    new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // 1. Caller from JWT
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!jwt || jwt === anonKey) return json(401, { error: "Not authenticated" });
    const { data: userData } = await admin.auth.getUser(jwt);
    const callerId = userData?.user?.id;
    if (!callerId) return json(401, { error: "Not authenticated" });

    // 2. Validate input + entity + caller is an owner/admin of it
    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const entityId = body?.entity_id as string | undefined;
    const email = String(body?.email || "").trim().toLowerCase();
    const fullName = body?.full_name ? String(body.full_name).trim() : null;
    const workerRole = body?.role ? String(body.role).trim().slice(0, 40) : null;
    if (!entityId) return json(400, { error: "entity_id required" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "valid email required" });

    const { data: mem } = await admin.from("business_entity_members").select("role")
      .eq("entity_id", entityId).eq("user_id", callerId).eq("active", true).maybeSingle();
    if (!mem || !["owner", "admin"].includes(mem.role)) return json(403, { error: "Only the business owner can add workers" });

    const { data: entity } = await admin.from("business_entities")
      .select("id, tenant_id, entity_type, onboarding_status, provider_id, own_tenant_id").eq("id", entityId).maybeSingle();
    if (!entity) return json(404, { error: "Entity not found" });
    if (entity.onboarding_status !== "active") return json(400, { error: "Your business must be approved before adding workers" });
    // Workers belong to the subcontractor's OWN workspace tenant (minted on approval), not the umbrella.
    const workspaceTenant = entity.own_tenant_id as string | null;

    // 3. Invite / find the worker's auth account
    let uid: string | null = null;
    let invited = false;
    const redirectTo = (Deno.env.get("APP_URL") ?? "https://prtcas.com.au") + "/reset-password";
    const { data: inv } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
    if (inv?.user?.id) { uid = inv.user.id; invited = true; }
    if (!uid) {
      const perPage = 1000;
      for (let page = 1; page <= 50 && !uid; page++) {
        const { data: list } = await admin.auth.admin.listUsers({ page, perPage });
        const existing = (list?.users ?? []).find((x: { email?: string }) => (x.email || "").toLowerCase() === email);
        if (existing?.id) { uid = existing.id; break; }
        if ((list?.users?.length ?? 0) < perPage) break;
      }
    }
    if (!uid) return json(400, { error: "Could not invite or locate an account for this email" });

    // F1 (Care Sentinel 2026-07-23): an existing account may only be auto-attached if it is genuinely
    // unclaimed. Never graft a participant/family-portal account, or a user who already holds a role or
    // another entity's membership, onto this business — that needs the person's own consent, not a
    // unilateral owner invite. Fresh invites (invited=true) are new accounts and always safe.
    if (!invited) {
      const [{ data: roleRows }, { data: fpu }, { data: otherMem }] = await Promise.all([
        admin.from("user_roles").select("role").eq("user_id", uid),
        admin.from("family_portal_users").select("id").eq("user_id", uid).limit(1),
        admin.from("business_entity_members").select("entity_id").eq("user_id", uid).neq("entity_id", entityId).limit(1),
      ]);
      if ((roleRows?.length ?? 0) > 0 || (fpu?.length ?? 0) > 0 || (otherMem?.length ?? 0) > 0) {
        return json(409, { error: "This email is already registered to another account and can't be added automatically. Contact ProtectorCare to link an existing worker." });
      }
    }

    let workerKind: "employee" | "member";
    if (entity.entity_type === "provider") {
      if (!entity.provider_id) return json(400, { error: "Provider record not linked yet — contact ProtectorCare" });
      if (!workspaceTenant) return json(400, { error: "Your workspace isn't ready yet — contact ProtectorCare" });
      workerKind = "employee";
      const { data: existingEmp } = await admin.from("employees").select("id")
        .eq("tenant_id", workspaceTenant).eq("email", email).is("deleted_at", null).maybeSingle();
      if (existingEmp) {
        await admin.from("employees").update({ provider_id: entity.provider_id, user_id: uid, is_active: true }).eq("id", existingEmp.id);
      } else {
        const { error: empErr } = await admin.from("employees").insert({
          tenant_id: workspaceTenant, provider_id: entity.provider_id, user_id: uid,
          full_name: fullName || email, email, department: "Support worker", is_active: true, // onboarding_status defaults to 'not_started'
        });
        if (empErr) return json(500, { error: "Could not add worker", detail: empErr.message });
      }
      await admin.from("user_roles").upsert({ user_id: uid, role: "employee" }, { onConflict: "user_id,role", ignoreDuplicates: true });
      // Place the worker in the subcontractor's workspace so their worker portal resolves there.
      await admin.from("profiles").update({ tenant_id: workspaceTenant }).eq("id", uid).is("tenant_id", null);
      // First-class business_entity member (role provider_worker) — participant visibility + care
      // delivery via the entity RPCs, unified with PM/SC workers. Sensitive authorities (family
      // approval, PM invoice decisions) are owner/admin-only, so this grants no business decisions.
      await admin.from("business_entity_members").upsert({ entity_id: entityId, user_id: uid, role: "provider_worker", active: true }, { onConflict: "entity_id,user_id" });
    } else {
      workerKind = "member";
      if (!workspaceTenant) return json(400, { error: "Your workspace isn't ready yet — contact ProtectorCare" });
      const role = workerRole || (entity.entity_type === "plan_management" ? "pm_worker" : "sc_worker");
      // 1. Business-entity member — scoped access to the engaged participants via the entity RPCs.
      const { error: memErr } = await admin.from("business_entity_members")
        .upsert({ entity_id: entityId, user_id: uid, role, active: true }, { onConflict: "entity_id,user_id" });
      if (memErr) return json(500, { error: "Could not add worker", detail: memErr.message });
      await admin.from("user_roles").upsert({ user_id: uid, role: "partner" }, { onConflict: "user_id,role", ignoreDuplicates: true });
      // 2. Staff of the subcontractor's OWN workspace tenant — mirrors provider workers, so PM/SC teams
      //    live inside the business (HR, worker portal, own-tenant app access), not as tenant-less members.
      const { data: existingEmp } = await admin.from("employees").select("id")
        .eq("tenant_id", workspaceTenant).eq("email", email).is("deleted_at", null).maybeSingle();
      if (existingEmp) {
        await admin.from("employees").update({ user_id: uid, is_active: true }).eq("id", existingEmp.id);
      } else {
        const { error: empErr } = await admin.from("employees").insert({
          tenant_id: workspaceTenant, user_id: uid, full_name: fullName || email, email,
          department: entity.entity_type === "plan_management" ? "Plan management" : "Support coordination", is_active: true,
        });
        if (empErr) return json(500, { error: "Could not add worker", detail: empErr.message });
      }
      await admin.from("user_roles").upsert({ user_id: uid, role: "employee" }, { onConflict: "user_id,role", ignoreDuplicates: true });
      await admin.from("profiles").update({ tenant_id: workspaceTenant }).eq("id", uid).is("tenant_id", null);
    }
    if (fullName) await admin.from("profiles").update({ full_name: fullName, updated_at: new Date().toISOString() }).eq("id", uid);

    // Generic response — never leak whether the email already had an account (enumeration oracle).
    return json(200, { ok: true, worker_kind: workerKind, email });
  } catch (err) {
    console.error("[invite-entity-worker] fatal", (err as Error).message);
    return json(500, { error: "Internal server error" });
  }
});
