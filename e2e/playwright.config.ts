// Advanced click-through suite: every portal, desktop browser + phone-app viewports.
//
//   (once) start a local Supabase stack — see e2e/report-summary.md "How to run"
//   npm run e2e:build   – build the app against the local stack (served by `vite preview` on :5199)
//   npm run e2e         – seed fixtures (local DB only) + run every project
//   npm run e2e:seed    – re-seed only;  E2E_SKIP_SEED=1 npm run e2e reuses the last seed
//
// Never points at production: support/env.ts refuses non-loopback targets.
import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_URL } from "./support/env";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPORT_DIR = resolve(process.env.E2E_REPORT_DIR || "e2e/.report");
const DIST = resolve(process.env.E2E_DIST || "e2e/.dist");
// The sandbox ships Chromium at /opt/pw-browsers; elsewhere Playwright's own download is used.
const chromiumPath = process.env.E2E_CHROMIUM_PATH || (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const launchOptions = chromiumPath ? { executablePath: chromiumPath } : {};

const DESKTOP_SPECS = /(public|provider-admin|coordinator|plan-manager|support-coordination|subcontractor|prtcas-admin|auditor)\.spec\.ts$/;
const PHONE_APP_SPECS = /(worker-app|participant-family-app|coordinator-app)\.spec\.ts$/;
const MOBILE_SMOKE_SPECS = /(mobile-layout|public-mobile)\.spec\.ts$/;

// iPhone 14 / Pixel 7 emulation on Chromium (viewport, DPR, UA, touch) — only Chromium is installed.
const iphone14 = { ...devices["iPhone 14"], browserName: "chromium" as const, defaultBrowserType: "chromium" as const };
const pixel7 = { ...devices["Pixel 7"], browserName: "chromium" as const };

export default defineConfig({
  testDir: "./specs",
  outputDir: resolve(REPORT_DIR, "test-results"),
  globalSetup: "./support/global-setup.ts",
  fullyParallel: false,
  workers: Number(process.env.E2E_WORKERS || 2),
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [
    ["list"],
    ["html", { outputFolder: resolve(REPORT_DIR, "html"), open: "never" }],
    ["json", { outputFile: resolve(REPORT_DIR, "results.json") }],
  ],
  use: {
    baseURL: APP_URL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "off",
    serviceWorkers: "block",
    // index.html ships the production CSP (connect-src *.supabase.co); the local stack is http://127.0.0.1.
    bypassCSP: true,
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
    launchOptions,
    locale: "en-AU",
    timezoneId: "Australia/Sydney",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts$/, use: { ...devices["Desktop Chrome"], launchOptions } },
    {
      name: "desktop",
      dependencies: ["setup"],
      testMatch: DESKTOP_SPECS,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, launchOptions },
    },
    { name: "iphone14-app", dependencies: ["setup"], testMatch: PHONE_APP_SPECS, use: { ...iphone14, launchOptions } },
    { name: "pixel7-smoke", dependencies: ["setup"], testMatch: MOBILE_SMOKE_SPECS, use: { ...pixel7, launchOptions } },
  ],
  webServer: [
    {
      command: "node e2e/support/ai-stub.mjs",
      url: "http://127.0.0.1:55690/",
      reuseExistingServer: true,
      cwd: ROOT,
    },
    {
      command: `npx vite preview --outDir ${DIST} --port 5199 --strictPort --host 127.0.0.1`,
      url: APP_URL,
      reuseExistingServer: true,
      cwd: ROOT,
      timeout: 60_000,
    },
  ],
});
