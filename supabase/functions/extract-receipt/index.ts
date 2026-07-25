// Receipt OCR: extract amount / date / merchant / suggested category from a receipt photo using a
// vision-capable model. Vision runs through Ollama (a vision-capable OLLAMA_VISION_MODEL) when
// configured, else Anthropic; if neither is set it returns { available: false } so the UI falls back
// to manual entry with the receipt still attached. Honest degradation — never claims an extraction it
// couldn't do. Self-contained so it deploys without the shared AI adapter bundle.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const CATEGORIES = ["km_reimbursement", "participant_activity", "meals", "supplies", "phone_data", "travel", "equipment", "software", "training", "other"];
const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // ~6 MB base64 payload cap

const ollamaVision = () => Deno.env.get("OLLAMA_API_KEY") && Deno.env.get("OLLAMA_VISION_MODEL");
const anthropicVision = () => Deno.env.get("ANTHROPIC_API_KEY");

/** Read an image via the configured vision provider (Ollama preferred). Returns {text} | {error}. */
// deno-lint-ignore no-explicit-any
async function visionText(prompt: string, mime: string, b64: string): Promise<any> {
  if (ollamaVision()) {
    const base = (Deno.env.get("OLLAMA_BASE_URL") || "https://ollama.com").replace(/\/+$/, "");
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("OLLAMA_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: Deno.env.get("OLLAMA_VISION_MODEL"), max_tokens: 512, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } }] }] }),
    });
    if (!r.ok) { console.error("[extract-receipt] ollama", r.status); return { error: r.status }; }
    const d = await r.json();
    return { text: d?.choices?.[0]?.message?.content ?? "" };
  }
  const key = anthropicVision();
  if (!key) return { error: "no_provider" };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 512, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image", source: { type: "base64", media_type: mime, data: b64 } }] }] }),
  });
  if (!r.ok) { console.error("[extract-receipt] anthropic", r.status); return { error: r.status }; }
  const d = await r.json();
  return { text: (d?.content || []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("") };
}

serveWithSentry("extract-receipt", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });
    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await anon.auth.getUser();
    if (!user) return json(401, { error: "unauthorized" });

    // No vision provider configured → tell the client to fall back to manual entry.
    if (!ollamaVision() && !anthropicVision()) return json(200, { available: false });

    const body = await req.json().catch(() => ({}));
    const imageBase64: string = body.image_base64 || "";
    const mime: string = body.mime || "image/jpeg";
    if (!imageBase64) return json(400, { error: "image_base64 required" });
    if (imageBase64.length > MAX_IMAGE_BYTES) return json(413, { error: "image_too_large" });

    const prompt =
      "You are a receipt-scanning assistant. Read the receipt image and return ONLY a JSON object with keys: " +
      "amount (number, the TOTAL paid), date (YYYY-MM-DD), merchant (string), " +
      `category (one of ${CATEGORIES.join(", ")} — best guess for a disability-support worker's expense), ` +
      "confidence (0-1). Use null for anything not clearly legible. No prose, no code fences.";

    const vr = await visionText(prompt, mime, imageBase64);
    if (vr.error != null) return json(200, { available: true, extracted: null, error: "ocr_failed" });
    const text: string = vr.text ?? "";
    let extracted: Record<string, unknown> | null = null;
    try {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) {
        const p = JSON.parse(m[0]);
        const cat = typeof p.category === "string" && CATEGORIES.includes(p.category) ? p.category : null;
        extracted = {
          amount: typeof p.amount === "number" ? p.amount : (p.amount ? Number(String(p.amount).replace(/[^0-9.]/g, "")) || null : null),
          date: typeof p.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? p.date : null,
          merchant: typeof p.merchant === "string" ? p.merchant.slice(0, 120) : null,
          category: cat,
          confidence: typeof p.confidence === "number" ? p.confidence : null,
        };
      }
    } catch { /* fall through to null */ }

    return json(200, { available: true, extracted });
  } catch (err) {
    console.error("[extract-receipt] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
