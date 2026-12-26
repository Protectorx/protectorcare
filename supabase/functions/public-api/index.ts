// The public API (/v1) — INTEGRATION-ARCHITECTURE §4: they adapt to US.
//
// OAuth2 client-credentials (secrets hashed at rest, tokens 1h, scoped),
// cursor pagination, RFC 7807 problem bodies, Idempotency-Key honoured on
// every POST (duplicate key returns the ORIGINAL result), per-client rate
// limit (60/min → 429 + Retry-After). Sandbox clients get real reads and
// SIMULATED writes — a sandbox POST never creates anything.
//
// Deployed with verify_jwt=false: external integrations have no Supabase JWT.
// Every request is authenticated against OUR token store (resolve_api_token,
// sha256-hashed, service-role RPC) — the gateway JWT check is deliberately
// replaced, not skipped.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, idempotency-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const admin = () =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// RFC 7807
const problem = (status: number, title: string, detail?: string, extra?: Record<string, unknown>) =>
  new Response(JSON.stringify({ type: "about:blank", title, status, ...(detail ? { detail } : {}), ...extra }), {
    status,
    headers: { ...cors, "Content-Type": "application/problem+json" },
  });

const ok = (status: number, body: unknown, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", ...extraHeaders },
  });

interface ApiCtx {
  tenant_id: string;
  api_client_id: string;
  scopes: string[];
  sandbox: boolean;
}

// UTF-8 safe (participant names are not Latin-1): btoa over the UTF-8 bytes.
const encodeCursor = (v: Record<string, string>) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));
// Cursor values are interpolated into PostgREST .or() filters — validate their
// SHAPE strictly so a crafted cursor can neither break the filter nor smuggle
// extra clauses (tenant_id is a separate top-level .eq either way).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}[T ][0-9:.+]+Z?$/;
const decodeCursor = (c: string | null): Record<string, string> | null => {
  if (!c) return null;
  try {
    const bin = atob(c);
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)))) as Record<string, string>;
    if (v.id && !UUID_RE.test(v.id)) return null;
    if (v.pn !== undefined && (typeof v.pn !== "string" || v.pn.length > 500)) return null;
    if (v.d && !DATE_RE.test(v.d)) return null;
    if (v.c && !TS_RE.test(v.c)) return null;
    return v;
  } catch { return null; }
};

const RATE_LIMIT_PER_MIN = 60;

// SEC6 (Q57): an organisation whose subscription has ended is read-only for 30 days, then closed. Closed: every route
// is refused and no new token is given (issue_api_token). Read-only: reads go on, a booking is refused.
const CLOSED_DETAIL =
  "the organisation's access has ended: its subscription lapsed and its read-only period is over. It returns if the organisation renews";
const READ_ONLY_DETAIL =
  "the organisation's subscription has ended, so its records can be read but not changed until it renews";

