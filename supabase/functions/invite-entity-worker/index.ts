// Delegated worker invite — a subcontractor's OWNER invites their own workers, no PRTCAS approval.
// Provider owners add support workers (employees linked to the provider); PM/SC owners add scoped
// portal workers (business_entity_members). Caller must be an active owner/admin of an ACTIVE entity.
// An invite only ever adds a worker: an optional `role` must be the entity type's worker role; 'owner' and
// 'admin' are refused with 403 (_shared/entity-worker-role.ts, gap NEW-firms-25).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { invokeInternalFunction } from "../_shared/service-auth.ts";
import { checkWorkerInviteRole } from "../_shared/entity-worker-role.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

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
    if (!entityId) return json(400, { error: "entity_id required" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "valid email required" });

    const { data: mem } = await admin.from("business_entity_members").select("role")
      .eq("entity_id", entityId).eq("user_id", callerId).eq("active", true).maybeSingle();
    if (!mem || !["owner", "admin"].includes(mem.role)) return json(403, { error: "Only the business owner can add workers" });

    const { data: entity } = await admin.from("business_entities")
      .select("id, tenant_id, entity_type, onboarding_status, provider_id, own_tenant_id, space_activated_at, exited_at, trading_name, legal_name").eq("id", entityId).maybeSingle();
    if (!entity) return json(404, { error: "Entity not found" });
    if (entity.onboarding_status !== "active") return json(400, { error: "Your business must be approved before adding workers" });
    // NEW-firms-25: the caller's `role` is allow-listed (_shared/entity-worker-role.ts). An invite adds a worker,
    // never an owner or admin. Checked before any account is created or any email is sent.
    const roleCheck = checkWorkerInviteRole(body?.role, entity.entity_type as string);
    if (roleCheck.ok === false) return json(roleCheck.status, { error: roleCheck.error });
    const workerRole = roleCheck.role;
    // Legacy: workers belong to the subcontractor's OWN workspace tenant. BR-1 space (owner decision 2): no tenant —
    // the worker is a PRTCAS-held employee partitioned to this subcontractor (_provision_entity_worker space branch).
    const workspaceTenant = entity.own_tenant_id as string | null;
    const isSpace = entity.entity_type === "provider" && !workspaceTenant && !!entity.space_activated_at && !entity.exited_at;
    // SEC6: a workspace whose subscription has ended adds no workers (a PRTCAS space has no organisation of its own)
    const writable = await checkTenantWritable(admin, workspaceTenant);
    if (!writable.ok) return json(writable.status, writable.body);

    // 3. Invite / find the worker's auth account
    let uid: string | null = null;
    let invited = false;
    // The set-password and accept links go to the app (APP_URL; no fallback: board task CFG2). Checked before
    // anything is created or sent.
    const app = appUrlOrResponse(corsHeaders);
    if (app instanceof Response) return app;
    const redirectTo = `${app}/reset-password`;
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

    // F1 (Care Sentinel 2026-07-23) — consent handshake. A brand-new account (invited=true) was created
    // BY this invite, so account creation is the consent → provision immediately. An EXISTING account is
    // never grafted: it gets a pending invitation and must accept before any role/membership/tenant change.
    if (invited) {
      const { data: kind, error: provErr } = await admin.rpc("_provision_entity_worker", {
        _entity_id: entityId, _user_id: uid, _full_name: fullName, _email: email, _worker_role: workerRole,
      });
      if (provErr) {
        const m = provErr.message || "";
        const msg = m.includes("provider_not_linked") ? "Provider record not linked yet — contact ProtectorCare"
          : m.includes("workspace_not_ready") ? "Your workspace isn't ready yet — contact ProtectorCare"
          : "Could not add worker";
        return json(400, { error: msg });
      }
      return json(200, { ok: true, worker_kind: kind, email, pending: false });
    }

    // Existing account → pending invitation (one live invite per entity+email). No roles/membership/
    // tenant change happens until the invitee accepts via accept_entity_worker_invitation.
    if (!workspaceTenant && !isSpace) return json(400, { error: "Your workspace isn't ready yet — contact ProtectorCare" });
    const { data: existingInv } = await admin.from("entity_worker_invitations").select("id")
      .eq("entity_id", entityId).eq("email", email).eq("status", "pending").maybeSingle();
    let invId = existingInv?.id as string | undefined;
    if (!existingInv) {
      const { data: newInv, error: invErr } = await admin.from("entity_worker_invitations").insert({
        entity_id: entityId, workspace_tenant_id: workspaceTenant, email, full_name: fullName,   // null for a space
        worker_role: workerRole, invitee_user_id: uid, invited_by: callerId,
      }).select("id").maybeSingle();
      if (invErr) return json(500, { error: "Could not send invitation", detail: invErr.message });
      invId = newInv?.id;
    }
    // Email so a tenant-less invitee (who never sees the in-app banner) can accept via a link. The
    // invitation stands without it, but the caller is told truthfully whether the email was queued.
    let emailQueued = false;
    let emailError: string | null = null;
    if (invId) {
      const bizName = (entity.trading_name || entity.legal_name || "A business") as string;
      // The only role an invite can carry is the entity type's worker role, so the label follows the type.
      const roleLabel = entity.entity_type === "provider" ? "support worker"
        : entity.entity_type === "plan_management" ? "plan-management worker" : "support-coordination worker";
      const res = await invokeInternalFunction<{ queued?: boolean; already_sent?: boolean; reason?: string }>(admin, "send-transactional-email", {
        templateName: "entity-worker-invitation", recipientEmail: email,
        idempotencyKey: `entity-worker-invite-${invId}`,
        templateData: { business_name: bizName, role_label: roleLabel, accept_url: `${app}/accept-invite/${invId}` },
      });
      // Re-inviting reuses the invitation id (same idempotency key): an email already sent for it counts.
      emailQueued = res.ok && (res.data?.queued === true || res.data?.already_sent === true);
      if (!emailQueued) {
        emailError = res.error ?? (res.data?.reason ? `email not queued: ${res.data.reason}` : "email not queued");
        console.error("[invite-entity-worker] invitation email not queued", emailError);
      }
    }
    // Generic response either way — never leak whether the email already had an account (enumeration oracle).
    return json(200, { ok: true, email, pending: true, email_queued: emailQueued, email_error: emailError });
  } catch (err) {
    console.error("[invite-entity-worker] fatal", (err as Error).message);
    return json(500, { error: "Internal server error" });
  }
});
