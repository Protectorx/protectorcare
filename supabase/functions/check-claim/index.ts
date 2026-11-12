// AI claim-document check. Given a claim submission (reimbursement / provider_invoice / plan_review)
// with an attached document, extract the key fields and validate them against what was claimed.
// Vision runs through Ollama (a vision-capable OLLAMA_VISION_MODEL) when configured, else Anthropic;
// PDFs are read natively by Anthropic only (Ollama = images). Uses the flow-keyed learning loop:
// past reviewer corrections are injected into the prompt (ai_extraction_stats), and is_trained gates
// auto-approval. Honest degradation: no vision provider → { available:false }; PDF with only Ollama →
// manual review. Self-contained so it deploys without the shared AI adapter bundle.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { platformVisionConfigured, resolveTenantAi, visionRead } from "../_shared/tenant-ai.ts";
import { claimFilePathOk, submissionTenantRefusal } from "../_shared/storage-path.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const CLAIM_TYPES = new Set(["reimbursement", "provider_invoice", "plan_review"]);
const IMG: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const num = (v: unknown) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : null; };

serveWithSentry("check-claim", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });
    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await anon.auth.getUser();
    if (!user) return json(401, { error: "unauthorized" });
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", user.id);
    if (!(roles ?? []).some((r: { role: string }) => ["company_admin", "platform_admin", "manager"].includes(r.role))) return json(403, { error: "forbidden" });

    const { submission_id } = await req.json().catch(() => ({}));
    if (!submission_id) return json(400, { error: "submission_id required" });
    const { data: sub } = await admin.from("form_submissions").select("id, tenant_id, form_type, payload").eq("id", submission_id).maybeSingle();
    // Only a submission of the caller's own tenant (task #12 round 4): the service role reads any submission, its
    // file and its tenant's AI connection. Another tenant's submission answers as not found, like a missing one.
    const { data: callerTenant, error: tenantErr } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
    if (tenantErr) return json(500, { error: "tenant_lookup_failed" });
    if (!sub || submissionTenantRefusal(sub.tenant_id, callerTenant)) return json(404, { error: "not_found" });
    if (!CLAIM_TYPES.has(sub.form_type)) return json(400, { error: "not_a_claim" });
    const payload = (sub.payload ?? {}) as Record<string, string>;
    const filePath = payload.claim_file;
    if (!filePath) return json(200, { available: true, extracted: null, note: "no_document", issues: ["No document was attached to this claim."] });
    // The claim's own upload only: submit-form stores it at claims/{submission}/{file} (the service role opens any path).
    if (!claimFilePathOk(filePath, sub.id)) return json(200, { available: true, extracted: null, note: "bad_document_path", issues: ["The attached document is not this claim's own upload, so it was not opened. Please review manually."] });

    const flow = `claim_${sub.form_type}`;
    let isTrained = false; let hint = "";
    try {
      const { data: stats } = await anon.rpc("ai_extraction_stats", { _flow: flow });
      const s = stats as { is_trained?: boolean; recent_corrections?: string[] } | null;
      isTrained = !!s?.is_trained;
      const corr = s?.recent_corrections;
      if (Array.isArray(corr) && corr.length) hint = `\n\nLEARN FROM PAST REVIEWER CORRECTIONS — do NOT repeat these:\n${corr.map((c, i) => `${i + 1}. ${c}`).join("\n")}`;
    } catch { /* optional */ }

    // This claim's tenant pays for the read when they have connected their own AI.
    const conn = sub.tenant_id ? await resolveTenantAi(admin, sub.tenant_id) : null;
    if (!conn && !platformVisionConfigured()) return json(200, { available: false, is_trained: isTrained });

    const ext = (filePath.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]) ?? "";
    const isImg = !!IMG[ext]; const isPdf = ext === "pdf";
    if (!isImg && !isPdf) return json(200, { available: true, extracted: null, is_trained: isTrained, note: "unsupported_format", issues: [`Document is a .${ext} file — automatic reading needs a PDF or image. Please review manually.`] });

    // Quarantine gate: never read a file that has not cleared malware scanning.
    const { data: scan } = await admin.from("upload_scans").select("scan_status").eq("bucket", "intake-uploads").eq("path", filePath).maybeSingle();
    if (!scan || scan.scan_status !== "clean") {
      const st = (scan as { scan_status?: string } | null)?.scan_status ?? "unscanned";
      return json(200, {
        available: true, extracted: null, is_trained: isTrained, note: "quarantined",
        issues: [st === "infected"
          ? "This document was flagged by malware scanning and cannot be opened."
          : "This document hasn't cleared malware scanning yet — it can't be read until it does. An admin can release it after manual review."],
      });
    }

    const { data: fileData, error: dlErr } = await admin.storage.from("intake-uploads").download(filePath);
    if (dlErr || !fileData) return json(200, { available: true, extracted: null, is_trained: isTrained, issues: ["Couldn't open the attached document."] });
    const bytes = new Uint8Array(await fileData.arrayBuffer());
    if (bytes.length > 8 * 1024 * 1024) return json(200, { available: true, extracted: null, is_trained: isTrained, issues: ["Document is too large to read automatically."] });
    let bin = ""; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin);

    const goal = sub.form_type === "plan_review"
      ? "This is an NDIS plan document. Extract: participant_name (string), plan_start (YYYY-MM-DD), plan_end (YYYY-MM-DD), plan_management (self|plan|ndia), total_budget (number)."
      : "This is a receipt or tax invoice for a claim. Extract: supplier (string, the business billing), invoice_number (string or null), date (YYYY-MM-DD, the invoice/receipt date), total_amount (number, GST-inclusive total), abn (string or null).";
    const prompt = `You are a careful claims-verification assistant for an NDIS provider. ${goal} Also return confidence (0-1) that you read the document correctly, and notes (short string) flagging anything unusual (altered figures, illegible, wrong document type). Return ONLY a JSON object with those keys. Use null for anything not clearly legible — never guess a figure.${hint}`;

    const vr = await visionRead(conn, {
      prompt, b64, mediaType: isPdf ? "application/pdf" : IMG[ext], isPdf,
      maxTokens: 700, label: "check-claim", svc: admin, tenantId: sub.tenant_id,
    });
    if ("tenantFailed" in vr) {
      return json(200, {
        available: true, extracted: null, is_trained: isTrained, error: "connection_failed",
        issues: [`Your AI connection failed (${vr.tenantFailed}). Check Settings → AI connection, or review manually.`],
      });
    }
    if ("unsupported" in vr) return json(200, { available: true, extracted: null, is_trained: isTrained, note: "pdf_needs_image", issues: ["This is a PDF and the current reader handles images — attach an image (JPG/PNG) of the receipt, or review manually."] });
    if ("none" in vr) return json(200, { available: false, is_trained: isTrained });
    if ("error" in vr) return json(200, { available: true, extracted: null, is_trained: isTrained, error: "ocr_failed", issues: ["The document reader was unavailable — please review manually."] });
    const text: string = vr.text ?? "";
    let extracted: Record<string, unknown> | null = null;
    try { const m = text.match(/\{[\s\S]*\}/); if (m) extracted = JSON.parse(m[0]); } catch { extracted = null; }
    if (!extracted) return json(200, { available: true, extracted: null, is_trained: isTrained, issues: ["Couldn't read structured data from the document."] });

    const confidence = typeof extracted.confidence === "number" ? extracted.confidence : null;
    const checks: { field: string; claimed: string | null; extracted: string | null; match: boolean }[] = [];
    const issues: string[] = [];
    if (extracted.notes && String(extracted.notes).trim()) issues.push(`Reader note: ${String(extracted.notes).trim()}`);

    if (sub.form_type !== "plan_review") {
      const claimedAmount = num(payload.amount); const docAmount = num(extracted.total_amount);
      const amountMatch = claimedAmount != null && docAmount != null && Math.abs(claimedAmount - docAmount) <= 0.02;
      checks.push({ field: "Amount", claimed: claimedAmount != null ? `$${claimedAmount.toFixed(2)}` : null, extracted: docAmount != null ? `$${docAmount.toFixed(2)}` : null, match: amountMatch });
      if (claimedAmount != null && docAmount != null && !amountMatch) issues.push(`Claimed amount ($${claimedAmount.toFixed(2)}) does not match the document ($${docAmount.toFixed(2)}).`);
      const claimedDate = payload.service_date || payload.payment_date || null;
      const docDate = typeof extracted.date === "string" ? extracted.date : null;
      checks.push({ field: "Date", claimed: claimedDate, extracted: docDate, match: !!claimedDate && !!docDate && claimedDate === docDate });
      checks.push({ field: "Supplier", claimed: payload.supplier || payload.name || null, extracted: typeof extracted.supplier === "string" ? extracted.supplier : null, match: true });
      if (!docAmount) issues.push("No total amount could be read from the document.");
    } else {
      checks.push({ field: "Participant", claimed: payload.participant_name || null, extracted: typeof extracted.participant_name === "string" ? extracted.participant_name : null, match: true });
      checks.push({ field: "Plan period", claimed: null, extracted: [extracted.plan_start, extracted.plan_end].filter(Boolean).join(" → ") || null, match: !!(extracted.plan_start && extracted.plan_end) });
      if (!extracted.plan_start || !extracted.plan_end) issues.push("Plan start/end dates could not be read.");
    }

    const hardFail = checks.some((c) => c.match === false && c.field !== "Supplier");
    const recommendation = hardFail ? "reject" : (isTrained && typeof confidence === "number" && confidence >= 0.9 && issues.length === 0) ? "approve" : "review";
    return json(200, { available: true, flow, extracted, checks, issues, confidence, is_trained: isTrained, auto_approve_eligible: recommendation === "approve", recommendation });
  } catch (err) {
    console.error("[check-claim] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