serveWithSentry("public-api", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const db = admin();
  const url = new URL(req.url);
  // Path arrives as /public-api/v1/… — route on everything after the fn name.
  const path = url.pathname.replace(/^.*?\/public-api/, "");

  // ── Token endpoint (no bearer required) ─────────────────────────────────
  if (req.method === "POST" && path === "/v1/oauth/token") {
    const body = await req.json().catch(() => ({}));
    const clientId = body.client_id ?? "";
    const clientSecret = body.client_secret ?? "";
    if (!clientId || !clientSecret) {
      return problem(400, "invalid_request", "client_id and client_secret are required");
    }
    const { data, error } = await db.rpc("issue_api_token", {
      _client_id: clientId, _client_secret: clientSecret,
    });
    if (error) return problem(500, "server_error", error.message);
    if ((data as { error?: string })?.error === "organisation_closed") {
      return problem(403, "organisation_closed", CLOSED_DETAIL);
    }
    if ((data as { error?: string })?.error) {
      return problem(401, "invalid_client", "client credentials were not accepted");
    }
    return ok(200, data);
  }

  // ── Everything else: our bearer token ───────────────────────────────────
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) {
    return problem(401, "unauthorized", "send Bearer <access_token> from /v1/oauth/token");
  }
  const { data: ctxData, error: ctxErr } = await db.rpc("resolve_api_token", {
    _token: auth.slice(7),
  });
  if (ctxErr) return problem(500, "server_error", ctxErr.message);
  if (!ctxData) return problem(401, "unauthorized", "the token is invalid or expired");
  const ctx = ctxData as unknown as ApiCtx;
  // The organisation's access (SEC6), asked on every request. Fails closed: a failed check refuses.
  const { data: access, error: accessErr } = await db.rpc("tenant_access_state", { _tenant_id: ctx.tenant_id });
  if (accessErr) return problem(500, "server_error", "could not check the organisation's access");

  const needScope = (scope: string): Response | null =>
    ctx.scopes.includes(scope) ? null
      : problem(403, "insufficient_scope", `this token lacks the ${scope} scope`);

  // ── Rate limit: 60/min per client, counted from the request log ─────────
  const since = new Date(Date.now() - 60_000).toISOString();
  const { count } = await db.from("api_request_log")
    .select("id", { count: "exact", head: true })
    .eq("api_client_id", ctx.api_client_id).gte("created_at", since);
  if ((count ?? 0) >= RATE_LIMIT_PER_MIN) {
    // RFC-compliant 429: Retry-After is part of the contract, not garnish.
    const resp = problem(429, "rate_limited", "60 requests per minute per client");
    resp.headers.set("Retry-After", "60");
    return resp;
  }
  const log = (status: number) =>
    db.from("api_request_log").insert({
      api_client_id: ctx.api_client_id, tenant_id: ctx.tenant_id,
      method: req.method, path, status,
    }).then(() => {});

  // Closed (or an unknown state): nothing is served, on any route.
  if (access !== "open" && access !== "read_only") {
    await log(403);
    return problem(403, "organisation_closed", CLOSED_DETAIL);
  }

  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 25, 1), 100);
  const cursor = decodeCursor(url.searchParams.get("cursor"));

  // ── GET /v1/provider — the s13D credential display ──────────────────────
  if (req.method === "GET" && path === "/v1/provider") {
    const scopeErr = needScope("provider:read");
    if (scopeErr) { await log(403); return scopeErr; }
    const [{ data: tenant }, { data: reg }, { data: prof }] = await Promise.all([
      db.from("tenants").select("name").eq("id", ctx.tenant_id).maybeSingle(),
      db.from("tenant_registrations").select("program, status, verified_at")
        .eq("tenant_id", ctx.tenant_id).eq("program", "ndis").maybeSingle(),
      db.from("compliance_business_profiles").select("ndis_provider_no, abn")
        .eq("tenant_id", ctx.tenant_id).maybeSingle(),
    ]);
    await log(200);
    // s13D (from 1 Jan 2027): platforms display each provider's registration
    // credentials. Verified means OUR verification of the register entry —
    // never asserted when it hasn't happened.
    return ok(200, {
      business_name: tenant?.name ?? null,
      ndis_registration_number: prof?.ndis_provider_no || null,
      abn: prof?.abn || null,
      registration_status: reg?.status ?? "unregistered",
      registration_verified: Boolean(reg?.verified_at),
      credential_display: reg?.verified_at && prof?.ndis_provider_no
        ? `${tenant?.name} is a registered NDIS provider (registration ${prof.ndis_provider_no}).`
        : `${tenant?.name ?? "This provider"} is not showing verified NDIS registration credentials.`,
    });
  }

  // ── GET /v1/shifts ──────────────────────────────────────────────────────
  if (req.method === "GET" && path === "/v1/shifts") {
    const scopeErr = needScope("roster:read");
    if (scopeErr) { await log(403); return scopeErr; }
    let q = db.from("client_shifts")
      .select("id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover, created_at")
      .eq("tenant_id", ctx.tenant_id)
      .order("shift_date", { ascending: false }).order("id", { ascending: false })
      .limit(limit + 1);
    if (cursor?.d && cursor?.id) {
      q = q.or(`shift_date.lt.${cursor.d},and(shift_date.eq.${cursor.d},id.lt.${cursor.id})`);
    }
    const { data, error } = await q;
    if (error) { await log(500); return problem(500, "server_error", error.message); }
    const page = (data ?? []).slice(0, limit);
    const next = (data ?? []).length > limit && page.length > 0
      ? encodeCursor({ d: page[page.length - 1].shift_date, id: page[page.length - 1].id })
      : null;
    await log(200);
    return ok(200, { data: page, next_cursor: next });
  }

  // ── GET /v1/claims ──────────────────────────────────────────────────────
  if (req.method === "GET" && path === "/v1/claims") {
    const scopeErr = needScope("claims:read");
    if (scopeErr) { await log(403); return scopeErr; }
    let q = db.from("ndis_claims")
      .select("id, client_id, support_item_number, quantity, unit_price, total, status, payment_status, claim_date, supports_delivered_from, supports_delivered_to, claim_reference, claim_type, created_at")
      .eq("tenant_id", ctx.tenant_id)
      .order("created_at", { ascending: false }).order("id", { ascending: false })
      .limit(limit + 1);
    if (cursor?.c && cursor?.id) {
      q = q.or(`created_at.lt.${cursor.c},and(created_at.eq.${cursor.c},id.lt.${cursor.id})`);
    }
    const { data, error } = await q;
    if (error) { await log(500); return problem(500, "server_error", error.message); }
    const page = (data ?? []).slice(0, limit);
    const next = (data ?? []).length > limit && page.length > 0
      ? encodeCursor({ c: page[page.length - 1].created_at, id: page[page.length - 1].id })
      : null;
    await log(200);
    return ok(200, { data: page, next_cursor: next });
  }

  // ── GET /v1/participants (ids and display names only — no numbers) ──────
  if (req.method === "GET" && path === "/v1/participants") {
    const scopeErr = needScope("participants:read");
    if (scopeErr) { await log(403); return scopeErr; }
    // Keyset pagination on (name, id) through an RPC, so the name (free text) is a bound parameter,
    // never spliced into a PostgREST filter string.
    const { data, error } = await db.rpc("api_list_participants", {
      p_tenant: ctx.tenant_id,
      p_after_name: cursor?.id ? (cursor.pn ?? "") : null,
      p_after_id: cursor?.id ?? null,
      p_limit: limit + 1,
    });
    if (error) { await log(500); return problem(500, "server_error", error.message); }
    const rows = (data ?? []) as Array<{ id: string; name: string | null; segment: string | null; status: string | null }>;
    const page = rows.slice(0, limit);
    const next = rows.length > limit && page.length > 0
      ? encodeCursor({ pn: page[page.length - 1].name ?? "", id: page[page.length - 1].id })
      : null;
    await log(200);
    return ok(200, { data: page, next_cursor: next });
  }

  // ── POST /v1/bookings — Idempotency-Key REQUIRED ────────────────────────
  if (req.method === "POST" && path === "/v1/bookings") {
    const scopeErr = needScope("bookings:write");
    if (scopeErr) { await log(403); return scopeErr; }
    const idemKey = req.headers.get("Idempotency-Key");
    if (!idemKey) {
      await log(400);
      return problem(400, "idempotency_key_required",
        "POST /v1/bookings requires an Idempotency-Key header — retries must be safe by construction");
    }
    // Replay: the duplicate key returns the ORIGINAL result.
    const { data: prior } = await db.from("api_idempotency_keys")
      .select("response_status, response_body")
      .eq("api_client_id", ctx.api_client_id).eq("endpoint", "/v1/bookings").eq("idem_key", idemKey)
      .maybeSingle();
    if (prior) {
      await log(prior.response_status);
      return ok(prior.response_status, prior.response_body, { "Idempotent-Replay": "true" });
    }
    // A booking is a write: none unless the organisation is open (a sandbox gets the answer the real call would).
    // Nothing is kept under the key, so it can be sent again after the organisation renews.
    if (access !== "open") {
      await log(403);
      return problem(403, "organisation_read_only", READ_ONLY_DETAIL);
    }

    const body = await req.json().catch(() => null);
    if (!body?.client_id || !body?.clinic_name || !body?.appointment_start || !body?.appointment_end) {
      await log(422);
      return problem(422, "validation_failed",
        "client_id, clinic_name, appointment_start and appointment_end are required");
    }
    const { data: participant } = await db.from("clients")
      .select("id").eq("id", body.client_id).eq("tenant_id", ctx.tenant_id).maybeSingle();
    if (!participant) {
      await log(422);
      return problem(422, "validation_failed", "client_id is not a participant of this organisation");
    }

    const record = {
      tenant_id: ctx.tenant_id,
      client_id: body.client_id,
      clinic_name: String(body.clinic_name).slice(0, 200),
      practitioner: body.practitioner ?? null,
      discipline: body.discipline ?? null,
      clinic_address: body.clinic_address ?? null,
      booking_url: body.booking_url ?? null,
      appointment_start: body.appointment_start,
      appointment_end: body.appointment_end,
      state: "draft",
      tier: "C",
      funding_item: body.funding_item ?? null,
      funded: Boolean(body.funding_item),
      escort_requested: body.escort_requested !== false,
      notes: "created via public API",
    };

    let status: number;
    let responseBody: Record<string, unknown>;
    if (ctx.sandbox) {
      // Sandbox: real validation, simulated write. NOTHING is created.
      status = 202;
      responseBody = { sandbox: true, created: false, would_create: record };
    } else {
      const { data: appt, error } = await db.from("clinical_appointments")
        .insert(record).select("id, state").single();
      if (error) { await log(500); return problem(500, "server_error", error.message); }
      status = 201;
      responseBody = { id: appt.id, state: appt.state, sandbox: false };
    }
    const { error: idemErr } = await db.from("api_idempotency_keys").insert({
      api_client_id: ctx.api_client_id, tenant_id: ctx.tenant_id,
      idem_key: idemKey, endpoint: "/v1/bookings",
      response_status: status, response_body: responseBody,
    });
    if (idemErr) {
      // Two identical concurrent POSTs raced past the replay read: the other
      // request owns this key. Honour ITS stored response — and remove the
      // duplicate appointment this request just created (it is a draft; the
      // caller was always going to see exactly one booking for this key).
      if (!ctx.sandbox && typeof responseBody.id === "string") {
        await db.from("clinical_appointments").delete()
          .eq("id", responseBody.id).eq("state", "draft");
      }
      const { data: winner } = await db.from("api_idempotency_keys")
        .select("response_status, response_body")
        .eq("api_client_id", ctx.api_client_id).eq("endpoint", "/v1/bookings").eq("idem_key", idemKey)
        .maybeSingle();
      if (winner) {
        await log(winner.response_status);
        return ok(winner.response_status, winner.response_body, { "Idempotent-Replay": "true" });
      }
      await log(500);
      return problem(500, "server_error", "idempotency store conflict could not be resolved");
    }
    await log(status);
    return ok(status, responseBody);
  }

  await log(404);
  return problem(404, "not_found",
    "Known routes: POST /v1/oauth/token, GET /v1/provider, GET /v1/shifts, GET /v1/claims, GET /v1/participants, POST /v1/bookings");
});
