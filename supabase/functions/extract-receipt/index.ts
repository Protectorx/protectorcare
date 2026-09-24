// Receipt OCR: extract amount / date / merchant / suggested category from a receipt photo using a
// vision-capable model. Reading runs on the TENANT'S OWN AI connection when they have configured one
// (see _shared/tenant-ai.ts), else the platform key — Ollama when a vision model is set, else
// Anthropic. If nothing is available it returns { available: false } so the UI falls back to manual
// entry with the receipt still attached. Honest degradation — never claims an extraction it couldn't do.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { platformVisionConfigured, resolveTenantAi, visionRead } from "../_shared/tenant-ai.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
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

    // The tenant's own AI connection is preferred over the platform key, so availability depends on
    // whether EITHER exists — a tenant who brought their own key still gets OCR when we hold none.
    const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: profile } = await svc.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle();
    // A missing profile is not fatal here: the receipt still gets read on the platform key. Only the
    // "bill it to their own account" step needs a tenant.
    const tenantId = profile?.tenant_id as string | undefined;
    const conn = tenantId ? await resolveTenantAi(svc, tenantId) : null;
    if (!conn && !platformVisionConfigured()) return json(200, { available: false });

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

    const vr = await visionRead(conn, {
      prompt, b64: imageBase64, mediaType: mime, maxTokens: 512,
      label: "extract-receipt", svc, tenantId,
    });
    if ("tenantFailed" in vr) {
      // Their key, their problem to fix — and saying so beats a generic failure they can't act on.
      return json(200, {
        available: true, extracted: null, error: "connection_failed",
        note: `Your AI connection failed (${vr.tenantFailed}). Check Settings → AI connection.`,
      });
    }
    if ("none" in vr || "unsupported" in vr) return json(200, { available: false });
    if ("error" in vr) return json(200, { available: true, extracted: null, error: "ocr_failed" });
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
