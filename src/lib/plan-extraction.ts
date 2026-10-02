// Plan extraction shared by every "upload a plan → extract → review" flow (G9): the provider's care-plan
// intake (CarePlanUpload), the support coordinator's "Onboard client" and the subcontractor's
// "Onboard client". Extraction only STAGES values for a person to confirm — nothing here saves.
//
// The document text is read in the browser (pdf.js / mammoth) and sent to the ai-assistant edge
// function, which owns the model call, rate limits and the prompt-injection wrapper.
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import { supabase } from "@/integrations/supabase/client";

export interface ExtractedData {
  client_name?: string;
  ndis_number?: string;
  hcp_level?: number;
  plan_start_date?: string;
  plan_end_date?: string;
  total_budget?: number;
  plan_manager?: string;
  support_coordinator?: string;
  goals?: string[];
  support_categories?: Array<{
    category: string;
    support_item_number?: string;
    support_item_name?: string;
    unit_price?: number;
    allocated_hours: number;
    allocated_amount: number;
  }>;
  notes?: string;
  confidence?: number; // 0..1 overall extraction confidence (F6)
  low_confidence_fields?: string[]; // keys the model was unsure about
  is_complex?: boolean; // AI-detected complex / restrictive-practice participant → +2% QA levy
  complexity_reason?: string; // why the AI flagged complexity (for reviewer context)
  // Segment detection: what the AI judges the document to be from its CONTENT, independent of
  // which tab it was uploaded in. Drives auto-correction of a misfiled plan (NDIS vs aged care).
  detected_segment?: "ndis" | "aged_care";
  segment_signal?: string;      // short phrase quoting the evidence
  segment_confidence?: number;  // 0..1 confidence in detected_segment
}

export const MAX_EXTRACTION_CHARS = 18000;

/** The only file types extractDocumentText() can actually read. Checked before anything is uploaded. */
export const ACCEPTED_EXTENSIONS = [".pdf", ".docx"] as const;

export function toNumber(value: unknown, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const normalized = Number(value.replace(/[$,]/g, "").trim());
    if (Number.isFinite(normalized)) return normalized;
  }
  return fallback;
}

export function parseExtractedData(reply: string): ExtractedData | null {
  const cleaned = reply
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```/i, "")
    .replace(/```$/i, "")
    .trim();

  const candidate = cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned;

  try {
    const parsed = JSON.parse(candidate);
    return {
      client_name: parsed.client_name?.trim?.() || undefined,
      ndis_number: parsed.ndis_number?.trim?.() || undefined,
      hcp_level: toNumber(parsed.hcp_level, 0) || undefined,
      plan_start_date: parsed.plan_start_date || undefined,
      plan_end_date: parsed.plan_end_date || undefined,
      total_budget: toNumber(parsed.total_budget, 0),
      plan_manager: parsed.plan_manager?.trim?.() || undefined,
      support_coordinator: parsed.support_coordinator?.trim?.() || undefined,
      goals: Array.isArray(parsed.goals) ? parsed.goals.map((goal: unknown) => String(goal).trim()).filter(Boolean) : [],
      support_categories: Array.isArray(parsed.support_categories)
        ? parsed.support_categories.map((category: any) => ({
            category: String(category?.category || category?.support_item_name || "General Support").trim(),
            support_item_number: category?.support_item_number ? String(category.support_item_number).trim() : undefined,
            support_item_name: category?.support_item_name ? String(category.support_item_name).trim() : undefined,
            unit_price: toNumber(category?.unit_price, 0),
            allocated_hours: toNumber(category?.allocated_hours, 0),
            allocated_amount: toNumber(category?.allocated_amount, 0),
          })).filter((category: any) => category.category)
        : [],
      notes: parsed.notes?.trim?.() || undefined,
      confidence: (() => {
        const c = toNumber(parsed.confidence, NaN);
        return Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : undefined;
      })(),
      low_confidence_fields: Array.isArray(parsed.low_confidence_fields)
        ? parsed.low_confidence_fields.map((f: unknown) => String(f).trim()).filter(Boolean)
        : undefined,
      is_complex: parsed.is_complex === true || parsed.is_complex === "true" || undefined,
      complexity_reason: parsed.complexity_reason?.trim?.() || undefined,
      detected_segment: parsed.detected_segment === "ndis" ? "ndis"
        : (parsed.detected_segment === "aged_care" || parsed.detected_segment === "aged care" || parsed.detected_segment === "hcp")
          ? "aged_care" : undefined,
      segment_signal: parsed.segment_signal?.trim?.() || undefined,
      segment_confidence: (() => {
        const c = toNumber(parsed.segment_confidence, NaN);
        return Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : undefined;
      })(),
    };
  } catch {
    return null;
  }
}

