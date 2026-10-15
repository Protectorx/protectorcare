// Worker welcome → onboarding → first-shift readiness: shared types, the TFN declaration form's
// checks, and wording for the server's refusals. Used by the phone app, the web worker portal and
// the manager's onboarding review.

export type TfnStatus = "provided" | "applied" | "under_18" | "pensioner" | "not_provided";
export type Residency = "resident" | "foreign" | "working_holiday";

export interface TaxDeclarationView {
  tfn_status: TfnStatus; tfn_mask: string | null; residency: Residency; claims_tax_free_threshold: boolean;
  has_study_loan: boolean; signed_name: string; declared_at: string; tfn_applied_at?: string | null; source: "worker_mobile" | "worker_web" | "staff_paper";
}

export type ReadinessKey = "app" | "details" | "emergency" | "bank" | "super" | "tax" | "screening" | "approval";
export interface ReadinessItem { key: ReadinessKey; label: string; required: boolean; done: boolean; pending?: boolean; detail?: string | null }
export interface Readiness {
  employee_id: string; full_name: string | null;
  onboarding_status: "not_started" | "in_progress" | "submitted" | "approved" | "rejected";
  submitted_at: string | null; approved_at: string | null; changes_requested: string | null;
  items: ReadinessItem[]; ready: boolean; qualifications_on_file: number;
  next_shift: { id: string; date: string; start_time: string | null } | null;
}

export const TFN_STATUS_LABEL: Record<TfnStatus, string> = {
  provided: "I have a tax file number",
  applied: "I’ve applied for one",
  under_18: "I’m under 18 and earn below the threshold",
  pensioner: "I receive an Australian Government pension",
  not_provided: "I don’t want to quote it",
};
export const RESIDENCY_LABEL: Record<Residency, string> = {
  resident: "Australian resident for tax",
  foreign: "Foreign resident",
  working_holiday: "Working holiday maker",
};

/** ATO check digit (9 digits: weights 1,4,3,7,5,8,6,9,10; legacy 8 digits: 10,7,8,4,6,3,5,1). */
export function tfnValid(tfn: string): boolean {
  const d = tfn.replace(/[\s-]/g, "");
  if (!/^\d{8,9}$/.test(d)) return false;
  if (["000000000", "111111111", "333333333", "444444444", "987654321"].includes(d)) return false;
  const w = d.length === 9 ? [1, 4, 3, 7, 5, 8, 6, 9, 10] : [10, 7, 8, 4, 6, 3, 5, 1];
  return [...d].reduce((s, c, i) => s + Number(c) * w[i], 0) % 11 === 0;
}

export interface TaxForm { tfn: string; status: TfnStatus | null; residency: Residency | null; threshold: boolean | null; studyLoan: boolean | null; signedName: string; agree: boolean }
export const emptyTaxForm = (name = ""): TaxForm => ({ tfn: "", status: null, residency: null, threshold: null, studyLoan: null, signedName: name, agree: false });

export function taxFormProblems(f: TaxForm): string[] {
  const out: string[] = [];
  if (!f.status) out.push("Say whether you have a tax file number.");
  if (f.status === "provided" && !tfnValid(f.tfn)) out.push("That tax file number isn’t valid — check the 9 digits.");
  if (!f.residency) out.push("Choose your residency for tax.");
  if (f.threshold === null) out.push("Answer the tax-free threshold question.");
  if (f.residency && f.residency !== "resident" && f.threshold) out.push("Only Australian residents can claim the tax-free threshold.");
  if (f.studyLoan === null) out.push("Answer the study and training loan question.");
  if (f.signedName.trim().length < 2) out.push("Type your full name to sign.");
  if (!f.agree) out.push("Confirm the declaration is true and correct.");
  return out;
}

export function taxFormArgs(f: TaxForm) {
  return {
    _tfn: f.status === "provided" ? f.tfn.replace(/[\s-]/g, "") : "",
    _tfn_status: f.status, _residency: f.residency, _claims_threshold: f.threshold === true,
    _study_loan: f.studyLoan === true, _signed_name: f.signedName.trim(),
  };
}

export function taxSummary(d: TaxDeclarationView): string {
  return [
    d.tfn_status === "provided" ? `TFN ${d.tfn_mask ?? ""}`.trim() : TFN_STATUS_LABEL[d.tfn_status],
    RESIDENCY_LABEL[d.residency],
    d.residency === "resident" ? (d.claims_tax_free_threshold ? "claims the tax-free threshold" : "no tax-free threshold") : null,
    d.has_study_loan ? "study loan" : null,
  ].filter(Boolean).join(" · ");
}

/** Where on the phone each outstanding item is fixed. */
export const MOBILE_FIX: Partial<Record<ReadinessKey, string>> = {
  details: "/m/profile?sec=details", emergency: "/m/profile?sec=emergency", bank: "/m/profile?sec=bank",
  super: "/m/profile?sec=bank", tax: "/m/profile?sec=tax", screening: "/m/profile?sec=quals",
};

export const outstanding = (r: Readiness) => r.items.filter((i) => i.required && !i.done && i.key !== "approval");
/** The worker can (re)send onboarding while it isn't with the manager or approved. */
export const canSubmit = (r: Readiness) => r.onboarding_status === "not_started" || r.onboarding_status === "in_progress" || r.onboarding_status === "rejected";

export function readinessStatusLine(r: Readiness): string {
  switch (r.onboarding_status) {
    case "approved": return r.ready ? "You’re ready to work." : "Approved — a few things still need attention.";
    case "submitted": return "With your manager for approval.";
    case "rejected": return "Your manager asked for changes.";
    default: return "Finish these, then send your onboarding to your manager.";
  }
}

const ERRORS: Record<string, string> = {
  invalid_tfn: "That tax file number isn’t valid — check the digits.",
  tfn_given_with_exemption: "Leave the tax file number empty when you haven’t got one to quote.",
  threshold_residents_only: "Only Australian residents can claim the tax-free threshold.",
  threshold_answer_required: "Answer the tax-free threshold question.",
  signature_required: "Type your full name to sign.",
  invalid_tfn_status: "Say whether you have a tax file number.",
  invalid_residency: "Choose your residency for tax.",
  invalid_contact_phone: "Enter the contact’s phone number, like 0401 882 145.",
  invalid_contact_name: "Enter the contact’s full name.",
  contact_name_and_phone: "An emergency contact needs a name and a phone number.",
  too_long: "That’s too long — shorten it.",
  invalid_qualification_type: "Choose the kind of qualification.",
  invalid_expiry: "Enter the expiry date shown on the certificate.",
  qualification_exists: "That qualification is already on your file — upload the renewal against it instead.",
  reason_required: "Tell the worker what to change (at least 10 characters).",
  not_a_worker: "Your login isn’t linked to a worker record yet.",
  invalid_phone: "Enter an Australian mobile number, like 0412 336 902.",
  invalid_email: "Enter a valid email address.",
  email_in_use: "Another worker here already uses that email.",
  invalid_dob: "Enter your date of birth (you must be at least 15).",
  dob_on_file: "Your date of birth is already on file — ask your manager to correct it.",
  nothing_to_change: "Nothing to save — fill in what you want to change.",
  read_only: "This login is read-only.",
  "not allowed": "You don’t have permission to do that.",
};
export function readinessError(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e ?? "");
  return ERRORS[msg] ?? (msg || "Something went wrong — try again.");
}
