// Plan Manager workspace — Desktop design → Plan Manager: Validation and Onboard client.
import type { TagTone } from "@/components/workspace/primitives";
import { describeSaveError } from "@/lib/form-feedback";

export type ValidationResult = "pass" | "over_cap" | "unknown_item" | "no_item" | "no_cap";

export interface ValidationLine {
  invoice_id: string; invoice_number: string | null; participant_name: string | null; provider_name: string | null;
  decision: string; line_id: string; description: string | null; support_item_number: string | null;
  service_date: string | null; quantity: number | null; unit_price: number | null; price_cap: number | null;
  result: ValidationResult;
}

export const RESULT: Record<ValidationResult, { label: string; tone: TagTone; fix: string | null }> = {
  pass: { label: "Pass", tone: "neutral", fix: null },
  no_cap: { label: "Pass — no cap (quotable)", tone: "neutral", fix: null },
  over_cap: { label: "Fail — over price cap", tone: "accent", fix: "Ask the provider to reissue at or below the limit, or check a quote was agreed." },
  unknown_item: { label: "Fail — unknown item", tone: "accent", fix: "The support item isn’t in the NDIS catalogue for that date — check the number and service date." },
  no_item: { label: "Fail — no support item", tone: "accent", fix: "Add the NDIS support item number before claiming." },
};

export const isProblem = (r: ValidationResult) => r === "over_cap" || r === "unknown_item" || r === "no_item";

export function validationSummary(lines: ValidationLine[]) {
  const pending = lines.filter((l) => l.decision === "pending");
  const invoices = new Set(pending.map((l) => l.invoice_id));
  const blocked = new Set(pending.filter((l) => isProblem(l.result)).map((l) => l.invoice_id));
  const overBy = pending
    .filter((l) => l.result === "over_cap" && l.unit_price != null && l.price_cap != null)
    .reduce((s, l) => s + (Number(l.unit_price) - Number(l.price_cap)) * Number(l.quantity ?? 1), 0);
  return {
    lines: pending.length,
    passed: pending.filter((l) => !isProblem(l.result)).length,
    invoices: invoices.size,
    blockedInvoices: blocked.size,
    overBy: Math.round(overBy * 100) / 100,
  };
}

/** Lines with problems first, then by invoice. */
export function sortValidation(lines: ValidationLine[]): ValidationLine[] {
  return [...lines].sort((a, b) =>
    Number(isProblem(b.result)) - Number(isProblem(a.result)) ||
    Number(b.decision === "pending") - Number(a.decision === "pending") ||
    (a.invoice_number ?? "").localeCompare(b.invoice_number ?? ""));
}

// ── onboarding ────────────────────────────────────────────────────────────────────────────────────
export type OnboardingStatus = "submitted" | "confirmed" | "declined" | "withdrawn";

export interface PmOnboardingRequest {
  id: string; entity_id: string; tenant_id: string; participant_name: string; email: string | null; phone: string | null;
  date_of_birth: string | null; plan_start: string | null; plan_end: string | null; plan_file_path: string | null;
  notes: string | null; status: OnboardingStatus; client_id: string | null; decision_notes: string | null;
  decided_at: string | null; created_at: string;
  /** Budgets the plan manager staged from the plan; loaded on confirmation (see budgets_loaded_at / budgets_note). */
  staged_budgets?: Array<{ support_category: string; allocated: number }> | null;
  budgets_loaded_at?: string | null;
  budgets_note?: string | null;
}

export const ONBOARDING_STATUS: Record<OnboardingStatus, { label: string; tone: TagTone }> = {
  submitted: { label: "Awaiting provider", tone: "accent" },
  confirmed: { label: "Onboarded", tone: "neutral" },
  declined: { label: "Declined", tone: "outline" },
  withdrawn: { label: "Withdrawn", tone: "outline" },
};

export interface BudgetDraft { category: string; amount: string }

export interface OnboardingDraft {
  name: string; email: string; phone: string; dob: string; planStart: string; planEnd: string; notes: string;
  /** Support-category budgets read off the NDIS plan (optional). */
  budgets?: BudgetDraft[];
}

