import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const RETRY_DELAYS = [60, 300, 900, 2700, 8100]; // 1m, 5m, 15m, 45m, 135m

serveWithSentry("dlq-processor", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // ── Auth ─────────────────────────────────────────────────────────
    // The previous "auth check" was an empty `if` block with a comment.
    // Anyone hitting /functions/v1/dlq-processor could trigger a replay
    // storm under service-role privileges across every tenant.
    //
    // Now: require EITHER
    //   * Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}    (server)
    //   * X-Cron-Secret: ${DLQ_CRON_SECRET}                     (pg_cron)
    // Both compared with constant-time equality.
    const authHeader = req.headers.get("Authorization") ?? "";
    const cronSecretHeader = req.headers.get("X-Cron-Secret") ?? "";
    const expectedAuth = `Bearer ${serviceKey}`;
    const expectedCronSecret = Deno.env.get("DLQ_CRON_SECRET") ?? "";

    const constTimeEq = (a: string, b: string): boolean => {
      if (a.length !== b.length) return false;
      let diff = 0;
      for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
      return diff === 0;
    };

    // isServiceRoleAuth: shared verified-JWT claims check (verify_jwt=true) — accepts the
    // pg_cron vault service-role key, which differs from the runtime env key.
    const isAuthed =
      constTimeEq(authHeader, expectedAuth) ||
      isServiceRoleAuth(req) ||
      (expectedCronSecret.length > 0 && constTimeEq(cronSecretHeader, expectedCronSecret));

    if (!isAuthed) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    const now = new Date().toISOString();
    const { data: items, error } = await supabase
      .from("dead_letter_events")
      .select("*")
      .in("status", ["pending", "retrying"])
      .lte("next_retry_at", now)
      .lt("retry_count", 5)
      .order("created_at", { ascending: true })
      .limit(20);

    if (error) {
      console.error("[DLQ] Fetch error:", error);
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!items?.length) {
      return new Response(JSON.stringify({ processed: 0, message: "No items to retry" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const results: Array<{ id: string; status: string; error?: string }> = [];

    for (const item of items) {
      // Propagate trace ID from original payload
      const traceId = item.event_payload?._execution_trace_id || crypto.randomUUID();

      try {
        const response = await fetch(`${supabaseUrl}/functions/v1/agent-trigger`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${serviceKey}` },
          body: JSON.stringify({
            event_name: item.event_name,
            payload: { ...item.event_payload, _execution_trace_id: traceId },
            tenant_id: item.tenant_id,
            event_id: item.id,
          }),
        });

        if (response.ok) {
          await supabase.from("dead_letter_events").update({
            status: "resolved",
            resolved_at: new Date().toISOString(),
            last_attempt_at: new Date().toISOString(),
            retry_count: item.retry_count + 1,
          }).eq("id", item.id);
          results.push({ id: item.id, status: "resolved" });
        } else {
          const errText = await response.text();
          const newRetryCount = item.retry_count + 1;
          const nextDelay = RETRY_DELAYS[Math.min(newRetryCount, RETRY_DELAYS.length - 1)];

          if (newRetryCount >= item.max_retries) {
            await supabase.from("dead_letter_events").update({
              status: "failed",
              last_attempt_at: new Date().toISOString(),
              retry_count: newRetryCount,
              error: `Retry ${newRetryCount}: ${errText.substring(0, 500)}`,
            }).eq("id", item.id);
            results.push({ id: item.id, status: "failed", error: errText.substring(0, 200) });
          } else {
            await supabase.from("dead_letter_events").update({
              status: "retrying",
              last_attempt_at: new Date().toISOString(),
              retry_count: newRetryCount,
              next_retry_at: new Date(Date.now() + nextDelay * 1000).toISOString(),
              error: `Retry ${newRetryCount}: ${errText.substring(0, 500)}`,
            }).eq("id", item.id);
            results.push({ id: item.id, status: "retrying" });
          }
        }
      } catch (retryErr) {
        const newRetryCount = item.retry_count + 1;
        await supabase.from("dead_letter_events").update({
          status: newRetryCount >= item.max_retries ? "failed" : "retrying",
          last_attempt_at: new Date().toISOString(),
          retry_count: newRetryCount,
          error: `Retry ${newRetryCount}: ${String(retryErr).substring(0, 500)}`,
          next_retry_at: newRetryCount < item.max_retries
            ? new Date(Date.now() + RETRY_DELAYS[Math.min(newRetryCount, RETRY_DELAYS.length - 1)] * 1000).toISOString()
            : null,
        }).eq("id", item.id);
        results.push({ id: item.id, status: "error", error: String(retryErr).substring(0, 200) });
      }
    }

    return new Response(JSON.stringify({ processed: results.length, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("[DLQ] Fatal error:", e);
    return new Response(
      JSON.stringify({ error: "internal_error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
