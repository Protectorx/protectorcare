// Labels for portal requests (staff triage on /requests). Participants and family file requests
// through the server — mportal_request_service (plan-funded, dated extra visits) and
// mportal_request_change (detail updates, extra hours) — never by writing the table directly.

export type PortalRequestType = "update_details" | "service" | "additional_hours";
export type RequesterRole = "family" | "client";

export const REQUEST_TYPE_LABELS: Record<PortalRequestType, string> = {
  update_details: "Detail update",
  service: "Service request",
  additional_hours: "Additional hours",
};

export const REQUEST_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  actioned: "Actioned",
};
