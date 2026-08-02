// Load an OFFICIAL provider register (NDIS Commission Provider Register, or the ACQSC Provider Register
// under the Aged Care Act 2024) into public.provider_register as idempotent SQL.
//
// The register is the AUTHORITATIVE source of who is registered — we never invent it. Download the file
// from the regulator (browser; the sites 403 non-browser agents):
//   NDIS:      https://www.ndiscommission.gov.au/provider-registration/find-registered-provider
//   Aged care: ACQSC Provider Register (published from Nov 2025, updated up to weekly)
// then run:
//   node scripts/load-provider-register.mjs <path.csv|.xlsx> --program ndis|aged_care \
//        --source "NDIS Commission Provider Register" --source-version 2026-08-01 [--out <file.sql>]
//
// It maps columns BY HEADER NAME (tolerant of reordering/naming), prints the header it mapped for each
// field so a human can verify, and writes idempotent SQL (delete-this-program+source, then insert). It
// does NOT touch the database — review the printed mapping + sample, then apply the .sql (Supabase SQL
// editor or the MCP). Data goes file → DB; it is never transcribed through an LLM.

import * as XLSXns from "xlsx";
import { writeFileSync } from "node:fs";
const XLSX = XLSXns.default ?? XLSXns;

const args = process.argv.slice(2);
const filePath = args.find((a) => !a.startsWith("--"));
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const program = opt("program", "");
const source = opt("source", "");
const sourceVersion = opt("source-version", new Date().toISOString().slice(0, 10));
const outPath = opt("out", `provider_register_${program || "x"}.sql`);

if (!filePath || !["ndis", "aged_care"].includes(program) || !source) {
  console.error('Usage: node scripts/load-provider-register.mjs <path.csv|.xlsx> --program ndis|aged_care --source "<label>" [--source-version YYYY-MM-DD] [--out file.sql]');
  process.exit(1);
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
// Ordered predicates per field; first header that matches wins.
const FIELD_MATCHERS = {
  registration_number: [
    (h) => h.includes("registrationnumber"),
    (h) => h.includes("providerregistration"),
    (h) => h.includes("approvedprovider") && h.includes("number"),
    (h) => h.includes("providernumber"),
    (h) => h.includes("napsid"),
    (h) => h === "providerid" || h.includes("providerid"),
  ],
  legal_name: [
    (h) => h.includes("legalname"),
    (h) => h.includes("entityname"),
    (h) => h.includes("providername") || h.includes("organisationname") || h.includes("organizationname"),
    (h) => h === "name",
  ],
  abn: [(h) => h === "abn" || h.includes("abn")],
  status: [(h) => h.includes("registrationstatus"), (h) => h === "status"],
  state: [(h) => h.includes("stateterritory"), (h) => h === "state" || h.includes("state")],
  effective_from: [(h) => h.includes("effectivefrom") || h.includes("registrationstart") || h.includes("startdate") || h.includes("dateofeffect")],
  effective_to: [(h) => h.includes("effectiveto") || h.includes("registrationend") || h.includes("enddate") || h.includes("expiry")],
};

const wb = XLSX.readFile(filePath, { cellDates: false });
const sheet = wb.Sheets[wb.SheetNames[0]];
const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: "" });
if (rows.length < 2) { console.error("File has no data rows."); process.exit(1); }

const headers = rows[0].map((h) => String(h));
const normHeaders = headers.map(norm);
const mapping = {};
for (const [field, matchers] of Object.entries(FIELD_MATCHERS)) {
  let idx = -1;
  for (const m of matchers) { idx = normHeaders.findIndex(m); if (idx >= 0) break; }
  mapping[field] = idx;
}
console.log("Header mapping (field ← column):");
for (const [field, idx] of Object.entries(mapping)) {
  console.log(`  ${field.padEnd(20)} ← ${idx >= 0 ? `"${headers[idx]}"` : "(not found)"}`);
}
if (mapping.registration_number < 0) {
  console.error("\nERROR: could not find a registration-number column. Check the header names above.");
  process.exit(1);
}

const cleanStatus = (s) => {
  const v = norm(s);
  if (!v) return "registered";
  if (v.includes("suspend")) return "suspended";
  if (v.includes("revoke") || v.includes("cancel")) return "revoked";
  if (v.includes("expire")) return "expired";
  return "registered";
};
const sqlStr = (v) => (v === null || v === undefined || String(v).trim() === "" ? "NULL" : `'${String(v).trim().replace(/'/g, "''")}'`);
const cell = (r, field) => (mapping[field] >= 0 ? r[mapping[field]] : "");

const records = [];
for (let i = 1; i < rows.length; i++) {
  const r = rows[i];
  const number = String(cell(r, "registration_number") ?? "").trim();
  if (!number) continue;
  records.push({
    registration_number: number,
    legal_name: String(cell(r, "legal_name") ?? "").trim() || null,
    abn: String(cell(r, "abn") ?? "").trim() || null,
    status: cleanStatus(cell(r, "status")),
    state: String(cell(r, "state") ?? "").trim() || null,
    effective_from: String(cell(r, "effective_from") ?? "").trim() || null,
    effective_to: String(cell(r, "effective_to") ?? "").trim() || null,
  });
}
if (records.length === 0) { console.error("No records with a registration number."); process.exit(1); }

const lines = [];
lines.push(`-- Provider register: ${program} — ${source} (${sourceVersion}). ${records.length} rows.`);
lines.push(`-- Generated ${new Date().toISOString()} from ${filePath}. Idempotent: replaces this program+source.`);
lines.push(`BEGIN;`);
lines.push(`DELETE FROM public.provider_register WHERE program = ${sqlStr(program)} AND source = ${sqlStr(source)};`);
for (const rec of records) {
  lines.push(
    `INSERT INTO public.provider_register (program, registration_number, legal_name, abn, status, state, source, source_version, effective_from, effective_to) VALUES (` +
    `${sqlStr(program)}, ${sqlStr(rec.registration_number)}, ${sqlStr(rec.legal_name)}, ${sqlStr(rec.abn)}, ${sqlStr(rec.status)}, ${sqlStr(rec.state)}, ${sqlStr(source)}, ${sqlStr(sourceVersion)}, ${rec.effective_from ? `${sqlStr(rec.effective_from)}::date` : "NULL"}, ${rec.effective_to ? `${sqlStr(rec.effective_to)}::date` : "NULL"}) ` +
    `ON CONFLICT (program, registration_number_norm) DO UPDATE SET legal_name = EXCLUDED.legal_name, abn = EXCLUDED.abn, status = EXCLUDED.status, state = EXCLUDED.state, source = EXCLUDED.source, source_version = EXCLUDED.source_version, effective_from = EXCLUDED.effective_from, effective_to = EXCLUDED.effective_to, imported_at = now();`
  );
}
lines.push(`COMMIT;`);
writeFileSync(outPath, lines.join("\n"));

console.log(`\nSample (first 3):`);
records.slice(0, 3).forEach((r) => console.log(`  ${r.registration_number} — ${r.legal_name ?? "?"} [${r.status}]`));
console.log(`\nWrote ${records.length} rows → ${outPath}. Review, then apply to Supabase.`);