/** NDIS support categories (enum public.ndis_support_category) with the plan's names. */
export const SUPPORT_CATEGORIES: Array<{ value: string; label: string; group: "Core" | "Capacity Building" | "Capital" }> = [
  { value: "core_daily_activities", label: "Assistance with Daily Life", group: "Core" },
  { value: "core_consumables", label: "Consumables", group: "Core" },
  { value: "core_social_community", label: "Assistance with Social, Economic and Community Participation", group: "Core" },
  { value: "core_transport", label: "Transport", group: "Core" },
  { value: "cb_support_coordination", label: "Support Coordination", group: "Capacity Building" },
  { value: "cb_improved_daily_living", label: "Improved Daily Living", group: "Capacity Building" },
  { value: "cb_improved_living_arrangements", label: "Improved Living Arrangements", group: "Capacity Building" },
  { value: "cb_increased_social_community", label: "Increased Social and Community Participation", group: "Capacity Building" },
  { value: "cb_finding_keeping_job", label: "Finding and Keeping a Job", group: "Capacity Building" },
  { value: "cb_improved_relationships", label: "Improved Relationships", group: "Capacity Building" },
  { value: "cb_improved_health_wellbeing", label: "Improved Health and Wellbeing", group: "Capacity Building" },
  { value: "cb_improved_learning", label: "Improved Learning", group: "Capacity Building" },
  { value: "cb_improved_life_choices", label: "Improved Life Choices", group: "Capacity Building" },
  { value: "capital_assistive_technology", label: "Assistive Technology", group: "Capital" },
  { value: "capital_home_modifications", label: "Home Modifications", group: "Capital" },
  { value: "capital_sda", label: "Specialist Disability Accommodation", group: "Capital" },
];
export const supportCategoryLabel = (v: string) => SUPPORT_CATEGORIES.find((c) => c.value === v)?.label ?? v;

/** Budgets as submit_pm_onboarding takes them; rows with nothing entered are dropped. */
export function budgetPayload(budgets: BudgetDraft[] | undefined): Array<{ support_category: string; allocated: number }> | null {
  const rows = (budgets ?? []).filter((b) => b.category || b.amount.trim());
  return rows.length ? rows.map((b) => ({ support_category: b.category, allocated: Math.round(Number(b.amount) * 100) / 100 })) : null;
}

/** What the plan manager's request list says about the staged budgets. */
export function budgetsStatus(r: Pick<PmOnboardingRequest, "status" | "staged_budgets" | "budgets_loaded_at" | "budgets_note">): string | null {
  const n = r.staged_budgets?.length ?? 0;
  if (!n) return null;
  const total = r.staged_budgets!.reduce((s, b) => s + Number(b.allocated), 0);
  const what = `${n} budget${n === 1 ? "" : "s"} (${total.toLocaleString("en-AU", { style: "currency", currency: "AUD" })})`;
  if (r.budgets_loaded_at) return `${what} live`;
  if (r.budgets_note) return `${what} not loaded — ${r.budgets_note}`;
  if (r.status === "submitted") return `${what} staged — loaded when the provider confirms`;
  return `${what} not loaded`;
}

export function onboardingProblems(d: OnboardingDraft, file: { size: number; type: string } | null): string[] {
  const out: string[] = [];
  if (d.name.trim().length < 2) out.push("Enter the person’s name.");
  if (d.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email.trim())) out.push("The email address doesn’t look right.");
  if (d.planStart && d.planEnd && d.planEnd < d.planStart) out.push("The plan end is before its start.");
  if (file && file.size > 15 * 1024 * 1024) out.push("The plan file is larger than 15 MB.");
  if (file && !/^(application\/pdf|image\/)/.test(file.type)) out.push("Attach the plan as a PDF or an image.");
  const budgets = (d.budgets ?? []).filter((b) => b.category || b.amount.trim());
  if (budgets.length) {
    if (!d.planStart || !d.planEnd) out.push("Enter the plan start and end — budgets are loaded for the plan period.");
    if (budgets.some((b) => !b.category)) out.push("Choose the support category for every budget.");
    if (budgets.some((b) => !(Number(b.amount) > 0) || Number(b.amount) > 5_000_000)) out.push("Every budget needs an amount above zero.");
    const cats = budgets.map((b) => b.category).filter(Boolean);
    if (new Set(cats).size !== cats.length) out.push("Each support category can only be entered once.");
  }
  return out;
}

export const safeFileName = (name: string) => name.replace(/[^\w.-]+/g, "_").slice(-120);

