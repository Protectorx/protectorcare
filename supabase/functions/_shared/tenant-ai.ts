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
//     directions, and it hides a broken key indefinitely.
//  2. Every real call records its outcome, so Settings → AI connection reflects whether the key
//     actually works rather than whether it merely parses.

export type TenantAi = {
  provider: string;
  api_key: string | null;
  model: string | null;
  endpoint_url: string | null;
};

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

/** The tenant's active connection, or null to mean "use the platform key". Never throws. */
export async function resolveTenantAi(svc: any, tenantId: string): Promise<TenantAi | null> {
  try {
    const { data } = await svc.rpc("get_ai_connection_secret", { _tenant_id: tenantId });
    if (!data || data.connected !== true) return null;
    // A connection with no usable credential is not a connection. Anything but a self-hosted endpoint
    // needs a key, so treat a keyless row as absent rather than failing every extraction on it.
    if (!data.api_key && !data.endpoint_url) return null;
    return {
      provider: String(data.provider ?? ""),
      api_key: data.api_key ?? null,
      model: data.model ?? null,
      endpoint_url: data.endpoint_url ?? null,
    };
  } catch (_e) {
    return null;
  }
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
 * Text-only completion on the tenant's own account.
 *
 * Only call this when `conn` is non-null — a caller with no tenant connection should stay on its
 * existing platform path (the shared ai.ts gateway) rather than route through here, so the platform
 * behaviour is byte-for-byte unchanged for everyone who has not connected a key.
 */
export async function textRead(
  conn: TenantAi,
  opts: { system: string; user: string; maxTokens?: number; label: string; svc?: any; tenantId?: string },
): Promise<VisionResult> {
  const { system, user, maxTokens = 4096, label, svc, tenantId } = opts;

  const attempt = async (): Promise<VisionResult> => {
    if (conn.provider === "anthropic") {
      if (!conn.api_key) return { tenantFailed: "No API key is saved for your Anthropic connection." };
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": conn.api_key!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: conn.model || "claude-opus-5", max_tokens: maxTokens, system,
          messages: [{ role: "user", content: user }],
        }),
      });
      if (!r.ok) { console.error(`[${label}] anthropic`, r.status); return { error: r.status }; }
      const d = await r.json();
      return {
        text: (d?.content || []).filter((b: { type: string }) => b.type === "text")
          .map((b: { text: string }) => b.text).join(""),
      };
    }
    const base = conn.provider === "openai" ? "https://api.openai.com" : conn.endpoint_url;
    if (!base) return { tenantFailed: `Unknown AI provider "${conn.provider}".` };
    if (conn.provider === "openai" && !conn.api_key) {
      return { tenantFailed: "No API key is saved for your OpenAI connection." };
    }
    const r = await fetch(`${base.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(conn.api_key ? { Authorization: `Bearer ${conn.api_key}` } : {}),
      },
      body: JSON.stringify({
        model: conn.model || (conn.provider === "openai" ? "gpt-4o" : "default"),
        max_tokens: maxTokens,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }),
    });
    if (!r.ok) { console.error(`[${label}] ${base}`, r.status); return { error: r.status }; }
    const d = await r.json();
    return { text: d?.choices?.[0]?.message?.content ?? "" };
  };

  const out: VisionResult = await attempt()
    .catch((e): VisionResult => ({ tenantFailed: String((e as Error)?.message ?? e) }));
  return await settleTenantOutcome(out, svc, tenantId);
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
