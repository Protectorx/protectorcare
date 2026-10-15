import { triggerWorkflow } from "@/lib/workflow-trigger";
import { dbRpc } from "@/integrations/supabase/db";

export interface HireResult { employee_id: string; full_name: string; email: string | null; created: boolean; has_login: boolean }

/**
 * Recruitment → HR: hire an applicant. The server (hire_applicant) marks the applicant hired,
 * creates the employee — or links the existing one with the same email — records the link on the
 * applicant, links a matching login, and audit-logs it, all in one transaction. Failures throw so
 * the caller can tell the manager; nothing is reported as done unless it was.
 */
export async function onApplicantHired(
  tenantId: string,
  userId: string,
  applicant: { id: string; name?: string; email?: string | null; phone?: string | null; job_position_id?: string | null }
): Promise<HireResult> {
  const { data, error } = await dbRpc<HireResult>("hire_applicant", { _applicant_id: applicant.id });
  if (error || !data) throw new Error(error?.message ?? "Hiring didn't complete");
  if (data.created) {
    triggerWorkflow("employee_added", tenantId, { id: data.employee_id, full_name: data.full_name, applicant_id: applicant.id }, userId);
  }
  return data;
}
