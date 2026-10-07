// Tier 1 auditors can open every screen read-only, and every screen's own export button is theirs to
// press (report CSVs, claim files, data exports …). Access & roles says auditor "exports [are]
// watermarked", so while an auditor session is live every browser download is routed through here:
//
//   * the server logs the export and returns the watermark identity (auditor_record_export);
//   * text formats (CSV, TXT, JSON …) are re-issued with the watermark at the top and bottom;
//   * formats that cannot carry a text watermark (XLSX, PDF, ZIP, images) are refused, not handed
//     out unmarked.
//
// Every in-app download ends in an <a download> click on a blob:/data: URL (our helpers, SheetJS'
// writeFile, and ad-hoc Blob downloads alike), so the chokepoint is HTMLAnchorElement.click. The
// Auditor Portal's own exports are already watermarked and pass through withWatermarkedExport().
// Callers revoke their blob URL straight after click(); revocation is deferred while the guard is on
// so the download can still be read.
//
// This is the in-app path. It is not a security boundary: raw API reads are governed by RLS, and a
// file built outside the app cannot be watermarked by the app.
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import {
  classifyDownload, downloadRowCount, watermarkDownloadText, watermarkedFilename, type ExportStamp,
} from "@/lib/auditor-watermark";

export type AuditorExportKind =
  | "shifts" | "audit_log" | "audit_history" | "participant_record" | "app_download"
  | "evidence_pack" | "shift_sample" | "screening_audit" | "incidents";

type StampRow = { export_ref: string; auditor_name: string; auditor_email: string | null; tenant_name: string; exported_at: string };

/** Logs the export server-side and returns the watermark identity. No stamp, no export. */
export async function stampAuditorExport(kind: AuditorExportKind, rowCount: number, fileName?: string): Promise<ExportStamp> {
  const { data, error } = await dbRpc<StampRow[]>("auditor_record_export", {
    _export_kind: kind, _row_count: rowCount, _file_name: fileName ?? null,
  });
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

let installed = false;
let bypassDepth = 0;
let originalClick: ((this: HTMLAnchorElement) => void) | null = null;
let originalRevoke: ((url: string) => void) | null = null;

/** Run a download that is already watermarked (the Auditor Portal's own exports). */
export function withWatermarkedExport<T>(fn: () => T): T {
  bypassDepth += 1;
  try {
    return fn();
  } finally {
    bypassDepth -= 1;
  }
}

function isFileDownload(a: HTMLAnchorElement): boolean {
  if (!a.hasAttribute("download")) return false;
  const href = a.getAttribute("href") ?? "";
  return href.startsWith("blob:") || href.startsWith("data:");
}

function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") return blob.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(r.error);
    r.readAsText(blob);
  });
}

async function reissueWatermarked(href: string, fileName: string): Promise<void> {
  try {
    const blob = await (await fetch(href)).blob();
    const kind = classifyDownload(fileName, blob.type);
    if (kind === "blocked") {
      toast.error("This export can't carry an auditor watermark, so it isn't available with Tier 1 access. Use a CSV export instead.");
      return;
    }
    const text = await readBlobText(blob);
    const stamp = await stampAuditorExport("app_download", downloadRowCount(text, kind), fileName);
    const out = new Blob([watermarkDownloadText(stamp, text, kind)], { type: blob.type || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(out);
    const base = fileName.replace(/\.[^.]+$/, "") || "export";
    const ext = (fileName.match(/\.([^.]+)$/)?.[1] ?? (kind === "csv" ? "csv" : "txt")).toLowerCase();
    const a = document.createElement("a");
    a.href = url;
    a.download = ext === "csv" || ext === "txt"
      ? watermarkedFilename(base, stamp, ext)
      : `${base}-auditor-${stamp.exportRef.slice(0, 8)}.${ext}`;
    withWatermarkedExport(() => a.click());
    setTimeout(() => (originalRevoke ?? URL.revokeObjectURL)(url), 60_000);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "Export failed — nothing was downloaded.");
  } finally {
    if (href.startsWith("blob:")) setTimeout(() => (originalRevoke ?? URL.revokeObjectURL)(href), 60_000);
  }
}

export function installAuditorDownloadGuard(): void {
  if (installed || typeof window === "undefined" || typeof HTMLAnchorElement === "undefined") return;
  installed = true;
  originalClick = HTMLAnchorElement.prototype.click;
  originalRevoke = URL.revokeObjectURL.bind(URL);
  HTMLAnchorElement.prototype.click = function guardedClick(this: HTMLAnchorElement) {
    if (bypassDepth > 0 || !isFileDownload(this)) {
      originalClick!.call(this);
      return;
    }
    void reissueWatermarked(this.href, this.download || "export");
  };
  URL.revokeObjectURL = (url: string) => {
    setTimeout(() => originalRevoke!(url), 60_000);
  };
}

export function uninstallAuditorDownloadGuard(): void {
  if (!installed) return;
  installed = false;
  if (originalClick) HTMLAnchorElement.prototype.click = originalClick;
  if (originalRevoke) URL.revokeObjectURL = originalRevoke;
  originalClick = null;
  originalRevoke = null;
}
