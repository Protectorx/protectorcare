// Plan Manager workspace — Desktop design → Plan Manager: Validation and Onboard client.
import type { TagTone } from "@/components/workspace/primitives";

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
}

export const ONBOARDING_STATUS: Record<OnboardingStatus, { label: string; tone: TagTone }> = {
  submitted: { label: "Awaiting provider", tone: "accent" },
  confirmed: { label: "Onboarded", tone: "neutral" },
  declined: { label: "Declined", tone: "outline" },
  withdrawn: { label: "Withdrawn", tone: "outline" },
};

export interface OnboardingDraft {
  name: string; email: string; phone: string; dob: string; planStart: string; planEnd: string; notes: string;
}

export function onboardingProblems(d: OnboardingDraft, file: { size: number; type: string } | null): string[] {
  const out: string[] = [];
  if (d.name.trim().length < 2) out.push("Enter the person’s name.");
  if (d.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email.trim())) out.push("The email address doesn’t look right.");
  if (d.planStart && d.planEnd && d.planEnd < d.planStart) out.push("The plan end is before its start.");
  if (file && file.size > 15 * 1024 * 1024) out.push("The plan file is larger than 15 MB.");
  if (file && !/^(application\/pdf|image\/)/.test(file.type)) out.push("Attach the plan as a PDF or an image.");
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
};

export function pmWorkspaceError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const key = Object.keys(ERRORS).find((k) => msg.includes(k));
  return key ? ERRORS[key] : msg || "Something went wrong.";
}
