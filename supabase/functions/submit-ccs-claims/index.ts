import { serveWithSentry } from "../_shared/sentry-edge.ts";
// submit-ccs-claims — submit pending CCS session reports to CCSS.
//
// Mirrors submit-proda-claims structure: per-tenant credentials, JWT auth,
// audit logging, system_events emission. The actual CCSS B2G payload + endpoint
// are stubbed (see TODO(CCSS)) — the tenant credential lookup, decryption via
// Vault, and queue lifecycle are real.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

interface QueueRow {
  id: string;
  tenant_id: string;
  centre_id: string;
  booking_id: string;
  enrolment_id: string;
  week_start: string;
  hours_attended: number;
  hourly_fee_cents: number;
  ccs_percent: number;
  ccs_subsidy_cents: number;
  parent_gap_cents: number;
  retry_count: number;
}

interface CredRow {
  id: string;
  environment: "test" | "prod";
  software_id: string;
  client_id: string;
  status: string;
  key_expiry: string | null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serveWithSentry("submit-ccs-claims", async (req) => {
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

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    /* empty body */
  }
  const statusCheck = body.status_check === true;

  const adminClient = createClient(supabaseUrl, serviceKey);

  const { data: tenantId } = await adminClient.rpc("get_user_tenant_id", { _user_id: userId });
  if (!tenantId) return jsonResponse({ error: "No tenant" }, 403);
  if (await callerIsAuditor(adminClient, userId)) return jsonResponse(AUDITOR_READ_ONLY_ERROR, 403);

  // ── Find the active prod CCSS credential for this tenant.
  const { data: credData, error: credErr } = await adminClient
    .from("tenant_ccss_credentials")
    .select("id, environment, software_id, client_id, status, key_expiry")
    .eq("tenant_id", tenantId)
    .eq("environment", "prod")
    .in("status", ["active", "expired", "revoked"])
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (credErr) return jsonResponse({ error: credErr.message }, 500);

  if (!credData) {
    return jsonResponse({
      error: "no_ccss_credential",
      message: "No CCSS credential configured. Set one up in Admin → Childcare → CCSS Setup.",
      integration_status_key: "ccss",
    }, 412);
  }
  const cred = credData as CredRow;
  if (cred.status !== "active") {
    return jsonResponse({
      error: `credential_${cred.status}`,
      message: cred.status === "revoked"
        ? "CCSS credential has been revoked. Generate a new key pair and re-register with CCSS."
        : "CCSS signing key has expired. Rotate it from Admin → Childcare → CCSS Setup.",
      credential_id: cred.id,
      integration_status_key: "ccss",
    }, 412);
  }

  if (statusCheck) {
    return jsonResponse(
      {
        ok: false,
        blocked: true,
        error: "vendor_registration_required",
        message:
          "CCSS live submission requires Services Australia vendor registration. Your claims remain queued and will be submitted manually until this is complete. See Settings → Integrations Status for current status.",
        integration_status_key: "ccss",
      },
      412,
    );
  }

  // ── Pull pending claims.
  const { data: queueData, error: queueErr } = await adminClient
    .from("childcare_ccs_claim_queue")
    .select("id, tenant_id, centre_id, booking_id, enrolment_id, week_start, hours_attended, hourly_fee_cents, ccs_percent, ccs_subsidy_cents, parent_gap_cents, retry_count")
    .eq("tenant_id", tenantId)
    .eq("status", "pending")
    .limit(500);
  if (queueErr) return jsonResponse({ error: queueErr.message }, 500);
  const rows = (queueData ?? []) as QueueRow[];

  if (rows.length === 0) {
    return jsonResponse({ ok: true, claim_count: 0, submitted_count: 0 });
  }

  // ── Decrypt private key (proves the secret pipeline works; signature impl is TODO).
  const { data: pem } = await adminClient.rpc("ccss_get_decrypted_private_key", {
    _credential_id: cred.id,
  });
  if (!pem) {
    return jsonResponse({ error: "key_decrypt_failed", message: "Could not access CCSS private key" }, 502);
  }

  const requestId = crypto.randomUUID();

  // ── Live CCSS submission requires Services Australia vendor registration.
  // Queue stays "pending" so it can be submitted by ops or replayed once
  // the live integration is wired. See Settings → Integrations Status (key: "ccss").
  await adminClient.from("system_events").insert({
    tenant_id: tenantId,
    event_name: "ccs_submission_blocked_vendor_registration",
    source_module: "childcare",
    source_user_id: userId,
    payload: {
      claim_count: rows.length,
      request_id: requestId,
    },
  });

  await adminClient
    .from("tenant_ccss_credentials")
    .update({ last_authenticated_at: new Date().toISOString() })
    .eq("id", cred.id);

  return jsonResponse(
    {
      ok: false,
      error: "vendor_registration_required",
      message:
        "CCSS live submission requires Services Australia vendor registration. Your claims remain queued and will be submitted manually until this is complete. See Settings → Integrations Status for current status.",
      integration_status_key: "ccss",
      claim_count: rows.length,
      submitted_count: 0,
      request_id: requestId,
    },
    412,
  );
});
