// @vitest-environment node
// Board task CFG1: the app's own address (VITE_APP_URL) comes from VITE_APP_URL or Vercel's production domain, with
// no built-in fallback. The old fallback was the marketing site, https://prtcas.com.au, so auth and calendar links
// built without either variable went there. A build (any mode but development) without a usable app address now
// fails, and the marketing site is refused in every mode.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MARKETING_HOSTS, checkedBuild, resolveAppUrl } from "../../scripts/app-url.mjs";

const prod = { mode: "production", command: "build" };
// The repository root, wherever vitest is started from.
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const dev = { mode: "development", command: "serve" };

describe("resolveAppUrl", () => {
  it("uses VITE_APP_URL first, then Vercel's production domain, as a bare origin", () => {
    expect(resolveAppUrl({ VITE_APP_URL: "https://app.protectorcare.com.au" }, prod)).toBe("https://app.protectorcare.com.au");
    expect(resolveAppUrl({ VITE_APP_URL: " https://app.prtcas.com.au/ " }, prod)).toBe("https://app.prtcas.com.au");
    expect(resolveAppUrl({ VERCEL_PROJECT_PRODUCTION_URL: "app.prtcas.com.au" }, prod)).toBe("https://app.prtcas.com.au");
    expect(
      resolveAppUrl({ VITE_APP_URL: "https://app.protectorcare.com.au", VERCEL_PROJECT_PRODUCTION_URL: "other.vercel.app" }, prod),
    ).toBe("https://app.protectorcare.com.au");
    // an empty VITE_APP_URL counts as unset
    expect(resolveAppUrl({ VITE_APP_URL: "  ", VERCEL_PROJECT_PRODUCTION_URL: "app.prtcas.com.au" }, prod)).toBe("https://app.prtcas.com.au");
    // a Vercel value that already has a scheme is not given a second one
    expect(resolveAppUrl({ VERCEL_PROJECT_PRODUCTION_URL: "https://app.prtcas.com.au" }, prod)).toBe("https://app.prtcas.com.au");
  });

  it("checks every build but a development one, including custom modes", () => {
    expect(checkedBuild(prod)).toBe(true);
    expect(checkedBuild({ mode: "staging", command: "build" })).toBe(true);
    expect(checkedBuild({ mode: "development", command: "build" })).toBe(false);
    expect(checkedBuild({ mode: "production", command: "serve" })).toBe(false);
    expect(() => resolveAppUrl({}, { mode: "staging", command: "build" })).toThrow(/neither VITE_APP_URL nor VERCEL_PROJECT_PRODUCTION_URL is set/);
    expect(() => resolveAppUrl({ VITE_APP_URL: "http://app.prtcas.com.au" }, { mode: "staging", command: "build" })).toThrow(/https:\/\//);
  });

  it("fails a production build that has neither variable, saying how to fix it", () => {
    for (const vars of [{}, { VITE_APP_URL: "", VERCEL_PROJECT_PRODUCTION_URL: "" }, { VITE_APP_URL: " " }]) {
      expect(() => resolveAppUrl(vars, prod)).toThrow(/neither VITE_APP_URL nor VERCEL_PROJECT_PRODUCTION_URL is set/);
      expect(() => resolveAppUrl(vars, prod)).toThrow(/https:\/\/app\.protectorcare\.com\.au or https:\/\/app\.prtcas\.com\.au/);
    }
  });

  it("never falls back to the marketing site, and refuses it when it is given", () => {
    expect(MARKETING_HOSTS).toEqual(["prtcas.com.au", "www.prtcas.com.au"]);
    for (const url of ["https://prtcas.com.au", "https://www.prtcas.com.au/", "https://PRTCAS.com.au"]) {
      expect(() => resolveAppUrl({ VITE_APP_URL: url }, prod)).toThrow(/is the marketing site, not the app/);
    }
    // the message names the setting the bad value came from
    expect(() => resolveAppUrl({ VERCEL_PROJECT_PRODUCTION_URL: "prtcas.com.au" }, prod)).toThrow(/\(VERCEL_PROJECT_PRODUCTION_URL\).*marketing site/);
    expect(() => resolveAppUrl({ VITE_APP_URL: "https://prtcas.com.au" }, prod)).toThrow(/\(VITE_APP_URL\).*marketing site/);
    // a trailing dot names the same host
    expect(() => resolveAppUrl({ VITE_APP_URL: "https://prtcas.com.au." }, prod)).toThrow(/marketing site/);
    // refused by the dev server and development builds too, with or without a scheme
    for (const build of [dev, { mode: "development", command: "build" }]) {
      expect(() => resolveAppUrl({ VITE_APP_URL: "https://prtcas.com.au" }, build)).toThrow(/marketing site/);
      expect(() => resolveAppUrl({ VITE_APP_URL: "http://www.prtcas.com.au/" }, build)).toThrow(/marketing site/);
      expect(() => resolveAppUrl({ VITE_APP_URL: "prtcas.com.au" }, build)).toThrow(/marketing site/);
    }
    // the app's subdomains are not the marketing site
    expect(resolveAppUrl({ VITE_APP_URL: "https://app.prtcas.com.au" }, prod)).toBe("https://app.prtcas.com.au");
  });

  it("fails a production build whose address is not a plain https origin", () => {
    expect(() => resolveAppUrl({ VITE_APP_URL: "app.prtcas.com.au" }, prod)).toThrow(/is not a URL/);
    expect(() => resolveAppUrl({ VITE_APP_URL: "http://app.prtcas.com.au" }, prod)).toThrow(/must start with https:\/\//);
    for (const url of [
      "https://app.prtcas.com.au/app",
      "https://app.prtcas.com.au/?x=1",
      "https://app.prtcas.com.au/#x",
      "https://user:pass@app.prtcas.com.au",
    ]) {
      expect(() => resolveAppUrl({ VITE_APP_URL: url }, prod)).toThrow(/must be the app's origin alone/);
    }
    expect(() => resolveAppUrl({ VITE_APP_URL: "https://app.prtcas.com.au." }, prod)).toThrow(/trailing dot/);
  });

  it("leaves the address unset for the dev server and development builds, so the app uses the page's own origin", () => {
    expect(resolveAppUrl({}, dev)).toBeUndefined();
    expect(resolveAppUrl({}, { mode: "development", command: "build" })).toBeUndefined();
    expect(resolveAppUrl({}, { mode: "production", command: "serve" })).toBeUndefined();
    expect(resolveAppUrl({ VITE_APP_URL: "http://localhost:8080/" }, dev)).toBe("http://localhost:8080");
    // Vercel's production domain (say from `vercel env pull`) must not send local sign-up and reset links to production
    expect(resolveAppUrl({ VERCEL_PROJECT_PRODUCTION_URL: "app.prtcas.com.au" }, dev)).toBeUndefined();
    expect(resolveAppUrl({ VERCEL_PROJECT_PRODUCTION_URL: "app.prtcas.com.au" }, { mode: "development", command: "build" })).toBeUndefined();
  });
});

// Loaded by a path TypeScript does not follow, so the app's type check does not take in the build tool's types.
const VITE_CONFIG = "../../vite.config";
type Config = { define: Record<string, string> };
type ConfigFn = (env: { mode: string; command: string }) => Config | Promise<Config>;
const loadViteConfig = async () => (await import(/* @vite-ignore */ VITE_CONFIG) as { default: ConfigFn }).default;

// vite.config.ts reads .env files from the working folder; a developer's own .env must not decide these tests. The
// stub keeps what loadEnv does with no prefix apart from the files: it returns the process's variables.
vi.mock("vite", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadEnv: () => Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)),
}));

