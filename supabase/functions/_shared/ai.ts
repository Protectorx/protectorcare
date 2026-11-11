// OpenAI-chat-compatible adapter over the Anthropic Messages API.
// Callers keep their
// OpenAI-shaped request bodies ({ model, messages, stream, tools, tool_choice,
// max_tokens, response_format }) and OpenAI-shaped response parsing
// (choices[0].message.content / .tool_calls, or SSE choices[0].delta.content).
// This module translates both directions to/from Anthropic.

// Type-only import, so there is no runtime cycle: tenant-ai.ts imports this module for real.
import type { TenantAi as TenantAiConnection } from "./tenant-ai.ts";

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5";

// Provider selection. AI_PROVIDER=ollama|anthropic forces one; otherwise we auto-pick
// Ollama whenever its key is present, else Anthropic. All callers send OpenAI-shaped
// bodies, so Ollama Cloud's OpenAI-compatible endpoint is a near drop-in — no translation.
// Read per call (not at import) so the module imports cleanly in vitest, where Deno is stubbed per test.
const ollamaBaseUrl = () => (Deno.env.get("OLLAMA_BASE_URL") || "https://ollama.com").replace(/\/+$/, "");
// gpt-oss:120b: exists on Ollama Cloud, included in the account's free usage tier, and returned
// clean JSON in <1s on the 2026-09-23 probe. "qwen2.5" (the old default) 404s on Ollama Cloud,
// and the larger "pro" models 402 without paid credits. OLLAMA_MODEL still overrides this.
const OLLAMA_DEFAULT_MODEL = "gpt-oss:120b";

// Accepts BOTH env schemes seen in this project: LLM_PROVIDER (deployed variant) and
// AI_PROVIDER. Either forces the provider; otherwise we auto-pick Ollama whenever its key
// or base URL is present. This keeps repo and any prior manual deploy convergent.
export function aiProvider(): "ollama" | "anthropic" {
  const p = (Deno.env.get("LLM_PROVIDER") || Deno.env.get("AI_PROVIDER") || "").toLowerCase();
  if (p === "ollama") return "ollama";
  if (p === "anthropic") return "anthropic";
  return (Deno.env.get("OLLAMA_API_KEY") || Deno.env.get("OLLAMA_BASE_URL")) ? "ollama" : "anthropic";
}

/**
 * Error codes this adapter puts in its error bodies ({ error: { message, code } }) so a caller can tell
 * failures apart without parsing prose. A provider's own HTTP error passes through with its status and no
 * code (the caller maps the status).
 *   ai_not_configured     no platform key for the provider that would run the call
 *   ai_timeout            the provider did not answer within the caller's timeoutMs
 *   tenant_ai_unavailable the tenant's own connection can't be used (its saved key can't be read);
 *                         the call is NOT re-run on the platform key
 *   ai_provider_error     the request never reached the provider (network/DNS/TLS)
 */
export type AiAdapterErrorCode = "ai_not_configured" | "ai_timeout" | "tenant_ai_unavailable" | "ai_provider_error";

/** Optional per-call settings, passed through chatFor. */
export type ChatCallOptions = {
  /** Abort when the provider hasn't answered in this many ms (headers for a stream, the whole body otherwise). */
  timeoutMs?: number;
};

/** Where a platform call (no tenant connection) goes and which model it sends — the same decision chatCompletions makes. */
export type PlatformChatTarget = { provider: "anthropic" | "ollama"; model: string; configured: boolean };

export function platformChatTarget(model?: string, forced?: "ollama" | "anthropic"): PlatformChatTarget {
  const provider = forced ?? aiProvider();
  if (provider === "ollama") {
    return { provider, model: Deno.env.get("OLLAMA_MODEL") || OLLAMA_DEFAULT_MODEL, configured: !!Deno.env.get("OLLAMA_API_KEY") };
  }
  return { provider, model: toAnthropicModel(model), configured: !!Deno.env.get("ANTHROPIC_API_KEY") };
}

