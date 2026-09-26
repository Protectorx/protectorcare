// Runs a Tier 1 auditor export: the server logs it and returns the watermark identity, then the file is
// built with that watermark. No export happens without the server stamp.
import { dbRpc } from "@/integrations/supabase/db";
import { downloadCsv } from "@/lib/csv";
import {
  watermarkedCsv, watermarkedText, watermarkedFilename, type ExportStamp,
} from "@/lib/auditor-watermark";

export type AuditorExportKind = "shifts" | "audit_log" | "audit_history" | "participant_record";

type StampRow = { export_ref: string; auditor_name: string; auditor_email: string | null; tenant_name: string; exported_at: string };

async function stampExport(kind: AuditorExportKind, rowCount: number): Promise<ExportStamp> {
  const { data, error } = await dbRpc<StampRow[]>("auditor_record_export", { _export_kind: kind, _row_count: rowCount });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new Error("Export could not be recorded — nothing was downloaded.");
  return {
    exportRef: row.export_ref,
    auditorName: row.auditor_name,
    auditorEmail: row.auditor_email,
    tenantName: row.tenant_name,
    exportedAt: row.exported_at,
  };
}

export async function exportAuditorCsv(kind: AuditorExportKind, fileKind: string, header: string[], rows: unknown[][]) {
  const stamp = await stampExport(kind, rows.length);
  downloadCsv(watermarkedFilename(fileKind, stamp, "csv"), watermarkedCsv(stamp, header, rows));
  return stamp;
}

export async function exportAuditorText(kind: AuditorExportKind, fileKind: string, lines: string[], rowCount: number) {
  const stamp = await stampExport(kind, rowCount);
  const blob = new Blob([watermarkedText(stamp, lines)], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = watermarkedFilename(fileKind, stamp, "txt");
  a.click();
  URL.revokeObjectURL(url);
  return stamp;
}
