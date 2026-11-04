import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { basiqIdentityRefusal, basiqTransactionsUrl } from "./identity.ts";

// CORS — inlined. The previous `@supabase/supabase-js@2.98.0/cors` subpath
// does not exist as a real export; resolving it at cold start would crash
// every invocation. PUBLIC_SITE_ORIGIN is the env-driven allowlist.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};

const BASIQ_API_URL = "https://au-api.basiq.io";

serveWithSentry("basiq-sync", async (req) => {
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

    const token = authHeader.replace("Bearer ", "");
    const { data: claims, error: claimsErr } = await supabase.auth.getClaims(token);
    if (claimsErr || !claims?.claims) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { tenantId: bodyTenantId, connectionId, syncType } = await req.json();

    // Resolve tenant from caller's profile, never trust the body.
    const adminClientForProfile = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const callerSub = claims.claims.sub as string;
    const { data: profile } = await adminClientForProfile
      .from("profiles")
      .select("tenant_id")
      .eq("id", callerSub)
      .maybeSingle();
    const tenantId = profile?.tenant_id as string | undefined;
    if (!tenantId) {
      return new Response(JSON.stringify({ error: "no_tenant" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (await callerIsAuditor(adminClientForProfile, callerSub)) {
      return new Response(JSON.stringify(AUDITOR_READ_ONLY_ERROR), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (bodyTenantId && bodyTenantId !== tenantId) {
      return new Response(JSON.stringify({ error: "tenant_mismatch" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!connectionId) {
      return new Response(JSON.stringify({ error: "connectionId required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Per-tenant rate limit (10 syncs / 5 minutes). Best-effort.
    try {
      const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      const { count } = await adminClientForProfile
        .from("rate_limit_log")
        .select("id", { count: "exact", head: true })
        .eq("identifier", `basiq-sync:${tenantId}`)
        .gte("hit_at", fiveMinAgo);
      if ((count ?? 0) >= 10) {
        return new Response(JSON.stringify({ error: "rate_limited" }), {
          status: 429,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      await adminClientForProfile.from("rate_limit_log").insert({
        identifier: `basiq-sync:${tenantId}`,
        endpoint: "basiq-sync",
      });
    } catch {
      console.warn("basiq-sync: rate_limit_log unavailable");
    }

    const BASIQ_API_KEY = Deno.env.get("BASIQ_API_KEY");
    if (!BASIQ_API_KEY) {
      return new Response(JSON.stringify({ error: "BASIQ_API_KEY not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Use service role for DB operations
    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Fetch the basiq connection
    const { data: conn, error: connErr } = await adminClient
      .from("basiq_connections")
      .select("*")
      .eq("id", connectionId)
      .eq("tenant_id", tenantId)
      .single();

    if (connErr || !conn) {
      return new Response(JSON.stringify({ error: "Connection not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Never trust a client-writable column for a Basiq identity (task #12 round 3): the connection's Basiq user
    // must be the one the server recorded (profiles.basiq_user_id, written only by basiq-connect with the service
    // role) for a login of this connection's tenant, and of no other tenant. Checked before any Basiq call.
    const { data: owners, error: ownersErr } = await adminClient
      .from("profiles")
      .select("tenant_id")
      .eq("basiq_user_id", conn.basiq_user_id ?? "")
      .limit(50);
    const refusal = ownersErr ? "basiq_identity_unavailable" : basiqIdentityRefusal(conn, owners);
    if (refusal) {
      console.warn("basiq-sync: connection refused", { connectionId, tenantId, reason: refusal });
      return new Response(JSON.stringify({ error: "basiq_identity_not_verified", reason: refusal }), {
        status: ownersErr ? 500 : 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get Basiq auth token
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

    // Fetch transactions from Basiq
    const txRes = await fetch(
      basiqTransactionsUrl(BASIQ_API_URL, conn.basiq_user_id, conn.connection_id),
      {
        headers: {
          Authorization: `Bearer ${basiqToken}`,
          "basiq-version": "3.0",
        },
      }
    );

    if (!txRes.ok) {
      const errBody = await txRes.text();
      throw new Error(`Basiq transactions fetch failed [${txRes.status}]: ${errBody}`);
    }

    const txData = await txRes.json();
    const transactions = txData.data || [];

    // Get linked bank_account_id
    const { data: bankAccount } = await adminClient
      .from("bank_accounts")
      .select("id")
      .eq("basiq_connection_id", connectionId)
      .eq("tenant_id", tenantId)
      .single();

    if (!bankAccount) {
      return new Response(JSON.stringify({ error: "No linked bank account" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let imported = 0;
    let duplicated = 0;

    for (const tx of transactions) {
      const externalId = tx.id;
      const amount = parseFloat(tx.amount || "0");

      // Deduplicate by external_id
      const { data: existing } = await adminClient
        .from("bank_transactions")
        .select("id")
        .eq("bank_account_id", bankAccount.id)
        .eq("external_id", externalId)
        .maybeSingle();

      if (existing) {
        duplicated++;
        continue;
      }

      await adminClient.from("bank_transactions").insert({
        tenant_id: tenantId,
        bank_account_id: bankAccount.id,
        transaction_date: tx.postDate || tx.transactionDate,
        description: tx.description || "",
        amount: Math.abs(amount),
        direction: amount >= 0 ? "credit" : "debit",
        reference: tx.reference || null,
        external_id: externalId,
        status: "unmatched",
        raw_data: tx,
      });
      imported++;
    }

    // Update connection sync timestamp
    await adminClient
      .from("basiq_connections")
      .update({ last_synced_at: new Date().toISOString(), sync_error: null, updated_at: new Date().toISOString() })
      .eq("id", connectionId)
      .eq("tenant_id", tenantId);

    // Log sync
    await adminClient.from("bank_sync_logs").insert({
      tenant_id: tenantId,
      basiq_connection_id: connectionId,
      bank_account_id: bankAccount.id,
      sync_type: syncType || "manual",
      transactions_imported: imported,
      transactions_duplicated: duplicated,
      status: "success",
      completed_at: new Date().toISOString(),
    });

    return new Response(JSON.stringify({ imported, duplicated, errors: [] }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: unknown) {
    console.error("basiq-sync error:", err);
    return new Response(JSON.stringify({ error: "internal_error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
