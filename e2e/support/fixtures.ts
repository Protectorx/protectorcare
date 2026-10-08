import { test as base, expect, type Browser, type Page, type Response, type TestInfo } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { API_URL, APP_URL, E2E_PASSWORD } from "./env";
import { freshTotp, unusedTotp } from "./totp";

export const STATE_DIR = resolve(process.env.E2E_STATE_DIR || "e2e/.state");
export const REPORT_DIR = resolve(process.env.E2E_REPORT_DIR || "e2e/.report");
export const authFile = (role: string) => resolve(STATE_DIR, "auth", `${role}.json`);

export type Fx = {
  run: string; password: string; app: string; tenantId: string; clientId: string; client2Id: string;
  familyFullId: string; familyCareId: string; prtcasTotp: string; prtcasApproverTotp: string;
  tenantAdminTotp: string; tenantAdmin2Totp: string; pins: Record<string, string>; newWorkerSetupUrl: string;
  workers: { w1: string; w2: string; wNew: string }; entities: { pm: string; sc: string; sub: string };
  emails: Record<string, string>; seedLog: { step: string; via: string; note?: string }[];
};

let cached: Fx | null = null;
export function fx(): Fx {
  if (!cached) cached = JSON.parse(readFileSync(resolve(STATE_DIR, "fixtures.json"), "utf8")) as Fx;
  return cached!;
}

/** One problem the page itself exposed (API failure, uncaught error, console error). */
export type Issue = { kind: "api" | "pageerror" | "console"; detail: string; status?: number; url?: string };

/** Collects API failures, uncaught exceptions and console errors for the lifetime of a page. */
export class PageWatch {
  issues: Issue[] = [];
  constructor(private page: Page) {
    page.on("pageerror", (e) => this.issues.push({ kind: "pageerror", detail: String(e?.message || e).slice(0, 400) }));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const t = m.text();
      // Network failures are captured (with status) by the response listener below.
      if (/Failed to load resource|net::ERR_|status of \d{3}/.test(t)) return;
      this.issues.push({ kind: "console", detail: t.slice(0, 400) });
    });
    page.on("response", (r: Response) => {
      const url = r.url();
      if (!url.startsWith(API_URL)) return;
      const s = r.status();
      if (s < 400) return;
      // 406 = PostgREST .single()/.maybeSingle() with no row; the client treats it as "none".
      if (s === 406) return;
      this.issues.push({ kind: "api", status: s, url: url.replace(API_URL, ""), detail: `${r.request().method()} ${url.replace(API_URL, "").split("?")[0]} → ${s}` });
    });
  }
  reset() { this.issues = []; }
  apiFailures() { return this.issues.filter((i) => i.kind === "api"); }
  serverErrors() { return this.issues.filter((i) => (i.kind === "api" && (i.status ?? 0) >= 500) || i.kind === "pageerror"); }
}

const ERROR_SURFACE = /could ?n[o']t|couldn’t|failed|error|unable to|not authori[sz]ed|permission denied|try again|went wrong/i;

/** Text of every visible toast / alert currently on screen. */
export async function visibleAlerts(page: Page): Promise<string[]> {
  const loc = page.locator('[data-sonner-toast], [role="alert"], [role="status"], .text-destructive');
  const n = Math.min(await loc.count(), 20);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    if (await el.isVisible().catch(() => false)) {
      const t = (await el.innerText().catch(() => "")).trim();
      if (t) out.push(t.replace(/\s+/g, " ").slice(0, 200));
    }
  }
  return out;
}

/** Wait until the page has settled: no route loader / spinners for a moment. */
export async function settle(page: Page, ms = 12_000) {
  await page.waitForLoadState("domcontentloaded");
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const spinning = await page.locator(".animate-spin:visible, [aria-busy='true']:visible").count().catch(() => 0);
    if (!spinning) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(600);
}

export async function snap(page: Page, info: TestInfo, name: string) {
  const safe = name.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
  const file = resolve(REPORT_DIR, "screens", info.project.name, `${safe}.png`);
  mkdirSync(dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: false }).catch(() => undefined);
  await info.attach(safe, { path: file, contentType: "image/png" }).catch(() => undefined);
  return file;
}

