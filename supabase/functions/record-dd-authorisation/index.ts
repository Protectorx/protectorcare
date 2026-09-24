import { serveWithSentry } from "../_shared/sentry-edge.ts";
// record-dd-authorisation — record a parent's direct-debit authorisation for
// childcare gap fees. Captures consent metadata (IP, user-agent, timestamp)
// for audit purposes. Bank account details are stored as last4 only — full
// account/routing data lives behind Basiq (basiq_user_id, basiq_account_id).
//
// TODO(CCSS): integrate with Basiq Payments (debit_request) so the auth here
// triggers an actual mandate setup and surfaces the Basiq mandate_id.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  // L6: restrict to the app origin when PUBLIC_SITE_ORIGIN is set (falls back to
  // "*" if unset, so no behaviour change until configured). Mirrors generate-payslip.
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface RequestBody {
  enrolment_id?: string;
  guardian_id?: string;
  account_holder_name: string;
  bsb?: string;
  account_last4?: string;
  basiq_user_id?: string;
  basiq_account_id?: string;
  consent_text_version?: string;
}

function validateBsb(s?: string): boolean {
  if (!s) return true; // optional
  return /^\d{3}-?\d{3}$/.test(s);
}

function validateLast4(s?: string): boolean {
  if (!s) return true;
  return /^\d{4}$/.test(s);
}

serveWithSentry("record-dd-authorisation", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Missing Authorization" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) return jsonResponse({ error: "Unauthenticated" }, 401);
  const userId = userData.user.id;

  const adminClient = createClient(supabaseUrl, serviceKey);
  const { data: tenantId } = await adminClient.rpc("get_user_tenant_id", { _user_id: userId });
  if (!tenantId) return jsonResponse({ error: "No tenant" }, 403);

  let body: RequestBody;
  try { body = await req.json(); } catch { return jsonResponse({ error: "Invalid JSON" }, 400); }

  if (!body.account_holder_name || body.account_holder_name.trim().length < 2) {
    return jsonResponse({ error: "account_holder_name required" }, 400);
  }
  if (!body.enrolment_id && !body.guardian_id) {
    return jsonResponse({ error: "enrolment_id or guardian_id required" }, 400);
  }
  if (!validateBsb(body.bsb)) return jsonResponse({ error: "Invalid BSB format" }, 400);
  if (!validateLast4(body.account_last4)) return jsonResponse({ error: "account_last4 must be 4 digits" }, 400);

  const { data: isManager } = await adminClient.rpc("is_childcare_manager", { _user_id: userId });
  if (!isManager) return jsonResponse({ error: "Not authorised" }, 403);

  if (body.enrolment_id) {
    const { data: enrolment } = await adminClient
      .from("childcare_enrolments")
      .select("id")
      .eq("id", body.enrolment_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!enrolment) return jsonResponse({ error: "Enrolment not found" }, 404);
  }
  if (body.guardian_id) {
    const { data: guardian } = await adminClient
      .from("childcare_guardians")
      .select("id")
      .eq("id", body.guardian_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!guardian) return jsonResponse({ error: "Guardian not found" }, 404);
  }

  // Capture consent metadata
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const userAgent = req.headers.get("user-agent") || null;

  const { data: inserted, error: insErr } = await adminClient
    .from("childcare_parent_dd_authorisations")
    .insert({
      tenant_id: tenantId,
      enrolment_id: body.enrolment_id ?? null,
      guardian_id: body.guardian_id ?? null,
      account_holder_name: body.account_holder_name.trim(),
      bsb: body.bsb ?? null,
      account_last4: body.account_last4 ?? null,
      basiq_user_id: body.basiq_user_id ?? null,
      basiq_account_id: body.basiq_account_id ?? null,
      authorised_ip: ip,
      authorised_user_agent: userAgent,
      status: "active",
    })
    .select("id, authorised_at")
    .single();

  if (insErr) return jsonResponse({ error: insErr.message }, 500);

  await adminClient.from("system_events").insert({
    tenant_id: tenantId,
    event_name: "childcare_dd_authorisation_recorded",
    source_module: "childcare",
    source_user_id: userId,
    payload: {
      authorisation_id: inserted!.id,
      enrolment_id: body.enrolment_id,
      guardian_id: body.guardian_id,
      consent_text_version: body.consent_text_version ?? "v1",
    },
  });

  // NOTE: We have only RECORDED the parent's authorisation consent. No Basiq
  // mandate has been created and no money can be debited yet — that integration
  // is not built. The explicit debit_active/basiq_mandate_id fields below make
  // it impossible to misread this `ok` as "direct debit is now live".
  return jsonResponse({
    ok: true,
    authorisation_id: inserted!.id,
    authorised_at: inserted!.authorised_at,
    state: "consent_recorded_only",
    debit_active: false,
    basiq_mandate_id: null,
    integration_status_key: "basiq",
    message:
      "Authorisation consent recorded for audit only. No direct debit mandate has been created and no payments will be taken — Basiq debit processing is not enabled yet. See Settings → Integrations Status.",
  });
});
