// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * CI GATE — zod in edge functions.
 *
 * GHSA-mrhx-c7xc-m3w5 (high): zod < 4.6.6 can exhaust memory while validating an oversized
 * constrained collection. Request-body validation in an edge function is exactly where an attacker
 * gets to choose the size of that collection.
 *
 * audit-ci only sees the npm tree. Deno edge functions pin their own zod through an `npm:` / esm.sh
 * / deno.land specifier, outside package-lock.json, so a vulnerable pin there is invisible to the
 * Dependency audit job. That is not hypothetical: compliance-business-profile kept npm:zod@3.23.8
 * after the app itself moved to zod 4. This gate closes that blind spot for zod.
 */

const FUNCTIONS_DIR = join(process.cwd(), "supabase", "functions");

/** First release outside the advisory's affected range. */
const MIN_ZOD: [number, number, number] = [4, 6, 6];

/** Every .ts / .json file under supabase/functions, _shared and import maps included. */
function files(dir = FUNCTIONS_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name))
        : /\.(ts|tsx|json)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
}

/**
 * Every zod module specifier in a source text, with the version it pins (null when unpinned).
 * Covers npm:zod, esm.sh/zod, deno.land/x/zod and jsr:@zod/zod, with or without a subpath.
 */
function zodSpecifiers(src: string): { spec: string; version: string | null }[] {
  const re = /["'`]((?:npm:|jsr:@zod\/|https?:\/\/(?:esm\.sh|cdn\.jsdelivr\.net\/npm|deno\.land\/x)\/)zod(?:@([^/"'`]+))?(?:\/[^"'`]*)?)["'`]/g;
  return [...src.matchAll(re)].map((m) => ({ spec: m[1], version: m[2] ?? null }));
}

/** True when a pinned version (an exact or ^/~ range, deno.land's "v" prefix allowed) is safe. */
function isSafeZod(version: string | null): boolean {
  if (!version) return false; // unpinned: resolves to whatever is latest at deploy time
  const m = version.match(/^[\^~]?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
  for (let i = 0; i < 3; i++) if (v[i] !== MIN_ZOD[i]) return v[i] > MIN_ZOD[i];
  return true;
}

describe("edge-function zod version", () => {
  it("recognises every specifier form (guards against the gate silently matching nothing)", () => {
    const src = [
      `import { z } from 'npm:zod@3.23.8';`,
      `import { z } from "https://esm.sh/zod@3.22.4";`,
      `import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";`,
      `import { z } from "npm:zod@4.6.7/mini";`,
      `import { z } from "jsr:@zod/zod@4.6.7";`,
      `import { z } from "npm:zod";`,
      `import { createClient } from "npm:@supabase/supabase-js@2";`,
    ].join("\n");
    expect(zodSpecifiers(src).map((s) => s.version)).toEqual(
      ["3.23.8", "3.22.4", "v3.22.4", "4.6.7", "4.6.7", null],
    );
  });

  it("treats only >= 4.6.6 as safe", () => {
    expect(["4.6.6", "4.6.7", "^4.6.6", "4.7.0", "v4.6.6", "5"].every(isSafeZod)).toBe(true);
    expect(["3.25.76", "3.23.8", "4.6.5", "~4.6.5", "4", "v3.22.4", null].some(isSafeZod)).toBe(false);
  });

  it("no edge function pins zod < 4.6.6 (GHSA-mrhx-c7xc-m3w5)", () => {
    const offenders: string[] = [];
    for (const f of files()) {
      for (const s of zodSpecifiers(readFileSync(f, "utf8"))) {
        if (!isSafeZod(s.version)) offenders.push(`${relative(FUNCTIONS_DIR, f)}: ${s.spec}`);
      }
    }
    expect(
      offenders,
      `These pin a zod that is vulnerable to GHSA-mrhx-c7xc-m3w5 (memory exhaustion on oversized ` +
      `collections), or leave it unpinned. Pin npm:zod@4.6.7 or later — audit-ci cannot see edge ` +
      `function dependencies, so this is the only check that will.`,
    ).toEqual([]);
  });
});
