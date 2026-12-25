// @vitest-environment node
// Board task SEC3: the production bundle check (scripts/bundle-check-lib.mjs, run by `npm run build`) catches source
// maps, secrets, unlisted VITE_ settings, console calls, debugger statements and private addresses; the source reads
// only public VITE_ settings; and the build config keeps source maps off and drops console output.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ALLOWED_VITE, jwtPayload, scanName, scanText, viteReads, wholeEnvUses } from "../../scripts/bundle-check-lib.mjs";

type Finding = { file: string; kind: string; detail: string };
// Loaded by a path TypeScript does not follow, so the app's type check does not take in the build tool's types.
const VITE_CONFIG = "../../vite.config";
type Asset = { type: string; fileName: string; source: string };
type BuildPlugin = { name?: string; generateBundle?: (options: unknown, bundle: Record<string, Asset>) => Promise<void> };
type ResolvedConfig = { build: { sourcemap?: unknown }; esbuild: { drop?: unknown }; plugins: (BuildPlugin | false)[] };
type ConfigFn = (env: { mode: string; command: string }) => ResolvedConfig | Promise<ResolvedConfig>;
// A production build needs the app's own address (board task CFG1; src/test/app-url-config.test.ts), so the config
// is called with one set.
const loadViteConfig = async (): Promise<ConfigFn> => {
  const config = (await import(/* @vite-ignore */ VITE_CONFIG) as { default: ConfigFn }).default;
  return async (env) => {
    const saved = process.env.VITE_APP_URL;
    process.env.VITE_APP_URL = "https://app.example.com";
    try {
      return await config(env);
    } finally {
      if (saved === undefined) delete process.env.VITE_APP_URL;
      else process.env.VITE_APP_URL = saved;
    }
  };
};
const kinds = (fs: Finding[]) => fs.map((f) => f.kind);
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: object) => `eyJ${"hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"}.${b64(payload)}.${"s".repeat(43)}`;
// Fake secrets, assembled here so this file holds none of them whole.
const FAKE = {
  stripe: "sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc",
  supabaseSecret: "sb_" + "secret_" + "N7x2Kq9pLm4Vb8Wc1Zr5Ty3",
  anthropic: "sk-" + "ant-" + "api03-" + "x".repeat(40),
  aws: "AKIA" + "IOSFODNN7EXAMPLE",
  google: "AIza" + "SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY",
  github: "ghp_" + "1234567890abcdefghijklmnopqrstuvwxyzAB",
  privateKey: "-----BEGIN " + "PRIVATE KEY-----",
};

describe("secrets in the bundle", () => {
  it.each(Object.entries(FAKE))("finds a %s", (_name, value) => {
    expect(kinds(scanText("assets/index.js", `const x="${value}";`)).some((k: string) => k.startsWith("secret:"))).toBe(true);
  });

  it("never prints a secret whole in its finding", () => {
    const [f] = scanText("assets/index.js", `const x="${FAKE.stripe}";`) as Finding[];
    expect(f.detail).not.toContain(FAKE.stripe);
  });

  it("allows the public anon key and refuses a service-role key or an unreadable token", () => {
    expect(scanText("assets/index.js", `k="${jwt({ role: "anon", iss: "supabase" })}"`)).toEqual([]);
    expect(kinds(scanText("assets/index.js", `k="${jwt({ role: "service_role" })}"`))).toEqual(["secret: JWT that is not the anon key"]);
    expect(kinds(scanText("assets/index.js", `k="eyJ${"a".repeat(20)}.eyJ${"!".repeat(0)}${"b".repeat(20)}.${"c".repeat(20)}"`))).toEqual(["secret: JWT that is not the anon key"]);
    expect(jwtPayload(jwt({ role: "anon" }))).toEqual({ role: "anon" });
  });

  it("leaves public settings alone", () => {
    const text = `a="https://abc.supabase.co";b="sb_publishable_xyz";c="pk_live_51Habc";d="https://k@o1.ingest.sentry.io/2";e="0x4AAAAAAA"`;
    expect(scanText("assets/index.js", text)).toEqual([]);
  });
});

