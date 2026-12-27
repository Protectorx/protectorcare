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
import { checkOutboundUrl, UNRESOLVED_HOST, type Resolver } from "../_shared/url-safety.ts";

const ORGANISATION_CLOSED = "organisation_closed: not sent, as the organisation's access has ended";

// 12 attempts at 2^n-minute backoff reaches the 24h cap (2^11 > 1440) — the
// advertised "backoff to 24h" is actually reachable before a delivery dies.
const MAX_ATTEMPTS = 12;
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

// DNS for the SSRF pre-flight. "No such record" resolves to []; any other failure (the runtime cannot
// resolve at all) throws, and checkOutboundUrl then falls back to the syntactic check only.
const resolveDns: Resolver | undefined = typeof Deno.resolveDns === "function"
  ? async (host, type) => {
    try {
      return await Deno.resolveDns(host, type);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return [];
      throw e;
    }
  }
  : undefined;

serveWithSentry("deliver-webhooks", async (req) => {
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: "service role required" }), { status: 403 });
  }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // SEC6: every pending delivery of an organisation whose access has ended (closed) is parked in one step, before the
  // batch is taken, so a closed organisation's long queue takes no place in a run (and is never sent). A check that
  // fails parks nothing here; the check below still sends nothing for it.
  const { data: ended } = await db.from("tenant_lapse_windows").select("tenant_id").lte("closes_at", new Date().toISOString());
  for (const w of ended ?? []) {
    const { data: open, error: openErr } = await db.rpc("tenant_read_open", { _tenant_id: w.tenant_id });
    if (openErr || open !== false) continue;
    await db.from("webhook_deliveries").update({
      status: "dead", last_error: ORGANISATION_CLOSED, last_status_code: null,
    }).eq("tenant_id", w.tenant_id).eq("status", "pending");
  }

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
  // SEC6: nothing more of an organisation whose access has ended (closed) goes to its integrations: its deliveries
  // are parked, and an administrator can send them again from the console after renewing. The read-only window
  // still sends. Asked once per organisation per run; a failed check sends nothing now (tried next run).
  const readOpen = new Map<string, boolean | null>();
  for (const d of due ?? []) {
    if (!readOpen.has(d.tenant_id)) {
      const { data: open, error: openErr } = await db.rpc("tenant_read_open", { _tenant_id: d.tenant_id });
      readOpen.set(d.tenant_id, openErr ? null : open === true);
    }
    const tenantOpen = readOpen.get(d.tenant_id);
    if (tenantOpen === null) continue;
    if (!tenantOpen) {
      await db.from("webhook_deliveries").update({
        status: "dead", last_error: ORGANISATION_CLOSED, last_status_code: null,
      }).eq("id", d.id);
      dead++;
      continue;
    }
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

    // SSRF guard: https only, no private / loopback / link-local / metadata targets — checked on the
    // literal URL and again on what the host resolves to right now. A blocked URL is a configuration
    // fault, not a transient one: park the delivery and disable the endpoint so it cannot probe again.
    const safety = await checkOutboundUrl(ep.url, resolveDns);
    if (!safety.ok && safety.reason !== UNRESOLVED_HOST) {
      const { error: deadErr } = await db.from("webhook_deliveries").update({
        status: "dead", attempts: d.attempts + 1, last_status_code: null,
        last_error: `blocked: ${safety.reason}`,
      }).eq("id", d.id);
      if (deadErr) console.error("deliver-webhooks: could not park blocked delivery", d.id, deadErr.message);
      const { error: disErr } = await db.from("webhook_endpoints").update({
        is_active: false, disabled_reason: `blocked destination: ${safety.reason}`,
      }).eq("id", ep.id);
      if (disErr) console.error("deliver-webhooks: could not disable blocked endpoint", ep.id, disErr.message);
      const { error: notifyErr } = await db.rpc("_notify_tenant_managers", {
        _tenant: d.tenant_id,
        _title: "Webhook endpoint blocked",
        _msg: `Deliveries to ${ep.url} were refused (${safety.reason}). Webhook endpoints must be public https:// addresses. The endpoint has been disabled.`,
        _type: "error",
        _link: "/api-integrations",
      });
      // The delivery row records the reason either way; a failed notification is logged, not hidden.
      if (notifyErr) console.error("deliver-webhooks: blocked-endpoint notification failed", ep.id, notifyErr.message);
      dead++;
      continue;
    }
    if (!safety.ok) {
      errText = safety.reason; // unresolvable host: retry with backoff like any other failure
    } else {
      if (!safety.dnsChecked) console.warn("deliver-webhooks: DNS unavailable, syntactic URL check only", ep.id);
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
          // Never follow redirects: a public URL could 30x to an internal one. A redirect is a failure.
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        statusCode = res.status;
        if (res.status >= 300 && res.status < 400) errText = `HTTP ${res.status} redirect (redirects are not followed)`;
        else if (!res.ok) errText = `HTTP ${res.status}`;
        // Read and discard so the connection frees.
        await res.text().catch(() => "");
      } catch (e) {
        errText = e instanceof Error ? e.message : String(e);
      }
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

    // ATOMIC increment: the stale value read at batch start must not cap the
    // counter at +1 per batch (25 failures in one run used to move it by 1,
    // stretching the 10-failure breaker to ~10 cron cycles). The RPC-free way:
    // read-back after a relative update via the failure row we just wrote.
    const { data: bumped } = await db.rpc("bump_webhook_failures", { _endpoint: ep.id });
    const failures = Number(bumped ?? ep.consecutive_failures + 1);
    if (failures >= BREAKER_THRESHOLD) {
      await db.from("webhook_endpoints").update({
        is_active: false,
        disabled_reason: `circuit breaker: ${failures} consecutive delivery failures (last: ${errText ?? statusCode})`,
      }).eq("id", ep.id);
      breakered++;
      try {
        // The auth-context-free variant — notify_tenant_managers derives the
        // tenant from auth.uid() and can NEVER fire under cron.
        await db.rpc("_notify_tenant_managers", {
          _tenant: d.tenant_id,
          _title: "Webhook endpoint disabled",
          _msg: `Deliveries to ${ep.url} failed ${failures} times in a row; the endpoint has been disabled. Fix the receiver, then redeliver from the API console to re-arm it.`,
          _type: "error",
          _link: "/api-integrations",
        });
      } catch { /* best-effort */ }
    }
    if (isDead) dead++; else failed++;
  }

  return new Response(JSON.stringify({ processed: (due ?? []).length, delivered, failed, dead, breakered }), {
    headers: { "Content-Type": "application/json" },
  });
});
