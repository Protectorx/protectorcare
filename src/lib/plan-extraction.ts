// NDIS plan → structured details for the plan manager's onboarding form (G9b). The text is read in
// the browser (PDF via pdf.js, DOCX via mammoth — the same readers CarePlanUpload uses) and sent to
// the ai-assistant edge function with an extraction prompt. Nothing here saves anything: the caller
// shows the result as STAGED values for a person to confirm or correct before anything is submitted.
//
// NOTE (merge): feat/gaps-sub-sc creates a file at this same path with the same entry point,
// `extractPlanDetails(file: File): Promise<ExtractedPlan>`. Keep that signature when resolving.
import { supabase } from "@/integrations/supabase/client";
import { SUPPORT_CATEGORIES } from "@/lib/pm-workspace";

export interface ExtractedBudget {
  /** public.ndis_support_category value, or null when the plan's wording matched no category. */
  category: string | null;
  /** The category as written on the plan. */
  label: string;
  amount: number | null;
}

export interface ExtractedPlan {
  participant_name: string | null;
  ndis_number: string | null;
  date_of_birth: string | null;
  plan_start: string | null;
  plan_end: string | null;
  plan_management: "plan_managed" | "self_managed" | "agency_managed" | "mixed" | null;
  budgets: ExtractedBudget[];
  total_funding: number | null;
  /** 0..1, the model's own confidence that the values match the document. */
  confidence: number | null;
  /** Keys the model was unsure about — the form highlights them. */
  low_confidence_fields: string[];
}

export const MAX_PLAN_CHARS = 17500; // ai-assistant keeps 18,000 context characters (filename line included)
export const READABLE_PLAN_EXTENSIONS = [".pdf", ".docx"] as const;

export class PlanExtractionError extends Error {}

export function canExtractPlan(file: { name: string }): boolean {
  const n = file.name.toLowerCase();
  return READABLE_PLAN_EXTENSIONS.some((ext) => n.endsWith(ext));
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (v: unknown): string | null => (typeof v === "string" && DATE_RE.test(v.trim()) && !Number.isNaN(Date.parse(v.trim())) ? v.trim() : null);
const asText = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
const asMoney = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

/** The plan's category wording → our support-category value (exact name, then containment). */
export function matchSupportCategory(label: string): string | null {
  const l = norm(label);
  if (!l) return null;
  const exact = SUPPORT_CATEGORIES.find((c) => norm(c.label) === l || c.value === label.trim());
  if (exact) return exact.value;
  const hits = SUPPORT_CATEGORIES.filter((c) => l.includes(norm(c.label)) || norm(c.label).includes(l));
  return hits.length === 1 ? hits[0].value : null;
}

/** The model's reply → ExtractedPlan, or null when it is not the JSON asked for. Never invents values. */
export function parsePlanReply(reply: string): ExtractedPlan | null {
  const cleaned = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  const candidate = cleaned.match(/\{[\s\S]*\}/)?.[0] ?? cleaned;
  let p: Record<string, unknown>;
  try { p = JSON.parse(candidate); } catch { return null; }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const ndis = typeof p.ndis_number === "string" ? p.ndis_number.replace(/\s/g, "") : "";
  const pm = typeof p.plan_management === "string" ? p.plan_management : null;
  const budgets: ExtractedBudget[] = (Array.isArray(p.budgets) ? p.budgets : [])
    .map((b: unknown) => {
      const r = (b ?? {}) as Record<string, unknown>;
      const label = asText(r.category) ?? "";
      return { category: matchSupportCategory(label), label, amount: asMoney(r.amount) };
    })
    .filter((b) => b.label || b.amount != null);
  const conf = typeof p.confidence === "number" && p.confidence >= 0 && p.confidence <= 1 ? p.confidence : null;
  return {
    participant_name: asText(p.participant_name),
    ndis_number: /^43\d{7}$/.test(ndis) ? ndis : null,
    date_of_birth: asDate(p.date_of_birth),
    plan_start: asDate(p.plan_start),
    plan_end: asDate(p.plan_end),
    plan_management: pm && ["plan_managed", "self_managed", "agency_managed", "mixed"].includes(pm) ? (pm as ExtractedPlan["plan_management"]) : null,
    budgets,
    total_funding: asMoney(p.total_funding),
    confidence: conf,
    low_confidence_fields: Array.isArray(p.low_confidence_fields) ? p.low_confidence_fields.map(String).slice(0, 20) : [],
  };
}

export const PLAN_EXTRACTION_PROMPT = `Extract the details of this Australian NDIS participant plan. Return ONLY valid JSON with these keys:
participant_name, ndis_number, date_of_birth, plan_start, plan_end, plan_management, budgets, total_funding, confidence, low_confidence_fields.
- Dates as YYYY-MM-DD. ndis_number only if a real NDIS number appears (9 digits starting 43), else null.
- plan_management: "plan_managed", "self_managed", "agency_managed" or "mixed" as the plan states, else null.
- budgets: an array of { "category": the support category name exactly as written on the plan (e.g. "Assistance with Daily Life", "Improved Daily Living", "Support Coordination"), "amount": the funded dollar amount as a number }.
- total_funding: the plan's total funding as a number, else null.
- Only use values that actually appear in the document — never invent a name, number, date or amount; use null or [] when missing.
- confidence: 0-1 for your overall confidence that the values match the document. low_confidence_fields: keys you were unsure about.`;

async function readPdf(file: File): Promise<string> {
  const pdfjs = await import("pdfjs-dist/build/pdf.mjs");
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.mjs?url");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lib = pdfjs as any;
  if (lib.GlobalWorkerOptions) lib.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = content.items.map((it: any) => it?.str || "").join(" ").replace(/\s+/g, " ").trim();
    if (t) pages.push(t);
  }
  await task.destroy?.();
  return pages.join("\n\n");
}

async function readDocx(file: File): Promise<string> {
  const mammoth = await import("mammoth/mammoth.browser");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await (mammoth as any).extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return String(result?.value || "");
}

export async function readPlanText(file: File): Promise<string> {
  if (!canExtractPlan(file)) {
    throw new PlanExtractionError("Only PDF and Word (.docx) plans can be read automatically — enter a photo's details by hand.");
  }
  const raw = file.name.toLowerCase().endsWith(".pdf") ? await readPdf(file) : await readDocx(file);
  return raw.replace(/\r/g, "").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_PLAN_CHARS);
}

/** Read the plan and ask the AI for its details. Throws PlanExtractionError with a reason a person can act on. */
export async function extractPlanDetails(file: File): Promise<ExtractedPlan> {
  const text = await readPlanText(file);
  if (!text) throw new PlanExtractionError("No text could be read from this plan (it may be a scan). Enter the details by hand.");
  const { data, error } = await supabase.functions.invoke("ai-assistant", {
    body: { message: PLAN_EXTRACTION_PROMPT, context: `Document filename: ${file.name}\n\nPlan text:\n${text}` },
  });
  if (error || !data?.reply) {
    let reason = "";
    try {
      const ctx = (error as { context?: Response } | null)?.context;
      const body = ctx ? await ctx.clone().json() : data;
      reason = String(body?.error ?? "");
    } catch { /* no body */ }
    throw new PlanExtractionError(reason || "The AI didn't return the plan's details. Enter them by hand, or try again shortly.");
  }
  const parsed = parsePlanReply(String(data.reply));
  if (!parsed) throw new PlanExtractionError("The AI's answer wasn't in the expected format. Enter the details by hand.");
  return parsed;
}
