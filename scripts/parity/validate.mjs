import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const requiredDomains = ["SCHADS", "payroll", "travel", "sleepover", "broken-shift", "PAYG", "super", "invoice", "claims", "remittance", "tenant-isolation", "time-zone", "idempotency"];
const requiredRouteTags = ["json", "errors", "cors", "caching", "limits", "roles", "tenant-isolation", "idempotency", "concurrency"];
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function checkIntegers(value, path, errors) {
  if (Array.isArray(value)) value.forEach((v, i) => checkIntegers(v, `${path}[${i}]`, errors));
  else if (object(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key.endsWith("_cents") || key.endsWith("_seconds") || key.endsWith("_count")) {
        const values = Array.isArray(child) ? child : [child];
        if (values.some((item) => !Number.isSafeInteger(item))) errors.push(`${path}.${key} must contain safe integers`);
      }
      checkIntegers(child, `${path}.${key}`, errors);
    }
  }
}

export function validatePacks(routes, financial) {
  const errors = [];
  if (routes.version !== 1 || !Array.isArray(routes.cases)) errors.push("routes: version 1 and cases are required");
  if (financial.version !== 1 || !Array.isArray(financial.cases)) errors.push("financial: version 1 and cases are required");
  if (financial.rate_basis !== "SYNTHETIC_CONTRACT_TEST_ONLY") errors.push("financial: synthetic rate basis must be explicit");
  const ids = new Set();
  for (const test of routes.cases ?? []) {
    if (!test.id || ids.has(test.id)) errors.push(`routes: missing or duplicate id ${test.id}`);
    ids.add(test.id);
    if (!object(test.request) || !test.request.method || !test.request.path) errors.push(`routes ${test.id}: request method/path required`);
    if (!object(test.expect) || !Number.isInteger(test.expect.status)) errors.push(`routes ${test.id}: exact expected status required`);
    if ((test.repeat ?? 1) < 1 || (test.concurrency ?? 1) < 1) errors.push(`routes ${test.id}: repeat/concurrency must be positive`);
    if ((test.concurrency ?? 1) > (test.repeat ?? 1)) errors.push(`routes ${test.id}: concurrency cannot exceed repeat`);
    if (test.repeat_identical && (test.repeat ?? 1) < 2) errors.push(`routes ${test.id}: repeat_identical needs at least two responses`);
  }
  for (const tag of requiredRouteTags) {
    if (!(routes.cases ?? []).some((test) => test.tags?.includes(tag))) errors.push(`routes: no ${tag} case`);
  }
  for (const domain of requiredDomains) {
    if (!(financial.cases ?? []).some((test) => test.domain === domain)) errors.push(`financial: no ${domain} case`);
  }
  for (const test of financial.cases ?? []) {
    if (!test.id || ids.has(test.id)) errors.push(`financial: missing or duplicate id ${test.id}`);
    ids.add(test.id);
    if (!object(test.input) || !object(test.expected)) errors.push(`financial ${test.id}: input and expected objects required`);
    checkIntegers(test.expected, `financial ${test.id}.expected`, errors);
    if (test.input?.start && test.input?.end && test.expected?.elapsed_seconds !== undefined) {
      const elapsed = (Date.parse(test.input.end) - Date.parse(test.input.start)) / 1000;
      if (elapsed !== test.expected.elapsed_seconds) errors.push(`financial ${test.id}: elapsed_seconds does not match UTC instants`);
    }
  }
  const byId = new Map((financial.cases ?? []).map((test) => [test.id, test]));
  const numeric = (id, path) => path.split(".").reduce((v, key) => v?.[key], byId.get(id));
  const equal = (id, path, expected) => {
    if (numeric(id, path) !== expected) errors.push(`financial ${id}: ${path} should be ${expected}`);
  };
  equal("schads.weekday-ordinary", "expected.pay_cents", 2 * 5000);
  equal("travel.kilometres-and-time", "expected.pay_cents", 24 * 95 + 1250);
  equal("payroll.aggregate-and-round-once", "expected.gross_cents", 10000 + 15000 + 3000);
  equal("payroll.aggregate-and-round-once", "expected.net_cents", 28000 - 5600);
  equal("invoice.gst-and-gst-free", "expected.total_cents", 12500 + 1000);
  equal("remittance.fee-rounding-and-net", "expected.net_cents", 13975 - 2516);
  return errors;
}

async function main() {
  const root = new URL("./fixtures/", import.meta.url);
  const routes = JSON.parse(await readFile(new URL("routes.json", root), "utf8"));
  const financial = JSON.parse(await readFile(new URL("financial-golden.json", root), "utf8"));
  const errors = validatePacks(routes, financial);
  console.log(JSON.stringify({ route_cases: routes.cases.length, financial_cases: financial.cases.length, errors }, null, 2));
  if (errors.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
