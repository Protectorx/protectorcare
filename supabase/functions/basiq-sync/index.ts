import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { corsHeaders } from "https://esm.sh/@supabase/supabase-js@2.98.0/cors";

const BASIQ_API_URL = "https://au-api.basiq.io";

Deno.serve(async (req) => {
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

    const { tenantId, connectionId, syncType } = await req.json();
    if (!tenantId || !connectionId) {
      return new Response(JSON.stringify({ error: "tenantId and connectionId required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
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
      `${BASIQ_API_URL}/users/${conn.basiq_user_id}/transactions?filter=connection.id.eq('${conn.connection_id}')&limit=500`,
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
      .eq("id", connectionId);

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
    const msg = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
