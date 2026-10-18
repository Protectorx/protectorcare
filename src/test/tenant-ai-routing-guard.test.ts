// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * CI GATE — bring-your-own-AI routing.
 *
 * The MCP module's whole promise is that a tenant who connects their own AI account stops paying us
 * for inference and starts paying their provider. That promise is only as good as the LAST function
 * someone wrote: one new edge function calling the platform key directly, and an operator is told
 * their key is in use while we quietly foot most of the bill.
 *
 * That is not hypothetical. It is exactly what happened — the module shipped with only generate-form
 * honouring the connection while receipts, provider invoices and price schedules all still went to
 * the platform key, and the settings page said otherwise. This gate exists so the fix cannot rot back.
 *
 * The rule: an edge function reaching an LLM does it through _shared/tenant-ai.ts (chatFor or
 * visionRead), never through chatCompletions directly and never by fetching a provider host itself.
 * The shared modules are where the provider logic is allowed to live.
 *
 * If you are adding a genuinely platform-owned AI call — one with no tenant to bill — add it to
 * PLATFORM_OWNED with a written reason. Being asked to justify it is the point.
 */

const FUNCTIONS_DIR = join(process.cwd(), "supabase", "functions");

/** Where provider dispatch is allowed to live. */
const SHARED_MODULES = ["_shared"];

/**
 * Functions that may reach an AI without a tenant connection. Each needs a reason that survives
 * the question "whose account should pay for this call?".
 */
const PLATFORM_OWNED: Record<string, string> = {
  // (empty — every AI call in the product currently belongs to a tenant)
};

/** Direct provider endpoints. Reaching these from a function bypasses the resolver entirely. */
const PROVIDER_HOSTS = [
  "api.anthropic.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
];

function edgeFunctions(): string[] {
  if (!existsSync(FUNCTIONS_DIR)) return [];
  return readdirSync(FUNCTIONS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !SHARED_MODULES.includes(e.name))
    .map((e) => e.name)
    .filter((name) => existsSync(join(FUNCTIONS_DIR, name, "index.ts")));
}

/**
 * Every .ts file of a function, not just index.ts: a grouped function (billing, accounting) keeps
 * its handlers in route modules next to an index.ts that only imports them (_shared/router.ts).
 */
function sourceFiles(fn: string, dir = join(FUNCTIONS_DIR, fn)): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) =>
      e.isDirectory() ? sourceFiles(fn, join(dir, e.name))
        : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
    );
}

function sourceOf(fn: string): string {
  return sourceFiles(fn).map((f) => readFileSync(f, "utf8")).join("\n");
}

/** Strip comments so a line *describing* the old behaviour doesn't trip the gate. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
}

describe("tenant AI routing", () => {
  const fns = edgeFunctions();

  it("finds the edge functions (guards against the gate silently testing nothing)", () => {
    expect(fns.length).toBeGreaterThan(20);
  });

  it("scans the route modules of grouped functions, not just their router index.ts", () => {
    const grouped = fns.filter((fn) =>
      /\bserveRoutes\s*\(/.test(readFileSync(join(FUNCTIONS_DIR, fn, "index.ts"), "utf8")));
    expect(grouped).toEqual(expect.arrayContaining(["accounting", "billing"]));
    for (const fn of grouped) expect(sourceFiles(fn).length, fn).toBeGreaterThan(1);
  });

  it("no edge function calls chatCompletions directly — use chatFor so the tenant's key is honoured", () => {
    const offenders = fns.filter((fn) => {
      if (PLATFORM_OWNED[fn]) return false;
      return /\bchatCompletions\s*\(/.test(code(sourceOf(fn)));
    });
    expect(
      offenders,
      `These call the platform AI adapter directly, so a tenant's own connection is ignored and we ` +
      `pay for their inference. Swap chatCompletions(body) for chatFor(serviceClient, tenantId, body), ` +
      `or add the function to PLATFORM_OWNED with a reason.`,
    ).toEqual([]);
  });

  it("no edge function fetches an AI provider directly", () => {
    const offenders: string[] = [];
    for (const fn of fns) {
      if (PLATFORM_OWNED[fn]) continue;
      const src = code(sourceOf(fn));
      const hit = PROVIDER_HOSTS.find((h) => src.includes(h));
      if (hit) offenders.push(`${fn} (${hit})`);
    }
    expect(
      offenders,
      `These reach a model provider without going through _shared/tenant-ai.ts, which bypasses the ` +
      `tenant's connection entirely. Use chatFor for text or visionRead for documents.`,
    ).toEqual([]);
  });

  it("every function that reads documents resolves the tenant connection first", () => {
    // visionRead's `conn` argument is what makes the read run on the tenant's account. Calling it
    // with a hardcoded null would type-check and quietly always use the platform key.
    const offenders = fns.filter((fn) => {
      const src = code(sourceOf(fn));
      if (!/\bvisionRead\s*\(/.test(src)) return false;
      return !/\bresolveTenantAi\s*\(/.test(src) || /visionRead\(\s*null/.test(src);
    });
    expect(
      offenders,
      `These call visionRead without resolving a tenant connection, so the read always lands on the ` +
      `platform key.`,
    ).toEqual([]);
  });

  it("the tenant credential is only ever resolved with a service-role client", () => {
    // get_ai_connection_secret is service_role-only and resolveTenantAi swallows the resulting
    // error, so resolving through an anon-scoped client fails SILENTLY to the platform key — the
    // precise bug found in agent-engine and sales-agent. Any function that resolves a connection
    // must therefore also construct a service-role client.
    const offenders = fns.filter((fn) => {
      const src = code(sourceOf(fn));
      if (!/\bresolveTenantAi\s*\(|\bchatFor\s*\(/.test(src)) return false;
      return !src.includes("SUPABASE_SERVICE_ROLE_KEY");
    });
    expect(
      offenders,
      `These resolve a tenant AI connection but never build a service-role client. ` +
      `get_ai_connection_secret is service_role-only, so the lookup fails silently and the call ` +
      `lands on the platform key with no error anywhere.`,
    ).toEqual([]);
  });
});
