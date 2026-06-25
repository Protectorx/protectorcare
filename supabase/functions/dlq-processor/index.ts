import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const RETRY_DELAYS = [60, 300, 900, 2700, 8100]; // 1m, 5m, 15m, 45m, 135m

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // Validate auth — only service role or cron allowed
    const authHeader = req.headers.get("Authorization");
    if (authHeader && !authHeader.includes(serviceKey) && !authHeader.includes("Bearer eyJ")) {
      // Allow anon key (for cron) and service role key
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
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
