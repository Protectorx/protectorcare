// SCHADS annual award refresh — parse next FY's FWO pay-guide workbook into a single
// apply_award_rate_schedule() call that updates every tenant's award_default rows at once.
//
// Each July, download the current SCHADS MA000100 pay guide (Fair Work, no login) and run:
//   node scripts/schads-annual-refresh.mjs <path-to.xlsx> \
//        --effective-from 2027-07-01 --effective-to 2028-06-30 \
//        --sleepover 65.00 --broken-shift 22.50 [--out schads_refresh_2027_28.sql]
//
// It parses the five streams × two employment types (identical mapping to the initial load), prints a
// summary for human verification, and writes an idempotent SQL file you REVIEW then apply via the
// Supabase SQL console / a migration. It does NOT touch the database. The function preserves each
// tenant's cutover state and leaves tenant_override (EBA) rows untouched.

import * as XLSXns from "xlsx";
import { writeFileSync } from "node:fs";
const XLSX = XLSXns.default ?? XLSXns;

const args = process.argv.slice(2);
const xlsxPath = args.find((a) => !a.startsWith("--"));
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
if (!xlsxPath) {
  console.error("Usage: node scripts/schads-annual-refresh.mjs <path.xlsx> --effective-from YYYY-MM-DD --effective-to YYYY-MM-DD --sleepover N --broken-shift N [--out file.sql]");
  process.exit(1);
}
const effFrom = opt("effective-from", null);
const effTo = opt("effective-to", null);
const sleepover = opt("sleepover", null);
const brokenShift = opt("broken-shift", null);
for (const [k, v] of [["--effective-from", effFrom], ["--effective-to", effTo], ["--sleepover", sleepover], ["--broken-shift", brokenShift]]) {
  if (!v) { console.error(`Missing required ${k}`); process.exit(1); }
}
const outPath = opt("out", `schads_refresh_${effFrom.replace(/-/g, "")}.sql`);

// sheet → {stream (null = derive from label), employment_type, hourly column index}
const MAP = {
  "SACS FT-PT": { s: "sacs", e: "full_time_part_time", c: 2 },
  "SACS Casual": { s: "sacs", e: "casual", c: 1 },
  "Crisis Accom FT-PT": { s: "crisis_accommodation", e: "full_time_part_time", c: 2 },
  "Crisis Accom Casual": { s: "crisis_accommodation", e: "casual", c: 1 },
  "Family Day Care FT-PT": { s: "family_day_care", e: "full_time_part_time", c: 2 },
  "Family Day Care Casual": { s: "family_day_care", e: "casual", c: 1 },
  "Home Care FT-PT": { s: null, e: "full_time_part_time", c: 2 },
  "Home Care Casual": { s: null, e: "casual", c: 1 },
};
function parseLabel(label, def) {
  let m = label.match(/Level\s+(\d+)\s*-\s*pay point\s+(\d+)/i);
  if (m) return { stream: /^disability care/i.test(label) ? "home_care_disability" : def, level: +m[1], pay_point: +m[2] };
  m = label.match(/^Aged care\s*-\s*Level\s+(\d+)\s*-\s*(.+)$/i);
  if (m) return { stream: "home_care_aged", level: +m[1], pay_point: 1 };
  return null;
}

const wb = XLSX.readFile(xlsxPath);
const rows = [];
const problems = [];
for (const [sheet, cfg] of Object.entries(MAP)) {
  const ws = wb.Sheets[sheet];
  if (!ws) { problems.push(`missing sheet ${sheet}`); continue; }
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
  for (let i = 2; i < data.length; i++) {
    const r = data[i];
    if (!r || r[0] == null || String(r[0]).trim() === "") continue;
    const label = String(r[0]).trim();
    const p = parseLabel(label, cfg.s);
    if (!p || !p.stream) { problems.push(`${sheet}: unparsed "${label}"`); continue; }
    const rate = r[cfg.c];
    if (typeof rate !== "number" || !(rate > 0)) { problems.push(`${sheet}: bad rate "${label}" -> ${rate}`); continue; }
    rows.push({ stream: p.stream, employment_type: cfg.e, level: p.level, pay_point: p.pay_point, description: label, rate });
  }
}

const byStream = {};
for (const r of rows) { const k = `${r.stream}/${r.employment_type}`; byStream[k] = (byStream[k] || 0) + 1; }
console.log(`Parsed ${rows.length} award rows for ${effFrom} → ${effTo}`);
for (const [k, v] of Object.entries(byStream)) console.log("  ", k.padEnd(42), v);
console.log(`Allowances: sleepover $${sleepover}, broken shift $${brokenShift}`);
if (problems.length) { console.log(`\nPROBLEMS (${problems.length}):`); for (const p of problems) console.log("  !", p); }

const jsonb = JSON.stringify(rows).replace(/'/g, "''");
const sql = `-- SCHADS annual refresh ${effFrom} → ${effTo} (${rows.length} rows/tenant). Review, then apply.
SELECT public.apply_award_rate_schedule(
  DATE '${effFrom}', DATE '${effTo}',
  '${jsonb}'::jsonb,
  ${Number(sleepover)}, ${Number(brokenShift)}
);
`;
writeFileSync(outPath, sql);
console.log(`\nWrote ${outPath} — review the parsed summary above, then apply it via the Supabase SQL console.`);
if (problems.length) { console.error("Refusing to proceed silently: fix the parse problems above before applying."); process.exit(2); }
