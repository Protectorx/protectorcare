// Mint a dedicated external-auditor login (any main tenant's company_admin, or platform_admin).
//
// The audited provider's own admin (or PRTCAS) creates a fresh, dedicated auth account scoped to ONE
// tenant, hands the credentials to the auditor conducting the audit, and the auditor signs in to the
// read-only portal. Access is result-gated: it ends when the tenant admin (or PRTCAS) confirms the
// auditor's pass/fail (prtcas_confirm_audit_result) — there is no time window.
//
// This function: verifies the caller is a company_admin (scoped to their OWN tenant) or a platform_admin
// (any tenant), creates the auth user (email + generated password, email pre-confirmed), grants the
// 'auditor' role, and creates an ACTIVE auditor_assignment for the target tenant. Returns the
// credentials ONCE for the admin to hand over.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Ambiguity-free password (no O/0/I/l/1), long enough to be strong; the auditor can't self-serve reset
// without email, so PRTCAS hands this over directly.
function genPassword(): string {
  const upper = "ABCDEFGHJKMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digit = "23456789";
  const sym = "!@#$%^&*";
  const all = upper + lower + digit + sym;
  const pick = (set: string, n: number) =>
    Array.from(crypto.getRandomValues(new Uint32Array(n))).map((r) => set[r % set.length]).join("");
  // Guarantee one of each class, then fill to 16.
  const base = pick(upper, 2) + pick(lower, 2) + pick(digit, 2) + pick(sym, 1) + pick(all, 9);
  // Shuffle deterministically off a fresh random permutation.
  const arr = base.split("");
  const order = crypto.getRandomValues(new Uint32Array(arr.length));
  return arr.map((c, i) => [order[i], c] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // 1. Authenticate the caller and require platform_admin.
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!jwt || jwt === anonKey) return json({ error: "unauthenticated" }, 401);
    const { data: userData, error: userErr } = await supabase.auth.getUser(jwt);
    const callerId = userData?.user?.id;
    if (userErr || !callerId) return json({ error: "unauthenticated" }, 401);

    const { data: callerRoles } = await supabase
      .from("user_roles").select("role").eq("user_id", callerId);
    const roles = (callerRoles || []).map((r: { role: string }) => r.role);
    const isPlatformAdmin = roles.includes("platform_admin");
    const isCompanyAdmin = roles.includes("company_admin");
    if (!isPlatformAdmin && !isCompanyAdmin) {
      return json({ error: "forbidden — company_admin or platform_admin only" }, 403);
    }

    // 2. Validate input.
    const body = await req.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const fullName = String(body.full_name || "").trim();
    let tenantId = String(body.tenant_id || "").trim();
    const password = body.password ? String(body.password) : genPassword();

    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "valid email required" }, 400);
    if (password.length < 12) return json({ error: "password must be at least 12 characters" }, 400);

    // Tenant scoping: a company_admin may only mint for THEIR OWN tenant. A platform_admin may target
    // any tenant. Resolve the caller's tenant server-side — never trust a company_admin's tenant_id.
    const { data: callerProfile } = await supabase
      .from("profiles").select("tenant_id").eq("id", callerId).maybeSingle();
    const callerTenant = callerProfile?.tenant_id || null;
    if (!isPlatformAdmin) {
      if (!callerTenant) return json({ error: "your account has no tenant" }, 403);
      if (tenantId && tenantId !== callerTenant) {
        return json({ error: "you can only create an auditor for your own organisation" }, 403);
      }
      tenantId = callerTenant; // force own tenant
      // SEC6: an organisation whose subscription has ended adds no logins (the platform still may)
      const writable = await checkTenantWritable(supabase, tenantId);
      if (!writable.ok) return json(writable.body, writable.status);
    }
    if (!tenantId) return json({ error: "tenant_id required" }, 400);

    // Target tenant must exist.
    const { data: tenant } = await supabase.from("tenants").select("id, name").eq("id", tenantId).maybeSingle();
    if (!tenant) return json({ error: "target tenant not found" }, 400);

    // 3. Create (or reuse) the auth account. A fresh dedicated account is expected; if the email
    //    already exists we refuse rather than silently attach an assignment to someone else's account.
    const { data: created, error: createErr } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName || email.split("@")[0], account_type: "external_auditor" },
    });
    if (createErr || !created?.user?.id) {
      const msg = String(createErr?.message || "").toLowerCase();
      if (msg.includes("already") || msg.includes("registered") || msg.includes("exists")) {
        return json({ error: "an account with that email already exists — use a fresh auditor email" }, 409);
      }
      return json({ error: `could not create account: ${createErr?.message || "unknown"}` }, 500);
    }
    const auditorId = created.user.id;

    // 4. Set the profile name + grant the 'auditor' role (account identity). handle_new_user() has
    //    already created a tenant-less profiles row; the tenant stamp is granted on portal entry
    //    (auditor_begin_session) and cleared when PRTCAS confirms the result.
    if (fullName) {
      await supabase.from("profiles").update({ full_name: fullName }).eq("id", auditorId);
    }
    await supabase.from("user_roles").insert({ user_id: auditorId, role: "auditor" });

    // 5. Create the ACTIVE assignment (no request step, no expiry — result-gated).
    const { data: assignment, error: aErr } = await supabase
      .from("auditor_assignments")
      .insert({ auditor_user_id: auditorId, tenant_id: tenantId, assigned_by: callerId,
                status: "active", approved_by: callerId, approved_at: new Date().toISOString() })
      .select("id").single();
    if (aErr) {
      // Roll back the auth user so a failed assignment doesn't leave an orphan login.
      await supabase.auth.admin.deleteUser(auditorId).catch(() => {});
      return json({ error: `could not create assignment: ${aErr.message}` }, 500);
    }

    return json({
      ok: true,
      assignment_id: assignment.id,
      auditor_user_id: auditorId,
      tenant_name: tenant.name,
      // Credentials returned ONCE — the admin hands these to the auditor. Not stored anywhere retrievable.
      credentials: { email, password },
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "server_error" }, 500);
  }
});
