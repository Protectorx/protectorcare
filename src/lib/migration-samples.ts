// Sample CSV templates for the bulk importer. Includes a clearly-fake row
// labelled "DELETE BEFORE UPLOAD" so users can't accidentally import it.

interface Sample {
  headers: string[];
  rows: string[][];
}

export const MIGRATION_SAMPLES: Record<string, Sample> = {
  clients: {
    headers: ["name", "email", "phone", "address", "ndis_number", "plan_manager", "status", "external_id"],
    rows: [
      ["EXAMPLE — DELETE BEFORE UPLOAD", "", "", "", "", "", "", ""],
      ["Jane Smith", "jane@example.com", "0400123456", "12 Smith St, Bondi NSW 2026", "4301234567", "self", "active", "JS-001"],
      ["John Doe", "john@example.com", "0411222333", "5 King Rd, Newtown NSW 2042", "4307654321", "plan_manager", "active", "JD-002"],
    ],
  },
  workers: {
    headers: ["full_name", "email", "phone", "department", "classification_level", "external_id"],
    rows: [
      ["EXAMPLE — DELETE BEFORE UPLOAD", "", "", "", "", ""],
      ["Alex Nguyen", "alex@example.com", "0422333444", "Care", "2", "EMP-001"],
      ["Priya Patel", "priya@example.com", "0433444555", "Care", "3", "EMP-002"],
    ],
  },
  shifts: {
    headers: ["client", "worker", "shift_date", "start_time", "end_time", "status", "programme", "notes"],
    rows: [
      ["EXAMPLE — DELETE BEFORE UPLOAD", "", "", "", "", "", "", ""],
      ["Jane Smith", "alex@example.com", "15/11/2026", "09:00", "12:00", "scheduled", "ndis", "Community access"],
      ["4307654321", "Priya Patel", "15/11/2026", "22:00", "06:00", "scheduled", "ndis", "Overnight — ends next morning"],
    ],
  },
  invoices: {
    headers: ["invoice_number", "client_name", "total", "due_date", "status", "notes", "external_id"],
    rows: [
      ["EXAMPLE — DELETE BEFORE UPLOAD", "", "", "", "", "", ""],
      ["INV-1001", "Jane Smith", "450.00", "31/05/2026", "draft", "May services", "INV-1001"],
      ["INV-1002", "John Doe", "275.50", "31/05/2026", "draft", "Transport + support", "INV-1002"],
    ],
  },
};

export function downloadSample(entity: string) {
  const sample = MIGRATION_SAMPLES[entity];
  if (!sample) return;
  const csv = [
    sample.headers.join(","),
    ...sample.rows.map((row) =>
      row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(",")
    ),
  ].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `protectorcare-${entity}-sample.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---- Plain-English error formatting ----

function friendlyField(field: string): string {
  return field.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatError(field: string, kind: string, value = ""): string {
  const f = friendlyField(field);
  switch (kind) {
    case "required":
      return `${f} is required.`;
    case "email":
      return `${f} doesn't look like a valid email (got "${value}").`;
    case "phone":
      return `${f} doesn't look like a valid AU phone number (got "${value}"). Examples: 0400123456, +61400123456.`;
    case "ndis_number":
    case "too_short":
      if (field === "ndis_number") {
        return `NDIS number must be 9 digits starting with 43 (got "${value}", which is ${value.length} characters).`;
      }
      return `${f} is too short (got "${value}").`;
    case "date":
      return `${f} isn't a valid date. Use DD/MM/YYYY format (got "${value}").`;
    case "too_long":
      return `${f} is too long (max 255 chars).`;
    case "invalid":
      return `${f} value "${value}" is not valid.`;
    default:
      return `${f}: ${kind}`;
  }
}

export function friendlyDbError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("duplicate key")) return "A record with this unique identifier already exists.";
  if (msg.includes("foreign key")) return "Referenced record not found — check that linked items exist.";
  if (msg.includes("not-null") || msg.includes("null value")) return "A required field was empty.";
  if (msg.includes("check constraint")) return "A value is outside the allowed range.";
  return msg;
}

// ---- Field-level validators ----

const AU_PHONE = /^(\+?61|0)[2-578]\d{8}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_DDMMYYYY = /^\d{1,2}\/\d{1,2}\/\d{4}$/;

export function validateField(field: string, value: string): string | null {
  if (!value) return null;
  if (value.length > 255) return formatError(field, "too_long", value);
  if (field === "email" && !EMAIL.test(value)) return formatError(field, "email", value);
  if (field === "phone" && !AU_PHONE.test(value.replace(/\s/g, ""))) {
    return formatError(field, "phone", value);
  }
  // NINE digits starting with 43 — same identifier the claim file validates (ndis-bulk-claim.ts).
  // Bulk import previously demanded 10, so a correct spreadsheet was rejected row by row.
  if (field === "ndis_number" && !/^43\d{7}$/.test(value)) {
    return formatError(field, "ndis_number", value);
  }
  if ((field === "due_date" || field === "shift_date") && !DATE_DDMMYYYY.test(value)) {
    return formatError(field, "date", value);
  }
  return null;
}