export type CheckOpts = {
  /** Expected final pathname (default: the path visited, query stripped). Regex allowed. */
  expectPath?: string | RegExp;
  /** A heading/text that must be visible. */
  expectText?: string | RegExp;
  /** Allow these API failure URL fragments (documented expected 4xx). */
  allowApi?: RegExp;
};

/**
 * Visit a route and assert it is healthy: rendered (no error boundary / 404), not bounced to /login,
 * no uncaught exception, no 5xx — and no API failure hidden behind an empty state: when a request
 * fails, the page must show an error, not pretend there is no data.
 */
export async function checkPage(page: Page, watch: PageWatch, info: TestInfo, path: string, label: string, opts: CheckOpts = {}) {
  watch.reset();
  await page.goto(path);
  await settle(page);
  const url = new URL(page.url());
  const want = opts.expectPath ?? path.split("?")[0];
  if (want instanceof RegExp) expect.soft(url.pathname, `${label}: landed on ${url.pathname}`).toMatch(want);
  else expect.soft(url.pathname, `${label}: landed on ${url.pathname}`).toBe(want);
  await expect.soft(page.getByRole("heading", { name: "Something went wrong" }), `${label}: error boundary`).toHaveCount(0);
  await expect.soft(page.getByRole("heading", { name: "404", exact: true }), `${label}: 404 page`).toHaveCount(0);
  if (opts.expectText) await expect.soft(page.getByText(opts.expectText).first(), `${label}: expected content`).toBeVisible();
  const shot = await snap(page, info, label);
  const fails = watch.apiFailures().filter((i) => !(opts.allowApi && opts.allowApi.test(i.url ?? "")));
  const errs = watch.serverErrors().filter((i) => !(opts.allowApi && i.url && opts.allowApi.test(i.url)));
  const alerts = await visibleAlerts(page);
  const surfaced = alerts.some((a) => ERROR_SURFACE.test(a)) || (await page.getByText(ERROR_SURFACE).count()) > 0;
  const record = { label, path, final: url.pathname, apiFailures: fails.map((f) => f.detail), pageErrors: watch.issues.filter((i) => i.kind === "pageerror").map((i) => i.detail), alerts, screenshot: shot };
  await info.attach(`check-${label}`, { body: JSON.stringify(record, null, 2), contentType: "application/json" });
  expect.soft(errs.map((e) => e.detail), `${label}: 5xx / uncaught errors (screenshot ${shot})`).toEqual([]);
  if (fails.length && !surfaced) {
    expect.soft(fails.map((f) => f.detail), `${label}: API failed but the page shows no error (silent empty state) — ${shot}`).toEqual([]);
  }
  return record;
}

/** Sign in through the real /login form (and the /mfa step when the session is challenged). */
export async function uiLogin(page: Page, email: string, opts: { password?: string; totp?: string; expectPath?: RegExp } = {}) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(opts.password ?? E2E_PASSWORD);
  await page.getByRole("button", { name: /sign in|log in/i }).first().click();
  await page.waitForURL((u) => !/\/login$/.test(u.pathname), { timeout: 30_000 });
  if (/\/mfa/.test(page.url())) {
    if (!opts.totp) throw new Error(`${email} was asked for MFA but no TOTP secret was given`);
    await page.locator("#mfa-code").fill(await freshTotp(opts.totp));
    await page.getByRole("button", { name: /verify/i }).click();
    await page.waitForURL((u) => !/\/mfa/.test(u.pathname), { timeout: 30_000 });
  }
  if (opts.expectPath) await expect.poll(() => new URL(page.url()).pathname, { timeout: 30_000 }).toMatch(opts.expectPath);
}

/** Collect the in-app navigation links currently rendered (sidebar / bottom tabs / section nav). */
export async function navLinks(page: Page, scope = "nav, aside, [data-sidebar='sidebar'], [role='navigation']"): Promise<{ text: string; href: string }[]> {
  const links = await page.locator(scope).locator("a[href^='/']").evaluateAll((els) =>
    els.map((e) => ({ text: (e.textContent || "").replace(/\s+/g, " ").trim(), href: e.getAttribute("href") || "" })),
  );
  const seen = new Set<string>();
  return links.filter((l) => l.href && !seen.has(l.href) && seen.add(l.href));
}

