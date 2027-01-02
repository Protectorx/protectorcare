import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])((?:https:|npm:|jsr:)[^"']+)\1/g;
const REFERENCE = /\breference\s+types\s*=\s*(["'])(npm:[^"']+)\1/g;
const ALLOWED_HOSTS = new Set(["esm.sh", "deno.land"]);

export async function sourceFiles(root) {
  const out = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(?:ts|tsx|mts)$/.test(entry.name)) out.push(path);
    }
  };
  await walk(root);
  return out.sort();
}

export async function inventory(root) {
  const rows = [];
  for (const file of await sourceFiles(root)) {
    const text = await readFile(file, "utf8");
    for (const regex of [IMPORT, REFERENCE]) {
      regex.lastIndex = 0;
      for (const match of text.matchAll(regex)) rows.push({ file: relative(root, file).replaceAll("\\", "/"), specifier: match[2] });
    }
  }
  return rows.sort((a, b) => a.specifier.localeCompare(b.specifier) || a.file.localeCompare(b.file));
}

export function packageFor(specifier) {
  if (specifier.startsWith("npm:")) return parseNpm(specifier.slice(4));
  if (specifier.startsWith("https://esm.sh/")) return parseNpm(specifier.slice("https://esm.sh/".length).split(/[?#]/)[0]);
  return null;
}

function parseNpm(value) {
  const match = value.match(/^(@?[^@/]+(?:\/[^@/]+)?)(?:@([^/]+))?(?:\/(.*))?$/);
  if (!match) return null;
  const [, name, range = "*", subpath] = match;
  return { name, range, subpath: subpath || "" };
}

export async function check(root, lockPath) {
  const rows = await inventory(root);
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  const errors = [];
  for (const row of rows) {
    const { specifier, file } = row;
    if (specifier.startsWith("https:")) {
      const url = new URL(specifier);
      if (!ALLOWED_HOSTS.has(url.hostname)) errors.push(`${file}: remote host ${url.hostname} is not allowlisted`);
      if (url.hostname === "deno.land" && url.pathname.startsWith("/x/") && !url.pathname.split("/")[2]?.includes("@")) errors.push(`${file}: deno.land/x module must carry an exact version: ${specifier}`);
      if (!Object.hasOwn(lock.remote ?? {}, specifier) && !Object.hasOwn(lock.redirects ?? {}, specifier)) errors.push(`${file}: remote specifier is absent from the frozen lock: ${specifier}`);
    } else if (specifier.startsWith("npm:")) {
      const pkg = packageFor(specifier);
      const expected = `npm:${pkg?.name}@${pkg?.range || "*"}`;
      if (!Object.hasOwn(lock.specifiers ?? {}, expected)) errors.push(`${file}: npm specifier is absent from the frozen lock: ${expected}`);
    } else if (!specifier.startsWith("jsr:")) errors.push(`${file}: unsupported dependency protocol: ${specifier}`);
  }
  return { rows, errors };
}

async function latest(name) {
  const response = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}/latest`, { headers: { accept: "application/json", "user-agent": "protectorcare-deno-dependency-update" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`npm registry ${response.status} for ${name}`);
  const body = await response.json();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(body.version)) throw new Error(`invalid latest version for ${name}`);
  return body.version;
}

export async function updates(root, write = false) {
  const rows = await inventory(root);
  const specs = [...new Set(rows.map((r) => r.specifier))];
  const packages = new Map();
  for (const specifier of specs) {
    const pkg = packageFor(specifier);
    if (pkg && !packages.has(pkg.name)) packages.set(pkg.name, await latest(pkg.name));
  }
  const changes = [];
  for (const file of await sourceFiles(root)) {
    let text = await readFile(file, "utf8");
    const before = text;
    for (const specifier of specs) {
      const pkg = packageFor(specifier);
      if (!pkg || pkg.range === packages.get(pkg.name)) continue;
      const replacement = specifier.startsWith("npm:")
        ? `npm:${pkg.name}@${packages.get(pkg.name)}${pkg.subpath ? `/${pkg.subpath}` : ""}`
        : `https://esm.sh/${pkg.name}@${packages.get(pkg.name)}${pkg.subpath ? `/${pkg.subpath}` : ""}`;
      text = text.replaceAll(`"${specifier}"`, `"${replacement}"`).replaceAll(`'${specifier}'`, `'${replacement}'`);
      if (text !== before) changes.push({ file: relative(root, file), from: specifier, to: replacement });
    }
    if (write && text !== before) await writeFile(file, text);
  }
  return changes;
}

async function main() {
  const args = process.argv.slice(2);
  const root = resolve(process.env.DENO_SOURCE_ROOT ?? "supabase/functions");
  if (args[0] === "check") {
    const result = await check(root, resolve(process.env.DENO_LOCK ?? "supabase/deno.lock"));
    console.log(JSON.stringify({ dependencies: [...new Set(result.rows.map((r) => r.specifier))].sort(), errors: result.errors }, null, 2));
    if (result.errors.length) process.exitCode = 1;
    return;
  }
  if (args[0] === "update") {
    console.log(JSON.stringify({ changes: await updates(root, args.includes("--write")) }, null, 2));
    return;
  }
  throw new Error("usage: node scripts/deno/deps.mjs check | update [--write]");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
