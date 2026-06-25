import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";

export interface ExpiringDocument {
  id: string;
  employeeId: string;
  employeeName: string;
  documentType: string;
  documentName: string;
  expiryDate: string;
  daysUntilExpiry: number;
  status: string;
  blocksShifts: boolean;
}

/**
 * Check for documents expiring within a given number of days.
 */
export async function getExpiringDocuments(
  tenantId: string,
  daysAhead: number = 30
): Promise<ExpiringDocument[]> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() + daysAhead);

  const { data } = await dbUntyped
    .from("document_compliance")
    .select("*, employees(full_name)")
    .eq("tenant_id", tenantId)
    .eq("status", "valid")
    .lte("expiry_date", cutoff.toISOString().split("T")[0])
    .order("expiry_date", { ascending: true });

  if (!data) return [];

  const today = new Date();

  return data.map((d: any) => {
    const expiry = new Date(d.expiry_date);
    const daysUntil = Math.ceil((expiry.getTime() - today.getTime()) / 86400000);

    return {
      id: d.id,
      employeeId: d.employee_id,
      employeeName: d.employees?.full_name || "Unknown",
      documentType: d.document_type,
      documentName: d.document_name,
      expiryDate: d.expiry_date,
      daysUntilExpiry: daysUntil,
      status: daysUntil <= 0 ? "expired" : daysUntil <= 7 ? "critical" : "warning",
      blocksShifts: d.blocks_shifts,
    };
  });
}

/**
 * Check if an employee has any expired blocking documents.
 * Used to gate shift check-in.
 */
export async function hasBlockingExpiredDocuments(
  tenantId: string,
  employeeId: string
): Promise<{ blocked: boolean; expiredDocs: string[] }> {
  const todayStr = new Date().toISOString().split("T")[0];

  const { data } = await dbUntyped
    .from("document_compliance")
    .select("document_name, document_type")
    .eq("tenant_id", tenantId)
    .eq("employee_id", employeeId)
    .eq("blocks_shifts", true)
    .lte("expiry_date", todayStr);

  if (!data?.length) return { blocked: false, expiredDocs: [] };

  return {
    blocked: true,
    expiredDocs: data.map((d: any) => `${d.document_type}: ${d.document_name}`),
  };
}

/**
 * Auto-update expired document statuses.
 * Call periodically (e.g., daily via cron).
 */
export async function updateExpiredDocuments(tenantId: string) {
  const todayStr = new Date().toISOString().split("T")[0];

  await dbUntyped
    .from("document_compliance")
    .update({ status: "expired", updated_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("status", "valid")
    .lte("expiry_date", todayStr);
}
