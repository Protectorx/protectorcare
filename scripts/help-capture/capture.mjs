#!/usr/bin/env node
// Captures the help assistant's screen library: a screenshot of every screen in manifest.mjs, plus the
// position of every visible button, tab, link and field on it, written to public/help/screens/*.jpg and
// src/lib/help/screens.json. Answers use these to show the right screen with the right button boxed.
//
//   node --env-file=.env scripts/help-capture/capture.mjs [--persona staff_admin] [--only clients,schedule]
//
// Needs (see README.md): VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, and per persona
// <PREFIX>_EMAIL / <PREFIX>_PASSWORD for a DEMO-ONLY account. Optional HELP_CAPTURE_BASE_URL
// (default https://protectorcare.vercel.app). Browser: `npx playwright install chromium` once.
//
// Safety, enforced here rather than trusted to the operator:
//   * before capturing, each persona's own session must see NO non-demo client, employee, shift, contact
//     or invoice (row-level security limits that check to exactly what the persona can see) — otherwise
//     the run stops, so real people never end up in a screenshot;
//   * every database write is blocked: any POST/PUT/PATCH/DELETE to the Supabase API is aborted except
//     sign-in and the RPCs listed in READ_RPCS (manifest.mjs). The list fails closed: an RPC that is not
//     on it is aborted and logged, so capturing can't change anything;
//   * manifest clicks may only open things (tabs, or buttons named Add / New / Open / View / Show);
//   * only labels that appear literally in src/ are recorded — record data (names, amounts) never is.
import { chromium } from "playwright";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PERSONAS, SCREENS, classifyRequest } from "./manifest.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT_IMG = join(ROOT, "public/help/screens");
const OUT_JSON = join(ROOT, "src/lib/help/screens.json");
const VIEWPORT = { width: 1280, height: 800 };
const BASE = (process.env.HELP_CAPTURE_BASE_URL || "https://protectorcare.vercel.app").replace(/\/$/, "");
const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
const ANON_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const DEMO_TABLES = ["clients", "employees", "client_shifts", "crm_contacts", "invoices"];

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const onlyPersona = arg("persona");
const onlyIds = arg("only") ? new Set(arg("only").split(",")) : null;

function fail(msg) { console.error(`\nhelp-capture: ${msg}`); process.exit(1); }

// ── what the app renders, from source ─────────────────────────────────────────────────────────────
function sourceCorpus() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|json)$/.test(name) && !/\.test\./.test(name) && !p.endsWith("screens.json")) out.push(readFileSync(p, "utf8"));
    }
  };
  walk(join(ROOT, "src"));
  return out.join("\n");
}
const inSource = (corpus, text) =>
  corpus.includes(text) || corpus.includes(text.replace(/&/g, "&amp;")) || corpus.includes(text.replace(/'/g, "&apos;"));

/** route → { roles, modules } from the <Route> lines of src/App.tsx (same parsing as help-guides.test.ts). */
function appRoutes() {
  const routes = new Map();
  for (const line of readFileSync(join(ROOT, "src/App.tsx"), "utf8").split("\n")) {
    const m = line.match(/<Route path="([^"]+)"/);
    if (!m || m[1] === "*") continue;
    const path = m[1].startsWith("/") ? m[1] : `/m/${m[1]}`;
    let roles = null;
    if (/roles=\{MANAGER_ROLES\}/.test(line)) roles = ["platform_admin", "company_admin", "manager"];
    const rm = line.match(/(?:requiredRoles|roles)=\{\[([^\]]*)\]\}/);
    if (rm) roles = Array.from(rm[1].matchAll(/"([a-z_]+)"/g)).map((x) => x[1]);
    const mm = line.match(/moduleId="([a-z-]+)"/);
    routes.set(path, { roles, modules: mm ? [mm[1]] : [] });
  }
  return routes;
}

