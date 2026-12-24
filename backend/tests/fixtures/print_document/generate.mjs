// Golden output of the print-document edge function's own HTML builders, for the Rust port's parity test
// (src/print_html.rs) and its time-zone test (tests/api/print_document.rs).
// usage, from the repo root:
//   TZ=Australia/Sydney node backend/tests/fixtures/print_document/generate.mjs . backend/tests/fixtures/print_document_golden.json
// The builders are cut out of supabase/functions/print-document/index.ts (everything between PRINT_CSS and the
// handler) and branding.ts, run unchanged by Node's TypeScript type stripping against an in-memory stand-in for the
// database, with "now" fixed.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cases, instants, zones } from "./cases.mjs";

const [root, out] = process.argv.slice(2);
if (Intl.DateTimeFormat().resolvedOptions().timeZone !== "Australia/Sydney") throw new Error("run with TZ=Australia/Sydney");

const index = readFileSync(join(root, "supabase/functions/print-document/index.ts"), "utf8");
const branding = readFileSync(join(root, "supabase/functions/print-document/branding.ts"), "utf8");
const start = index.indexOf("const PRINT_CSS");
const end = index.indexOf("// ─── Handler");
if (start < 0 || end < 0) throw new Error("index.ts layout changed");
const src = branding.replace(/^export /gm, "").replace(/\besc\(/g, "brandEsc(") + "\n" + index.slice(start, end) +
  "\nexport { invoiceHtml, carePlanHtml, incidentHtml, shiftReportHtml, clientProfileHtml, auditorWatermark, docBrand };\n";
const modPath = join(mkdtempSync(join(tmpdir(), "print-golden-")), "builders.gen.ts");
writeFileSync(modPath, src);
const B = await import(pathToFileURL(modPath).href);

const RealDate = Date;
const NOW = RealDate.UTC(2026, 11, 17, 13, 30, 0); // 18 December 2026 in Sydney: the day differs from UTC's
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return NOW; }
};
const printed = new RealDate(NOW).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "2-digit", month: "long", year: "numeric" });
const local = (iso) => (iso ? new RealDate(iso).toLocaleString("en-AU", { timeZone: "Australia/Sydney" }) : null);

function mockDb(tables, pii) {
  return {
    from(table) {
      const one = () => {
        const v = tables[table];
        return { data: v ?? null, error: v == null ? { message: "not found" } : null };
      };
      const api = {
        select() { return api; }, eq() { return api; }, order() { return api; }, limit() { return api; },
        single() { return Promise.resolve(one()); },
        maybeSingle() { return Promise.resolve({ data: tables[table] ?? null, error: null }); },
        then(ok, bad) { return Promise.resolve({ data: tables[table] ?? [], error: null }).then(ok, bad); },
      };
      return api;
    },
    rpc(name) {
      if (name !== "svc_client_pii") throw new Error(name);
      return Promise.resolve({ data: [pii], error: null });
    },
  };
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const golden = [];
for (const c of cases) {
  const doc = clone(c.doc);
  let tables, rust = clone(c.doc), run;
  switch (c.type) {
    case "invoice": {
      const { items, ...inv } = doc;
      tables = { invoices: inv, invoice_line_items: items };
      run = B.invoiceHtml;
      break;
    }
    case "care_plan":
      tables = { care_plans: doc };
      run = B.carePlanHtml;
      break;
    case "incident_report":
      tables = { incidents: doc };
      rust.reported_at_local = local(doc.reported_at);
      delete rust.reported_at;
      run = B.incidentHtml;
      break;
    case "shift_report": {
      const { steps, attendance, note, ...shift } = doc;
      tables = { client_shifts: shift, shift_completion_steps: steps, client_attendance: attendance, client_notes: note };
      rust.steps = steps.map(({ completed_at, ...s }) => ({ ...s, completed_at_local: local(completed_at) }));
      if (attendance) {
        const { check_in, check_out, ...a } = attendance;
        rust.attendance = { ...a, check_in_local: local(check_in), check_out_local: local(check_out) };
      }
      run = B.shiftReportHtml;
      break;
    }
    case "client_profile":
      tables = { clients: doc };
      run = B.clientProfileHtml;
      break;
    default:
      throw new Error(c.type);
  }
  const brand = B.docBrand(c.tenant_name, c.branding);
  let result = await run(mockDb(tables, c.numbers ?? { ndis_number: null, aged_care_number: null }), "id", "tenant", brand);
  if (c.watermark) result = { ...result, html: B.auditorWatermark(result.html, c.watermark.lines, c.watermark.tag) };
  golden.push({
    name: c.name, type: c.type, tenant_name: c.tenant_name, branding: c.branding ?? null, printed,
    numbers: c.numbers ?? null, doc: rust, watermark: c.watermark ?? null, title: result.title, html: result.html,
  });
}

const times = [];
for (const iso of instants) {
  for (const zone of zones) {
    const d = new RealDate(iso);
    times.push({
      at: iso, zone,
      local: d.toLocaleString("en-AU", { timeZone: zone }),
      day: d.toLocaleDateString("en-AU", { timeZone: zone, day: "2-digit", month: "long", year: "numeric" }),
    });
  }
}

writeFileSync(out, JSON.stringify({
  note: "Made by running the print-document edge function's own builders (supabase/functions/print-document) with TZ=Australia/Sydney and now = 2026-12-17T13:30:00Z. `times`: en-AU renderings (toLocaleString, toLocaleDateString with day 2-digit, month long, year numeric) of instants in each zone.",
  node: process.version, icu: process.versions.icu,
  cases: golden, times,
}, null, 1) + "\n");
console.log(`${golden.length} cases, ${times.length} times`);
