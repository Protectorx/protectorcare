import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, inventory, packageFor } from "./deps.mjs";

test("finds static, dynamic and reference-type dependencies once per occurrence", async () => {
  const root = await mkdtemp(join(tmpdir(), "pc-deno-inventory-"));
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "a.ts"), `import x from "npm:zod@4.6.7";\nexport * from 'https://esm.sh/aws4fetch@1.0.20';\nconst x = import("https://esm.sh/xlsx@0.18.5");`);
  await writeFile(join(root, "nested", "b.tsx"), `/// <reference types="npm:@types/react@18.3.1" />\nimport "npm:react@18.3.1";`);
  const rows = await inventory(root);
  assert.deepEqual(rows.map((r) => r.specifier).sort(), [
    "https://esm.sh/aws4fetch@1.0.20",
    "https://esm.sh/xlsx@0.18.5",
    "npm:@types/react@18.3.1",
    "npm:react@18.3.1",
    "npm:zod@4.6.7",
  ]);
});

test("parses scoped packages, ranges and subpaths", () => {
  assert.deepEqual(packageFor("npm:@supabase/supabase-js@2"), { name: "@supabase/supabase-js", range: "2", subpath: "" });
  assert.deepEqual(packageFor("https://esm.sh/@supabase/auth-js@2.98.0/denonext/auth-js.mjs"), {
    name: "@supabase/auth-js", range: "2.98.0", subpath: "denonext/auth-js.mjs",
  });
  assert.equal(packageFor("https://deno.land/x/djwt@v3.0.2/mod.ts"), null);
});

test("check rejects an unlocked URL and an unversioned deno.land/x module", async () => {
  const root = await mkdtemp(join(tmpdir(), "pc-deno-check-"));
  await writeFile(join(root, "index.ts"), `import "https://deno.land/x/oak/mod.ts";\nimport "https://esm.sh/react@18.3.1";`);
  const lock = join(root, "deno.lock");
  await writeFile(lock, JSON.stringify({ version: 5, remote: {}, redirects: {}, specifiers: {} }));
  const result = await check(root, lock);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors.join("\n"), /exact version/);
  assert.match(result.errors.join("\n"), /absent from the frozen lock/);
});

test("check accepts a redirected URL and an npm wildcard recorded by Deno", async () => {
  const root = await mkdtemp(join(tmpdir(), "pc-deno-check-"));
  await writeFile(join(root, "index.ts"), `import "https://esm.sh/@supabase/supabase-js@2";\nimport "npm:@lovable.dev/email-js";`);
  const lock = join(root, "deno.lock");
  await writeFile(lock, JSON.stringify({
    version: 5,
    remote: {},
    redirects: { "https://esm.sh/@supabase/supabase-js@2": "https://esm.sh/@supabase/supabase-js@2.121.0" },
    specifiers: { "npm:@lovable.dev/email-js@*": "0.21.0" },
  }));
  assert.deepEqual((await check(root, lock)).errors, []);
});