/** /entity section id → title, from src/lib/entity-sections.ts. */
function entityTitles() {
  const src = readFileSync(join(ROOT, "src/lib/entity-sections.ts"), "utf8");
  return new Map(Array.from(src.matchAll(/\{ id: "([a-z-]+)", label: "[^"]*", group: "[^"]*", title: "([^"]+)"/g)).map((m) => [m[1], m[2]]));
}

const OPENER = /^(add|new|open|view|show)\b/i;
function checkOpenSteps(screen) {
  for (const step of screen.open ?? []) {
    if (step.role === "tab") continue;
    if (step.role !== "button" || !OPENER.test(step.name)) {
      fail(`${screen.id}: "${step.name}" is not an opener — manifest clicks may only open tabs or Add/New/Open/View/Show buttons`);
    }
  }
}

// ── safety ──────────────────────────────────────────────────────────────────────────────────────────
/** RPC names that were aborted because they are not in READ_RPCS. Printed at the end of the run. */
const blockedRpcs = new Set();

async function blockWrites(context) {
  const api = new URL(SUPABASE_URL);
  await context.route("**/*", (route) => {
    const req = route.request();
    const verdict = classifyRequest(req.method(), req.url(), api.host);
    if (verdict === "allow") return route.continue();
    const url = new URL(req.url());
    if (verdict === "block-unknown-rpc") {
      const name = url.pathname.split("/").filter(Boolean).pop();
      if (!blockedRpcs.has(name)) console.warn(`  BLOCKED unknown RPC ${req.method()} ${name} — not in READ_RPCS (scripts/help-capture/manifest.mjs); the page may render incomplete`);
      blockedRpcs.add(name);
    }
    return route.abort("blockedbyclient");
  });
}

async function assertDemoOnly(page, personaKey) {
  const session = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("sb-") && k.endsWith("-auth-token"));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  });
  if (!session?.access_token) fail(`${personaKey}: signed in, but no session was found to check the data with`);
  const uid = session.user?.id;
  for (const table of DEMO_TABLES) {
    let q = `${SUPABASE_URL}/rest/v1/${table}?select=id&is_demo_data=is.false&limit=1`;
    if (table === "employees" && uid) q += `&or=(user_id.is.null,user_id.neq.${uid})`; // the demo account's own record
    const res = await fetch(q, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${session.access_token}` } });
    if (!res.ok) fail(`${personaKey}: couldn't check ${table} for real records (HTTP ${res.status}) — not capturing`);
    const rows = await res.json();
    if (rows.length > 0) {
      fail(`${personaKey}: this account can see a real (non-demo) row in ${table}. Screenshots must only show demo data — use an account in a demo-only organisation.`);
    }
  }
}

// ── capture ─────────────────────────────────────────────────────────────────────────────────────────
async function signIn(page, persona, personaKey) {
  const email = process.env[`${persona.env}_EMAIL`];
  const password = process.env[`${persona.env}_PASSWORD`];
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  try {
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
  } catch {
    fail(`${personaKey}: sign-in didn't complete (wrong login, or MFA is on — the demo accounts must not use MFA)`);
  }
}

const HIDE_FLOATING = `
  [aria-label="Open the help assistant"], [data-sonner-toaster], section[aria-label^="Notifications"],
  #intercom-container, .intercom-lightweight-app { display: none !important; }
  *, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }`;