/** The model a call on a tenant's own connection sends — the same decision tenantChatCompletions makes. */
export function tenantChatModel(t: { provider: string; model: string | null }, requested?: string): string {
  if (t.provider === "anthropic") return t.model || toAnthropicModel(requested);
  // NEVER the caller's model id: call sites name gateway-specific models ("google/gemini-3-flash-preview",
  // "haiku") that only this adapter's Anthropic mapping understands.
  return t.model || (t.provider === "openai" ? "gpt-4o" : "default");
}

export function aiConfigured(): boolean {
  return aiProvider() === "ollama"
    ? !!(Deno.env.get("OLLAMA_API_KEY") || Deno.env.get("OLLAMA_BASE_URL"))
    : !!Deno.env.get("ANTHROPIC_API_KEY");
}

// Map the model ids the functions pass (Gemini-style) → Claude models.
// ANTHROPIC_MODEL overrides the default (flash) tier.
function toAnthropicModel(model?: string): string {
  const m = (model || "").toLowerCase();
  // A caller that names a real Claude model means it. Without this, "claude-opus-5" matches the
  // "opus" heuristic below and is silently rewritten to claude-opus-4-8 — a downgrade nobody asked
  // for, and invisible at the call site.
  if (m.startsWith("claude-")) return model!;
  if (m.includes("lite") || m.includes("haiku") || m.includes("mini") || m.includes("small")) {
    return "claude-haiku-4-5-20251001";
  }
  if (m.includes("pro") || m.includes("opus") || m.includes("thinking")) {
    return "claude-opus-4-8";
  }
  return Deno.env.get("ANTHROPIC_MODEL") || DEFAULT_MODEL;
}

// deno-lint-ignore no-explicit-any
type Any = any;

interface ChatBody {
  model?: string;
  messages: Array<{ role: string; content: Any }>;
  stream?: boolean;
  max_tokens?: number;
  temperature?: number;
  tools?: Array<{ type?: string; function: { name: string; description?: string; parameters?: Any } }>;
  tool_choice?: Any;
  response_format?: { type?: string };
}

// Map an OpenAI-shaped content value to Anthropic content blocks. Supports plain strings and
// arrays of {type:"text"|"image_url"} parts (vision) — a data: URL becomes a base64 image block,
// an http(s) URL becomes a url image block. Non-array/string → JSON string (unchanged behaviour).
function mapContent(content: Any): Any {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content);
  const blocks: Any[] = [];
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") {
      blocks.push({ type: "text", text: part.text });
    } else if (part?.type === "image_url" && part.image_url?.url) {
      const url: string = part.image_url.url;
      const dataMatch = url.match(/^data:([^;]+);base64,(.*)$/);
      if (dataMatch) {
        blocks.push({ type: "image", source: { type: "base64", media_type: dataMatch[1], data: dataMatch[2] } });
      } else {
        blocks.push({ type: "image", source: { type: "url", url } });
      }
    } else if (part?.type === "document" && (part.source || part.document_url?.url)) {
      // PDF documents — Claude reads these natively. Pass through a base64/url source.
      if (part.source) {
        blocks.push({ type: "document", source: part.source });
      } else {
        const url: string = part.document_url.url;
        const m = url.match(/^data:([^;]+);base64,(.*)$/);
        blocks.push({ type: "document", source: m ? { type: "base64", media_type: m[1], data: m[2] } : { type: "url", url } });
      }
    }
  }
  return blocks.length ? blocks : "";
}

// Extract just the text of a (possibly multimodal) content value — used for the system prompt,
// which Anthropic requires to be a string.
function contentText(content: Any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((p) => p?.type === "text").map((p) => p.text).join("\n");
  return JSON.stringify(content);
}

