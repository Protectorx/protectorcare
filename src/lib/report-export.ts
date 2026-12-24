// Report export helpers — CSV, XLSX (SheetJS, already a dependency) and print-to-PDF.
// Used by the Report Builder and anywhere a row set needs downloading.
import { orgToday } from "@/lib/org-date";
import * as XLSX from "xlsx";

export type ExportFormat = "csv" | "xlsx" | "pdf";

type Row = Record<string, unknown>;

const stamp = () => orgToday();

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function toCsv(rows: Row[]): string {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n");
}

/** Open a printable window with the rows as an HTML table; the user saves as PDF from the dialog. */
function printPdf(rows: Row[], title: string) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>
      body{font-family:system-ui,Arial,sans-serif;margin:24px;color:#111}
      h1{font-size:16px;margin:0 0 4px} .meta{color:#666;font-size:11px;margin-bottom:16px}
      table{border-collapse:collapse;width:100%;font-size:11px}
      th,td{border:1px solid #ddd;padding:6px 8px;text-align:left}
      th{background:#f4f4f5;font-weight:600} tr:nth-child(even) td{background:#fafafa}
      @media print{@page{margin:12mm}}
    </style></head><body>
    <h1>${esc(title)}</h1><div class="meta">${rows.length} rows · generated ${new Date().toLocaleString("en-AU")}</div>
    <table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${headers.map((h) => `<td>${esc(r[h])}</td>`).join("")}</tr>`).join("")}</tbody></table>
    <script>window.onload=function(){window.print();}</script></body></html>`;
  const w = window.open("", "_blank", "noopener,noreferrer");
  if (!w) return;
  w.document.write(html);
  w.document.close();
}

/** Export rows in the chosen format. `name` becomes the base filename / print title. */
export function exportRows(rows: Row[], name: string, format: ExportFormat) {
  if (!rows.length) return;
  const base = `${name}-${stamp()}`;
  if (format === "csv") {
    download(new Blob([toCsv(rows)], { type: "text/csv" }), `${base}.csv`);
  } else if (format === "xlsx") {
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Report");
    XLSX.writeFile(wb, `${base}.xlsx`);
  } else {
    printPdf(rows, name);
  }
}

/** CSV string for server-side use (scheduled email attachments). */
export const rowsToCsv = toCsv;
