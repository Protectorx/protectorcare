// Webhook delivery worker (INTEGRATION-ARCHITECTURE §4). Cron-invoked every
// 5 minutes (vault service key — the proven email-queue pattern).
//
// Contract: HMAC-SHA256 signed (X-Signature: t=<epoch>,n=<nonce>,v1=<hex> over
// `${t}.${n}.${body}` — receivers should reject anything older than 5 min),
// at-least-once delivery, exponential backoff to 24h, dead after 8 attempts,
// and a per-endpoint circuit breaker: 10 consecutive failures disables the
// endpoint and tells the managers, because silently retrying into a dead URL
// forever is how integrations rot.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const MAX_ATTEMPTS = 8;
const BREAKER_THRESHOLD = 10;
const BATCH = 25;

const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

serveWithSentry("deliver-webhooks", async (req) => {
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: "service role required" }), { status: 403 });
  }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const { data: due, error } = await db.from("webhook_deliveries")
    .select("id, tenant_id, endpoint_id, event_type, payload, attempts, webhook_endpoints!inner(id, url, secret, is_active, consecutive_failures)")
    .eq("status", "pending")
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at")
    .limit(BATCH);
  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  let delivered = 0, failed = 0, dead = 0, breakered = 0;
  for (const d of due ?? []) {
    const ep = d.webhook_endpoints as unknown as {
      id: string; url: string; secret: string; is_active: boolean; consecutive_failures: number;
    };
    if (!ep.is_active) {
      // The breaker tripped after this delivery queued — park it as dead so
      // the console shows it; redeliver_webhook re-arms endpoint + delivery.
      await db.from("webhook_deliveries").update({
        status: "dead", last_error: "endpoint disabled (circuit breaker)",
      }).eq("id", d.id);
      dead++;
      continue;
    }

    const body = JSON.stringify(d.payload);
    const ts = Math.floor(Date.now() / 1000);
    const nonce = crypto.randomUUID();
    const signature = await hmacSha256Hex(ep.secret, `${ts}.${nonce}.${body}`);

    let statusCode = 0;
    let errText: string | null = null;
    try {
      const res = await fetch(ep.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Signature": `t=${ts},n=${nonce},v1=${signature}`,
          "X-Webhook-Event": d.event_type,
          "X-Delivery-Id": d.id,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      statusCode = res.status;
      if (!res.ok) errText = `HTTP ${res.status}`;
      // Read and discard so the connection frees.
      await res.text().catch(() => "");
    } catch (e) {
      errText = e instanceof Error ? e.message : String(e);
    }

    if (statusCode >= 200 && statusCode < 300) {
      await db.from("webhook_deliveries").update({
        status: "delivered", delivered_at: new Date().toISOString(),
        last_status_code: statusCode, last_error: null, attempts: d.attempts + 1,
      }).eq("id", d.id);
      await db.from("webhook_endpoints").update({ consecutive_failures: 0 }).eq("id", ep.id);
      delivered++;
      continue;
    }

    const attempts = d.attempts + 1;
    const isDead = attempts >= MAX_ATTEMPTS;
    // 2^attempts minutes, capped at 24h: 2m, 4m, 8m … 1440m.
    const backoffMinutes = Math.min(2 ** attempts, 1440);
    await db.from("webhook_deliveries").update({
      status: isDead ? "dead" : "pending",
      attempts,
      next_attempt_at: new Date(Date.now() + backoffMinutes * 60_000).toISOString(),
      last_status_code: statusCode || null,
      last_error: errText,
    }).eq("id", d.id);

    const failures = ep.consecutive_failures + 1;
    if (failures >= BREAKER_THRESHOLD) {
      await db.from("webhook_endpoints").update({
        is_active: false, consecutive_failures: failures,
        disabled_reason: `circuit breaker: ${failures} consecutive delivery failures (last: ${errText ?? statusCode})`,
      }).eq("id", ep.id);
      breakered++;
      try {
        await db.rpc("notify_tenant_managers", {
          _title: "Webhook endpoint disabled",
          _message: `Deliveries to ${ep.url} failed ${failures} times in a row; the endpoint has been disabled. Fix the receiver, then redeliver from the API console to re-arm it.`,
          _type: "error",
          _link: "/api-integrations",
        });
      } catch { /* best-effort */ }
    } else {
      await db.from("webhook_endpoints").update({ consecutive_failures: failures }).eq("id", ep.id);
    }
    if (isDead) dead++; else failed++;
  }

  return new Response(JSON.stringify({ processed: (due ?? []).length, delivered, failed, dead, breakered }), {
    headers: { "Content-Type": "application/json" },
  });
});
