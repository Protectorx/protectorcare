// deno-lint-ignore-file no-explicit-any
// Route document/vision reading through the TENANT'S OWN AI connection when they have configured one,
// and through the platform's key only when they have not.
//
// Why this exists. The "Connect your AI" module lets an operator point ProtectorCare at their own
// Anthropic/OpenAI account or a self-hosted endpoint — that is what makes the add-on free, because we
// stop paying for their inference. Until now only generate-form honoured it: every receipt, provider
// invoice and price schedule still went to the platform key. An operator who connected their key was
// told inference ran on their account while we were quietly still paying for most of it. This closes
// that gap by giving all four call sites one resolver.
//
// TWO RULES, both deliberate:
//  1. A tenant connection that FAILS never silently falls back to the platform key. The customer chose
//     to run inference on their own account; quietly billing us instead is a surprise in both
//     directions, and it hides a broken key indefinitely. That includes a connection whose saved key
//     can't even be READ (get_ai_connection_secret errors: a _pii_key mismatch, corrupt bytes, a
//     transient RPC failure): resolveTenantAi fails closed, records it on the connection (Settings →
//     AI connection shows it), writes one audit_logs row per episode and logs an error line.
//  2. Every real call records its outcome, so Settings → AI connection reflects whether the key
//     actually works rather than whether it merely parses. A failed call is recorded as
//     "provider returned <HTTP status>: <body>" (failedCallDetail), so a reader of last_error can tell a
//     passing failure (busy, throttled, down for a moment) from one that lasts until someone fixes the
//     connection (tenantAiFailureIsLasting) — ai-assistant's help_status relies on that (N1).

import { chatCompletions, type ChatCallOptions } from "./ai.ts";

export type TenantAi = {
  provider: string;
  api_key: string | null;
  model: string | null;
  endpoint_url: string | null;
  /** Set when the tenant HAS an active connection but its saved key could not be read. Every caller
   *  treats this as the tenant's own failed connection: chatCompletions answers 503 tenant_ai_unavailable
   *  and visionRead answers tenantFailed — the platform key is never used instead. */
  unreadable?: string;
};

/** What the person (and Settings → AI connection) is told when the saved key can't be read. */
export const TENANT_AI_UNREADABLE =
  "Your organisation's saved AI key couldn't be read, so nothing was sent — and nothing was sent to ProtectorCare's AI instead. An admin can re-enter the key under Settings → AI connection.";

/** What a caller gets back. Exactly one field is set. */
export type VisionResult =
  | { text: string }
  /** The provider was reached and refused: HTTP status or a message. */
  | { error: string | number }
  /** No provider is configured at all — the caller should degrade to manual entry. */
  | { none: true }
  /** This input type cannot be read by the configured provider (PDF on an image-only model). */
  | { unsupported: "pdf" }
  /** The tenant's OWN connection failed. Distinct from `error` so the UI can say whose key broke. */
  | { tenantFailed: string };

export const platformOllama = () =>
  Deno.env.get("OLLAMA_API_KEY") && Deno.env.get("OLLAMA_VISION_MODEL");
export const platformAnthropic = () => Deno.env.get("ANTHROPIC_API_KEY");

/** True when SOMETHING can read a document — a platform key here, or the tenant's own connection. */
export function platformVisionConfigured(): boolean {
  return Boolean(platformOllama() || platformAnthropic());
}

/**
 * The tenant's active connection, or null to mean "use the platform key" (the tenant has no active
 * connection). A connection whose key can't be read comes back with `unreadable` set — fail closed, see
 * rule 1. Never throws.
 */
export async function resolveTenantAi(svc: any, tenantId: string): Promise<TenantAi | null> {
  let cause: string;
  try {
    const { data, error } = await svc.rpc("get_ai_connection_secret", { _tenant_id: tenantId });
    if (!error && data && typeof data === "object") {
      if (data.connected !== true) return null;
      // A connection with no usable credential is not a connection. Anything but a self-hosted endpoint
      // needs a key, so treat a keyless row as absent rather than failing every extraction on it.
      if (!data.api_key && !data.endpoint_url) return null;
      return {
        provider: String(data.provider ?? ""),
        api_key: data.api_key ?? null,
        model: data.model ?? null,
        endpoint_url: data.endpoint_url ?? null,
      };
    }
    cause = error ? String(error.message ?? error.code ?? "rpc error") : "get_ai_connection_secret returned nothing";
  } catch (e) {
    cause = String((e as Error)?.message ?? e);
  }
  return await tenantAiUnreadable(svc, tenantId, cause);
}

