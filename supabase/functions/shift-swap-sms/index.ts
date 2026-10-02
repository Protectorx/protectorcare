import { serveWithSentry } from "../_shared/sentry-edge.ts";
/**
 * Sends the SMS part of shift swaps: the named colleague being asked (20261002040500 — day, time and the
 * requester's first name only, never the client) and the outcomes (20261002040400): the colleague
 * accepted / declined, the manager approved / declined.
 *
 * The swap functions record one shift_swap_notices row per worker and channel; an SMS row is
 * 'pending' only when the worker has a mobile number and hasn't turned swap texts off. They then call
 * this function through pg_net (public._kick_shift_swap_sms, also on pg_cron every 10 minutes). This
 * function:
 *   1. claims pending SMS rows (shift_swap_pending_sms: at most 3 attempts per row, SKIP LOCKED);
 *   2. sends each through send-sms as an internal service caller — the tenant's STOP list, rate limit,
 *      sms_logs record and Twilio status callbacks apply — with an idempotency key per notice so a
 *      retry never texts twice;
 *   3. records the outcome truthfully (record_shift_swap_sms): 'sent' means Twilio accepted it, not that
 *      it was delivered; Twilio not configured stays 'pending' with the reason, then 'failed'.
 * Service-role callers only. An RPC error is a 500, never an empty success.
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { invokeInternalFunction, isServiceRoleAuth } from "../_shared/service-auth.ts";
import { smsOutcome, type SendSmsInvoke } from "../_shared/billing-grace-sms.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

serveWithSentry("shift-swap-sms", async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!isServiceRoleAuth(req)) return json(403, { error: "forbidden" });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: rows, error } = await admin.rpc("shift_swap_pending_sms", { _limit: 50 });
  if (error) {
    console.error("shift_swap_pending_sms failed", error.message);
    return json(500, { error: "claim_failed", detail: error.message });
  }

  const counts: Record<string, number> = { sent: 0, suppressed: 0, failed: 0, pending: 0 };
  const recordErrors: string[] = [];
  for (const row of (rows ?? []) as Array<{ id: string; tenant_id: string; recipient: string; message: string; attempts: number }>) {
    const res = await invokeInternalFunction<SendSmsInvoke["data"]>(admin, "send-sms", {
      to: row.recipient,
      message: row.message,
      tenant_id: row.tenant_id,
      triggered_by: "shift_swap",
      idempotency_key: `shift-swap-${row.id}`,
    });
    const outcome = smsOutcome(res as SendSmsInvoke);
    counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
    const { error: recErr } = await admin.rpc("record_shift_swap_sms", { _id: row.id, _status: outcome.status, _detail: outcome.detail });
    if (recErr) recordErrors.push(`${row.id}: ${recErr.message}`);
  }

  if (recordErrors.length) {
    console.error("record_shift_swap_sms failed", recordErrors);
    return json(500, { error: "record_failed", detail: recordErrors.slice(0, 5), counts });
  }
  return json(200, { claimed: (rows ?? []).length, ...counts });
});