describe("vite.config.ts", () => {
  const saved: Record<string, string | undefined> = {};
  const names = ["VITE_APP_URL", "VERCEL_PROJECT_PRODUCTION_URL"];
  beforeEach(() => {
    for (const n of names) {
      saved[n] = process.env[n];
      delete process.env[n];
    }
  });
  afterEach(() => {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  });

  it("fails a production build with neither variable, and builds the given address in otherwise", async () => {
    const config = await loadViteConfig();
    await expect(async () => config(prod)).rejects.toThrow(/neither VITE_APP_URL nor VERCEL_PROJECT_PRODUCTION_URL is set/);

    process.env.VERCEL_PROJECT_PRODUCTION_URL = "app.prtcas.com.au";
    expect((await config(prod)).define["import.meta.env.VITE_APP_URL"]).toBe(JSON.stringify("https://app.prtcas.com.au"));

    process.env.VITE_APP_URL = "https://app.protectorcare.com.au/";
    expect((await config(prod)).define["import.meta.env.VITE_APP_URL"]).toBe(JSON.stringify("https://app.protectorcare.com.au"));
  });

  it("fails a production build pointed at the marketing site", async () => {
    const config = await loadViteConfig();
    process.env.VITE_APP_URL = "https://prtcas.com.au";
    await expect(async () => config(prod)).rejects.toThrow(/marketing site/);
  });

  it("defines no app address for the dev server when none is set, and ignores Vercel's domain there", async () => {
    const config = await loadViteConfig();
    expect((await config(dev)).define).toEqual({});
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "app.prtcas.com.au";
    expect((await config(dev)).define).toEqual({});
    process.env.VITE_APP_URL = "http://localhost:8080/";
    expect((await config(dev)).define["import.meta.env.VITE_APP_URL"]).toBe(JSON.stringify("http://localhost:8080"));
    process.env.VITE_APP_URL = "https://prtcas.com.au";
    await expect(async () => config(dev)).rejects.toThrow(/marketing site/);
  });

  it("has no hard-coded app address left in the build config", () => {
    const source = readFileSync(join(ROOT, "vite.config.ts"), "utf8");
    expect(source).not.toMatch(/prtcas\.com\.au|protectorcare\.com\.au/);
  });

  it("gives the CI build an app address, and the example env and docs name the app domains, not the marketing site", () => {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toMatch(/run: npm run build\r?\n\s+env:[\s\S]*?VITE_APP_URL: https:\/\//);
    // a line that sets the app address or Supabase's Site URL to the marketing site, in any style
    const marketingAsApp = /(?:VITE_APP_URL|Site URL)[^\n]*?https:\/\/(?:www\.)?prtcas\.com\.au(?![\w.-])/;
    expect(marketingAsApp.test("- [ ] `VITE_APP_URL` = `https://prtcas.com.au`")).toBe(true);
    expect(marketingAsApp.test("VITE_APP_URL=https://app.prtcas.com.au")).toBe(false);
    for (const file of [".env.example", "README.md", "OPERATIONAL_READINESS.md"]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect(text, file).not.toMatch(marketingAsApp);
      expect(text, file).toMatch(/app\.protectorcare\.com\.au/);
      expect(text, file).toMatch(/app\.prtcas\.com\.au/);
    }
    // the launch guide's quick start builds, so it says the build needs the app address
    expect(readFileSync(join(ROOT, "README-LAUNCH.md"), "utf8")).toMatch(/VITE_APP_URL/);
  });
});
