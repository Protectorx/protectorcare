/**
 * CSV export helpers.
 *
 * The escaping here does two separate jobs and both matter:
 *
 *  1. RFC 4180 quoting, so a provider called "Smith, Jones & Co" doesn't split into two columns.
 *
 *  2. Formula-injection defence. Excel, LibreOffice and Google Sheets all treat a cell beginning
 *     `=`, `+`, `-` or `@` as a formula. Our exports carry provider names, invoice numbers and
 *     rejection reasons — text a third party typed on a document we received — straight into a
 *     file a finance team opens in a spreadsheet. A provider name of
 *     `=HYPERLINK("http://evil","Click")` becomes a live link on their machine. Prefixing a
 *     single quote makes the cell literal text; the quote is not displayed by the spreadsheet.
 */

/** One CSV cell: formula-neutralised, then quoted if it contains a comma, quote or newline. */
export function csvCell(value: unknown): string {
  const s = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows to a CSV document. CRLF line endings, because Excel on Windows expects them. */
export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}

/** Trigger a browser download of `content` as `filename`. */
export function downloadCsv(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