function buildAnthropicRequest(body: ChatBody): Any {
  const systemParts: string[] = [];
  const messages: Any[] = [];
  for (const m of body.messages || []) {
    if (m.role === "system") { systemParts.push(contentText(m.content)); continue; }
    messages.push({ role: m.role === "assistant" ? "assistant" : "user", content: mapContent(m.content) });
  }
  let system = systemParts.join("\n\n");
  if (body.response_format?.type === "json_object" || body.response_format?.type === "json_schema") {
    system += "\n\nRespond with a single valid JSON object only — no prose, no markdown code fences.";
  }

  const req: Any = {
    model: toAnthropicModel(body.model),
    max_tokens: body.max_tokens ?? 4096,
    messages: messages.length ? messages : [{ role: "user", content: "" }],
  };
  if (system.trim()) req.system = system.trim();
  if (typeof body.temperature === "number") req.temperature = body.temperature;

  if (body.tools?.length) {
    req.tools = body.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description ?? "",
      input_schema: t.function.parameters ?? { type: "object", properties: {} },
    }));
    const tc = body.tool_choice;
    if (tc && typeof tc === "object" && tc.function?.name) req.tool_choice = { type: "tool", name: tc.function.name };
    else if (tc === "required" || tc === "any") req.tool_choice = { type: "any" };
    else if (tc === "auto") req.tool_choice = { type: "auto" };
  }
  return req;
}

function toOpenAiCompletion(anthropic: Any): Any {
  const blocks = anthropic?.content || [];
  let text = "";
  const toolCalls: Any[] = [];
  for (const b of blocks) {
    if (b.type === "text") text += b.text;
    else if (b.type === "tool_use") {
      toolCalls.push({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
    }
  }
  const message: Any = { role: "assistant", content: text || null };
  if (toolCalls.length) message.tool_calls = toolCalls;
  return {
    id: anthropic?.id ?? "chatcmpl",
    object: "chat.completion",
    model: anthropic?.model,
    choices: [{ index: 0, message, finish_reason: anthropic?.stop_reason === "tool_use" ? "tool_calls" : "stop" }],
    usage: anthropic?.usage
      ? {
          prompt_tokens: anthropic.usage.input_tokens ?? 0,
          completion_tokens: anthropic.usage.output_tokens ?? 0,
          total_tokens: (anthropic.usage.input_tokens ?? 0) + (anthropic.usage.output_tokens ?? 0),
        }
      : undefined,
  };
}

// Translate Anthropic's SSE stream → OpenAI chat.completion.chunk SSE (text only;
// the tool-calling paths use non-streaming requests).
function translateStream(body: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const reader = body.getReader();
  let buffer = "";
  const chunk = (delta: Any, finish: string | null) =>
    encoder.encode(`data: ${JSON.stringify({ id: "chatcmpl-stream", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);

  return new ReadableStream({
    async start(controller) {
      controller.enqueue(chunk({ role: "assistant", content: "" }, null));
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (!t.startsWith("data:")) continue;
            const payload = t.slice(5).trim();
            if (!payload) continue;
            try {
              const evt = JSON.parse(payload);
              if (evt.type === "content_block_delta" && evt.delta?.type === "text_delta") {
                controller.enqueue(chunk({ content: evt.delta.text }, null));
              }
            } catch { /* ignore keepalives / non-JSON */ }
          }
        }
        controller.enqueue(chunk({}, "stop"));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      } catch (e) {
        controller.error(e);
        return;
      }
      controller.close();
    },
    cancel() { reader.cancel(); },
  });
}

const errJson = (message: string, status: number, code?: AiAdapterErrorCode, upstream?: Response) => {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  // Keep the provider's Retry-After on a 429/529, so the caller can say when to try again.
  const retryAfter = upstream?.headers.get("retry-after");
  if (retryAfter) headers["Retry-After"] = retryAfter;
  return new Response(JSON.stringify({ error: code ? { message, code } : { message } }), { status, headers });
};

/**
 * A deadline for one provider call. Without one a stalled provider holds the request (and the help
 * assistant's "Looking for an answer…") until the edge runtime kills it. The abort also cancels a body
 * that is still being read. A stream stops the clock once its headers arrive: a long answer that is
 * still arriving must not be cut off.
 */
function startDeadline(timeoutMs?: number) {
  const ctrl = new AbortController();
  let expired = false;
  const timer = timeoutMs && timeoutMs > 0
    ? setTimeout(() => { expired = true; ctrl.abort(); }, timeoutMs)
    : undefined;
  return {
    signal: timeoutMs && timeoutMs > 0 ? ctrl.signal : undefined,
    expired: () => expired,
    clear: () => { if (timer !== undefined) clearTimeout(timer); },
    timeoutResponse: () => errJson(`The AI provider didn't answer within ${Math.round((timeoutMs ?? 0) / 1000)} s.`, 504, "ai_timeout"),
  };
}

const failMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Ollama Cloud (or any OpenAI-compatible Ollama endpoint via OLLAMA_BASE_URL). Callers
// already send and parse OpenAI-shaped payloads, so we proxy through: swap in the configured
// model, add the bearer key, and stream the response straight back (JSON or SSE) — Ollama
// returns OpenAI-shaped responses, so no translation is needed.
async function ollamaChatCompletions(body: ChatBody, model: string, timeoutMs?: number): Promise<Response> {
  const key = Deno.env.get("OLLAMA_API_KEY");
  if (!key) return errJson("OLLAMA_API_KEY not configured", 500, "ai_not_configured");
  const url = `${ollamaBaseUrl()}/v1/chat/completions`;
  const payload = { ...body, model };
  const deadline = startDeadline(timeoutMs);
  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: deadline.signal,
    });
    const headers: Record<string, string> = { "Content-Type": upstream.headers.get("Content-Type") || "application/json" };
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) headers["Retry-After"] = retryAfter;
    if (body.stream) {
      deadline.clear();
      return new Response(upstream.body, { status: upstream.status, headers });
    }
    // Read the whole reply inside the deadline (a provider can send headers and then stall).
    const text = await upstream.text();
    return new Response(text, { status: upstream.status, headers });
  } catch (e) {
    if (deadline.expired()) return deadline.timeoutResponse();
    return errJson(`ollama request failed: ${failMessage(e)}`, 503, "ai_provider_error");
  } finally {
    deadline.clear();
  }
}

