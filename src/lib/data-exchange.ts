import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { EXPORT_MAX_ROWS, fetchAllById, type AllRows } from "@/lib/paged-query";
import { addImportedInvoiceLine, applyImportedInvoiceStatus, continueImportedInvoice, prepareImportedInvoice, type ExistingInvoice } from "@/lib/invoice-import";

export type ExportFormat = "csv" | "xlsx" | "json" | "xml";

export interface ExchangeModule {
  id: string;
  label: string;
  table: string;
  columns: string[];
  /** Columns to select from supabase (may differ from display columns) */
  selectColumns?: string;
}

export const EXCHANGE_MODULES: ExchangeModule[] = [
  {
    id: "partners",
    label: "Contacts / Partners",
    table: "partners",
    columns: ["name", "email", "phone", "company", "type", "city", "country", "tax_id", "website"],
  },
  {
    id: "products",
    label: "Products & Inventory",
    table: "products",
    columns: ["name", "sku", "category", "price", "cost", "stock_qty", "unit", "barcode", "description"],
  },
  {
    id: "employees",
    label: "Employees",
    table: "employees",
    columns: ["full_name", "email", "phone", "department", "job_title", "hire_date", "is_active"],
  },
  {
    id: "crm_deals",
    label: "CRM Deals",
    table: "crm_deals",
    columns: ["title", "value", "stage", "probability", "created_at"],
  },
  {
    id: "crm_contacts",
    label: "CRM Contacts",
    table: "crm_contacts",
    columns: ["name", "email", "phone", "company"],
  },
  {
    id: "invoices",
    label: "Invoices",
    table: "invoices",
    columns: ["invoice_number", "status", "subtotal", "tax_amount", "total", "due_date", "invoice_type", "created_at"],
  },
  {
    id: "sales_orders",
    label: "Sales Orders",
    table: "sales_orders",
    columns: ["order_number", "status", "total", "created_at"],
  },
  {
    id: "purchase_orders",
    label: "Purchase Orders",
    table: "purchase_orders",
    columns: ["order_number", "status", "total", "expected_date", "created_at"],
  },
  {
    id: "clients",
    label: "Clients",
    table: "clients",
    columns: ["name", "email", "phone", "company", "address", "city", "state", "country", "status"],
  },
  {
    id: "projects",
    label: "Projects",
    table: "projects",
    columns: ["name", "status", "priority", "start_date", "end_date", "budget"],
  },
];

// ─── Export helpers ───

function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  const header = columns.join(",");
  const lines = rows.map((r) =>
    columns.map((c) => {
      const v = r[c];
      if (v == null) return "";
      const s = String(v);
      return s.includes(",") || s.includes('"') || s.includes("\n")
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    }).join(",")
  );
  return [header, ...lines].join("\n");
}

function toJson(rows: Record<string, unknown>[], columns: string[]): string {
  const filtered = rows.map((r) => {
    const obj: Record<string, unknown> = {};
    columns.forEach((c) => { obj[c] = r[c] ?? null; });
    return obj;
  });
  return JSON.stringify(filtered, null, 2);
}

