// Runs a Tier 1 auditor export: the server logs it and returns the watermark identity, then the file is
// built with that watermark. No export happens without the server stamp.
import { downloadCsv } from "@/lib/csv";
import { watermarkedCsv, watermarkedText, watermarkedFilename } from "@/lib/auditor-watermark";
import { stampAuditorExport, withWatermarkedExport, type AuditorExportKind } from "@/lib/auditor-download-guard";

export type { AuditorExportKind };

export async function exportAuditorCsv(kind: AuditorExportKind, fileKind: string, header: string[], rows: unknown[][]) {
  const stamp = await stampAuditorExport(kind, rows.length);
  withWatermarkedExport(() => downloadCsv(watermarkedFilename(fileKind, stamp, "csv"), watermarkedCsv(stamp, header, rows)));
  return stamp;
}

export async function exportAuditorText(kind: AuditorExportKind, fileKind: string, lines: string[], rowCount: number) {
  const stamp = await stampAuditorExport(kind, rowCount);
  const blob = new Blob([watermarkedText(stamp, lines)], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = watermarkedFilename(fileKind, stamp, "txt");
  withWatermarkedExport(() => a.click());
  URL.revokeObjectURL(url);
  return stamp;
}