/** The Anthropic leg, shared by the platform key and a tenant's own Anthropic connection. */
async function anthropicChatCompletions(
  key: string, body: ChatBody, modelOverride?: string | null, timeoutMs?: number,
): Promise<Response> {
  const req = buildAnthropicRequest(body);
  if (modelOverride) req.model = modelOverride;
  const deadline = startDeadline(timeoutMs);
  try {
    let upstream: Response;
    try {
      upstream = await fetch(ANTHROPIC_URL, {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "Content-Type": "application/json" },
        body: JSON.stringify({ ...req, stream: !!body.stream }),
        signal: deadline.signal,
      });
    } catch (e) {
      if (deadline.expired()) return deadline.timeoutResponse();
      return errJson(`anthropic request failed: ${failMessage(e)}`, 503, "ai_provider_error");
    }

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "");
      if (deadline.expired()) return deadline.timeoutResponse();
      return errJson(errText.slice(0, 800), upstream.status, undefined, upstream);
    }

    if (!body.stream) {
      let data: unknown;
      try {
        data = await upstream.json();
      } catch (e) {
        if (deadline.expired()) return deadline.timeoutResponse();
        throw e;
      }
      return new Response(JSON.stringify(toOpenAiCompletion(data)), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    deadline.clear();
    return new Response(translateStream(upstream.body!, req.model), {
      status: 200,
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "Connection": "keep-alive" },
    });
  } finally {
    deadline.clear();
  }
}

