// Read a third-party provider invoice that a plan manager has received, so the operator confirms
// figures rather than keying them. Extraction is ADVISORY — nothing here writes an invoice or
// touches a budget; convert_pm_intake_to_invoice does that, from values the operator has seen.
//
// Vision runs through Ollama (a vision-capable OLLAMA_VISION_MODEL) when configured, else Anthropic;
// PDFs are read natively by Anthropic only (Ollama = images), which matters here because provider
// invoices arrive as PDFs far more often than as photos. Honest degradation throughout: no vision
// provider → { available:false } and the operator keys the invoice by hand, which still works.
//
// Authorisation is entity membership, NOT a tenant staff role — the caller is a plan manager
// operating in their own portal, and they may only read intake records for their own entity.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const IMG: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const FLOW = "pm_provider_invoice";

const ollamaVision = () => Deno.env.get("OLLAMA_API_KEY") && Deno.env.get("OLLAMA_VISION_MODEL");
const anthropicVision = () => Deno.env.get("ANTHROPIC_API_KEY");

// deno-lint-ignore no-explicit-any
async function anthropicCall(key: string, prompt: string, block: any): Promise<any> {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-4-5-20251001", max_tokens: 900, messages: [{ role: "user", content: [{ type: "text", text: prompt }, block] }] }),
  });
  if (!r.ok) { console.error("[extract-provider-invoice] anthropic", r.status); return { error: r.status }; }
  const d = await r.json();
  return { text: (d?.content || []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("") };
}

// deno-lint-ignore no-explicit-any
async function visionExtract(prompt: string, mediaType: string, b64: string, isPdf: boolean): Promise<any> {
  if (isPdf) {
    const key = anthropicVision();
    if (!key) return { unsupported: "pdf" };
    return await anthropicCall(key, prompt, { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } });
  }
  if (ollamaVision()) {
    const base = (Deno.env.get("OLLAMA_BASE_URL") || "https://ollama.com").replace(/\/+$/, "");
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("OLLAMA_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: Deno.env.get("OLLAMA_VISION_MODEL"), max_tokens: 900, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${mediaType};base64,${b64}` } }] }] }),
    });
    if (!r.ok) { console.error("[extract-provider-invoice] ollama", r.status); return { error: r.status }; }
    const d = await r.json();
    return { text: d?.choices?.[0]?.message?.content ?? "" };
  }
  const key = anthropicVision();
  if (!key) return { none: true };
  return await anthropicCall(key, prompt, { type: "image", source: { type: "base64", media_type: mediaType, data: b64 } });
}

/** Money as written on an invoice: strip currency and thousands separators, keep the decimal. */
const money = (v: unknown) => {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : null;
};
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const isoDate = (v: unknown) => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

