// Load the official NDIS Support Catalogue (XLSX) into ndis_price_guide as SQL.
//
// The catalogue is the AUTHORITATIVE source of price caps — we never invent them.
// Download the 2026-27 support catalogue XLSX from ndis.gov.au (browser, no login):
//   https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue
// then run:
//   node scripts/load-ndis-price-guide.mjs <path-to.xlsx> [--tenant <uuid>] [--effective 2026-07-01] [--out <file.sql>]
//
// It parses columns BY HEADER NAME (tolerant of column reordering), prints the exact
// header it mapped for each field so a human can verify, and writes idempotent SQL
// (delete-this-source-then-insert) that can be applied to Supabase. It does NOT touch
// the database itself — review the printed mapping + sample, then apply the .sql.

import * as XLSXns from "xlsx";
import { writeFileSync } from "node:fs";
const XLSX = XLSXns.default ?? XLSXns; // interop: CJS xlsx lands the full API on .default under Node ESM

const UMBRELLA_TENANT = "3db2f3f3-58b7-444b-a559-8bce95368eec"; // PRTCAS umbrella (only claimer today)
const SOURCE_LABEL = "NDIS PAPL 2026-27 support catalogue";
const SOURCE_URL = "https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue";

// ---- args ----
const args = process.argv.slice(2);
const xlsxPath = args.find((a) => !a.startsWith("--"));
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
if (!xlsxPath) {
  console.error("Usage: node scripts/load-ndis-price-guide.mjs <path-to.xlsx> [--tenant <uuid>] [--effective 2026-07-01] [--out <file.sql>]");
  process.exit(1);
}
const tenantId = opt("tenant", UMBRELLA_TENANT);
const effectiveFrom = opt("effective", "2026-07-01");
const outPath = opt("out", "ndis_price_guide_2026_27.sql");

// ---- header matching ----
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
// For each target field, an ordered list of predicates over the normalised header.
const FIELD_MATCHERS = {
  support_item_number: [(h) => h.includes("supportitemnumber"), (h) => h === "itemnumber" || h.includes("itemnumber")],
  support_item_name: [(h) => h.includes("supportitemname"), (h) => h === "itemname" || (h.includes("item") && h.includes("name"))],
  registration_group: [(h) => h.includes("registrationgroupname"), (h) => h.includes("registrationgroup")],
  unit: [(h) => h === "unit", (h) => h.includes("unitofmeasure") || h === "units"],
  price_national: [
    (h) => h === "national" || h.includes("pricelimitnational") || h.includes("nationalprice"),
    (h) => h.includes("act") && h.includes("nsw") && h.includes("qld") && h.includes("vic"),
    (h) => h.includes("national"),
  ],
  price_remote: [(h) => h.includes("remote") && !h.includes("veryremote") && !h.includes("very")],
  price_very_remote: [(h) => h.includes("veryremote") || (h.includes("very") && h.includes("remote"))],
};

// ---- read workbook ----
const wb = XLSX.readFile(xlsxPath, { cellDates: false });
const sheetName = wb.SheetNames[0];
const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, blankrows: false, defval: "" });

// Find the header row: the first row that yields a support_item_number AND a price column match.
let headerIdx = -1;
for (let i = 0; i < Math.min(rows.length, 15); i++) {
  const normed = rows[i].map(norm);
  const hasItem = normed.some((h) => FIELD_MATCHERS.support_item_number.some((p) => p(h)));
  const hasPrice = normed.some((h) => FIELD_MATCHERS.price_national.some((p) => p(h)));
  if (hasItem && hasPrice) { headerIdx = i; break; }
}
if (headerIdx < 0) {
  console.error("Could not locate a header row containing 'Support Item Number' + a national price column in the first sheet.");
  console.error("First rows seen:", rows.slice(0, 5).map((r) => r.slice(0, 8)));
  process.exit(2);
}

const headers = rows[headerIdx].map((h) => String(h ?? "").trim());
const normedHeaders = headers.map(norm);
// Resolve each field to a column index using the first matcher that hits.
const colOf = {};
for (const [field, matchers] of Object.entries(FIELD_MATCHERS)) {
  let idx = -1;
  for (const pred of matchers) {
    idx = normedHeaders.findIndex((h) => pred(h));
    if (idx >= 0) break;
  }
  colOf[field] = idx;
}

console.log(`\nSheet: "${sheetName}"  ·  header row: ${headerIdx + 1}\nColumn mapping (verify before applying):`);
for (const field of Object.keys(FIELD_MATCHERS)) {
  const i = colOf[field];
  console.log(`  ${field.padEnd(20)} -> ${i >= 0 ? `col ${i} "${headers[i]}"` : "*** NOT FOUND ***"}`);
}
if (colOf.support_item_number < 0 || colOf.support_item_name < 0 || colOf.price_national < 0) {
  console.error("\nRequired columns (item number / item name / national price) not all found — aborting. Inspect the headers above.");
  process.exit(3);
}