/**
 * Send the request to the TENANT'S OWN provider instead of ours.
 *
 * OpenAI and self-hosted endpoints need no translation at all — `body` is already OpenAI-shaped, so
 * it forwards verbatim and the upstream response (JSON or SSE) passes straight back. Only Anthropic
 * needs the existing two-way translation, which is why that leg is shared rather than duplicated.
 */
async function tenantChatCompletions(t: TenantAiConnection, body: ChatBody, timeoutMs?: number): Promise<Response> {
  // Fail closed: a connection whose saved key can't be read is the tenant's broken connection, never a
  // reason to run the call on our key (tenant-ai.ts rule 1).
  if (t.unreadable) return errJson(t.unreadable, 503, "tenant_ai_unavailable");
  if (t.provider === "anthropic") {
    if (!t.api_key) return errJson("No API key is saved for your Anthropic connection.", 400);
    return await anthropicChatCompletions(t.api_key, body, tenantChatModel(t, body.model), timeoutMs);
  }

  const base = t.provider === "openai" ? "https://api.openai.com" : t.endpoint_url;
  if (!base) return errJson(`Unknown AI provider "${t.provider}".`, 400);
  if (t.provider === "openai" && !t.api_key) {
    return errJson("No API key is saved for your OpenAI connection.", 400);
  }

  // NEVER forward the caller's model id here. Call sites name gateway-specific models
  // ("google/gemini-3-flash-preview", "haiku") that this adapter maps to Claude — passing one to
  // OpenAI or a self-hosted endpoint is a guaranteed "unknown model" 400. Use what the tenant
  // configured, or that provider's own default.
  const model = tenantChatModel(t, body.model);

  const deadline = startDeadline(timeoutMs);
  try {
    let upstream: Response;
    try {
      upstream = await fetch(`${base.replace(/\/+$/, "")}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(t.api_key ? { Authorization: `Bearer ${t.api_key}` } : {}),
        },
        body: JSON.stringify({ ...body, model }),
        signal: deadline.signal,
      });
    } catch (e) {
      if (deadline.expired()) return deadline.timeoutResponse();
      return errJson(`your AI endpoint failed: ${failMessage(e)}`, 503, "ai_provider_error");
    }
    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "");
      if (deadline.expired()) return deadline.timeoutResponse();
      return errJson(errText.slice(0, 800), upstream.status, undefined, upstream);
    }
    const headers = { "Content-Type": upstream.headers.get("Content-Type") || "application/json" };
    if (body.stream) {
      deadline.clear();
      return new Response(upstream.body, { status: upstream.status, headers });
    }
    try {
      const text = await upstream.text();
      return new Response(text, { status: upstream.status, headers });
    } catch (e) {
      if (deadline.expired()) return deadline.timeoutResponse();
      throw e;
    }
  } finally {
    deadline.clear();
  }
}

/** Drop-in replacement for a POST to the OpenAI-compatible chat/completions endpoint.
 *  Returns a Response shaped like that endpoint (JSON, or SSE when stream=true).
 *
 *  Pass `opts.tenant` to run the call on that tenant's own account. Prefer `chatFor()` in
 *  tenant-ai.ts, which resolves the connection and records whether it worked. */
export async function chatCompletions(
  body: ChatBody,
  opts?: { provider?: "ollama" | "anthropic"; tenant?: TenantAiConnection | null } & ChatCallOptions,
): Promise<Response> {
  if (opts?.tenant) return tenantChatCompletions(opts.tenant, body, opts.timeoutMs);

  // platformChatTarget is also what ai-assistant's help_status reports, so Settings shows this decision.
  const target = platformChatTarget(body.model, opts?.provider);
  if (target.provider === "ollama") return ollamaChatCompletions(body, target.model, opts?.timeoutMs);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return errJson("ANTHROPIC_API_KEY not configured", 500, "ai_not_configured");
  return await anthropicChatCompletions(key, body, target.model, opts?.timeoutMs);
}
