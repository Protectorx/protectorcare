// @ts-nocheck
// Generate a form definition from a plain-language prompt.
//
// ROUTES THROUGH THE TENANT'S OWN AI WHERE THEY HAVE ONE. If the tenant has configured a connection
// (the MCP / bring-your-own-AI module), inference runs on their account and their key, and no
// allowance applies. Otherwise it falls back to the platform key. Which path was used is returned to
// the caller and recorded on the saved form, so provenance is never guesswork.
//
// The function returns RAW generated JSON. It is deliberately NOT saved here: the client validates it
// with src/lib/form-schema.ts and a human reviews it before anything is published. A model proposing
// a clinical intake question is not the same as a provider agreeing to ask it.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const FIELD_TYPES = [
  "short_text", "long_text", "number", "date", "yes_no",
  "single_choice", "multi_choice", "rating", "email", "phone",
];

const SYSTEM_PROMPT = `You design forms for an Australian NDIS and aged-care provider platform.

Return ONLY a JSON object, no prose and no code fences, shaped exactly:
{"title":string,"description":string,"fields":[{"key":string,"label":string,"type":string,"required":boolean,"help":string,"options":string[],"min":number,"max":number,"clinical":boolean}]}

Rules:
- "type" MUST be one of: ${FIELD_TYPES.join(", ")}.
- "key" is snake_case, unique, derived from the label.
- Include "options" (2 or more) only for single_choice and multi_choice.
- Include "min"/"max" only for number and rating.
- Set "clinical": true for any field capturing medication, diagnosis, allergy, treatment,
  practitioner or other health information.
- Use Australian spelling and NDIS/aged-care terminology.
- Ask only what the described purpose needs. Do not invent unrelated questions.
- Never request a payment card, password, tax file number, or government identifier beyond an
  NDIS participant number where the purpose plainly requires it.
- Maximum 30 fields.`;

async function callAnthropic(apiKey: string, model: string, prompt: string) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: model || "claude-opus-5",
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return j?.content?.[0]?.text ?? "";
}

async function callOpenAI(apiKey: string, model: string, prompt: string) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: model || "gpt-4o",
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return j?.choices?.[0]?.message?.content ?? "";
}

async function callEndpoint(url: string, apiKey: string | null, model: string, prompt: string) {
  // Generic MCP / self-hosted endpoint: OpenAI-compatible chat completion shape, which Ollama and
  // most gateways speak.
  const res = await fetch(url.replace(/\/+$/, "") + "/v1/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: model || "default",
      messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: prompt }],
      stream: false,
    }),
  });
  if (!res.ok) throw new Error(`Endpoint ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return j?.choices?.[0]?.message?.content ?? j?.message?.content ?? "";
}

/** Models wrap JSON in prose or fences often enough that this is required, not defensive padding. */
function extractJson(text: string): unknown {
  const cleaned = String(text ?? "").replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through */ }
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try { return JSON.parse(cleaned.slice(first, last + 1)); } catch { /* fall through */ }
  }
  throw new Error("The model did not return usable JSON.");
}

serveWithSentry("generate-form", async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const auth = req.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);

    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: auth } },
    });
    const { data: { user } } = await anon.auth.getUser(auth.replace("Bearer ", ""));
    if (!user?.id) return json({ error: "Unauthorized" }, 401);

    const { prompt, form_kind } = await req.json();
    if (!prompt || String(prompt).trim().length < 10) {
      return json({ error: "Describe the form you need in a sentence or two." }, 400);
    }

    const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: profile } = await svc.from("profiles").select("tenant_id").eq("id", user.id).single();
    const tenantId = profile?.tenant_id;
    if (!tenantId) return json({ error: "No workspace" }, 403);

    // Prefer the tenant's own connection. This is the module the pricing calls "Connect your API/MCP".
    const { data: conn } = await svc.rpc("get_ai_connection_secret", { _tenant_id: tenantId });
    const useOwn = conn?.connected === true;

    let raw = "";
    let source = "platform";
    let model = "";

    const userPrompt =
      `Design a ${form_kind || "form"} for this purpose:\n\n${String(prompt).trim()}`;

    if (useOwn) {
      source = `tenant:${conn.provider}`;
      model = conn.model ?? "";
      try {
        if (conn.provider === "anthropic") raw = await callAnthropic(conn.api_key, model, userPrompt);
        else if (conn.provider === "openai") raw = await callOpenAI(conn.api_key, model, userPrompt);
        else raw = await callEndpoint(conn.endpoint_url, conn.api_key ?? null, model, userPrompt);
        // Only a call that actually succeeded may mark the connection verified.
        await svc.rpc("record_ai_connection_check", { _tenant_id: tenantId, _ok: true, _error: null });
      } catch (e) {
        await svc.rpc("record_ai_connection_check", {
          _tenant_id: tenantId, _ok: false, _error: String(e?.message ?? e),
        });
        // Do NOT silently fall back to the platform key: the customer chose to run inference on their
        // own account, and quietly billing us instead would be a surprise both ways.
        return json({
          error: `Your AI connection failed: ${String(e?.message ?? e)}`,
          source, connection_failed: true,
        }, 502);
      }
    } else {
      const platformKey = Deno.env.get("ANTHROPIC_API_KEY");
      if (!platformKey) {
        return json({
          error: "No AI is configured. Connect your own AI under Settings → AI connection.",
          source: "none",
        }, 503);
      }
      model = "claude-opus-5";
      raw = await callAnthropic(platformKey, model, userPrompt);
    }

    let parsed: unknown;
    try { parsed = extractJson(raw); }
    catch (e) { return json({ error: String(e?.message ?? e), source }, 502); }

    // Returned unvalidated and unsaved on purpose: the client validates with form-schema.ts and a
    // human reviews before anything can be published.
    return json({ draft: parsed, source, model });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