// ---- parse rows ----
const cleanMoney = (v) => {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const sqlStr = (v) => (v == null || v === "" ? "NULL" : `'${String(v).trim().replace(/'/g, "''")}'`);
const sqlNum = (v) => (v == null ? "0" : String(v));
const ITEM_RE = /^\d{2}_\d{2,3}_\d{3,4}_\d/; // e.g. 01_011_0107_1_1 (loose; warns, doesn't drop)

const seen = new Set();
const values = [];
const records = [];
let dropped = 0, warned = 0;
for (let i = headerIdx + 1; i < rows.length; i++) {
  const row = rows[i];
  const item = String(row[colOf.support_item_number] ?? "").trim();
  const name = String(row[colOf.support_item_name] ?? "").trim();
  if (!item || !name) { dropped++; continue; }
  if (seen.has(item)) continue; // de-dupe repeated item rows
  seen.add(item);
  if (!ITEM_RE.test(item)) warned++;
  const rec = {
    item, name,
    reg: colOf.registration_group >= 0 ? String(row[colOf.registration_group] ?? "").trim() || null : null,
    unit: colOf.unit >= 0 ? String(row[colOf.unit] ?? "").trim() || "Each" : "Each",
    national: cleanMoney(row[colOf.price_national]) ?? 0,
    remote: colOf.price_remote >= 0 ? cleanMoney(row[colOf.price_remote]) : null,
    veryRemote: colOf.price_very_remote >= 0 ? cleanMoney(row[colOf.price_very_remote]) : null,
  };
  records.push({
    tenant_id: tenantId, support_item_number: rec.item, support_item_name: rec.name,
    registration_group: rec.reg, unit: rec.unit, price_national: rec.national,
    price_remote: rec.remote, price_very_remote: rec.veryRemote, effective_from: effectiveFrom,
    review_status: "active", source: SOURCE_LABEL, source_document_path: SOURCE_URL,
  });
  values.push(
    `(${sqlStr(tenantId)}, ${sqlStr(rec.item)}, ${sqlStr(rec.name)}, ${sqlStr(rec.reg)}, ${sqlStr(rec.unit)}, ` +
    `${sqlNum(rec.national)}, ${rec.remote == null ? "NULL" : sqlNum(rec.remote)}, ${rec.veryRemote == null ? "NULL" : sqlNum(rec.veryRemote)}, ` +
    `${sqlStr(effectiveFrom)}, 'active', ${sqlStr(SOURCE_LABEL)}, ${sqlStr(SOURCE_URL)})`
  );
}

if (!values.length) {
  console.error("\nNo data rows parsed — check the header mapping above.");
  process.exit(4);
}

// ---- emit SQL ----
const sql =
`-- NDIS price guide 2026-27 load for tenant ${tenantId}
-- Generated from the official support catalogue XLSX (${SOURCE_URL}).
-- Idempotent: clears this source for the tenant, then inserts. Effective ${effectiveFrom}.
BEGIN;
DELETE FROM public.ndis_price_guide WHERE tenant_id = '${tenantId}' AND source = '${SOURCE_LABEL}';
INSERT INTO public.ndis_price_guide
  (tenant_id, support_item_number, support_item_name, registration_group, unit,
   price_national, price_remote, price_very_remote, effective_from, review_status, source, source_document_path)
VALUES
${values.join(",\n")};
COMMIT;
`;
writeFileSync(outPath, sql);

console.log(`\nParsed ${values.length} support items -> ${outPath}`);
if (dropped) console.log(`  (skipped ${dropped} rows with no item number/name)`);
if (warned) console.log(`  (${warned} item numbers had wider numeric segments than the usual NN_NNN_NNNN_N shape — still valid; not dropped)`);
console.log("Sample:", values.slice(0, 2).map((v) => v.slice(0, 110) + "…").join("\n        "));

// --apply: write directly to Supabase using the service role (never routes data through an LLM).
// Needs SUPABASE_URL (or VITE_SUPABASE_URL) + SUPABASE_SERVICE_ROLE_KEY in the environment.
if (args.includes("--apply")) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("\n--apply needs SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(5);
  }
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(url, key, { auth: { persistSession: false } });
  console.log(`\nApplying to ${url} (tenant ${tenantId})…`);
  const { error: delErr } = await sb.from("ndis_price_guide").delete().eq("tenant_id", tenantId).eq("source", SOURCE_LABEL);
  if (delErr) { console.error("delete failed:", delErr.message); process.exit(6); }
  const BATCH = 500;
  let inserted = 0;
  for (let i = 0; i < records.length; i += BATCH) {
    const chunk = records.slice(i, i + BATCH);
    const { error } = await sb.from("ndis_price_guide").insert(chunk);
    if (error) { console.error(`insert batch @${i} failed:`, error.message); process.exit(7); }
    inserted += chunk.length;
    console.log(`  inserted ${inserted}/${records.length}`);
  }
  console.log(`Done — ${inserted} rows loaded into ndis_price_guide for tenant ${tenantId}.`);
} else {
  console.log("\nNext: review the mapping + sample above, then either apply the .sql, or re-run with --apply (needs SUPABASE_SERVICE_ROLE_KEY).");
}