const ERRORS: Record<string, string> = {
  not_authorised: "Only your firm’s owners and admins can do this.",
  invalid_file_path: "The plan file didn’t upload to the right place — try again.",
  already_decided: "This request has already been decided.",
  reason_required: "Give a reason — it is sent back to the plan manager.",
  client_not_found: "That client isn’t in your records.",
  read_only: "Your account is read-only.",
  plan_dates_required: "Enter the plan start and end — budgets are loaded for the plan period.",
  invalid_budget_category: "One of the budgets has no valid support category.",
  duplicate_budget_category: "Each support category can only be entered once.",
  invalid_budget_amount: "Every budget needs an amount above zero.",
  invalid_budgets: "The budgets couldn’t be read — check each row.",
};

/** A failure whose message is already the sentence to show (see planUploadError). */
export class PmUserFacingError extends Error {}

export function pmWorkspaceError(e: unknown): string {
  if (e instanceof PmUserFacingError) return e.message;
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const key = Object.keys(ERRORS).find((k) => msg.includes(k));
  if (key) return ERRORS[key];
  // Sentences written for people pass through; raw database text (RLS, constraint names) never does.
  return describeSaveError(e, { fallback: "Something went wrong — please try again." });
}

const NOTHING_SENT = "Nothing was sent to the provider.";

/**
 * What to say when the NDIS plan couldn't be uploaded for an onboarding request (E2E #16). The upload
 * happens before the request is created, so at this point nothing has been sent — say so, and never
 * show the storage API's raw "new row violates row-level security policy".
 */
export function planUploadError(e: unknown): string {
  const o = (e && typeof e === "object" ? e : {}) as { message?: unknown; statusCode?: unknown; status?: unknown };
  const msg = typeof o.message === "string" ? o.message : typeof e === "string" ? e : "";
  const status = Number(o.statusCode ?? o.status) || 0;
  if (/row-level security|permission denied|unauthori[sz]ed/i.test(msg) || status === 403) {
    return `The NDIS plan couldn’t be attached: only active owners and admins of an active plan-management firm can attach plans for it. ${NOTHING_SENT}`;
  }
  const why = describeSaveError(e, { entity: "NDIS plan", verb: "upload", fallback: "The NDIS plan couldn’t be uploaded. Please try again." });
  return `${why} ${NOTHING_SENT}`;
}

// ── Plan extraction → onboarding draft (G9b) ──────────────────────────────────────────────────────
// What the AI read off the plan is STAGED: the person ticks what to use, and only ticked values reach
// the form; nothing is submitted until they press Send. Budgets whose wording matched no support
// category are left for them to choose; a category already in the draft is not duplicated.
export type ExtractionField = "name" | "dob" | "planStart" | "planEnd" | "budgets";

export function stagedExtractionFields(plan: import("@/lib/plan-extraction").ExtractedPlan): ExtractionField[] {
  const out: ExtractionField[] = [];
  if (plan.participant_name) out.push("name");
  if (plan.date_of_birth) out.push("dob");
  if (plan.plan_start) out.push("planStart");
  if (plan.plan_end) out.push("planEnd");
  if (plan.budgets.some((b) => b.amount != null)) out.push("budgets");
  return out;
}

export function applyExtraction(
  d: OnboardingDraft,
  plan: import("@/lib/plan-extraction").ExtractedPlan,
  use: ReadonlySet<ExtractionField>,
): OnboardingDraft {
  const next: OnboardingDraft = { ...d, budgets: [...(d.budgets ?? [])] };
  if (use.has("name") && plan.participant_name) next.name = plan.participant_name;
  if (use.has("dob") && plan.date_of_birth) next.dob = plan.date_of_birth;
  if (use.has("planStart") && plan.plan_start) next.planStart = plan.plan_start;
  if (use.has("planEnd") && plan.plan_end) next.planEnd = plan.plan_end;
  if (use.has("budgets")) {
    const have = new Set(next.budgets!.map((b) => b.category).filter(Boolean));
    for (const b of plan.budgets) {
      if (b.amount == null) continue;
      if (b.category && have.has(b.category)) continue;
      next.budgets!.push({ category: b.category ?? "", amount: b.amount.toFixed(2) });
      if (b.category) have.add(b.category);
    }
  }
  return next;
}
