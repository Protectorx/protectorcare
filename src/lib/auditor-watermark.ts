// Tier 1 auditor exports are watermarked (Access & roles: "Read-only everything, exports watermarked").
//
// The identity in the watermark comes from the server (auditor_record_export), which also writes the
// export to the tenant's audit log — the browser only lays the text out. Pure helpers, unit-tested.
import { csvCell, toCsv } from "@/lib/csv";

export interface ExportStamp {
  exportRef: string;
  auditorName: string;
  auditorEmail: string | null;
  tenantName: string;
  exportedAt: string; // ISO timestamp from the server
}

/** Server timestamp shown in Australian date/time plus the ISO value, so it is unambiguous. */
export function formatStampTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const local = d.toLocaleString("en-AU", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    timeZone: "Australia/Sydney",
  });
  return `${local} AEST/AEDT (${d.toISOString()})`;
}

/** The watermark lines placed at the top and bottom of every auditor export. */
export function watermarkLines(stamp: ExportStamp): string[] {
  const who = stamp.auditorEmail ? `${stamp.auditorName} <${stamp.auditorEmail}>` : stamp.auditorName;
  return [
    "CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)",
    `Exported by: ${who}`,
    `Organisation audited: ${stamp.tenantName}`,
    `Exported at: ${formatStampTime(stamp.exportedAt)}`,
    `Export reference: ${stamp.exportRef} (recorded in the audit log)`,
  ];
}

/** One-line form, repeated on each row so a copied fragment still carries the watermark. */
export function watermarkTag(stamp: ExportStamp): string {
  return `${stamp.auditorName} · ${stamp.tenantName} · ${stamp.exportedAt} · ref ${stamp.exportRef.slice(0, 8)}`;
}

/**
 * CSV with the watermark as leading and trailing lines and a Watermark column on every row.
 * Each watermark line is a single, escaped cell so spreadsheets keep it intact.
 */
export function watermarkedCsv(stamp: ExportStamp, header: string[], rows: unknown[][]): string {
  const tag = watermarkTag(stamp);
  const lines = watermarkLines(stamp).map((l) => csvCell(l));
  const body = toCsv([[...header, "Watermark"], ...rows.map((r) => [...r, tag])]);
  return [...lines, "", body, "", ...lines].join("\r\n");
}

/** Plain-text report with the watermark header and footer. */
export function watermarkedText(stamp: ExportStamp, bodyLines: string[]): string {
  const lines = watermarkLines(stamp);
  const rule = "=".repeat(60);
  return [rule, ...lines, rule, "", ...bodyLines, "", rule, ...lines, rule].join("\n");
}

/** Filename carries the tenant and the export reference so files trace back to the log entry. */
export function watermarkedFilename(kind: string, stamp: ExportStamp, ext: "csv" | "txt"): string {
  const slug = stamp.tenantName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "tenant";
  return `auditor-${kind}-${slug}-${stamp.exportedAt.slice(0, 10)}-${stamp.exportRef.slice(0, 8)}.${ext}`;
}

/** "9f2a…c41d" — the design's short form of an audit-log entry hash. */
export function shortHash(h: string | null): string {
  if (!h) return "unhashed";
  return h.length <= 10 ? h : `${h.slice(0, 4)}…${h.slice(-4)}`;
}

/** Access & roles Tier 1 card: "N seats active." */
export function seatsLabel(n: number): string {
  return `${n} ${n === 1 ? "seat" : "seats"} active.`;
}

/**
 * Any other in-app download an auditor makes (a report CSV, a JSON data export …). Text formats get
 * the watermark block at the top and bottom; formats that cannot carry a text watermark (spreadsheets,
 * PDFs, archives, images) are refused rather than handed out unmarked.
 */
export type DownloadKind = "csv" | "text" | "blocked";

export function classifyDownload(filename: string, mime: string): DownloadKind {
  const name = filename.toLowerCase();
  const type = (mime || "").toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".tsv") || type.startsWith("text/csv")) return "csv";
  if (/\.(txt|json|md|log|xml|html?)$/.test(name) || type.startsWith("text/") || type.startsWith("application/json")) {
    return "text";
  }
  return "blocked";
}

/** Data rows in a text download, for the export log (CSV: lines less the header). */
export function downloadRowCount(text: string, kind: DownloadKind): number {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  return kind === "csv" ? Math.max(0, lines.length - 1) : lines.length;
}

/** Wrap an existing text download with the watermark. CSV keeps its columns: each line is one cell. */
export function watermarkDownloadText(stamp: ExportStamp, text: string, kind: Exclude<DownloadKind, "blocked">): string {
  if (kind === "csv") {
    const nl = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = watermarkLines(stamp).map((l) => csvCell(l));
    return [...lines, "", text.replace(/^\uFEFF/, ""), "", ...lines].join(nl);
  }
  return watermarkedText(stamp, text.split(/\r?\n/));
}