// The programme a plan should be FILED under: the AI's content-based detection when it is present
// and reasonably confident, otherwise the programme the user picked. Detection only overrides the
// user's tab when the model is confident (>= 0.6) — a low-confidence guess never wins.
export function effectiveSegmentOf(parsed: ExtractedData | null, chosen: "ndis" | "aged_care"): "ndis" | "aged_care" {
  const det = parsed?.detected_segment;
  const conf = parsed?.segment_confidence ?? 0;
  return det && det !== chosen && conf >= 0.6 ? det : chosen;
}

// True when the AI confidently judges the document to be a DIFFERENT programme than the one chosen.
export function segmentMismatch(parsed: ExtractedData | null, chosen: "ndis" | "aged_care"): boolean {
  return effectiveSegmentOf(parsed, chosen) !== chosen;
}

async function extractPdfText(file: File) {
  const pdfjs = await import("pdfjs-dist/build/pdf.mjs");
  if ((pdfjs as any).GlobalWorkerOptions) {
    (pdfjs as any).GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = (pdfjs as any).getDocument({ data });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item: any) => item?.str || "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (pageText) pages.push(pageText);
  }

  await loadingTask.destroy?.();
  return pages.join("\n\n");
}

async function extractDocxText(file: File) {
  const mammoth = await import("mammoth/mammoth.browser");
  const result = await (mammoth as any).extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return String(result?.value || "");
}

export async function extractDocumentText(file: File) {
  const lowerName = file.name.toLowerCase();

  let rawText = "";
  if (lowerName.endsWith(".pdf")) {
    rawText = await extractPdfText(file);
  } else if (lowerName.endsWith(".docx")) {
    rawText = await extractDocxText(file);
  } else {
    throw new Error("AI extraction currently supports PDF and DOCX care plans.");
  }

  return rawText
    .replace(/\r/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_EXTRACTION_CHARS);
}


/** The extraction instruction (the document itself goes in `context`, which the function wraps as untrusted data). */
export function planExtractionPrompt(correctionHint = ""): string {
  return `Extract structured care plan details from this Australian care document. FIRST determine which programme it belongs to from its CONTENT — do NOT assume; the person may have uploaded it under the wrong programme. Return ONLY valid JSON with these keys: detected_segment, segment_signal, segment_confidence, client_name, ndis_number, hcp_level, plan_start_date, plan_end_date, total_budget, plan_manager, support_coordinator, goals, support_categories, notes, confidence, low_confidence_fields, is_complex, complexity_reason.

"detected_segment" is "ndis" or "aged_care" — WHICH PROGRAMME THIS DOCUMENT IS FOR, judged only from the content:
  • NDIS signals → "ndis": the words NDIS / National Disability Insurance Scheme / NDIA; a participant number of 9 digits starting 43; "plan managed / self managed / agency managed"; "support coordination"; "reasonable and necessary"; NDIS support-item numbers like 01_011_0107_1_1; a disability plan for a person typically under 65.
  • Aged-care signals → "aged_care": Home Care Package / HCP Level 1-4; Support at Home; My Aged Care; ACAT / ACAS assessment; AN-ACC; CHSP; an aged-care recipient / My Aged Care ID; "package budget", "care management" / "package management"; a plan for an older person.
"segment_signal" is a short phrase quoting the exact evidence you used (e.g. "Home Care Package Level 3" or "NDIS number 43xxxxxxx"). "segment_confidence" is 0-1.
Populate "ndis_number" ONLY if a real NDIS number appears (9 digits starting 43), else null. Populate "hcp_level" (1-4) ONLY for an aged-care package, else null. Provide BOTH keys regardless of programme.

support_categories must be an array of objects with category, support_item_number, support_item_name, unit_price, allocated_hours, allocated_amount. Use YYYY-MM-DD for dates. Use null, 0, or [] when values are missing. Only use values that actually appear in the document — never invent an NDIS number, price, date, or amount. "confidence" is a number 0-1 for your OVERALL confidence that the extracted values faithfully match the document. "low_confidence_fields" is an array naming any keys you were unsure about or had to guess. "is_complex" is a boolean: true ONLY when the plan clearly indicates a complex or restrictive-practice participant — e.g. an authorised restrictive practice, a positive behaviour support plan, high-intensity daily personal activities, complex/24-hour or clinical care needs, or explicit high-risk behaviours of concern. "complexity_reason" is a short phrase quoting the signal you used (empty when is_complex is false). Be conservative: if complexity is not clearly evidenced, set is_complex=false. Be conservative overall: if a value is not clearly stated, leave it empty and lower the confidence.${correctionHint}`;
}

