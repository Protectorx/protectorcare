import { serveWithSentry } from "../_shared/sentry-edge.ts";
/**
 * Daily reminder cron for qualification expiries (pg_cron job "qualification-expiry-reminders").
 *
 * The work is done by public.run_qualification_expiry_reminders() in ONE transaction:
 *   - range matching (every qualification expiring within 90 days, or up to 7 days ago) with a
 *     per qualification + expiry date + tier sent-log, so a missed run catches up and nothing is
 *     sent twice;
 *   - in-app notification to the worker, and to managers from the 30-day tier;
 *   - an email to the worker through the transactional email queue (enqueue_email, drained by
 *     process-email-queue) when the tenant has switched on expiry_reminders_enabled.
 *
 * This function only authorises the caller and reports the database's result honestly: an RPC
 * error is a 500, never an empty success.
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("qualification-expiry-reminders", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // Cron/service-role only — this sweeps ALL tenants under the service role.
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: "forbidden" }), {
      status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data, error } = await supabase.rpc("run_qualification_expiry_reminders", {});
  if (error) {
    console.error("run_qualification_expiry_reminders failed", error);
    return new Response(JSON.stringify({ error: "reminder_run_failed", detail: error.message }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify(data), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
