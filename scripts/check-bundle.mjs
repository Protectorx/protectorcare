#!/usr/bin/env node
// Run after `vite build` (npm run build does): fails when the production bundle in dist/ carries a source map, a
// secret, a VITE_ setting that is not on the public allowlist, a console call, a debugger statement or a private
// network address, or when the source reads a VITE_ setting that is not on the allowlist or uses import.meta.env
// whole. The rules are in scripts/bundle-check-lib.mjs (board task SEC3).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ALLOWED_VITE, scanName, scanText, viteReads, wholeEnvUses } from "./bundle-check-lib.mjs";
import { serviceWorkerBypassFindings } from "./service-worker-paths.mjs";

const root = process.cwd();
const dist = join(root, process.argv[2] ?? "dist");
const TEXT = /\.(?:js|mjs|css|html|json|webmanifest|txt|xml|svg)$/i;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

let distFiles;
try {
  distFiles = walk(dist);
} catch {
  console.error(`check-bundle: no build output at ${dist}; run vite build first.`);
  process.exit(2);
}

const findings = [];
for (const path of distFiles) {
  const name = relative(dist, path).split(sep).join("/");
  findings.push(...scanName(name));
  if (TEXT.test(name)) findings.push(...scanText(name, readFileSync(path, "utf8")));
}

// Source configuration alone is not enough: prove the generated navigation
// route contains every API denylist expression before shipping the worker.
let swText;
try {
  swText = readFileSync(join(dist, "sw.js"), "utf8");
} catch {
  findings.push({ file: "sw.js", kind: "service worker missing", detail: "run the production VitePWA build" });
}
if (swText !== undefined) {
  for (const pattern of serviceWorkerBypassFindings(swText)) {
    findings.push({ file: "sw.js", kind: "service-worker API navigation bypass missing", detail: pattern });
  }
}

const srcFiles = walk(join(root, "src"))
  .filter((p) => /\.(?:ts|tsx|js|jsx|mjs)$/.test(p) && !p.split(sep).includes("test") && !/\.test\.[jt]sx?$/.test(p))
  .map((p) => [relative(root, p).split(sep).join("/"), readFileSync(p, "utf8")]);
for (const [name, files] of viteReads(srcFiles)) {
  if (!ALLOWED_VITE.has(name)) findings.push({ file: [...files].join(", "), kind: "source reads a VITE_ setting that is not on the allowlist", detail: name });
}
for (const use of wholeEnvUses(srcFiles)) {
  findings.push({ file: use.file, kind: "import.meta.env used whole (would inline every VITE_ value)", detail: `at ${use.index}` });
}

if (findings.length > 0) {
  console.error(`check-bundle: ${findings.length} problem(s) in the production build:`);
  for (const f of findings.slice(0, 50)) console.error(`  ${f.kind} — ${f.file} ${f.detail}`);
  if (findings.length > 50) console.error(`  … and ${findings.length - 50} more`);
  process.exit(1);
}
console.log(`check-bundle: ${distFiles.length} files in ${relative(root, dist) || "."} checked; no source maps, secrets, unlisted VITE_ settings, console calls, private addresses or missing API navigation bypasses.`);
