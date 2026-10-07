// A participant's legal nominee / representative, recorded by managers and admins against a
// full-access family contact (staff_set_legal_nominee / staff_end_legal_nominee). A recorded nominee
// may sign the service agreement in the app, with their own legal name. Pure and tested.

export type NomineeType = "ndis_plan_nominee" | "guardian" | "power_of_attorney" | "other_legal_representative";

export const NOMINEE_TYPES: Array<{ type: NomineeType; label: string }> = [
  { type: "ndis_plan_nominee", label: "NDIS plan nominee" },
  { type: "guardian", label: "Guardian" },
  { type: "power_of_attorney", label: "Power of attorney" },
  { type: "other_legal_representative", label: "Other legal representative" },
];

export const nomineeTypeLabel = (t: string | null | undefined) => NOMINEE_TYPES.find((x) => x.type === t)?.label ?? "Legal representative";

export interface LegalNominee { id: string; family_id: string; client_id: string; nominee_type: NomineeType; legal_name: string; evidence_note: string; marked_at: string }

export interface NomineeContact { approval_status?: string | null; is_active?: boolean | null; revoked_at?: string | null; access_scope?: string | null; access_scope_set_at?: string | null }

/** Only a current, approved contact the participant has given full access can be recorded. */
export function nomineeEligibility(c: NomineeContact): string | null {
  if (c.revoked_at || c.is_active === false || (c.approval_status ?? "approved") !== "approved") return "Only an active, approved contact can be recorded as a legal nominee.";
  if (c.access_scope !== "full" || !c.access_scope_set_at) return "The participant must give this contact full access first.";
  return null;
}

/** Client-side check before staff_set_legal_nominee (the RPC enforces the same rules). */
export function validateNomineeForm(f: { type: string; legalName: string; evidence: string }): string | null {
  if (!NOMINEE_TYPES.some((x) => x.type === f.type)) return "Choose what kind of nominee or representative they are.";
  const n = f.legalName.trim().replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 160) return "Enter their full legal name, as on the evidence.";
  if (!f.evidence.trim()) return "Record the evidence you hold (for example the NDIA nominee letter or the guardianship order).";
  if (f.evidence.length > 1000) return "Keep the evidence note under 1,000 characters.";
  return null;
}

export function nomineeError(msg: string): string {
  const map: Record<string, string> = {
    not_authorised: "Only managers and admins can record or end a legal nominee.",
    contact_not_full_access: "The participant must give this contact full access first.",
    contact_not_active: "Only an active, approved contact can be recorded as a legal nominee.",
    evidence_required: "Record the evidence you hold.",
    legal_name_required: "Enter their full legal name.",
    invalid_nominee_type: "Choose what kind of nominee or representative they are.",
    note_required: "Add a reason.",
    nominee_not_found: "This contact is no longer recorded as a legal nominee.",
    contact_not_found: "That contact isn’t on your organisation’s record.",
  };
  return map[msg] ?? (msg || "Something went wrong — try again.");
}