describe("source maps, console, debugger, VITE_ names, private addresses", () => {
  it("finds a source map file and a sourceMappingURL in JS or CSS", () => {
    expect(kinds(scanName("assets/index-abc.js.map"))).toEqual(["source map file"]);
    expect(scanName("assets/index-abc.js")).toEqual([]);
    expect(kinds(scanText("assets/a.js", "x();\n//# sourceMappingURL=a.js.map"))).toEqual(["source map reference"]);
    expect(kinds(scanText("assets/a.css", "a{}/*# sourceMappingURL=a.css.map */"))).toEqual(["source map reference"]);
  });

  it("finds console calls and debugger statements in JS, including computed ones", () => {
    expect(kinds(scanText("assets/a.js", 'console.log("x");console.error(e);console["warn"](1);debugger;'))).toEqual([
      "console call", "console call", "console call", "debugger statement",
    ]);
    // a reference that is not a call (a library checking for console) is fine
    expect(scanText("assets/a.js", "typeof console<\"u\"&&console.warn.bind(console)")).toEqual([]);
    // only JS is checked for these: text that mentions them is fine
    expect(scanText("index.html", "<p>console.log(x)</p>")).toEqual([]);
    // a library's own debug switch on its global object is not a call on the global console
    expect(scanText("assets/a.js", "c&&mA(()=>{Mo.console[e](`[${e}]:`,...t)})")).toEqual([]);
  });

  it("checks the service worker for secrets but not for Workbox's own warnings", () => {
    expect(scanText("workbox-dcde9eb3.js", "console.warn(t)")).toEqual([]);
    expect(scanText("sw.js", "console.warn(t)")).toEqual([]);
    expect(kinds(scanText("workbox-dcde9eb3.js", `k="${FAKE.stripe}"`))).toEqual(["secret: Stripe secret or restricted key"]);
    expect(kinds(scanText("assets/sw-like.js", "console.warn(t)"))).toEqual(["console call"]);
  });

  it("allows only the public VITE_ settings by name", () => {
    expect(scanText("assets/a.js", 'n="VITE_SUPABASE_URL"')).toEqual([]);
    expect(kinds(scanText("assets/a.js", '{"VITE_OPENAI_KEY":"x"}'))).toEqual(["VITE_ setting that is not on the allowlist"]);
  });

  it("finds private network addresses", () => {
    for (const url of ["http://10.0.0.5:8080", "https://192.168.1.20", "http://172.20.3.4", "https://db.internal"]) {
      expect(kinds(scanText("assets/a.js", `u="${url}/x"`))).toEqual(["private network address"]);
    }
    expect(scanText("assets/a.js", 'u="https://prtcas.com.au/x";v="http://172.32.0.1"')).toEqual([]);
  });
});

describe("the source", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const files: [string, string][] = walk(join(process.cwd(), "src"))
    .filter((p) => /\.(?:ts|tsx|js|jsx|mjs)$/.test(p) && !p.split(sep).includes("test") && !/\.test\.[jt]sx?$/.test(p))
    .map((p) => [relative(process.cwd(), p).split(sep).join("/"), readFileSync(p, "utf8")]);

  it("reads only VITE_ settings that are public by design", () => {
    const read = [...(viteReads(files) as Map<string, Set<string>>).keys()];
    expect(read.length).toBeGreaterThan(0);
    for (const name of read) expect(ALLOWED_VITE.has(name), name).toBe(true);
  });

  it("never uses import.meta.env whole (which would inline every VITE_ value)", () => {
    expect(wholeEnvUses(files)).toEqual([]);
    expect(wholeEnvUses([["x.ts", "const e = import.meta.env; f({...import.meta.env}); g(import.meta.env[k])"]])).toHaveLength(3);
    expect(wholeEnvUses([["x.ts", "import.meta.env.PROD && import.meta.env.VITE_APP_URL"]])).toEqual([]);
    // `?.` and a cast also make Vite inline an env object (found in HeroSection.tsx and form-feedback.ts)
    expect(wholeEnvUses([["x.ts", "import.meta.env?.DEV"]])).toHaveLength(1);
    expect(wholeEnvUses([["x.ts", "(import.meta as any).env?.VITE_CALENDLY_URL"]])).toHaveLength(1);
  });

  it("calls no AI provider directly from the browser", () => {
    const direct = /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|openrouter\.ai\/api|api\.groq\.com|api-inference\.huggingface/;
    expect(files.filter(([, text]) => direct.test(text)).map(([name]) => name)).toEqual([]);
  });

  it("runs the bundle check as part of the production build", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    expect(pkg.scripts.build).toBe("vite build && node scripts/check-bundle.mjs");
  });
});

describe("the build config", () => {
  it("keeps source maps off and drops console output in a production build only", async () => {
    const config = await loadViteConfig();
    const prod = await config({ mode: "production", command: "build" });
    expect(prod.build.sourcemap).toBe(false);
    expect(prod.esbuild.drop).toEqual(["console", "debugger"]);
    expect(prod.plugins.flat().some((p) => p && p.name === "strip-copied-script-debug")).toBe(true);
    const dev = await config({ mode: "development", command: "serve" });
    expect(dev.esbuild.drop).toBeUndefined();
  });
});

describe("copied script assets", () => {
  it("lose their console calls and source map comment in a production build", async () => {
    const config = await loadViteConfig();
    const prod = await config({ mode: "production", command: "build" });
    const plugin = prod.plugins.flat().find((p): p is BuildPlugin => !!p && p.name === "strip-copied-script-debug")!;
    const bundle: Record<string, Asset> = {
      "assets/pdf.worker-x.mjs": { type: "asset", fileName: "assets/pdf.worker-x.mjs", source: 'export function f(){console.warn("w");return 1}\n//# sourceMappingURL=pdf.worker.mjs.map\n' },
      "assets/style.css": { type: "asset", fileName: "assets/style.css", source: "a{}" },
    };
    await plugin.generateBundle!({}, bundle);
    const worker = bundle["assets/pdf.worker-x.mjs"].source;
    expect(worker).not.toMatch(/console|sourceMappingURL/);
    expect(worker).toMatch(/export function f/);
    expect(bundle["assets/style.css"].source).toBe("a{}");
    expect(scanText("assets/pdf.worker-x.mjs", worker)).toEqual([]);
  });
});
