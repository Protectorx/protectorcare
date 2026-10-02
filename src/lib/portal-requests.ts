// Labels for portal requests (staff triage on /requests). Participants and family file requests
// through the server — mportal_request_service (plan-funded, dated extra visits) and
// mportal_request_change (detail updates, extra hours), mportal_request_document ("request a copy")
// and mportal-statement-resend (statement re-send) — never by writing the table directly.

export type PortalRequestType = "update_details" | "service" | "additional_hours" | "document_copy" | "statement_resend";
export type RequesterRole = "family" | "client";

export const REQUEST_TYPE_LABELS: Record<PortalRequestType, string> = {
  update_details: "Detail update",
  service: "Service request",
  additional_hours: "Additional hours",
  document_copy: "Document access",
  statement_resend: "Statement re-send",
};

/** Document and statement requests are closed through their own server actions, not approve/reject. */
export const isDocumentRequest = (t: string | null | undefined) => t === "document_copy" || t === "statement_resend";

/** Status as staff read it: a statement re-send the system emailed shows as auto-completed. */
export function requestStatusLabel(r: { status: string; request_type?: string; payload?: Record<string, unknown> | null }): string {
  if (r.status === "actioned" && r.request_type === "statement_resend" && r.payload?.auto_completed === true) return "Auto-completed";
  return REQUEST_STATUS_LABELS[r.status] || r.status;
}

/** Why a statement re-send is still waiting for staff. */
export function statementProblem(payload: Record<string, unknown> | null | undefined): string | null {
  const p = payload?.email_problem;
  if (!p) return null;
  return p === "email_delivery_not_configured"
    ? "Not emailed: email delivery isn’t set up. Send it another way, then mark it sent."
    : "Not emailed: the email couldn’t be queued. Send it another way, then mark it sent.";
}

export const REQUEST_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  actioned: "Actioned",
};
