import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { basiqConsentRefusal } from "./identity.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";
const BASIQ_API_URL = "https://au-api.basiq.io";

const corsHeaders = {
  // L6: restrict to the app origin when PUBLIC_SITE_ORIGIN is set (falls back to
  // "*" if unset, so no behaviour change until configured). Mirrors generate-payslip.
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("basiq-connect", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Resolve tenant from the caller's profile, never trust the body.
    // The Basiq API is paid per-call; tenant binding closes the door on
    // a foreign tenant burning another tenant's quota.
    const { tenantId: _ignored } = await req.json().catch(() => ({}));
    void _ignored;
    const adminClientForProfile = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: profileForTenant } = await adminClientForProfile
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .maybeSingle();
    const tenantId = profileForTenant?.tenant_id as string | undefined;
    if (!tenantId) {
      return new Response(
        JSON.stringify({ error: "no_tenant" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    // SEC6: not while the organisation's subscription has ended (read-only or closed)
    const writable = await checkTenantWritable(adminClientForProfile, tenantId);
    if (!writable.ok) {
      return new Response(JSON.stringify(writable.body), {
        status: writable.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (await callerIsAuditor(adminClientForProfile, user.id)) {
      return new Response(JSON.stringify(AUDITOR_READ_ONLY_ERROR), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Per-tenant rate cap on Basiq /token + /users calls. Best-effort
    // via rate_limit_log; if the table doesn't exist we proceed.
    try {
      const MAX_PER_5MIN = 10;
      const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      const { count } = await adminClientForProfile
        .from("rate_limit_log")
        .select("id", { count: "exact", head: true })
        .eq("identifier", `basiq-connect:${tenantId}`)
        .gte("hit_at", fiveMinAgo);
      if ((count ?? 0) >= MAX_PER_5MIN) {
        return new Response(JSON.stringify({ error: "rate_limited" }), {
          status: 429,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      await adminClientForProfile.from("rate_limit_log").insert({
        identifier: `basiq-connect:${tenantId}`,
        endpoint: "basiq-connect",
      });
    } catch {
      console.warn("basiq-connect: rate_limit_log unavailable");
    }

    const BASIQ_API_KEY = Deno.env.get("BASIQ_API_KEY");
    if (!BASIQ_API_KEY) {
      return new Response(
        JSON.stringify({ error: "BASIQ_API_KEY not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // 1. Get Basiq server token
    const tokenRes = await fetch(`${BASIQ_API_URL}/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${BASIQ_API_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "basiq-version": "3.0",
      },
      body: "scope=SERVER_ACCESS",
    });

    if (!tokenRes.ok) {
      throw new Error(`Basiq auth failed: ${tokenRes.status}`);
    }
    const { access_token: basiqToken } = await tokenRes.json();

    // 2. Check if tenant already has a basiq user, otherwise create one
    const { data: profile } = await adminClient
      .from("profiles")
      .select("basiq_user_id")
      .eq("id", user.id)
      .single();

    let basiqUserId = profile?.basiq_user_id;

    // profiles.basiq_user_id is server-only (task #12 round 3: no client may write it; only this function sets it,
    // with the service role). As a second line, never mint a consent token for a Basiq user that is also recorded
    // on a login of another tenant (a value left from before the column was locked). See ./identity.ts.
    if (basiqUserId) {
      const { data: holders, error: holdersErr } = await adminClient
        .from("profiles")
        .select("tenant_id")
        .eq("basiq_user_id", basiqUserId)
        .limit(50);
      const refusal = holdersErr ? "basiq_identity_unavailable" : basiqConsentRefusal(tenantId, holders);
      if (refusal) {
        console.warn("basiq-connect: consent token refused", { userId: user.id, tenantId, reason: refusal });
        return new Response(JSON.stringify({ error: "basiq_identity_conflict" }), {
          status: holdersErr ? 500 : 409,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    if (!basiqUserId) {
      const createUserRes = await fetch(`${BASIQ_API_URL}/users`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${basiqToken}`,
          "Content-Type": "application/json",
          "basiq-version": "3.0",
        },
        body: JSON.stringify({
          email: user.email,
          mobile: "",
        }),
      });

      if (!createUserRes.ok) {
        const errText = await createUserRes.text();
        throw new Error(`Failed to create Basiq user: ${errText}`);
      }

      const basiqUser = await createUserRes.json();
      basiqUserId = basiqUser.id;

      // Store basiq_user_id on the profile
      await adminClient
        .from("profiles")
        .update({ basiq_user_id: basiqUserId })
        .eq("id", user.id);
    }

    // 3. Create a client token for the consent UI
    const clientTokenRes = await fetch(`${BASIQ_API_URL}/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${BASIQ_API_KEY}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "basiq-version": "3.0",
      },
      body: `scope=CLIENT_ACCESS&userId=${encodeURIComponent(String(basiqUserId))}`,
    });

    if (!clientTokenRes.ok) {
      throw new Error(`Failed to get Basiq client token: ${clientTokenRes.status}`);
    }

    const { access_token: clientToken } = await clientTokenRes.json();

    // 4. Return the consent URL for the frontend to open
    const consentUrl = `https://consent.basiq.io/home?token=${clientToken}`;

    return new Response(
      JSON.stringify({
        consentUrl,
        basiqUserId,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err: unknown) {
    // Scrub Basiq's raw error bodies — they include API tokens, user
    // IDs, and Basiq-internal hints we don't want to ship to the
    // browser.
    console.error("basiq-connect error:", err);
    return new Response(JSON.stringify({ error: "internal_error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