/**
 * get_ai_connection_secret failed. If the tenant has no active connection there is nothing to fall back
 * FROM, so the platform key is right (null). Otherwise — or when that can't be checked either — fail
 * closed: record it on the connection, write one audit row per episode (the first failure after a
 * working or different state), log an error line, and hand back an `unreadable` connection.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same supabase-js client resolveTenantAi takes
async function tenantAiUnreadable(svc: any, tenantId: string, cause: string): Promise<TenantAi | null> {
  let row: { is_active?: boolean; provider?: string | null; model?: string | null; last_error?: string | null } | null = null;
  let rowKnown = false;
  try {
    const { data, error } = await svc.from("tenant_ai_connections")
      .select("is_active, provider, model, last_error").eq("tenant_id", tenantId).maybeSingle();
    if (!error) { rowKnown = true; row = data ?? null; }
  } catch (_e) { /* can't tell — fail closed below */ }
  if (rowKnown && (!row || row.is_active !== true)) return null;

  const firstInEpisode = row?.last_error !== TENANT_AI_UNREADABLE;
  console.error(JSON.stringify({
    level: "error", msg: "tenant AI connection unreadable — failing closed", code: "tenant_ai_unavailable",
    tenant_id: tenantId, cause: cause.slice(0, 200), first_in_episode: firstInEpisode,
  }));
  await recordAiCheck(svc, tenantId, false, TENANT_AI_UNREADABLE);
  if (firstInEpisode) {
    try {
      const { error } = await svc.from("audit_logs").insert({
        tenant_id: tenantId, user_id: null, action: "ai_connection_unreadable", entity_type: "tenant_ai_connections",
        new_data: { provider: row?.provider ?? null, cause: cause.slice(0, 200), fell_back_to_platform: false },
      });
      if (error) console.error("tenant AI unreadable: audit row not written", error.message);
    } catch (e) {
      console.error("tenant AI unreadable: audit row not written", String((e as Error)?.message ?? e));
    }
  }
  return {
    provider: String(row?.provider ?? "unknown"), api_key: null, model: row?.model ?? null, endpoint_url: null,
    unreadable: TENANT_AI_UNREADABLE,
  };
}

/** What chatFor records for a failed call: the HTTP status first, then the start of the provider's reply. */
export function failedCallDetail(status: number, body?: string): string {
  return body ? `provider returned ${status}: ${body.slice(0, 400)}` : `provider returned ${status}`;
}

/** HTTP statuses after which the next call may well work: a timeout, throttling, or the provider erroring or overloaded (529). */
export function isTransientAiStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Text that marks a passing failure in a last_error recorded WITHOUT a status (before failedCallDetail, or
 * visionRead's exception messages): the adapter's own timeout / unreachable codes (ai.ts), the providers'
 * busy / rate-limit / server error types, gateway pages, and network failures.
 */
const TRANSIENT_TEXT_RE = /"code":"(?:ai_timeout|ai_provider_error)"|\boverloaded_error\b|\brate_limit_error\b|\bapi_error\b|\brate_limit_exceeded\b|\bserver_error\b|too many requests|internal server error|bad gateway|service unavailable|gateway time-?out|error sending request|fetch failed|connection (?:refused|reset|closed)|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN/i;
/** A 429 that is really an empty account (OpenAI answers "insufficient_quota" with 429): lasting, like a 402. */
const OUT_OF_QUOTA_RE = /\binsufficient_quota\b|exceeded your current quota/i;

/**
 * Does this recorded failure (tenant_ai_connections.last_error) mean the organisation's connection can't be
 * used until someone fixes it? Yes for an auth / permission refusal (401, 403) and for a setup problem: no
 * credit (402), a model or endpoint the provider doesn't offer or a request it won't take (400, 404, 422 and
 * any other 4xx), a saved key that can't be read (TENANT_AI_UNREADABLE), no key saved, an unknown provider.
 * No for a passing failure (isTransientAiStatus: 429, 5xx, 529, timeouts, the provider unreachable) — the next
 * call may well work, and one busy moment must not switch AI off for everyone (N1) — except a 429 that says
 * the account's quota is used up (OpenAI's insufficient_quota), which lasts like a 402. Text with no status is
 * lasting unless it says it is passing (TRANSIENT_TEXT_RE): an unknown failure is not assumed to be harmless.
 */
export function tenantAiFailureIsLasting(lastError: unknown): boolean {
  if (typeof lastError !== "string" || lastError.trim() === "") return false;
  const m = /^\s*provider returned (\d{3})\b/i.exec(lastError);
  if (m) return !isTransientAiStatus(Number(m[1])) || (m[1] === "429" && OUT_OF_QUOTA_RE.test(lastError));
  return OUT_OF_QUOTA_RE.test(lastError) || !TRANSIENT_TEXT_RE.test(lastError);
}

export async function recordAiCheck(svc: any, tenantId: string, ok: boolean, error?: string) {
  try {
    await svc.rpc("record_ai_connection_check", {
      _tenant_id: tenantId,
      _ok: ok,
      _error: error ? String(error).slice(0, 500) : null,
    });
  } catch (_e) { /* never let bookkeeping break an extraction */ }
}

async function anthropicVision(
  key: string, model: string, prompt: string, block: any, maxTokens: number, label: string,
): Promise<VisionResult> {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model, max_tokens: maxTokens,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }, block] }],
    }),
  });
  if (!r.ok) {
    console.error(`[${label}] anthropic`, r.status);
    return { error: r.status };
  }
  const d = await r.json();
  return {
    text: (d?.content || [])
      .filter((b: { type: string }) => b.type === "text")
      .map((b: { text: string }) => b.text).join(""),
  };
}