export interface PlanExtractionResult { data: ExtractedData; fileName: string }

/**
 * Read a PDF/DOCX plan and ask the AI to extract it. Throws with the real reason (unsupported file,
 * unreadable text, the function's own error such as a rate limit) — never returns an empty result
 * dressed up as success.
 */
export async function extractPlanFromFile(file: File, opts: { segmentHint: "ndis" | "aged_care"; correctionHint?: string }): Promise<PlanExtractionResult> {
  const lower = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    throw new Error(`${file.name} can't be read here — plan extraction supports PDF and DOCX only. Enter the details by hand instead.`);
  }
  const text = await extractDocumentText(file);
  if (!text) throw new Error("Could not read any text from the plan. Try a text-based PDF/DOCX, or enter the details by hand.");
  const { data, error } = await supabase.functions.invoke("ai-assistant", {
    body: {
      // "plan_extraction" is the one mode tenant-less entity callers (SC firms) may use.
      mode: "plan_extraction",
      message: planExtractionPrompt(opts.correctionHint ?? ""),
      context: `Document filename: ${file.name}\nUser-selected programme (verify against the content; correct it if wrong): ${opts.segmentHint}\n\nExtracted care plan text:\n${text}`,
    },
  });
  if (error || !data?.reply) {
    let reason = "";
    try {
      const ctx = (error as { context?: Response } | null)?.context;
      const body = ctx ? await ctx.clone().json() : data;
      reason = String(body?.error ?? "");
    } catch { /* no body */ }
    throw new Error(reason || "AI extraction returned no data. Enter the details by hand, or try again shortly.");
  }
  const parsed = parseExtractedData(String(data.reply));
  if (!parsed) throw new Error("AI extraction returned an invalid format. Enter the details by hand.");
  return { data: parsed, fileName: file.name };
}

/** NDIS plan management type from the extraction's plan manager / notes (null when not evident). */
export function managementTypeOf(p: ExtractedData): "plan_managed" | "ndia_managed" | "self_managed" | null {
  const hay = `${p.plan_manager ?? ""} ${p.notes ?? ""}`.toLowerCase();
  if (/self[- ]managed/.test(hay)) return "self_managed";
  if (/(ndia|agency)[- ]managed/.test(hay)) return "ndia_managed";
  if (/plan[- ]managed/.test(hay) || (p.plan_manager && p.plan_manager.trim().length > 1)) return "plan_managed";
  return null;
}

/** A plain-text summary of supports and goals for a free-text "supports & notes" field. */
export function supportsSummary(p: ExtractedData): string {
  const lines: string[] = [];
  for (const s of p.support_categories ?? []) {
    const bits = [s.support_item_name || s.category, s.support_item_number, s.allocated_hours ? `${s.allocated_hours} h` : null,
      s.allocated_amount ? `$${s.allocated_amount.toLocaleString("en-AU")}` : null].filter(Boolean);
    if (bits.length) lines.push(`• ${bits.join(" · ")}`);
  }
  if (p.goals?.length) lines.push(`Goals: ${p.goals.join("; ")}`);
  if (p.plan_manager) lines.push(`Plan manager: ${p.plan_manager}`);
  if (p.support_coordinator) lines.push(`Support coordinator: ${p.support_coordinator}`);
  return lines.join("\n");
}