function toXml(rows: Record<string, unknown>[], columns: string[], rootName: string): string {
  const escXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<${rootName}>`];
  rows.forEach((r) => {
    lines.push("  <record>");
    columns.forEach((c) => {
      const v = r[c];
      lines.push(`    <${c}>${v != null ? escXml(String(v)) : ""}</${c}>`);
    });
    lines.push("  </record>");
  });
  lines.push(`</${rootName}>`);
  return lines.join("\n");
}

export async function exportData(
  mod: ExchangeModule,
  tenantId: string,
  format: ExportFormat
): Promise<{ content: string; filename: string; mimeType: string; rows: number; truncated: boolean }> {
  // A page at a time by id (the data API returns at most PAGE_ROWS), up to the export limit (SEC4). It used to ask
  // for 10,000 in one go and got the first 1,000 without a word.
  let all: AllRows<Record<string, unknown> & { id: string }>;
  try {
    all = await fetchAllById<Record<string, unknown> & { id: string }>(
      () => supabase.from(mod.table as any).select(mod.selectColumns || "*").eq("tenant_id", tenantId),
      { max: EXPORT_MAX_ROWS, overMax: "truncate" },
    );
  } catch (e) {
    throw new Error(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const rows = all.rows;
  const extra = { rows: rows.length, truncated: all.truncated };

  const ts = orgToday();
  const base = `${mod.id}_${ts}`;

  switch (format) {
    case "csv":
      return { content: toCsv(rows, mod.columns), filename: `${base}.csv`, mimeType: "text/csv", ...extra };
    case "json":
      return { content: toJson(rows, mod.columns), filename: `${base}.json`, mimeType: "application/json", ...extra };
    case "xml":
      return { content: toXml(rows, mod.columns, mod.id), filename: `${base}.xml`, mimeType: "application/xml", ...extra };
    case "xlsx": {
      // Generate a simple CSV with .xlsx-compatible TSV for basic Excel compat
      // For full xlsx we'd need a library — this gives tab-separated for Excel
      const header = mod.columns.join("\t");
      const body = rows.map((r) => mod.columns.map((c) => r[c] ?? "").join("\t")).join("\n");
      return { content: header + "\n" + body, filename: `${base}.xls`, mimeType: "application/vnd.ms-excel", ...extra };
    }
    default:
      throw new Error(`Unsupported format: ${format}`);
  }
}

function downloadBlob(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function triggerDownload(content: string, filename: string, mimeType: string) {
  downloadBlob(content, filename, mimeType);
}

// ─── Import helpers ───

/**
 * CSV as exportData writes it (RFC 4180): a field in double quotes may hold commas, line breaks and doubled
 * quotes. Splitting on every comma would read "1,234.56" as 1 and 234.56.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let k = 0; k < src.length; k++) {
    const ch = src[k];
    if (quoted) {
      if (ch === '"' && src[k + 1] === '"') { field += '"'; k++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[k + 1] === "\n") k++;
      row.push(field); field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((values) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, n) => { obj[h] = (values[n] ?? "").trim(); });
    return obj;
  });
}

function parseJson(text: string): Record<string, unknown>[] {
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) return parsed;
  throw new Error("JSON must be an array of records");
}

function parseXml(text: string): Record<string, string>[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, "text/xml");
  const records = doc.querySelectorAll("record");
  return Array.from(records).map((rec) => {
    const obj: Record<string, string> = {};
    Array.from(rec.children).forEach((el) => {
      obj[el.tagName] = el.textContent || "";
    });
    return obj;
  });
}

export function parseImportFile(text: string, format: ExportFormat): Record<string, unknown>[] {
  switch (format) {
    case "csv":
    case "xlsx":
      return parseCsv(text);
    case "json":
      return parseJson(text);
    case "xml":
      return parseXml(text);
    default:
      throw new Error(`Unsupported import format: ${format}`);
  }
}

export async function importData(
  mod: ExchangeModule,
  tenantId: string,
  records: Record<string, unknown>[]
): Promise<{ inserted: number; errors: string[] }> {
  const errors: string[] = [];
  let inserted = 0;

  // Filter to only valid columns and add tenant_id
  const cleanRecords = records.map((r) => {
    const clean: Record<string, unknown> = { tenant_id: tenantId };
    mod.columns.forEach((col) => {
      if (r[col] !== undefined && r[col] !== "") {
        clean[col] = r[col];
      }
    });
    return clean;
  });

  // Invoices one at a time, the way the server allows them (20261224220400_invoices_payments_server.sql):
  // a manual draft with one line for its amounts, then the file's status (a paid one by a recorded payment).
  if (mod.table === "invoices") {
    for (let i = 0; i < cleanRecords.length; i++) {
      const label = `Row ${i + 1}${cleanRecords[i].invoice_number ? ` (${String(cleanRecords[i].invoice_number).trim()})` : ""}`;
      const prepared = prepareImportedInvoice(cleanRecords[i], tenantId);
      if ("error" in prepared) { errors.push(`${label}: ${prepared.error}`); continue; }
      // Imported before (a re-run, or an earlier run that stopped part-way): finish it, don't duplicate it.
      // Another invoice with the number is left alone (continueImportedInvoice decides which it is).
      const { data: found, error: findError } = await supabase.from("invoices")
        .select("id, status, invoice_type, source_type, subtotal, tax_amount, total")
        .eq("tenant_id", tenantId).eq("invoice_number", String(prepared.row.invoice_number)).is("deleted_at", null).limit(1);
      if (findError) { errors.push(`${label}: ${findError.message}`); continue; }
      const existing = (found as ExistingInvoice[] | null)?.[0];
      if (existing) {
        const r = await continueImportedInvoice(tenantId, existing, prepared);
        if ("clash" in r) { errors.push(`${label}: ${r.clash}`); continue; }
        inserted++;
        if (r.note) errors.push(`${label}: ${r.note}`);
        continue;
      }
      const { data, error } = await supabase.from("invoices").insert(prepared.row as any).select("id").single();
      if (error || !data) { errors.push(`${label}: ${error?.message ?? "no row returned"}`); continue; }
      const id = (data as { id: string }).id;
      inserted++;
      try {
        if (prepared.row.invoice_type === "invoice") await addImportedInvoiceLine(tenantId, id, prepared.subtotal, prepared.tax);
      } catch (e) {
        errors.push(`${label}: imported as a draft, but its line couldn't be added (${(e as Error).message}); import the file again to finish it`);
        continue;
      }
      const note = await applyImportedInvoiceStatus(id, prepared.status, prepared.paidAt);
      if (note) errors.push(`${label}: ${note}`);
    }
    return { inserted, errors };
  }

  // Batch insert in chunks of 100
  const chunkSize = 100;
  for (let i = 0; i < cleanRecords.length; i += chunkSize) {
    const chunk = cleanRecords.slice(i, i + chunkSize);
    const { error } = await supabase.from(mod.table as any).insert(chunk as any);
    if (error) {
      errors.push(`Rows ${i + 1}-${i + chunk.length}: ${error.message}`);
    } else {
      inserted += chunk.length;
    }
  }

  return { inserted, errors };
}