async function elementsOn(page) {
  return page.evaluate(({ w, h }) => {
    const sel = 'button, a[href], [role="tab"], [role="menuitem"], [role="button"], [role="combobox"], [role="switch"], [role="checkbox"], input:not([type="hidden"]), select, textarea, label, h1, h2, h3';
    const kindOf = (el) => {
      const role = el.getAttribute("role");
      if (role) return role;
      const t = el.tagName.toLowerCase();
      if (t === "a") return "link";
      if (t === "input" || t === "select" || t === "textarea") return "field";
      if (/^h[1-3]$/.test(t)) return "heading";
      return t;
    };
    const nameOf = (el) => {
      const aria = el.getAttribute("aria-label");
      if (aria) return aria;
      if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l?.innerText) return l.innerText; }
      const ph = el.getAttribute("placeholder");
      if (ph) return ph;
      return (el.innerText || "").split("\n").map((s) => s.trim()).find(Boolean) || "";
    };
    const seen = new Set();
    const out = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= h || r.left >= w) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      const text = nameOf(el).replace(/\s+/g, " ").trim().replace(/\s*\*$/, "");
      if (text.length < 2 || text.length > 80) continue;
      const kind = kindOf(el);
      const key = `${kind}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pct = (v, of) => Math.round((v / of) * 10000) / 100;
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      out.push({ text, kind, box: [pct(x, w), pct(y, h), pct(Math.min(r.right, w) - x, w), pct(Math.min(r.bottom, h) - y, h)] });
    }
    return out;
  }, { w: VIEWPORT.width, h: VIEWPORT.height });
}

async function main() {
  if (!SUPABASE_URL || !ANON_KEY) fail("VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY must be set (run with --env-file=.env)");
  const screens = SCREENS.filter((s) => (!onlyPersona || s.persona === onlyPersona) && (!onlyIds || onlyIds.has(s.id)));
  screens.forEach(checkOpenSteps);
  const personas = [...new Set(screens.map((s) => s.persona))];
  const ready = personas.filter((p) => process.env[`${PERSONAS[p].env}_EMAIL`] && process.env[`${PERSONAS[p].env}_PASSWORD`]);
  for (const p of personas.filter((x) => !ready.includes(x))) console.warn(`skipping ${p}: ${PERSONAS[p].env}_EMAIL / _PASSWORD not set`);
  if (ready.length === 0) fail("no persona has a login set — nothing to capture");

  const corpus = sourceCorpus();
  const routes = appRoutes();
  const sections = entityTitles();
  const library = existsSync(OUT_JSON) ? JSON.parse(readFileSync(OUT_JSON, "utf8")) : { screens: [] };
  const byId = new Map(library.screens.map((s) => [s.id, s]));
  mkdirSync(OUT_IMG, { recursive: true });

  const browser = await chromium.launch();
  try {
    for (const personaKey of ready) {
      const persona = PERSONAS[personaKey];
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1, locale: "en-AU", timezoneId: "Australia/Sydney" });
      await blockWrites(context);
      const page = await context.newPage();
      await signIn(page, persona, personaKey);
      await assertDemoOnly(page, personaKey);
      console.log(`${personaKey}: signed in, demo-only check passed`);

      for (const screen of screens.filter((s) => s.persona === personaKey)) {
        await page.goto(`${BASE}${screen.route}`, { waitUntil: "networkidle", timeout: 45_000 });
        await page.addStyleTag({ content: HIDE_FLOATING });
        for (const step of screen.open ?? []) {
          await page.getByRole(step.role, { name: step.name, exact: true }).first().click({ timeout: 15_000 });
          await page.waitForLoadState("networkidle");
        }
        await page.waitForTimeout(600);
        const image = `/help/screens/${screen.id}.jpg`;
        await page.screenshot({ path: join(ROOT, "public", image), type: "jpeg", quality: 72 });
        const labels = (await elementsOn(page)).filter((l) => inSource(corpus, l.text));
        const path = screen.route.split("?")[0];
        const gate = routes.get(path) ?? { roles: null, modules: [] };
        byId.set(screen.id, {
          id: screen.id,
          persona: screen.persona,
          route: screen.route,
          title: screen.title ?? sections.get(screen.section) ?? screen.id,
          roles: gate.roles,
          modules: gate.modules,
          image,
          labels,
        });
        console.log(`  ${screen.id}: ${labels.length} labels`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  if (blockedRpcs.size > 0) {
    console.warn(`\n${blockedRpcs.size} RPC(s) were blocked because they are not in READ_RPCS: ${[...blockedRpcs].sort().join(", ")}`);
    console.warn("If one only reads, add it to READ_RPCS in scripts/help-capture/manifest.mjs and capture again; screens that call it may be incomplete.");
  }

  let commit = null;
  try { commit = execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim(); } catch { /* not a checkout */ }
  const order = new Map(SCREENS.map((s, i) => [s.id, i]));
  const out = {
    version: 1,
    capturedAt: new Date().toISOString(),
    commit,
    baseUrl: BASE,
    viewport: VIEWPORT,
    screens: [...byId.values()].filter((s) => order.has(s.id)).sort((a, b) => order.get(a.id) - order.get(b.id)),
  };
  writeFileSync(OUT_JSON, JSON.stringify(out, null, 1) + "\n");
  console.log(`\nwrote ${out.screens.length} screens to ${relative(ROOT, OUT_JSON)}`);
}

export { HIDE_FLOATING, VIEWPORT, appRoutes, elementsOn, inSource, sourceCorpus };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => fail(e?.stack || String(e)));
}
