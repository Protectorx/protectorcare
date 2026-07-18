// Receipt OCR: extract amount / date / merchant / suggested category from a receipt photo using a
// vision-capable model. Requires a vision provider (ANTHROPIC_API_KEY — Claude is multimodal); if
// none is configured it returns { available: false } so the UI falls back to manual entry with the
// receipt still attached. Honest degradation — never claims an extraction it couldn't do.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { chatCompletions } from "../_shared/ai.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const CATEGORIES = ["km_reimbursement", "participant_activity", "meals", "supplies", "phone_data", "travel", "equipment", "software", "training", "other"];
const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // ~6 MB base64 payload cap

serveWithSentry("extract-receipt", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });
    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await anon.auth.getUser();
    if (!user) return json(401, { error: "unauthorized" });

    // No vision provider configured → tell the client to fall back to manual entry.
    if (!Deno.env.get("ANTHROPIC_API_KEY")) return json(200, { available: false });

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

    // Force the Anthropic (vision) provider — the default provider may be a text-only model.
    const resp = await chatCompletions({
      model: "claude-haiku", // vision-capable, cheap
      max_tokens: 512,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:${mime};base64,${imageBase64}` } },
        ],
      }],
    }, { provider: "anthropic" });

    if (!resp.ok) {
      const t = await resp.text().catch(() => "");
      console.error("[extract-receipt] ai error", resp.status, t.slice(0, 300));
      return json(200, { available: true, extracted: null, error: "ocr_failed" });
    }
    const data = await resp.json();
    const text: string = data?.choices?.[0]?.message?.content ?? "";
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
