// Worker design → Profile (employee file): wording for qualifications, compliance and details.
import { format, parseISO } from "date-fns";
import type { ProfileQual, WorkerProfile } from "@/hooks/use-worker-profile";
import { QUALIFICATION_LABELS, type QualificationType } from "@/hooks/use-employee-qualifications";

export const qualLabel = (type: string) => QUALIFICATION_LABELS[type as QualificationType] ?? type.replace(/_/g, " ");

const d = (iso: string) => format(parseISO(iso), "dd MMM yyyy");

/** "3/44 Marion St, Harris Park NSW 2150" → "Harris Park". */
export function suburbOf(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1].replace(/\b(NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\b/i, "").replace(/\b\d{4}\b/, "").trim();
  return last || null;
}

/** The value and tag the design shows for a qualification row. */
export function qualRow(q: Pick<ProfileQual, "expiry_date" | "days" | "has_file">): { v: string; tag: string; cls: string } {
  if (!q.has_file) return { v: q.expiry_date ? `exp ${d(q.expiry_date)}` : "No document on file", tag: "Upload needed", cls: "tag-accent" };
  if (!q.expiry_date || q.days == null) return { v: "No expiry", tag: "Valid", cls: "tag-neutral" };
  if (q.days < 0) return { v: `expired ${d(q.expiry_date)}`, tag: "Expired", cls: "tag-accent" };
  if (q.days <= 31) return { v: `exp ${d(q.expiry_date)}`, tag: `${q.days} day${q.days === 1 ? "" : "s"}`, cls: "tag-accent" };
  if (q.days <= 90) return { v: `exp ${d(q.expiry_date)}`, tag: "Expiring", cls: "tag-outline" };
  return { v: `to ${d(q.expiry_date)}`, tag: "Valid", cls: "tag-neutral" };
}

/** "4 valid · 2 expiring · 0 action needed" and the soonest expiry line. */
export function complianceSummary(quals: ProfileQual[]): { line: string; next: string | null; expiring: number } {
  let valid = 0, expiring = 0, action = 0;
  for (const q of quals) {
    if (!q.has_file || (q.days != null && q.days < 0)) action++;
    else if (q.days != null && q.days <= 90) expiring++;
    else valid++;
  }
  const soon = quals.filter((q) => q.has_file && q.days != null && q.days >= 0 && q.days <= 90).sort((a, b) => a.days! - b.days!)[0];
  return {
    line: `${valid} valid · ${expiring} expiring · ${action} action needed`,
    next: soon?.expiry_date ? `${qualLabel(soon.type)} expires ${format(parseISO(soon.expiry_date), "d MMM")} — reminders at 90/30/7 days` : null,
    expiring: expiring + action,
  };
}

const EMPLOYMENT: Record<string, string> = { full_time: "Full-time", part_time: "Part-time", casual: "Casual", full_time_part_time: "Permanent" };
export const employmentLabel = (p: Pick<WorkerProfile, "employment_type" | "schads">) =>
  [p.employment_type ? EMPLOYMENT[p.employment_type] ?? p.employment_type : null, p.schads].filter(Boolean).join(" · ") || "—";

export const fyLabel = (start: number) => `FY ${start}–${String(start + 1).slice(2)}`;