/** Fixture role → login email key (fixtures.json emails). */
export const ROLE_EMAIL: Record<string, string> = {
  prtcasAdmin: "prtcasAdmin", prtcasApprover: "prtcasApprover", tenantAdmin: "tenantAdmin", tenantAdmin2: "tenantAdmin2",
  manager: "manager", coordinator: "employeeUser", pmUser: "pmUser", scUser: "scUser", subOwner: "subOwner", subWorker: "subWorker",
  participant: "participant", familyFull: "familyFull", familyCare: "familyCare", auditor: "auditor",
};

/** TOTP secret for roles that have an authenticator enrolled (only challenged while their MFA is switched on). */
export function roleTotp(role: string): string | undefined {
  const f = fx();
  return ({ prtcasAdmin: f.prtcasTotp, prtcasApprover: f.prtcasApproverTotp, tenantAdmin: f.tenantAdminTotp, tenantAdmin2: f.tenantAdmin2Totp } as Record<string, string | undefined>)[role];
}

/**
 * A page signed in as `role` through the real /login form. Every test signs in afresh: the app
 * rotates the refresh token when it starts (offline sync), so one saved session reused by two browser
 * contexts gets revoked by Supabase's refresh-token reuse detection.
 */
export async function rolePage(browser: Browser, role: string, use: Record<string, unknown> = {}): Promise<Page> {
  const ctx = await browser.newContext({ ...use, bypassCSP: true, serviceWorkers: "block" });
  const page = await ctx.newPage();
  await blockExternal(page);
  await uiLogin(page, fx().emails[ROLE_EMAIL[role] ?? role], { totp: roleTotp(role) });
  return page;
}

