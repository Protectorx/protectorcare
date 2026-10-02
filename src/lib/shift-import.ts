// Data Migration → Shifts (G15). The browser maps CSV columns and normalises dates / times; every rule
// that matters (client and worker in this organisation, overlaps, screening, the database's own
// constraints) is checked by migration_import_shifts on the server, in a dry run first and again at
// commit (20261002060300_shift_import.sql).

export type ShiftField = "client" | "worker" | "shift_date" | "start_time" | "end_time" | "status" | "segment" | "notes";

export const SHIFT_FIELDS: { field: ShiftField; label: string; required: boolean; hint: string; aliases: string[] }[] = [
  { field: "client", label: "Client", required: true, hint: "Name, NDIS number or external ID", aliases: ["client", "client_name", "participant", "participant_name", "client_id", "ndis_number", "customer"] },
  { field: "worker", label: "Worker", required: true, hint: "Full name, email or external ID", aliases: ["worker", "worker_name", "employee", "employee_name", "staff", "carer", "worker_email", "employee_email"] },
  { field: "shift_date", label: "Date", required: true, hint: "DD/MM/YYYY or YYYY-MM-DD", aliases: ["shift_date", "date", "day", "start_date"] },
  { field: "start_time", label: "Start time", required: true, hint: "e.g. 09:00 or 9:00 am", aliases: ["start_time", "start", "from", "time_start", "begin"] },
  { field: "end_time", label: "End time", required: true, hint: "e.g. 17:30 or 5:30 pm (before start = overnight)", aliases: ["end_time", "end", "to", "finish", "time_end", "finish_time"] },
  { field: "status", label: "Status", required: false, hint: "scheduled (default) or cancelled", aliases: ["status", "shift_status"] },
  { field: "segment", label: "Programme", required: false, hint: "ndis or aged_care (default: the client's)", aliases: ["segment", "programme", "program", "funding"] },
  { field: "notes", label: "Notes", required: false, hint: "Free text", aliases: ["notes", "note", "comments", "description"] },
];

export type ShiftMapping = Partial<Record<ShiftField, string>>;

const key = (s: string) => s.toLowerCase().replace(/^\uFEFF/, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Header → field, by exact alias only (no fuzzy guesses: a wrong guess would import the wrong column). */
export function autoMapShiftColumns(headers: string[]): ShiftMapping {
  const out: ShiftMapping = {};
  for (const f of SHIFT_FIELDS) {
    const h = headers.find((x) => f.aliases.includes(key(x)) && !Object.values(out).includes(x));
    if (h) out[f.field] = h;
  }
  return out;
}

export function missingRequired(m: ShiftMapping): ShiftField[] {
  return SHIFT_FIELDS.filter((f) => f.required && !m[f.field]).map((f) => f.field);
}

/** DD/MM/YYYY, D/M/YYYY or YYYY-MM-DD → YYYY-MM-DD; null when not a real date. */
export function parseShiftDate(v: string): string | null {
  const s = v.trim();
  let y: number, m: number, d: number;
  let mt = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (mt) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else if ((mt = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 9:00, 09:00, 0900, 9am, 5:30 pm, 17:30:00 → HH:MM; null when not a time. */
export function parseShiftTime(v: string): string | null {
  const s = v.trim().toLowerCase().replace(/\s+/g, "");
  const mt = s.match(/^(\d{1,2})(?::?(\d{2}))?(?::\d{2})?(am|pm)?$/);
  if (!mt) return null;
  let h = +mt[1];
  const min = mt[2] ? +mt[2] : 0;
  const ap = mt[3];
  if (!mt[2] && !ap && mt[1].length < 3) return null; // a bare "9" is ambiguous
  if (min > 59) return null;
  if (ap) { if (h < 1 || h > 12) return null; if (ap === "pm" && h !== 12) h += 12; if (ap === "am" && h === 12) h = 0; }
  if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export interface ShiftImportRow {
  row: number;
  client: string;
  worker: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  status: string;
  segment: string;
  notes: string;
}

/**
 * CSV records → the rows the RPC takes. Dates / times that can't be read are passed through as
 * written so the server reports them against the right row (the browser never drops a row).
 * `row` is the spreadsheet row number (header = row 1).
 */
export function toShiftImportRows(records: Record<string, string>[], m: ShiftMapping): ShiftImportRow[] {
  const get = (r: Record<string, string>, f: ShiftField) => (m[f] ? (r[m[f]!] ?? "").trim() : "");
  return records.map((r, i) => {
    const date = get(r, "shift_date"), start = get(r, "start_time"), end = get(r, "end_time");
    return {
      row: i + 2,
      client: get(r, "client"),
      worker: get(r, "worker"),
      shift_date: parseShiftDate(date) ?? date,
      start_time: parseShiftTime(start) ?? start,
      end_time: parseShiftTime(end) ?? end,
      status: get(r, "status").toLowerCase(),
      segment: get(r, "segment").toLowerCase().replace(/\s+/g, "_"),
      notes: get(r, "notes"),
    };
  });
}

export interface ShiftImportResultRow {
  row: number;
  client_id: string | null;
  client_name: string | null;
  employee_id: string | null;
  worker_name: string | null;
  shift_date: string | null;
  start_time: string | null;
  end_time: string | null;
  status: string;
  segment: string;
  errors: string[];
}

export interface ShiftImportResult {
  committed: boolean;
  total: number;
  valid: number;
  invalid: number;
  created: number;
  rows: ShiftImportResultRow[];
}

const ERRORS: Record<string, string> = {
  not_authorised: "Only your organisation's admins and managers can import shifts.",
  no_rows: "The file has no shifts to import.",
  too_many_rows: "That file has more than 2,000 rows — split it and import each part.",
};

export function shiftImportError(message: string | null | undefined): string {
  const m = message ?? "";
  for (const k of Object.keys(ERRORS)) if (m.includes(k)) return ERRORS[k];
  return m || "The import could not be checked — please try again.";
}

/** Per-row error report as CSV (row, client, worker, date, errors). */
export function shiftErrorsCsv(rows: ShiftImportResultRow[], input: ShiftImportRow[]): string {
  const byRow = new Map(input.map((r) => [r.row, r]));
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return ["Row,Client,Worker,Date,Errors", ...rows.filter((r) => r.errors.length).map((r) => {
    const src = byRow.get(r.row);
    return [String(r.row), q(src?.client ?? ""), q(src?.worker ?? ""), q(src?.shift_date ?? ""), q(r.errors.join("; "))].join(",");
  })].join("\n");
}
