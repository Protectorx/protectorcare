// Worker design → Profile (employee file): wording for qualifications, compliance and details.
import { format, parseISO } from "date-fns";
import type { ProfileDoc, ProfileQual, WorkerProfile } from "@/hooks/use-worker-profile";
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

/** The line under a qualification that has a file (or an AI read): whether a manager has ticked the
 *  certificate off ("Verified") or not yet ("Awaiting manager check"). A new file clears the manager's
 *  check, so a replaced certificate shows as awaiting until it is ticked off again, AI read or not. */
export function qualCheckRow(q: Pick<ProfileQual, "has_file" | "verified" | "ai_read">): { k: string; v: string; tag: string; cls: string } | null {
  if (!q.has_file && !q.ai_read) return null;
  const tag = q.verified ? "Verified" : "Awaiting manager check";
  const cls = q.verified ? "tag-neutral" : "tag-outline";
  if (q.ai_read) {
    const v = q.ai_read.expiry_date ? `expires ${format(parseISO(q.ai_read.expiry_date), "d MMM yyyy")}` : "no expiry found";
    return { k: "↳ AI read from upload", v, tag, cls };
  }
  return { k: "↳ Certificate on file", v: "", tag, cls };
}

/** The value and tag for an "Other documents" row. A worker's upload stays "Awaiting manager check"
 *  until a manager ticks it off; a failed virus scan is said plainly rather than hidden. */
export function docRow(doc: Pick<ProfileDoc, "expiry_date" | "issued_date" | "status" | "verified" | "source" | "scan">, today: string): { v: string; tag?: string; cls?: string } {
  const v = doc.expiry_date ? (doc.expiry_date < today ? `expired ${d(doc.expiry_date)}` : `to ${d(doc.expiry_date)}`)
    : doc.issued_date ? `issued ${d(doc.issued_date)}` : "On file";
  if (doc.scan === "infected") return { v, tag: "Failed virus scan", cls: "tag-accent" };
  if (doc.expiry_date && doc.expiry_date < today) return { v, tag: "Expired", cls: "tag-accent" };
  if (!doc.verified && (doc.status === "pending_review" || doc.source === "worker_mobile")) return { v, tag: "Awaiting manager check", cls: "tag-outline" };
  if (doc.verified) return { v, tag: "Checked", cls: "tag-neutral" };
  return { v };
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
