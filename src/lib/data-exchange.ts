import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { EXPORT_MAX_ROWS, fetchAllById, type AllRows } from "@/lib/paged-query";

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

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.trim().split("\n");
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  return lines.slice(1).map((line) => {
    const values = line.split(",").map((v) => v.trim().replace(/^"|"$/g, ""));
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = values[i] || ""; });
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