async function blockExternal(page: Page) {
  await page.route(/^https:\/\/(fonts\.(googleapis|gstatic)\.com|challenges\.cloudflare\.com|[^/]*sentry\.io|[^/]*posthog\.com|assets\.calendly\.com)\//, (r) => r.abort());
}

type Fixtures = { watch: PageWatch; role: string | undefined };
export const test = base.extend<Fixtures>({
  role: [undefined, { option: true }],
  // (Playwright's fixture callback is named `provide`, not `use`, so the React hooks lint rule leaves it alone.)
  page: async ({ page, role }, provide) => {
    // No external network in the sandbox (and none needed): fail fast instead of waiting on fonts/CDNs.
    await blockExternal(page);
    if (role) await uiLogin(page, fx().emails[ROLE_EMAIL[role] ?? role], { totp: roleTotp(role) });
    await provide(page);
  },
  watch: async ({ page }, provide) => { await provide(new PageWatch(page)); },
});
export { expect, APP_URL };

/** Route each role landed on at sign-in (recorded by auth.setup.ts). */
export function landing(role: string): string | undefined {
  try { return JSON.parse(readFileSync(resolve(STATE_DIR, "landings.json"), "utf8"))[role]; } catch { return undefined; }
}

/**
 * Click-through of every in-app navigation link a role is shown: each destination is opened and
 * health-checked (soft assertions, so one broken page does not hide the rest). Returns the visited list.
 */
export async function sweepNav(page: Page, watch: PageWatch, info: TestInfo, portal: string, start: string, opts: { scope?: string; exclude?: RegExp; allowApi?: RegExp; expectPath?: (href: string) => string | RegExp } = {}) {
  await page.goto(start);
  await settle(page);
  const scope = opts.scope ?? "nav, aside, [data-sidebar='sidebar'], [role='navigation']";
  await page.locator(scope).locator("a[href^='/']").first().waitFor({ state: "attached", timeout: 30_000 }).catch(() => undefined);
  const links = (await navLinks(page, scope)).filter((l) => !(opts.exclude && opts.exclude.test(l.href)));
  expect(links.length, `${portal}: navigation rendered no links`).toBeGreaterThan(0);
  const visited: { text: string; href: string; final: string; apiFailures: string[] }[] = [];
  for (const l of links) {
    await test.step(`${portal} nav → ${l.text || l.href}`, async () => {
      const rec = await checkPage(page, watch, info, l.href, `${portal}${l.href}`, { allowApi: opts.allowApi, expectPath: opts.expectPath?.(l.href) ?? l.href.split("?")[0].split("#")[0] });
      visited.push({ text: l.text, href: l.href, final: rec.final, apiFailures: rec.apiFailures });
    });
  }
  await info.attach(`${portal}-nav-sweep`, { body: JSON.stringify(visited, null, 2), contentType: "application/json" });
  return visited;
}

/** MFA step-up to aal2 through the real /mfa page (TOTP fixture), then return to `back`. */
export async function stepUpMfa(page: Page, secret: string, back: string) {
  await page.goto("/mfa");
  await page.locator("#mfa-code").waitFor({ timeout: 20_000 });
  await page.locator("#mfa-code").fill(await freshTotp(secret));
  await page.getByRole("button", { name: /verify/i }).click();
  await page.waitForURL((u) => !/\/mfa$/.test(u.pathname), { timeout: 30_000 });
  await page.goto(back);
  await settle(page);
}

/**
 * Device GPS test double: Chromium's emulated geolocation answers only the first fresh fix, so the
 * app's second getCurrentPosition (taken at the moment of check-in) would time out. Replace the
 * browser API with a fixed position near the participant's service address.
 */
export async function fakeGps(page: Page, lat = -33.8612, lng = 151.2126) {
  await page.addInitScript(([la, lo]) => {
    const pos = () => ({ coords: { latitude: la, longitude: lo, accuracy: 8, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() });
    const geo = {
      getCurrentPosition: (ok: (p: unknown) => void) => setTimeout(() => ok(pos()), 50),
      watchPosition: (ok: (p: unknown) => void) => { setTimeout(() => ok(pos()), 50); return 1; },
      clearWatch: () => undefined,
    };
    Object.defineProperty(navigator, "geolocation", { value: geo, configurable: true });
  }, [lat, lng]);
}

export async function pinLogin(page: Page, email: string, pin: string) {
  await page.goto("/m/login");
  await page.locator("#wm-email").fill(email);
  await page.locator("#wm-pw").fill(pin);
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await page.waitForURL(/\/m\/(bio|today)/, { timeout: 30_000 });
  if (/\/m\/bio/.test(page.url())) await page.getByRole("button", { name: /Skip for now/ }).click({ timeout: 5000 }).catch(() => undefined);
  await page.waitForURL(/\/m\/today/, { timeout: 30_000 });
  await settle(page);
}


/** Settings → Security → "Turn on two-factor authentication" with a current code (session becomes aal2). */
export async function mfaOptIn(page: Page, secret: string) {
  await page.goto("/settings?tab=security");
  await settle(page);
  await page.getByRole("button", { name: "Turn on two-factor authentication" }).click();
  await page.locator("#mfa-confirm-code").fill(await unusedTotp(secret));
  await page.getByRole("dialog").getByRole("button", { name: /Turn on/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
}

/** Settings → Security → "Turn off" with a current code. */
export async function mfaOptOut(page: Page, secret: string) {
  await page.goto("/settings?tab=security");
  await settle(page);
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.locator("#mfa-confirm-code").fill(await unusedTotp(secret));
  await page.getByRole("dialog").getByRole("button", { name: /Turn off MFA/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** Soft check: nothing makes the page wider than the phone (Chrome widens the layout viewport instead). */
export async function noSideScroll(page: Page, info: TestInfo, label: string) {
  const vw = page.viewportSize()!.width;
  const m = await page.evaluate((limit) => {
    const wide: string[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > limit + 1 && getComputedStyle(el).position !== "fixed") {
        const id = el.getAttribute("aria-label") || (el.textContent || "").trim().slice(0, 30);
        wide.push(`${el.tagName.toLowerCase()} right=${Math.round(r.right)} "${id}"`);
      }
    }
    return { iw: window.innerWidth, sw: document.documentElement.scrollWidth, wide: wide.slice(0, 12) };
  }, vw);
  const shot = await snap(page, info, `${label}-layout`);
  if (m.wide.length) await info.attach(`${label}-overflow`, { body: JSON.stringify(m, null, 2), contentType: "application/json" });
  expect.soft(Math.max(m.iw, m.sw), `${label}: page is wider than the ${vw}px phone screen (sideways scroll) — ${shot}; widest: ${m.wide.slice(0, 3).join(" | ")}`).toBeLessThanOrEqual(vw + 1);
}
