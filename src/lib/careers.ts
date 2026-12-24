import { orgToday } from "@/lib/org-date";
import type { FormConfig } from "@/components/public/IntakeForm";

// Careers — the public listing reads live Recruitment positions (owner decision 1 Oct; it used to be a
// static July snapshot). Server: public_careers / public_career_position (anon) and submit-form
// `job_application` → svc_careers_apply (20261001010000_owner_decisions_careers_chat_support.sql).
//
// /jobs/listings              the platform (PRTCAS) organisation's published, open positions
// /jobs/listings?org=<slug>   another organisation's published, open positions
// /jobs/listings/<id>         one position

export interface CareerOrg { name: string; slug: string; is_platform: boolean }

export interface CareerPosition {
  id: string;
  title: string;
  department: string | null;
  description: string | null;
  requirements: string | null;
  employment_type: string;
  location: string | null;
  closes_at: string | null;
  published_at: string | null;
  org?: CareerOrg;
}

export interface CareersListing { org: CareerOrg; positions: CareerPosition[] }

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "casual", "contract", "fixed_term"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABEL: Record<string, string> = {
  full_time: "Full time",
  part_time: "Part time",
  casual: "Casual",
  contract: "Contract",
  fixed_term: "Fixed term",
};

export function employmentTypeLabel(t: string | null | undefined): string {
  if (!t) return "—";
  return EMPLOYMENT_TYPE_LABEL[t] ?? t.replace(/_/g, " ");
}

export function formatCareerDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

/** Free-text search + department filter over the listing. */
export function filterPositions(positions: CareerPosition[], query: string, department: string): CareerPosition[] {
  const q = query.trim().toLowerCase();
  return positions.filter((p) => {
    if (department !== "all" && (p.department ?? "") !== department) return false;
    if (!q) return true;
    return [p.title, p.department, p.location, employmentTypeLabel(p.employment_type)]
      .filter(Boolean).join(" ").toLowerCase().includes(q);
  });
}

export function departmentsOf(positions: CareerPosition[]): string[] {
  return [...new Set(positions.map((p) => p.department).filter((d): d is string => !!d))].sort((a, b) => a.localeCompare(b));
}

/** Public URL of an organisation's careers listing (the platform's is the bare path). */
export function careersPath(org: Pick<CareerOrg, "slug" | "is_platform"> | null | undefined): string {
  if (!org || org.is_platform) return "/jobs/listings";
  return `/jobs/listings?org=${encodeURIComponent(org.slug)}`;
}

/** The apply form on a live position. The position id travels with the submission; the server
 *  decides which organisation receives it and refuses if the position has closed meanwhile. */
export function positionApplicationForm(position: Pick<CareerPosition, "id" | "title"> & { orgName?: string }): FormConfig {
  return {
    type: "job_application",
    submitLabel: "Send application",
    successTitle: "Thanks — your application has been sent",
    successMessage: `It went to ${position.orgName ?? "the hiring team"} for the ${position.title} role. They'll contact you by email or phone.`,
    fields: [
      { name: "position_id", label: "Position", defaultValue: position.id, hidden: true },
      { name: "applying_for", label: "Applying for", defaultValue: position.title, hidden: true },
      { name: "name", label: "Your name", required: true, autoComplete: "name" },
      { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
      { name: "phone", label: "Phone", type: "tel", autoComplete: "tel" },
      { name: "message", label: "Tell us about your experience and why this role", type: "textarea", required: true },
      { name: "resume_link", label: "Link to your résumé or LinkedIn (optional)", autoComplete: "url" },
    ],
  };
}

/** Careers "Apply" links on the general contact page arrive as /contact?role=<title>. The role travels
 *  with the submission as `applying_for` so the enquiry says which job it is about. */
export function applicationForm(role: string): FormConfig {
  return {
    type: "enquiry",
    submitLabel: "Send application",
    successTitle: "Thanks — we've got your application",
    successMessage: `We'll be in touch about the ${role} role within a few business days.`,
    fields: [
      { name: "applying_for", label: "Applying for", defaultValue: role, hidden: true },
      { name: "name", label: "Your name", required: true, autoComplete: "name" },
      { name: "email", label: "Email", type: "email", required: true, autoComplete: "email" },
      { name: "phone", label: "Phone", type: "tel", autoComplete: "tel" },
      { name: "message", label: "Tell us about your experience and why this role", type: "textarea", required: true },
      { name: "resume_link", label: "Link to your résumé or LinkedIn (optional)", autoComplete: "url" },
    ],
  };
}

export function careersError(message: string | undefined | null): string {
  if ((message ?? "").includes("org_not_found")) return "We couldn't find that organisation's careers page.";
  return "We couldn't load the open roles right now. Please try again.";
}

const RECRUITMENT_ERRORS: Record<string, string> = {
  not_authorised: "Only your organisation's admins and managers can change job positions.",
  invalid_title: "Give the position a title (2–200 characters).",
  invalid_employment_type: "Choose an employment type.",
  description_required_to_publish: "Add a description (at least 20 characters) before publishing — it is what applicants read.",
  position_not_found: "That position no longer exists.",
  text_too_long: "One of the fields is too long.",
};

export function recruitmentError(message: string | undefined | null): string {
  const m = message ?? "";
  for (const k of Object.keys(RECRUITMENT_ERRORS)) if (m.includes(k)) return RECRUITMENT_ERRORS[k];
  return m || "Something went wrong — please try again.";
}

/** Is the position on the public page? Mirrors _careers_listed (the organisation check aside). */
export function isListedPublicly(
  p: { is_published: boolean; status?: string | null; closes_at?: string | null; deleted_at?: string | null },
  today: string = orgToday(),
): boolean {
  if (!p.is_published || p.deleted_at) return false;
  if ((p.status ?? "open") !== "open") return false;
  if (p.closes_at && p.closes_at < today) return false;
  return true;
}
