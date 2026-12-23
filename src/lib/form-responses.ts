// Filled-in forms (public.form_responses) as the staff screens show them: the row shape, the copy of the
// form kept with it, and who answered.
import { validateFormSchema, type FormSchema } from "@/lib/form-schema";

export type Answers = Record<string, unknown>;

export interface ResponseRow {
  id: string; survey_id: string; client_id: string; shift_id: string | null; respondent_kind: string;
  submitted_by: string | null; employee_id: string | null; family_portal_user_id: string | null;
  form_snapshot: { title?: string; description?: string | null; fields?: unknown }; answers: Answers; submitted_at: string;
}
export interface FamilyContact { id: string; name: string; relationship: string | null; is_active: boolean | null; revoked_at: string | null; approval_status: string | null; expires_at: string | null }

export const RESPONDENT_KIND_LABEL: Record<string, string> = { staff: "Staff", worker: "Worker", participant: "Participant", family: "Family" };

/** A form copy as stored with a response, for showing it (lenient: it was checked when it was answered). */
export const viewSchema = (snap: ResponseRow["form_snapshot"]): FormSchema | null =>
  validateFormSchema({ title: snap?.title ?? "Form", description: snap?.description, fields: snap?.fields }).schema;

export function respondentName(r: ResponseRow, names: Record<string, string>, family: FamilyContact[]): string {
  if (r.respondent_kind === "family") return family.find((f) => f.id === r.family_portal_user_id)?.name ?? "Family contact";
  if (r.respondent_kind === "participant") return "The participant";
  return (r.employee_id && names[r.employee_id]) || (r.submitted_by && names[r.submitted_by]) || RESPONDENT_KIND_LABEL[r.respondent_kind] || "—";
}
