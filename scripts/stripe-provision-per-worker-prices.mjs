#!/usr/bin/env node
// Provision the pricing-v4 PER-WORKER Stripe products + prices, idempotently, and print the
// SQL that writes the price ids back to subscription_plans.
//
//   Starter   A$7  / worker / month   A$70  / worker / year
//   Growth    A$12 / worker / month   A$120 / worker / year   (billing code: professional)
//   Business  A$18 / worker / month   A$180 / worker / year
//
// Prices are LICENSED per-unit (unit = one worker); stripe-checkout sends quantity = workers
// (minimum 5) and payments-webhook resets it on invoice.upcoming. Enterprise is contact-sales.
//
// Usage (run once per Stripe mode — test first, then live):
//   STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-provision-per-worker-prices.mjs
// or put STRIPE_SECRET_KEY in .env (gitignored) and just run the script.
//
// Idempotent: prices are looked up by lookup_key (pc_v4_<code>_<interval>) and reused;
// products are reused when a price already points at one. Safe to re-run.

import { readFileSync, existsSync } from "node:fs";

function loadDotEnv() {
  if (process.env.STRIPE_SECRET_KEY || !existsSync(".env")) return;
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*STRIPE_SECRET_KEY\s*=\s*"?([^"#]+)"?\s*$/);
    if (m) { process.env.STRIPE_SECRET_KEY = m[1].trim(); break; }
  }
}
loadDotEnv();

const KEY = process.env.STRIPE_SECRET_KEY;
if (!KEY || !/^(sk|rk)_(test|live)_/.test(KEY)) {
  console.error("STRIPE_SECRET_KEY missing or not a Stripe secret/restricted key (sk_test_/sk_live_/rk_...).");
  process.exit(1);
}
const MODE = KEY.includes("_test_") ? "test" : "live";

const PLANS = [
  { code: "starter",      name: "ProtectorCare Starter",  monthly: 700,  annual: 7000 },
  { code: "professional", name: "ProtectorCare Growth",   monthly: 1200, annual: 12000 },
  { code: "business",     name: "ProtectorCare Business", monthly: 1800, annual: 18000 },
];

async function stripe(method, path, form) {
  const res = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": "2024-12-18.acacia",
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${json.error?.message || JSON.stringify(json)}`);
  return json;
}

async function findPrice(lookupKey) {
  const r = await stripe("GET", `/v1/prices?lookup_keys[]=${encodeURIComponent(lookupKey)}&limit=1&active=true`);
  return r.data?.[0] ?? null;
}

async function ensureProduct(plan, existingProductId) {
  if (existingProductId) return existingProductId;
  const search = await stripe("GET", `/v1/products/search?query=${encodeURIComponent(`metadata['pc_plan_code']:'${plan.code}' AND metadata['pc_pricing']:'v4'`)}&limit=1`);
  if (search.data?.[0]) return search.data[0].id;
  const p = await stripe("POST", "/v1/products", {
    name: plan.name,
    description: `${plan.name} — per worker per month, minimum 5 workers, unlimited participants`,
    "metadata[pc_plan_code]": plan.code,
    "metadata[pc_pricing]": "v4",
    "metadata[billing_unit]": "worker",
  });
  return p.id;
}

async function ensurePrice(plan, productId, interval, amount) {
  const lookupKey = `pc_v4_${plan.code}_${interval}`;
  const existing = await findPrice(lookupKey);
  if (existing) {
    if (existing.unit_amount !== amount || existing.currency !== "aud" || existing.recurring?.interval !== interval) {
      throw new Error(`Price ${existing.id} (${lookupKey}) exists with different terms — archive it in Stripe before re-running.`);
    }
    return existing;
  }
  return stripe("POST", "/v1/prices", {
    product: productId,
    currency: "aud",
    unit_amount: String(amount),
    "recurring[interval]": interval,
    "recurring[usage_type]": "licensed",
    lookup_key: lookupKey,
    nickname: `${plan.name} — per worker / ${interval}`,
    "metadata[plan_code]": plan.code,
    "metadata[billing_unit]": "worker",
    "metadata[pc_pricing]": "v4",
  });
}

const out = {};
for (const plan of PLANS) {
  const monthlyExisting = await findPrice(`pc_v4_${plan.code}_month`);
  const productId = await ensureProduct(plan, monthlyExisting?.product ?? null);
  const monthly = await ensurePrice(plan, productId, "month", plan.monthly);
  const annual = await ensurePrice(plan, productId, "year", plan.annual);
  out[plan.code] = { product: productId, monthly: monthly.id, annual: annual.id };
  console.error(`✓ ${plan.name}: ${monthly.id} (A$${plan.monthly / 100}/worker/mo), ${annual.id} (A$${plan.annual / 100}/worker/yr)`);
}

console.log(JSON.stringify({ mode: MODE, prices: out }, null, 2));
console.log("\n-- SQL to apply (writes the ids back to subscription_plans):");
for (const [code, ids] of Object.entries(out)) {
  console.log(`update public.subscription_plans set stripe_price_monthly_id = '${ids.monthly}', stripe_price_annual_id = '${ids.annual}', updated_at = now() where code = '${code}';`);
}
console.error(`\nDone (${MODE} mode). Apply the SQL above, then checkout is purchasable.`);
