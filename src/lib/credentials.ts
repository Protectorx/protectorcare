// Workers' clearance and credentials, and how they were checked, shown wherever a participant, their family or their
// coordinator sees a worker, from 1 January 2027 (Provider Registration Rules 2018 s 13D(6)(d)-(f)). The database
// decides each status and lets only office staff record a check:
// supabase/migrations/20261225003300_platform_worker_credentials.sql.
import { QUALIFICATION_LABELS, type QualificationType } from "@/hooks/use-employee-qualifications";
import { docLabel } from "@/lib/compliance-docs";

export type CredentialKind = "clearance" | "qualification" | "document";
export type CredentialStatus = "cleared" | "unconfirmed" | "expired" | "not_cleared" | "verified" | "not_verified";
export type StaffCheckMethod = "sighted_original" | "issuer_register" | "issuer_confirmed";
export type CheckMethod = StaffCheckMethod | "screening_database";

export interface CredentialRow {
  kind: CredentialKind;
  code: string;
  status: CredentialStatus;
  checked_on: string | null;
  checked_by: string | null;
  method: CheckMethod | null;
  expires_on: string | null;
}

/** The ways office staff check a credential; the database accepts only these. */
export const CHECK_METHODS: { key: StaffCheckMethod; label: string; done: string }[] = [
  { key: "sighted_original", label: "Sighted the original certificate or card", done: "sighted the original" },
  { key: "issuer_register", label: "Looked it up on the issuer's public register", done: "looked up on the issuer's register" },
  { key: "issuer_confirmed", label: "Confirmed with the organisation that issued it", done: "confirmed with the issuer" },
];

export function methodDone(m: CheckMethod | null | undefined): string | null {
  if (!m) return null;
  if (m === "screening_database") return "confirmed on the NDIS Worker Screening Database";
  return CHECK_METHODS.find((c) => c.key === m)?.done ?? null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

export function credentialLabel(r: Pick<CredentialRow, "kind" | "code">): string {
  if (r.kind === "clearance") return "NDIS worker screening clearance";
  if (r.kind === "qualification") return QUALIFICATION_LABELS[r.code as QualificationType] ?? r.code;
  return docLabel(r.code);
}

/** "First Aid: checked 12 Dec 2026 by Mia Manager (sighted the original); expires 3 Mar 2028". */
export function credentialLine(r: CredentialRow): string {
  const label = credentialLabel(r);
  const expires = r.expires_on ? `; expires ${day(r.expires_on)}` : "";
  const by = r.checked_by ? ` by ${r.checked_by}` : "";
  const how = methodDone(r.method);
  switch (r.status) {
    case "cleared":
      return `${label}: cleared${r.expires_on ? `, in force until ${day(r.expires_on)}` : ""}`
        + (r.checked_on ? ` (${how ?? "recorded"} on ${day(r.checked_on)}${by})` : "");
    case "unconfirmed":
      return `${label}: a clearance is on record${r.expires_on ? ` (expiry recorded as ${day(r.expires_on)})` : ""}, but it hasn't been confirmed on the NDIS Worker Screening Database`;
    case "verified":
      return `${label}: checked ${day(r.checked_on)}${by}${how ? ` (${how})` : ""}${expires}`;
    case "expired":
      return `${label}: expired${r.expires_on ? ` ${day(r.expires_on)}` : ""}`;
    case "not_cleared":
      return `${label}: no current clearance on record`;
    case "not_verified":
      return `${label}: recorded, not checked yet${expires}`;
  }
}

/** One line for the list: the clearance first, then how many credentials are checked. */
export function credentialSummary(rows: CredentialRow[]): { text: string; tone: "ok" | "warn" | "bad" } {
  const clearance = rows.find((r) => r.kind === "clearance");
  const creds = rows.filter((r) => r.kind !== "clearance");
  const checked = creds.filter((r) => r.status === "verified").length;
  const clearanceText = clearance?.status === "cleared" ? "clearance in force"
    : clearance?.status === "unconfirmed" ? "clearance not confirmed"
    : clearance?.status === "expired" ? "clearance expired" : "no current clearance";
  const credText = creds.length === 0 ? "no credentials recorded" : `${checked} of ${creds.length} credential${creds.length === 1 ? "" : "s"} checked`;
  const tone = clearance?.status === "expired" || clearance?.status === "not_cleared" || !clearance ? "bad"
    : clearance.status === "unconfirmed" || checked < creds.length ? "warn" : "ok";
  return { text: `${clearanceText}; ${credText}`, tone };
}

/** Plain words for the verify functions' refusals. */
export function credentialCheckError(message: string): string {
  const m = message || "";
  if (m.includes("own_credential")) return "Another staff member needs to check your own credentials.";
  if (m.includes("credential_expired")) return "It has expired: record the renewed one, then check that.";
  if (m.includes("credential_changed")) return "It changed after you opened it. Reload, look at it again, then check it.";
  if (m.includes("invalid_method")) return "Choose how you checked it.";
  if (m.includes("not allowed")) return "Only office staff of the worker's organisation can check credentials.";
  return m || "Something went wrong. Try again.";
}

/** s 13D(6)(f): general information on how credentials are checked. Keep it true to what the database does. */
export const HOW_CREDENTIALS_ARE_CHECKED: string[] = [
  "Each credential is recorded with its details and, where it has them, its expiry date and a copy of the certificate, card or registration.",
  "It shows as checked only after a member of the provider's office staff, not the worker, has checked it in one of three ways: by sighting the original certificate or card, by looking it up on the issuer's public register, or by confirming it with the organisation that issued it. Who checked it, how and when are recorded.",
  "Staff can't check their own credentials or record their own clearance, and an expired credential is renewed rather than checked.",
  "If a credential's details, document or dates change, it shows as not checked until staff check it again. A credential past its expiry date shows as expired.",
  "Office staff other than the worker record the worker's NDIS worker screening clearance from the NDIS Worker Screening Database, with its expiry date. A clearance on record that wasn't confirmed that way says so.",
  "A credential shown as not checked yet is what was recorded for the worker. It hasn't been confirmed.",
];
