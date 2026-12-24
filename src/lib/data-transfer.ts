import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { getClientPiiMap } from "@/lib/client-pii";

/**
 * Data import/export with strict tenant isolation.
 */

// ── EXPORT ──

type ExportEntity = "clients" | "employees" | "client_shifts" | "invoices";

const EXPORT_FIELDS: Record<ExportEntity, string[]> = {
  clients: ["name", "email", "phone", "address", "city", "state", "segment", "status", "ndis_number", "aged_care_number", "primary_disability", "support_level"],
  employees: ["full_name", "email", "phone", "department", "position", "hire_date", "schads_level", "is_active"],
  client_shifts: ["shift_date", "start_time", "end_time", "status", "segment", "title", "notes", "mileage_km"],
  invoices: ["invoice_number", "status", "subtotal", "tax_amount", "total", "due_date", "source_type", "created_at"],
};

export async function exportData(
  tenantId: string,
  entity: ExportEntity,
  userId: string,
  dateFrom?: string,
  dateTo?: string
): Promise<{ csv: string; count: number }> {
  let query = dbUntyped.from(entity).select("*").eq("tenant_id", tenantId);

  if (entity !== "employees") {
    query = query.is("deleted_at", null);
  } else {
    query = query.is("deleted_at", null);
  }

  if (dateFrom) {
    const dateCol = entity === "client_shifts" ? "shift_date" : "created_at";
    query = query.gte(dateCol, dateFrom);
  }
  if (dateTo) {
    const dateCol = entity === "client_shifts" ? "shift_date" : "created_at";
    query = query.lte(dateCol, dateTo);
  }

  const { data, error } = await query.limit(10000);
  const fields = EXPORT_FIELDS[entity];

  // The clients export carries the encrypted PII columns (ndis_number / aged_care_number).
  // Decrypt via the staff-gated, audit-logged RPC so the CSV holds the real values instead of
  // the nulled-at-rest plaintext. One audit row per participant is intentional for a PII export.
  let exportRows = (data || []) as any[];
  if (entity === "clients" && exportRows.length) {
    const piiMap = await getClientPiiMap(exportRows.map((r) => r.id));
    exportRows = exportRows.map((r) => ({
      ...r,
      ndis_number: piiMap[r.id]?.ndis_number ?? null,
      aged_care_number: piiMap[r.id]?.aged_care_number ?? null,
    }));
  }

  const header = fields.join(",");
  const rows = exportRows.map((row: any) =>
    fields.map(f => {
      const val = row[f];
      if (val === null || val === undefined) return "";
      const str = String(val);
      return str.includes(",") || str.includes('"') ? `"${str.replace(/"/g, '""')}"` : str;
    }).join(",")
  );

  logAuditAction(tenantId, userId, "data_export", entity, undefined, null, {
    count: data?.length || 0,
    date_from: dateFrom,
    date_to: dateTo,
  });

  return {
    csv: [header, ...rows].join("\n"),
    count: data?.length || 0,
  };
}

// ── IMPORT ──

export interface ImportResult {
  total: number;
  inserted: number;
  skipped: number;
  errors: string[];
}

export async function importClients(
  tenantId: string,
  userId: string,
  rows: Record<string, string>[]
): Promise<ImportResult> {
  const result: ImportResult = { total: rows.length, inserted: 0, skipped: 0, errors: [] };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      if (!row.name?.trim()) {
        result.skipped++;
        continue;
      }

      // Check for duplicate by name + tenant
      const { count } = await supabase
        .from("clients")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("name", row.name.trim())
        .is("deleted_at", null);

      if ((count || 0) > 0) {
        result.skipped++;
        continue;
      }

      await insertMutation("clients", {
        tenant_id: tenantId,
        name: row.name.trim(),
        email: row.email || null,
        phone: row.phone || null,
        address: row.address || null,
        city: row.city || null,
        state: row.state || null,
        segment: row.segment || "ndis",
        status: "active",
        ndis_number: row.ndis_number || null,
        aged_care_number: row.aged_care_number || null,
        created_by: userId,
      });

      result.inserted++;
    } catch (err: any) {
      result.errors.push(`Row ${i + 1}: ${err.message}`);
    }
  }

  logAuditAction(tenantId, userId, "data_import", "clients", undefined, null, {
    total: result.total,
    inserted: result.inserted,
    skipped: result.skipped,
  });

  return result;
}

export async function importEmployees(
  tenantId: string,
  userId: string,
  rows: Record<string, string>[]
): Promise<ImportResult> {
  const result: ImportResult = { total: rows.length, inserted: 0, skipped: 0, errors: [] };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      if (!row.full_name?.trim()) {
        result.skipped++;
        continue;
      }

      const { count } = await supabase
        .from("employees")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("full_name", row.full_name.trim())
        .is("deleted_at", null);

      if ((count || 0) > 0) {
        result.skipped++;
        continue;
      }

      await insertMutation("employees", {
        tenant_id: tenantId,
        full_name: row.full_name.trim(),
        email: row.email || null,
        phone: row.phone || null,
        department: row.department || null,
        position: row.position || null,
        hire_date: row.hire_date || orgToday(),
        schads_level: row.schads_level ? parseInt(row.schads_level) : null,
      });

      result.inserted++;
    } catch (err: any) {
      result.errors.push(`Row ${i + 1}: ${err.message}`);
    }
  }

  logAuditAction(tenantId, userId, "data_import", "employees", undefined, null, {
    total: result.total,
    inserted: result.inserted,
  });

  return result;
}
