// @vitest-environment node
// Board task CFG2: edge functions build every link into the app from one setting, the APP_URL secret
// (supabase/functions/_shared/app-url.ts), with no fallback. Before, about 15 functions fell back to
// https://prtcas.com.au, the separate marketing site, so invite, set-password, worker setup, e-sign, family portal,
// billing and checkout links carried their tokens there.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AppUrlError, MARKETING_HOSTS, appLink, appOriginOrEmpty, appUrl, appUrlOrResponse,
} from "../../supabase/functions/_shared/app-url";

const env = (vars: Record<string, string>) => ({ get: (k: string) => vars[k] });
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FUNCTIONS = join(ROOT, "supabase", "functions");

describe("appUrl", () => {
  it("reads APP_URL alone, as a bare origin", () => {
    expect(appUrl(env({ APP_URL: "https://app.protectorcare.com.au" }))).toBe("https://app.protectorcare.com.au");
    expect(appUrl(env({ APP_URL: " https://app.prtcas.com.au/ " }))).toBe("https://app.prtcas.com.au");
    // a local host may use http, for `supabase functions serve`
    expect(appUrl(env({ APP_URL: "http://localhost:8080" }))).toBe("http://localhost:8080");
    expect(appUrl(env({ APP_URL: "http://127.0.0.1:3000" }))).toBe("http://127.0.0.1:3000");
    // the old settings no longer stand in for it
    expect(() => appUrl(env({ PUBLIC_SITE_ORIGIN: "https://app.prtcas.com.au", PUBLIC_APP_URL: "https://app.prtcas.com.au" })))
      .toThrow(AppUrlError);
  });

  it("has no fallback: unset or empty is an app_url_not_configured error", () => {
    for (const vars of [{}, { APP_URL: "" }, { APP_URL: "   " }]) {
      let caught: unknown;
      try { appUrl(env(vars)); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(AppUrlError);
      expect((caught as AppUrlError).code).toBe("app_url_not_configured");
      expect((caught as Error).message).toMatch(/APP_URL: it is not set/);
    }
    // outside Deno (no runtime env) it is unset too
    expect(() => appUrl()).toThrow(/APP_URL: it is not set/);
  });

  it("refuses the marketing site, with or without www, a trailing dot or a port", () => {
    expect(MARKETING_HOSTS).toEqual(["prtcas.com.au", "www.prtcas.com.au"]);
    for (const v of ["https://prtcas.com.au", "https://www.prtcas.com.au/", "https://PRTCAS.com.au", "https://prtcas.com.au.", "http://prtcas.com.au:8443"]) {
      expect(() => appUrl(env({ APP_URL: v })), v).toThrow(/is the marketing site, not the app/);
    }
    expect(appUrl(env({ APP_URL: "https://app.prtcas.com.au" }))).toBe("https://app.prtcas.com.au");
  });

  it("refuses anything that is not a plain https origin", () => {
    expect(() => appUrl(env({ APP_URL: "app.prtcas.com.au" }))).toThrow(/is not a URL/);
    expect(() => appUrl(env({ APP_URL: "http://app.prtcas.com.au" }))).toThrow(/must start with https:\/\//);
    for (const v of ["https://app.prtcas.com.au/app", "https://app.prtcas.com.au/?x=1", "https://app.prtcas.com.au/#x", "https://u:p@app.prtcas.com.au", "https://app.prtcas.com.au."]) {
      expect(() => appUrl(env({ APP_URL: v })), v).toThrow(/must be the app's origin alone/);
    }
  });
});

describe("the helpers functions use", () => {
  const ok = env({ APP_URL: "https://app.example.com" });

  it("appLink joins a path that starts with /", () => {
    expect(appLink("/reset-password", ok)).toBe("https://app.example.com/reset-password");
    expect(() => appLink("reset-password", ok)).toThrow(/must start with \//);
    expect(() => appLink("/x", env({}))).toThrow(AppUrlError);
  });

  it("appOriginOrEmpty gives a CORS default: the app's origin, or nothing (never the marketing site)", () => {
    expect(appOriginOrEmpty(ok)).toBe("https://app.example.com");
    expect(appOriginOrEmpty(env({}))).toBe("");
    expect(appOriginOrEmpty(env({ APP_URL: "https://prtcas.com.au" }))).toBe("");
  });

  it("appOriginOrEmpty logs a set-but-unusable APP_URL, and stays quiet when it is simply unset", () => {
    const logged: string[] = [];
    const orig = console.error;
    console.error = (m: string) => { logged.push(m); };
    try {
      appOriginOrEmpty(env({}));
      expect(logged).toEqual([]);
      appOriginOrEmpty(env({ APP_URL: "https://prtcas.com.au" }));
      expect(logged.join(" ")).toMatch(/marketing site/);
    } finally { console.error = orig; }
  });

  it("appUrlOrResponse gives the origin, or a 500 app_url_not_configured response with the function's headers", async () => {
    expect(appUrlOrResponse({}, ok)).toBe("https://app.example.com");
    const r = appUrlOrResponse({ "Access-Control-Allow-Origin": "*" }, env({}));
    expect(r).toBeInstanceOf(Response);
    const res = r as Response;
    expect(res.status).toBe(500);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Content-Type")).toBe("application/json");
    const body = await res.json();
    expect(body.error).toBe("app_url_not_configured");
    // the detail (which secret, its value) is for the log, not for an anonymous caller
    expect(body.message).toBe("The app's address is not configured on the server.");
    const bad = await (appUrlOrResponse({}, env({ APP_URL: "https://prtcas.com.au" })) as Response).json();
    expect(JSON.stringify(bad)).not.toMatch(/prtcas|APP_URL/);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const sources = walk(FUNCTIONS)
  .filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.tsx?$/.test(p))
  .map((p) => [relative(FUNCTIONS, p).split(sep).join("/"), readFileSync(p, "utf8")] as const);

// Links to the company's public website that are meant to be there: the marketing site's own SEO content and
// sitemap, the rate bot's contact address, and the brand link in auth emails. None goes into the app.
const PUBLIC_WEBSITE_LINKS = new Set([
  "enrich-knowledge-article/index.ts", "sitemap-xml/index.ts", "check-rate-updates/index.ts", "auth-email-hook/index.ts",
]);

describe("edge functions", () => {
  it("never link to the marketing site, except the public-website links above", () => {
    const offenders = sources
      .filter(([name, text]) => !PUBLIC_WEBSITE_LINKS.has(name) && /https?:\/\/(www\.)?prtcas\.com\.au(?![\w.-])/.test(text))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });

  it("read the app's address only through _shared/app-url.ts", () => {
    const direct = sources
      .filter(([name, text]) => name !== "_shared/app-url.ts" && /Deno\.env\.get\(\s*["'](APP_URL|PUBLIC_APP_URL)["']\s*\)/.test(text))
      .map(([name]) => name);
    expect(direct).toEqual([]);
  });

  it("use PUBLIC_SITE_ORIGIN only as a CORS allowlist, never to build a link", () => {
    const misuse = sources.flatMap(([name, text]) =>
      text.split("\n")
        .filter((line) => line.includes("PUBLIC_SITE_ORIGIN") && line.includes("Deno.env.get") && !/Access-Control-Allow-Origin|ALLOWED_ORIGIN|allowOrigin|cors/i.test(line))
        .map((line) => `${name}: ${line.trim()}`));
    expect(misuse).toEqual([]);
  });

  it("build their token links through the helper", () => {
    const linkBuilders = [
      "invite-entity-member/index.ts", "invite-entity-worker/index.ts", "portal-invite/index.ts",
      "refer-subcontractor/index.ts", "register-business-entity/index.ts", "worker-mobile-issue-invite/index.ts",
      "family-verify/index.ts", "send-family-access/index.ts", "usign/send.ts", "usign-public/sign.ts",
      "start-agreement-esign/index.ts", "payments-webhook/index.ts", "billing/portal.ts", "stripe-checkout/index.ts",
      "accounting-callback/index.ts", "_shared/transactional-email-templates/demo-invitation.tsx",
    ];
    const byName = new Map(sources);
    for (const f of linkBuilders) {
      const text = byName.get(f)!;
      expect(text, f).toMatch(/from ["']\.\.\/(?:_shared\/|)app-url\.ts["']/);
      // and nothing else stands in for it: not the caller's Origin header (family-verify reads it only to pick its
      // CORS answer), the old settings or an empty base
      const originReads = text.split("\n").filter((l) => /headers\.get\(\s*["']origin["']\s*\)/i.test(l));
      expect(originReads.filter((l) => !(f === "family-verify/index.ts" && /const origin = req\.headers\.get\("origin"\);/.test(l))), f).toEqual([]);
      expect(text, f).not.toMatch(/Deno\.env\.get\(\s*["'](PUBLIC_APP_URL|APP_URL)["']\s*\)/);
      expect(text, f).not.toMatch(/PUBLIC_SITE_ORIGIN["']\)\s*(\|\||\?\?)\s*["']{2}/);
    }
  });

  it("never mint a signing token without an app origin", () => {
    const text = new Map(sources).get("_shared/usign-auth.ts")!;
    const guard = text.indexOf('throw new Error("mintAndInvite: no app origin for the signing link")');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(text.indexOf("const token = randomToken();", text.indexOf("export async function mintAndInvite")));
  });

  it("refuse before writing: the check comes before the first write in each invite", () => {
    const byName = new Map(sources);
    const firstIndex = (text: string, re: RegExp) => { const m = re.exec(text); return m ? m.index : -1; };
    for (const [f, write] of [
      ["register-business-entity/index.ts", /check_rate_limit_window|\.insert\(/],
      ["refer-subcontractor/index.ts", /rpc\("refer_provider_subcontractor"/],
      ["worker-mobile-issue-invite/index.ts", /\.from\('worker_mobile_invites'\)/],
      ["send-family-access/index.ts", /access_token_hash: await/],
      ["usign/send.ts", /access_code_hash: await/],
      ["usign-public/sign.ts", /Persist field values/],
      ["start-agreement-esign/index.ts", /usign_envelopes"\)\.insert/],
      ["invite-entity-member/index.ts", /inviteUserByEmail\(/],
      ["invite-entity-worker/index.ts", /inviteUserByEmail\(/],
      ["portal-invite/index.ts", /inviteUserByEmail\(/],
      ["billing/portal.ts", /billingPortal\.sessions\.create\(/],
      ["stripe-checkout/index.ts", /checkout\.sessions\.create\(/],
      // the public demo invitation: before its rate limits are counted
      ["send-transactional-email/index.ts", /demo-invitation:ip/],
    ] as const) {
      const text = byName.get(f)!;
      const check = firstIndex(text, /appUrlOrResponse\(/);
      expect(check, f).toBeGreaterThan(-1);
      expect(firstIndex(text, write), f).toBeGreaterThan(-1);
      expect(check, f).toBeLessThan(firstIndex(text, write));
    }
    // the OAuth callback resolves the address before it uses (and deletes) the one-time state
    const cb = byName.get("accounting-callback/index.ts")!;
    expect(firstIndex(cb, /appOrigin = appUrl\(\)/)).toBeGreaterThan(-1);
    expect(firstIndex(cb, /appOrigin = appUrl\(\)/)).toBeLessThan(firstIndex(cb, /\.delete\(\)/));
  });
});
