import { dbUntyped } from "@/integrations/supabase/db";

// Shared submit path for the family + client portals. Both portals are
// read-only: instead of mutating client data, they file a portal_request that
// staff triage and managers/admins action. requested_by is set server-side via
// the column's DEFAULT auth.uid() and re-checked by RLS, so it can't be spoofed.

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

export interface SubmitPortalRequestInput {
  tenantId: string;
  clientId: string | null;
  requesterRole: RequesterRole;
  requestType: PortalRequestType;
  payload?: Record<string, unknown>;
  message?: string;
}

export async function submitPortalRequest(input: SubmitPortalRequestInput): Promise<void> {
  const { error } = await dbUntyped.from("portal_requests").insert({
    tenant_id: input.tenantId,
    client_id: input.clientId,
    requester_role: input.requesterRole,
    request_type: input.requestType,
    payload: input.payload ?? {},
    message: input.message ?? null,
  });
  if (error) throw error;
}