serveWithSentry("extract-provider-invoice", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });
    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await anon.auth.getUser();
    if (!user) return json(401, { error: "unauthorized" });

    const { intake_id } = await req.json().catch(() => ({}));
    if (!intake_id) return json(400, { error: "intake_id required" });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: intake } = await admin
      .from("pm_invoice_intake")
      .select("id, entity_id, status, file_bucket, file_path, file_mime")
      .eq("id", intake_id).maybeSingle();
    if (!intake) return json(404, { error: "not_found" });

    // The caller must administer the entity that received this invoice. Service-role reads above
    // bypass RLS, so this check is the only thing standing between one plan manager and another's
    // documents — do not remove it.
    const { data: membership } = await admin
      .from("business_entity_members")
      .select("id").eq("entity_id", intake.entity_id).eq("user_id", user.id)
      .eq("active", true).in("role", ["owner", "admin"]).maybeSingle();
    if (!membership) return json(403, { error: "forbidden" });

    if (!intake.file_path) {
      return json(200, { available: true, extracted: null, note: "no_document", issues: ["No document was attached — enter the invoice details manually."] });
    }

    let isTrained = false; let hint = "";
    try {
      const { data: stats } = await anon.rpc("ai_extraction_stats", { _flow: FLOW });
      const s = stats as { is_trained?: boolean; recent_corrections?: string[] } | null;
      isTrained = !!s?.is_trained;
      const corr = s?.recent_corrections;
      if (Array.isArray(corr) && corr.length) {
        hint = `\n\nLEARN FROM PAST OPERATOR CORRECTIONS — do NOT repeat these:\n${corr.map((c, i) => `${i + 1}. ${c}`).join("\n")}`;
      }
    } catch { /* the learning loop is optional; extraction still runs without it */ }

    if (!ollamaVision() && !anthropicVision()) return json(200, { available: false, is_trained: isTrained });

    const ext = (intake.file_path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]) ?? "";
    const isImg = !!IMG[ext]; const isPdf = ext === "pdf";
    if (!isImg && !isPdf) {
      return json(200, { available: true, extracted: null, is_trained: isTrained, note: "unsupported_format", issues: [`This is a .${ext} file — automatic reading needs a PDF or an image. Enter the details manually.`] });
    }

    // Quarantine gate. A confirmed-infected file is never opened, by anything.
    const { data: scan } = await admin.from("upload_scans").select("scan_status")
      .eq("bucket", intake.file_bucket ?? "pm-invoices").eq("path", intake.file_path).maybeSingle();
    if ((scan as { scan_status?: string } | null)?.scan_status === "infected") {
      return json(200, { available: true, extracted: null, is_trained: isTrained, note: "quarantined", issues: ["This document was flagged by malware scanning and cannot be opened."] });
    }

    const { data: fileData, error: dlErr } = await admin.storage.from(intake.file_bucket ?? "pm-invoices").download(intake.file_path);
    if (dlErr || !fileData) return json(200, { available: true, extracted: null, is_trained: isTrained, issues: ["Couldn't open the attached document."] });
    const bytes = new Uint8Array(await fileData.arrayBuffer());
    if (bytes.length > 8 * 1024 * 1024) {
      return json(200, { available: true, extracted: null, is_trained: isTrained, issues: ["Document is too large to read automatically — enter the details manually."] });
    }
    let bin = ""; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin);

    const prompt = `You are reading a tax invoice that an Australian NDIS service provider has sent to a plan manager for payment on a participant's behalf.

Extract these fields and return ONLY a JSON object with exactly these keys:
  provider_name       string  - the business ISSUING the invoice (who gets paid), not the plan manager and not the participant
  provider_abn        string  - the issuing business's ABN, digits only, or null
  invoice_number      string  - the provider's own invoice number, or null
  invoice_date        string  - YYYY-MM-DD, the invoice date
  due_date            string  - YYYY-MM-DD, or null if not stated
  total               number  - the GST-INCLUSIVE amount payable
  tax_amount          number  - the GST component, or 0 if the invoice states no GST (most NDIS supports are GST-free)
  support_item_number string  - the NDIS support item / line item code if one appears (e.g. 01_011_0107_1_1), or null
  participant_name    string  - the participant the supports were delivered to, or null
  confidence          number  - 0 to 1, how confident you are that you read this correctly
  notes               string  - short; flag anything unusual: altered figures, illegible text, a credit note rather than an invoice, a statement covering several invoices

Rules: use null for anything not clearly legible — never guess a figure or an ABN. If the document shows a total and a GST line, tax_amount is the GST line, not a recomputation. If it says "GST Free" or shows no GST, tax_amount is 0.${hint}`;

    const vr = await visionExtract(prompt, isPdf ? "application/pdf" : IMG[ext], b64, isPdf);
    if (vr.unsupported === "pdf") {
      return json(200, { available: true, extracted: null, is_trained: isTrained, note: "pdf_needs_image", issues: ["This is a PDF and the configured reader only handles images. Set ANTHROPIC_API_KEY to read PDFs, or enter the details manually."] });
    }
    if (vr.none) return json(200, { available: false, is_trained: isTrained });
    if (vr.error != null) return json(200, { available: true, extracted: null, is_trained: isTrained, error: "ocr_failed", issues: ["The document reader was unavailable — enter the details manually."] });

    let raw: Record<string, unknown> | null = null;
    try { const m = String(vr.text ?? "").match(/\{[\s\S]*\}/); if (m) raw = JSON.parse(m[0]); } catch { raw = null; }
    if (!raw) return json(200, { available: true, extracted: null, is_trained: isTrained, issues: ["Couldn't read structured data from the document."] });

    // Normalise before it reaches the operator, so what they confirm is what gets stored.
    const extracted = {
      provider_name: str(raw.provider_name),
      provider_abn: str(raw.provider_abn)?.replace(/\D/g, "") || null,
      invoice_number: str(raw.invoice_number),
      invoice_date: isoDate(raw.invoice_date),
      due_date: isoDate(raw.due_date),
      total: money(raw.total),
      tax_amount: money(raw.tax_amount) ?? 0,
      support_item_number: str(raw.support_item_number),
      participant_name: str(raw.participant_name),
    };

    const issues: string[] = [];
    const note = str(raw.notes);
    if (note) issues.push(`Reader note: ${note}`);
    if (extracted.total == null) issues.push("No total could be read — enter the amount manually.");
    if (!extracted.invoice_number) issues.push("No invoice number was found. Without one the duplicate-payment check cannot run on this invoice.");
    if (extracted.provider_abn && extracted.provider_abn.length !== 11) {
      issues.push(`The ABN read from the document has ${extracted.provider_abn.length} digits, not 11 — check it before paying.`);
    }
    if (extracted.total != null && extracted.tax_amount > extracted.total) {
      issues.push("The GST figure read is larger than the total — check both before paying.");
    }

    const confidence = typeof raw.confidence === "number" ? raw.confidence : null;

    // Persist under the CALLER's identity, so the RPC's own membership check applies and the row
    // is attributable. Never write extraction results with the service-role client.
    const { error: saveErr } = await anon.rpc("save_pm_intake_extraction", {
      _intake_id: intake_id,
      _status: "ok",
      _extraction: extracted,
      _error: null,
    });
    if (saveErr) console.error("[extract-provider-invoice] save failed", saveErr.message);

    return json(200, {
      available: true,
      flow: FLOW,
      extracted,
      issues,
      confidence,
      is_trained: isTrained,
      // Advisory only: there is no auto-convert path. A person confirms every invoice before it
      // becomes payable, because the next step after this is money leaving a participant's plan.
      recommendation: issues.length === 0 && typeof confidence === "number" && confidence >= 0.9 ? "looks_clean" : "check_carefully",
      saved: !saveErr,
    });
  } catch (err) {
    console.error("[extract-provider-invoice] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
