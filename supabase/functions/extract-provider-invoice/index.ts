// Read a third-party provider invoice that a plan manager has received, so the operator confirms
// figures rather than keying them. Extraction is ADVISORY — nothing here writes an invoice or
// touches a budget; pm_enter_intake_invoice does that, from values the operator has seen.
//
// Reading runs on the intake tenant's OWN AI connection when they have configured one (see
// _shared/tenant-ai.ts), else the platform key — Ollama when a vision model is set, else Anthropic.
// PDFs are read natively by Anthropic only, which matters here because provider invoices arrive as
// PDFs far more often than as photos. Honest degradation throughout: no reader → { available:false }
// and the operator keys the invoice by hand, which still works.
//
// Authorisation is entity membership, NOT a tenant staff role — the caller is a plan manager
// operating in their own portal, and they may only read intake records for their own entity.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { platformVisionConfigured, resolveTenantAi, visionRead } from "../_shared/tenant-ai.ts";
import { lineIssues, normaliseInvoiceLines } from "../_shared/invoice-lines.ts";
import { replyAfterSave } from "../_shared/pm-intake-duplicate.ts";
import { pmIntakePathOk } from "../_shared/storage-path.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const IMG: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const FLOW = "pm_provider_invoice";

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
      .select("id, entity_id, tenant_id, status, source, file_bucket, file_path, file_mime")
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

    // The intake's own tenant pays for this read when they have connected their AI, not the platform.
    const conn = intake.tenant_id ? await resolveTenantAi(admin, intake.tenant_id) : null;
    if (!conn && !platformVisionConfigured()) return json(200, { available: false, is_trained: isTrained });

    // The intake's own plan manager's folder of pm-invoices only (task #12 round 4): the service role opens any path, and
    // the path comes from the row (create_pm_invoice_intake used to store whatever the caller sent).
    if (!pmIntakePathOk(intake.file_path, intake.file_bucket, intake.entity_id)) {
      return json(200, { available: true, extracted: null, is_trained: isTrained, note: "bad_document_path", issues: ["This document is not in this plan manager's own folder, so it was not opened. Enter the details manually."] });
    }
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
    // An emailed document comes from an untrusted sender: like the storage read policy, it is only
    // opened once the scanner has passed it.
    if (intake.source === "email" && (scan as { scan_status?: string } | null)?.scan_status !== "clean") {
      return json(200, { available: true, extracted: null, is_trained: isTrained, note: "awaiting_scan", issues: ["This emailed document hasn’t passed malware scanning yet — it can be read once it has."] });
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
  lines               array   - one object per charged line, in document order: { description string, support_item_number string|null,
                                service_date "YYYY-MM-DD"|null, quantity number|null (hours, km or units as charged), unit_price number|null (GST-exclusive rate) }
  participant_name    string  - the participant the supports were delivered to, or null
  confidence          number  - 0 to 1, how confident you are that you read this correctly
  notes               string  - short; flag anything unusual: altered figures, illegible text, a credit note rather than an invoice, a statement covering several invoices

Rules: use null for anything not clearly legible — never guess a figure or an ABN. If the document shows a total and a GST line, tax_amount is the GST line, not a recomputation. If it says "GST Free" or shows no GST, tax_amount is 0.${hint}`;

    const vr = await visionRead(conn, {
      prompt, b64, mediaType: isPdf ? "application/pdf" : IMG[ext], isPdf,
      maxTokens: 2500, label: "extract-provider-invoice",
      svc: admin, tenantId: intake.tenant_id,
    });
    if ("tenantFailed" in vr) {
      return json(200, {
        available: true, extracted: null, is_trained: isTrained, error: "connection_failed",
        issues: [`Your AI connection failed (${vr.tenantFailed}). Check Settings → AI connection, or enter the details manually.`],
      });
    }
    if ("unsupported" in vr) {
      return json(200, {
        available: true, extracted: null, is_trained: isTrained, note: "pdf_needs_image",
        issues: [conn
          ? "This is a PDF, and the AI connection you configured reads images only. Connect an Anthropic key to read PDFs, or enter the details manually."
          : "This is a PDF and the configured reader only handles images. Set ANTHROPIC_API_KEY to read PDFs, or enter the details manually."],
      });
    }
    if ("none" in vr) return json(200, { available: false, is_trained: isTrained });
    if ("error" in vr) return json(200, { available: true, extracted: null, is_trained: isTrained, error: "ocr_failed", issues: ["The document reader was unavailable — enter the details manually."] });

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
      lines: normaliseInvoiceLines(raw.lines),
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

    issues.push(...lineIssues(extracted.lines, extracted.total, extracted.tax_amount));

    const confidence = typeof raw.confidence === "number" ? raw.confidence : null;

    // Persist under the CALLER's identity, so the RPC's own membership check applies and the row
    // is attributable. Never write extraction results with the service-role client.
    // A re-sent invoice (same ABN + number as one this firm already has) is saved as a flagged
    // duplicate linked to the original — the RPC says so and the reply carries it (E2E #22).
    const { data: savedRead, error: saveErr } = await anon.rpc("save_pm_intake_extraction", {
      _intake_id: intake_id,
      _status: "ok",
      _extraction: extracted,
      _error: null,
    });
    if (saveErr) console.error("[extract-provider-invoice] save failed", saveErr.message);

    // A failed save is never reported as a successful read: replyAfterSave answers 500 with a
    // plain-language detail, so the screen can't say "Details read" over an unchanged row.
    const reply = replyAfterSave({
      available: true,
      flow: FLOW,
      extracted,
      issues,
      confidence,
      is_trained: isTrained,
      // Advisory only: there is no auto-convert path. A person confirms every invoice before it
      // becomes payable, because the next step after this is money leaving a participant's plan.
      recommendation: issues.length === 0 && typeof confidence === "number" && confidence >= 0.9 ? "looks_clean" : "check_carefully",
    }, saveErr, savedRead);
    return json(reply.status, reply.body);
  } catch (err) {
    console.error("[extract-provider-invoice] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
