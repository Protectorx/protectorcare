// Participant / family portal — documents, "request a copy", statement re-send, the service
// agreement to accept, and nominating a family contact. Wording and rules only (pure, tested); data
// comes from mportal_documents / mportal_agreement / mportal_family_nominations.
import { longDay, money } from "@/lib/mobile-portal";

export interface PortalDocument { id: string; name: string; type: string | null; mime: string | null; size: number | null; shared_at: string; created_at: string }
export type DocumentKind = "ndis_plan" | "service_agreement" | "care_plan" | "other";
export interface DocRequest {
  id: string; kind: "document_copy" | "statement_resend"; status: "pending" | "approved" | "rejected" | "actioned";
  message: string | null; document_kind: DocumentKind | null; month: string | null; decision_note: string | null;
  created_at: string; reviewed_at: string | null; mine: boolean;
}
export interface PortalDocuments { allowed: boolean; documents?: PortalDocument[]; requests?: DocRequest[] }

export const DOCUMENT_KINDS: Array<{ kind: DocumentKind; label: string }> = [
  { kind: "ndis_plan", label: "NDIS plan copy" },
  { kind: "service_agreement", label: "Service agreement copy" },
  { kind: "care_plan", label: "Care plan copy" },
  { kind: "other", label: "Something else" },
];

export function docRequestTag(r: Pick<DocRequest, "status">): { tag: string; cls: string } {
  switch (r.status) {
    case "actioned": return { tag: "Done", cls: "tag-accent" };
    case "approved": return { tag: "Approved", cls: "tag-accent" };
    case "rejected": return { tag: "Not approved", cls: "tag-outline" };
    default: return { tag: "With the team", cls: "tag-neutral" };
  }
}

/** Client-side check before mportal_request_document (the RPC enforces the same rules). */
export function validateDocRequest(kind: DocumentKind, note: string): string | null {
  if (kind === "other" && !note.trim()) return "Tell us which document you need.";
  if (note.length > 1000) return "Keep it under 1,000 characters.";
  return null;
}

export function fileSize(bytes: number | null | undefined): string | null {
  if (bytes == null || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What the statement re-send call reported, said as it is: queued is not delivered. */
export function statementResendMessage(r: { ok?: boolean; delivery_configured?: boolean; emailed_to?: string | null; request_status?: string }): { ok: boolean; text: string } {
  if (!r.ok) return { ok: false, text: "The statement couldn’t be emailed. Your request is with the care team, who will send it another way." };
  if (r.delivery_configured === false || r.request_status !== "actioned") {
    return { ok: true, text: "Request sent. Your provider’s email isn’t set up yet, so the care team will send the statement another way." };
  }
  return { ok: true, text: `On its way to ${r.emailed_to ?? "your login email"}.` };
}

// ── service agreement ──
export interface AgreementLine { description: string; item_code: string | null; category: string | null; hours: number | null; unit_price?: number | null; amount?: number | null }
export interface PortalAgreementDoc {
  id: string; status: "sent" | "signed" | string; version: number; start: string | null; end: string | null;
  sent_at: string | null; signed_at: string | null; notes: string | null; is_variation: boolean; value: number | null; lines: AgreementLine[];
}
/** Who may sign: the participant, or a full-access contact staff recorded as their legal nominee. */
export interface AgreementSigner { role: "participant" | "nominee"; legal_name: string; nominee_type?: string; nominee_label?: string; on_behalf_of?: string }
export interface AgreementAcceptance { typed_name: string; accepted_at: string; role?: "participant" | "nominee"; nominee_label?: string | null; on_behalf_of?: string | null }
export interface PortalAgreement {
  allowed: boolean; can_sign?: boolean; client_name?: string; provider?: string; money_shown?: boolean;
  signer?: AgreementSigner | null;
  agreement?: PortalAgreementDoc | null; acceptance?: AgreementAcceptance | null;
}

export const normaliseName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Client-side check before mportal_accept_agreement (the RPC enforces the same rules). The typed
 * name must be the signer's LEGAL name — the participant's name on record (never their preferred
 * name), or a nominee's own legal name as staff recorded it.
 */
export function validateAcceptance(typed: string, legalName: string, confirmed: boolean, asNominee = false): string | null {
  if (normaliseName(typed).length < 2) return asNominee ? "Type your own full legal name." : "Type your full legal name.";
  if (normaliseName(typed) !== normaliseName(legalName)) {
    return asNominee ? `Type your own full legal name as your provider recorded it: ${legalName}.` : `Type your full legal name as it is on the agreement: ${legalName}.`;
  }
  if (!confirmed) return "Tick the box to confirm you agree.";
  return null;
}

/** The "Signed" line under an agreement accepted in the app. */
export function acceptanceLine(acc: AgreementAcceptance, date: string): string {
  if (acc.role === "nominee") {
    return `Signed in the app by ${acc.typed_name}${acc.nominee_label ? ` (${acc.nominee_label})` : ""} on behalf of ${acc.on_behalf_of ?? "the participant"} on ${date}.`;
  }
  return `Signed in the app by ${acc.typed_name} on ${date}.`;
}

export function agreementTerm(a: Pick<PortalAgreementDoc, "start" | "end">): string {
  if (!a.start && !a.end) return "No dates set";
  return `${a.start ? longDay(a.start) : "—"} – ${a.end ? longDay(a.end) : "no end date"}`;
}

export function lineDetail(l: AgreementLine): string {
  const bits: string[] = [];
  if (l.hours != null) bits.push(`${Number(l.hours)} h`);
  if (l.unit_price != null) bits.push(`${money(Number(l.unit_price))}/h`);
  if (l.amount != null) bits.push(money(Number(l.amount)));
  return bits.join(" · ");
}

// ── family nominations ──
export interface FamilyNomination { id: string; name: string; email: string; relationship: string | null; status: "pending" | "denied"; nominated_at: string; decided_at: string | null }

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Client-side check before mportal_nominate_family (the RPC enforces the same rules). */
export function validateNomination(name: string, email: string, relationship: string): string | null {
  const n = name.trim();
  if (n.length < 2) return "Enter their full name.";
  if (n.length > 120) return "Keep the name under 120 characters.";
  if (!EMAIL_RE.test(email.trim())) return "Enter a valid email address — it’s how they’ll sign in.";
  if (relationship.length > 60) return "Keep the relationship short.";
  return null;
}

export function nominationTag(n: Pick<FamilyNomination, "status">): { tag: string; cls: string } {
  return n.status === "denied" ? { tag: "Not approved", cls: "tag-outline" } : { tag: "Waiting for approval", cls: "tag-neutral" };
}