/** OpenAI-compatible chat/completions with an inline image. Covers OpenAI, Ollama and self-hosted. */
async function openAiCompatVision(
  baseUrl: string, key: string | null, model: string, prompt: string,
  mediaType: string, b64: string, maxTokens: number, label: string,
): Promise<VisionResult> {
  const r = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model, max_tokens: maxTokens,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:${mediaType};base64,${b64}` } },
        ],
      }],
    }),
  });
  if (!r.ok) {
    console.error(`[${label}] ${baseUrl}`, r.status);
    return { error: r.status };
  }
  const d = await r.json();
  return { text: d?.choices?.[0]?.message?.content ?? "" };
}

/**
 * Chat completion for a tenant: their own account if they have connected one, ours otherwise.
 *
 * This is the one-line swap for an existing `chatCompletions(body)` call. The returned Response has
 * the same OpenAI shape either way — including SSE when `stream` is set — so callers parse it exactly
 * as before and no call site needs to know which account paid for the tokens.
 *
 * A tenant whose connection fails gets THEIR error, never a quiet retry on the platform key.
 */
export async function chatFor(
  svc: any, tenantId: string | null | undefined, body: any,
  /** platformProvider — platform leg only (no tenant connection): force a provider instead of the env
   *  default. A tenant's own connection always wins over this. timeoutMs — see ChatCallOptions. */
  opts?: { platformProvider?: "anthropic" | "ollama" } & ChatCallOptions,
): Promise<Response> {
  const conn = tenantId ? await resolveTenantAi(svc, tenantId) : null;
  if (!conn) return await chatCompletions(body, opts?.platformProvider ? { provider: opts.platformProvider, timeoutMs: opts.timeoutMs } : { timeoutMs: opts?.timeoutMs });
  // Already recorded (and audited) by resolveTenantAi; answers 503 tenant_ai_unavailable, never our key.
  if (conn.unreadable) return await chatCompletions(body, { tenant: conn });

  const res = await chatCompletions(body, { tenant: conn, timeoutMs: opts?.timeoutMs });

  // Clone before reading: the caller still needs the body, and for a streaming response it has not
  // been consumed. Only a failed call is ever read here, and those bodies are small.
  let detail: string | undefined;
  if (!res.ok) {
    detail = await res.clone().text().then(
      (t) => failedCallDetail(res.status, t),
      () => failedCallDetail(res.status),
    );
  }
  await recordAiCheck(svc, tenantId!, res.ok, detail);
  return res;
}

/**
 * Turn a raw provider result into the caller's answer and record the connection's health.
 *
 * Anything that is not a clean read is reported as `tenantFailed`, because from the operator's side
 * there is exactly one question worth answering: did MY key work? A bare `error` here would read as
 * "the platform's AI is down", which would be untrue and would send them to the wrong place.
 */
async function settleTenantOutcome(
  out: VisionResult, svc?: any, tenantId?: string,
): Promise<VisionResult> {
  // A format the provider cannot read is not a broken key — don't mark the connection unhealthy.
  if ("unsupported" in out) return out;

  if ("tenantFailed" in out) {
    if (svc && tenantId) await recordAiCheck(svc, tenantId, false, out.tenantFailed);
    return out;
  }
  if ("error" in out) {
    const msg = `provider returned ${out.error}`;
    if (svc && tenantId) await recordAiCheck(svc, tenantId, false, msg);
    return { tenantFailed: msg };
  }
  if ("none" in out) return out;

  // Only a call that actually came back may mark the connection verified.
  if (svc && tenantId) await recordAiCheck(svc, tenantId, true);
  return out;
}

/**
 * Read a document with whichever provider the tenant is entitled to use.
 *
 * `conn` null means the platform key. Pass `svc` + `tenantId` to have the outcome recorded against
 * the tenant's connection — omit them and the call is silent.
 */
export async function visionRead(
  conn: TenantAi | null,
  opts: {
    prompt: string; b64: string; mediaType: string; isPdf?: boolean;
    maxTokens?: number; label: string; svc?: any; tenantId?: string;
  },
): Promise<VisionResult> {
  const { prompt, b64, mediaType, isPdf = false, maxTokens = 900, label, svc, tenantId } = opts;

  // ---- The tenant's own account -------------------------------------------------------------
  if (conn) {
    const attempt = async (): Promise<VisionResult> => {
      if (conn.unreadable) return { tenantFailed: conn.unreadable };
      if (conn.provider === "anthropic") {
        if (!conn.api_key) return { tenantFailed: "No API key is saved for your Anthropic connection." };
        // Their configured model wins. Every current Claude model reads images, so honouring their
        // choice costs nothing; the default only covers a connection saved without a model, and it is
        // the cheap one because extraction is a short, high-volume read.
        const model = conn.model || "claude-haiku-4-5-20251001";
        const block = isPdf
          ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } }
          : { type: "image", source: { type: "base64", media_type: mediaType, data: b64 } };
        return await anthropicVision(conn.api_key!, model, prompt, block, maxTokens, label);
      }
      if (isPdf) {
        // Only Anthropic reads a PDF natively here. Rather than silently returning nothing, say so —
        // the operator can convert to an image or key the values in.
        return { unsupported: "pdf" };
      }
      if (conn.provider === "openai") {
        if (!conn.api_key) return { tenantFailed: "No API key is saved for your OpenAI connection." };
        return await openAiCompatVision(
          "https://api.openai.com", conn.api_key, conn.model || "gpt-4o",
          prompt, mediaType, b64, maxTokens, label,
        );
      }
      if (conn.endpoint_url) {
        return await openAiCompatVision(
          conn.endpoint_url, conn.api_key, conn.model || "default",
          prompt, mediaType, b64, maxTokens, label,
        );
      }
      return { tenantFailed: `Unknown AI provider "${conn.provider}".` };
    };

    const out: VisionResult = await attempt()
      .catch((e): VisionResult => ({ tenantFailed: String((e as Error)?.message ?? e) }));
    return await settleTenantOutcome(out, svc, tenantId);
  }

  // ---- The platform's key (unchanged behaviour: Ollama preferred, then Anthropic) -------------
  if (isPdf) {
    const key = platformAnthropic();
    if (!key) return { unsupported: "pdf" };
    return await anthropicVision(
      key, "claude-haiku-4-5-20251001", prompt,
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } },
      maxTokens, label,
    );
  }
  if (platformOllama()) {
    return await openAiCompatVision(
      Deno.env.get("OLLAMA_BASE_URL") || "https://ollama.com",
      Deno.env.get("OLLAMA_API_KEY")!, Deno.env.get("OLLAMA_VISION_MODEL")!,
      prompt, mediaType, b64, maxTokens, label,
    );
  }
  const key = platformAnthropic();
  if (!key) return { none: true };
  return await anthropicVision(
    key, "claude-haiku-4-5-20251001", prompt,
    { type: "image", source: { type: "base64", media_type: mediaType, data: b64 } },
    maxTokens, label,
  );
}
