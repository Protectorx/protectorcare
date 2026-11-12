#!/usr/bin/env node
// Builds the in-app help guides from the platform documentation (docs/platform/README.md).
//
//   npm run docs:guides                      every folder
//   npm run docs:guides -- staff-admin/setup one folder (folder path or key: staff-admin-setup)
//   npm run docs:guides -- --check           write nothing; exit 1 if a generated file is out of date
//
// A task becomes a guide when it has a ```help-guide block. The block holds only metadata; the
// guide's words come from the task's own sections (title, What it's for, Before you start, Steps,
// What you see after, If something goes wrong, Not available), so the guide and the documentation
// cannot drift apart. For each folder it writes:
//
//   src/lib/help/generated/<key>.ts         export const REVISION; export const GUIDES: HelpGuide[]
//   src/lib/help/generated/<key>.lock.json  { "<id>": { "version": n, "hash": "…" } }
//
// Rules: a guide whose text changed (hash) must have a higher version than the lock records, or
// nothing is written; REVISION goes up by one whenever the folder's set of ids changes, so the
// library version (guides.ts base + Σ REVISION) only ever goes up. Output is deterministic: the same
// docs always give byte-identical files.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  FOLDER_KEYS,
  byCodeUnit,
  calloutsOf,
  codeSpans,
  boldSpans,
  createSourceReader,
  findInSources,
  firstSentence,
  folderOf,
  helpGuideBlock,
  listFiles,
  listItems,
  listPages,
  normaliseNewlines,
  paragraphsOf,
  parsePage,
  plain,
  quotedSpans,
  splitStepArrow,
  stripGapCitations,
  structureProblems,
  tableOf,
} from "./parse-docs.mjs";

export const GENERATED_DIR = "src/lib/help/generated";
export const DOCS_DIR = "docs/platform";

const ID_RE = /^[a-z0-9][a-z0-9-]{1,79}$/;
const BLOCK_KEYS = [
  "id", "version", "kind", "keywords", "roles", "personas", "entitySection", "entityCap", "prtcasOnly",
  "modules", "surface", "route", "lead", "when", "steps", "checks",
];

/**
 * The lock hash of a guide: its reader-facing text (title, summary, when, steps, notes, errors, lead).
 * Exported so the lock test can recompute it from a generated guide alone.
 */
export function guideHash(g) {
  const canon = JSON.stringify([
    g.title,
    g.summary,
    g.when ?? [],
    g.steps.map((s) => [s.text, s.route ?? null]),
    g.notes ?? [],
    (g.errors ?? []).map((e) => [e.message, e.meaning, e.fix]),
    g.lead ?? null,
  ]);
  return createHash("sha256").update(canon, "utf8").digest("hex").slice(0, 16);
}

const guideText = (md) => stripGapCitations(plain(md));
const sectionEntries = (task, name) => (task.sections.get(name)?.entries ?? []).filter((e) => !e.fenced);
const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Build the guides of one page. Returns { guides, errors }; errors are "path:line: message".
 * `read(relPath)` returns a repository file's text (or null); it is used to pin labels to sources.
 */
export function buildPageGuides(page, read) {
  const guides = [];
  const errors = [];
  const fail = (line, msg) => errors.push(`${DOCS_DIR}/${page.path}:${line}: ${msg}`);
  const tasks = page.tasks.filter((t) => t.sections.has("Help guide"));
  if (tasks.length === 0) return { guides, errors };

  for (const p of structureProblems(page)) fail(p.line, p.message);
  if (errors.length) return { guides, errors };
  const sources = isStringList(page.frontMatter?.sources) ? page.frontMatter.sources : [];

  for (const task of tasks) {
    const where = `task "${task.title}"`;
    const block = helpGuideBlock(task);
    const b = block.data ?? {};
    const line = block.line;
    const before = errors.length;
    for (const k of Object.keys(b)) if (!BLOCK_KEYS.includes(k)) fail(line, `${where}: unknown help-guide key "${k}"`);

    const id = b.id;
    if (typeof id !== "string" || !ID_RE.test(id)) fail(line, `${where}: id must match ${ID_RE}`);
    const version = Number(b.version);
    if (!Number.isInteger(version) || version < 1 || String(version) !== String(b.version)) fail(line, `${where}: version is a whole number ≥ 1`);
    const kind = b.kind ?? "task";
    if (kind !== "task" && kind !== "explainer") fail(line, `${where}: kind is task or explainer`);
    if (!isStringList(b.keywords) || b.keywords.length === 0 || b.keywords.length > 20 || b.keywords.some((k) => !k.trim() || k.length > 40)) {
      fail(line, `${where}: keywords is a list of 1–20 search words, each at most 40 characters`);
    }
    for (const k of ["roles", "personas", "modules", "when", "steps"]) {
      if (b[k] != null && !isStringList(b[k])) fail(line, `${where}: ${k} is a list of strings (quote items that contain ": ")`);
    }
    const roles = b.roles ?? [];
    const personas = b.personas ?? undefined;
    if (roles.length + (personas?.length ?? 0) === 0) fail(line, `${where}: give roles (staff guides) or personas (portal guides)`);
    if (b.entityCap != null && b.entityCap !== "pmAdmin" && b.entityCap !== "owner") fail(line, `${where}: entityCap is pmAdmin or owner`);
    if (b.prtcasOnly != null && b.prtcasOnly !== "true" && b.prtcasOnly !== "false") fail(line, `${where}: prtcasOnly is true or false`);
    if (b.surface !== "desktop" && b.surface !== "mobile") fail(line, `${where}: surface is desktop or mobile`);
    if (typeof b.route !== "string" || !b.route.startsWith("/")) fail(line, `${where}: route is the page the task happens on, e.g. /settings?tab=security`);
    if (b.lead != null && typeof b.lead !== "string") fail(line, `${where}: lead is one line of text`);
    if (b.checks != null && !(Array.isArray(b.checks) && b.checks.every((c) => c && typeof c === "object" && typeof c.file === "string" && typeof c.text === "string" && Object.keys(c).length === 2))) {
      fail(line, `${where}: checks is a list of { file, text }`);
    }
    if (errors.length > before) continue;

    const checks = [];
    const seen = new Set();
    const addCheck = (file, text) => {
      const key = `${file}\u0000${text}`;
      if (!seen.has(key)) {
        seen.add(key);
        checks.push({ file, text });
      }
    };
    const pin = (text, ln, what) => {
      const hit = findInSources(text, sources, read);
      if (!hit) fail(ln, `${where}: ${what} "${text}" is not in any of the page's sources`);
      else for (const raw of hit.raws) addCheck(hit.file, raw);
    };
    const pinLabels = (md, ln) => {
      for (const s of boldSpans(md)) pin(s.text, ln, "label");
    };

    // Summary and title.
    const intro = paragraphsOf(sectionEntries(task, "What it's for"));
    const summary = intro.length ? firstSentence(guideText(intro[0].text)) : "";
    if (summary.length <= 10 || summary.length > 160) fail(task.line, `${where}: the first sentence of "What it's for" is the guide summary: 11–160 characters (now ${summary.length})`);
    if (task.title.length <= 5 || task.title.length > 120) fail(task.line, `${where}: the task heading is the guide title: 6–120 characters`);

    // Before you start → when[].
    let when;
    if (b.when) {
      when = b.when.map(guideText);
      for (const w of b.when) pinLabels(w, line);
    } else {
      const items = listItems(sectionEntries(task, "Before you start")).slice(0, 3);
      when = items.map((i) => guideText(i.text));
      for (const i of items) pinLabels(i.text, i.line);
    }

    // Steps.
    let steps;
    if (kind === "explainer") {
      steps = intro.map((p) => ({ text: guideText(p.text) }));
      for (const p of intro) pinLabels(p.text, p.line);
      if (steps.length === 0) fail(task.line, `${where}: an explainer needs at least one paragraph in "What it's for"`);
    } else {
      const raw = b.steps ? b.steps.map((s) => ({ text: s, line })) : listItems(sectionEntries(task, "Steps"));
      steps = raw.map((s) => {
        const { text, route } = splitStepArrow(s.text);
        pinLabels(text, s.line);
        return route ? { text: guideText(text), route } : { text: guideText(text) };
      });
      if (steps.length < 2) fail(task.line, `${where}: a guide has at least 2 steps`);
      for (const s of steps) if (s.text.length <= 5) fail(task.line, `${where}: step "${s.text}" is too short`);
    }

    // What you see after (first 3) + Not available → notes[].
    const notes = [];
    for (const item of listItems(sectionEntries(task, "What you see after")).slice(0, 3)) {
      notes.push(guideText(item.text));
      pinLabels(item.text, item.line);
      for (const q of quotedSpans(item.text)) pin(q.text, item.line, "message");
    }
    for (const c of calloutsOf(task)) {
      notes.push(guideText(c.text));
      pinLabels(c.text, c.line);
      for (const q of quotedSpans(c.text)) pin(q.text, c.line, "message");
    }

    // If something goes wrong → errors[].
    const errs = [];
    const table = tableOf(sectionEntries(task, "If something goes wrong"));
    for (const row of table?.rows ?? []) {
      const [seeMd = "", meaningMd = "", fixMd = ""] = row.cells;
      const quotes = quotedSpans(seeMd);
      const codes = codeSpans(seeMd);
      const whole = seeMd.trim();
      const single = (quotes.length === 1 && whole === `"${quotes[0].text}"`) || (quotes.length === 1 && whole === `“${quotes[0].text}”`);
      const message = single ? quotes[0].text : codes.length === 1 && whole === `\`${codes[0].text}\`` ? codes[0].text : guideText(seeMd);
      for (const q of quotes) pin(q.text, row.line, "message");
      for (const c of codes) pin(c.text, row.line, "message");
      pinLabels(meaningMd, row.line);
      pinLabels(fixMd, row.line);
      errs.push({ message, meaning: guideText(meaningMd), fix: guideText(fixMd) });
    }

    // Extra checks from the block.
    for (const c of b.checks ?? []) {
      const content = read(c.file);
      if (content == null) fail(line, `${where}: check file ${c.file} does not exist`);
      else if (!content.includes(c.text)) fail(line, `${where}: check text "${c.text}" is not in ${c.file}`);
      else addCheck(c.file, c.text);
    }
    if (checks.length === 0) fail(line, `${where}: nothing to check — bold the UI labels the steps use, or add checks:`);

    const g = { id, version, title: task.title, summary };
    if (kind === "explainer") g.kind = "explainer";
    g.keywords = b.keywords;
    g.roles = roles;
    if (personas) g.personas = personas;
    if (b.entitySection != null) g.entitySection = b.entitySection;
    if (b.entityCap != null) g.entityCap = b.entityCap;
    if (b.prtcasOnly === "true") g.prtcasOnly = true;
    g.modules = b.modules ?? [];
    g.surface = b.surface;
    g.route = b.route;
    if (b.lead) g.lead = b.lead;
    if (when.length) g.when = when;
    g.steps = steps;
    if (notes.length) g.notes = notes;
    if (errs.length) g.errors = errs;
    g.doc = `${DOCS_DIR}/${page.path}#${task.slug}`;
    g.checks = checks;
    if (errors.length === before) guides.push(g);
  }
  return { guides, errors };
}

/** The REVISION recorded in a generated file, or null. */
export function revisionOf(ts) {
  const m = ts ? ts.match(/^export const REVISION = (\d+);$/m) : null;
  return m ? Number(m[1]) : null;
}

export function renderGuidesTs(folder, revision, guides) {
  return [
    `// GENERATED FILE — do not edit. Built from ${DOCS_DIR}/${folder}/*.md by scripts/docs/build-guides.mjs.`,
    `// Change the documentation, then run: npm run docs:guides -- ${folder}`,
    `import type { HelpGuide } from "../guide-types";`,
    ``,
    `/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */`,
    `export const REVISION = ${revision};`,
    ``,
    `export const GUIDES: HelpGuide[] = ${JSON.stringify(guides, null, 2)};`,
    ``,
  ].join("\n");
}

export function renderLock(guides) {
  const lock = {};
  for (const g of [...guides].sort((a, b) => byCodeUnit(a.id, b.id))) lock[g.id] = { version: g.version, hash: guideHash(g) };
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/**
 * Generate one folder in memory.
 *   pages:        [{ path, text }]  (path relative to docs/platform)
 *   previousTs:   the committed <key>.ts, or null
 *   previousLock: the committed <key>.lock.json text, or null
 *   read:         repository file reader
 * Returns { key, folder, ts, lock, guides, revision, errors }. ts/lock are null when the folder has
 * no guides and never had a generated file; on errors nothing should be written.
 */
export function generateFolder({ folder, pages, previousTs = null, previousLock = null, read }) {
  const key = FOLDER_KEYS[folder];
  const errors = [];
  if (!key) return { key: null, folder, ts: null, lock: null, guides: [], revision: 0, errors: [`no generated file for folder "${folder}"`] };
  const guides = [];
  for (const p of [...pages].sort((a, b) => byCodeUnit(a.path, b.path))) {
    const r = buildPageGuides(parsePage(normaliseNewlines(p.text), p.path), read);
    guides.push(...r.guides);
    errors.push(...r.errors);
  }
  const ids = new Set();
  for (const g of guides) {
    if (ids.has(g.id)) errors.push(`${g.doc}: guide id "${g.id}" is used twice in ${folder}`);
    ids.add(g.id);
  }
  let locked = {};
  if (previousLock != null) {
    try {
      locked = JSON.parse(previousLock);
      if (!locked || typeof locked !== "object" || Array.isArray(locked)) throw new Error("not an object");
    } catch (e) {
      errors.push(`${GENERATED_DIR}/${key}.lock.json is not valid JSON (${e.message}); restore it from git`);
      locked = {};
    }
  }
  for (const g of guides) {
    const was = locked[g.id];
    if (!was) continue;
    if (g.version < was.version) errors.push(`${g.doc}: guide "${g.id}" version ${g.version} is lower than the locked version ${was.version}; versions only go up`);
    else if (guideHash(g) !== was.hash && g.version <= was.version) {
      errors.push(`${g.doc}: guide "${g.id}" changed but its version is still ${g.version}; set version: ${was.version + 1} in its help-guide block`);
    }
  }
  const prevRevision = revisionOf(previousTs) ?? 0;
  const lockedIds = Object.keys(locked).sort(byCodeUnit);
  const newIds = [...ids].sort(byCodeUnit);
  const idsChanged = lockedIds.join("\n") !== newIds.join("\n");
  let revision = idsChanged ? prevRevision + 1 : prevRevision;
  if (guides.length && revision < 1) revision = 1;
  if (errors.length) return { key, folder, ts: null, lock: null, guides, revision, errors };
  if (guides.length === 0 && previousTs == null) return { key, folder, ts: null, lock: null, guides, revision: 0, errors };
  return { key, folder, ts: renderGuidesTs(folder, revision, guides), lock: renderLock(guides), guides, revision, errors };
}

/** Folder argument → folder ("staff-admin-setup", "staff-admin/setup/", "docs/platform/worker" …). */
export function resolveFolder(arg) {
  const a = String(arg).replace(/\\/g, "/").replace(/^\.?\/?(docs\/platform\/)?/, "").replace(/\/+$/, "");
  if (FOLDER_KEYS[a]) return a;
  const byKey = Object.entries(FOLDER_KEYS).find(([, k]) => k === a);
  return byKey ? byKey[0] : null;
}

/**
 * Generate every folder (or `only`) from disk, in memory. Returns per folder the generated text and
 * the text currently on disk: [{ key, folder, ts, lock, onDiskTs, onDiskLock, errors, revision, guides }].
 */
export function generateAll({ repoRoot, docsDir = resolve(repoRoot, DOCS_DIR), outDir = resolve(repoRoot, GENERATED_DIR), only = null }) {
  const read = createSourceReader(repoRoot);
  const pages = listPages(docsDir);
  const readIf = (p) => (existsSync(p) ? normaliseNewlines(readFileSync(p, "utf8")) : null);
  const results = [];
  for (const folder of Object.keys(FOLDER_KEYS)) {
    if (only && !only.includes(folder)) continue;
    const key = FOLDER_KEYS[folder];
    const mine = pages.filter((p) => folderOf(p) === folder).map((path) => ({ path, text: readFileSync(resolve(docsDir, path), "utf8") }));
    const onDiskTs = readIf(resolve(outDir, `${key}.ts`));
    const onDiskLock = readIf(resolve(outDir, `${key}.lock.json`));
    const r = generateFolder({ folder, pages: mine, previousTs: onDiskTs, previousLock: onDiskLock, read });
    results.push({ ...r, onDiskTs, onDiskLock });
  }
  return results;
}

/** Files in the generated directory the generator does not own (no matching folder key). */
export function strayGeneratedFiles(outDir) {
  const keys = new Set(Object.values(FOLDER_KEYS));
  return listFiles(outDir).filter((f) => {
    if (f === ".gitkeep") return false;
    const m = f.match(/^([^/]+?)(\.lock\.json|\.ts)$/);
    return !m || !keys.has(m[1]);
  });
}

function main(argv) {
  const args = argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i === -1) return null;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(opt("--repo") ?? resolve(here, "../.."));
  const docsDir = resolve(repoRoot, opt("--docs") ?? DOCS_DIR);
  const outDir = resolve(repoRoot, opt("--out") ?? GENERATED_DIR);
  const check = args.includes("--check");
  const folderArgs = args.filter((a) => !a.startsWith("--"));
  const only = [];
  for (const a of folderArgs) {
    const f = resolveFolder(a);
    if (!f) {
      console.error(`Unknown folder "${a}". Folders: ${Object.keys(FOLDER_KEYS).join(", ")}`);
      return 2;
    }
    only.push(f);
  }
  let status = 0;
  const results = generateAll({ repoRoot, docsDir, outDir, only: only.length ? only : null });
  if (results.every((r) => r.ts == null && r.errors.length === 0)) {
    console.log("No guides to generate: no page in these folders has a help-guide block yet.");
  }
  for (const r of results) {
    if (r.errors.length) {
      status = 1;
      console.error(`✗ ${r.folder}: not written`);
      for (const e of r.errors) console.error(`  ${e}`);
      continue;
    }
    if (r.ts == null) continue;
    const same = r.ts === r.onDiskTs && r.lock === r.onDiskLock;
    const label = `${r.folder}: ${r.guides.length} guide${r.guides.length === 1 ? "" : "s"}, REVISION ${r.revision}`;
    if (check) {
      if (!same) {
        status = 1;
        console.error(`✗ ${label} — out of date; run npm run docs:guides -- ${r.folder}`);
      } else console.log(`✓ ${label}`);
      continue;
    }
    if (same) console.log(`✓ ${label} (unchanged)`);
    else {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(resolve(outDir, `${r.key}.ts`), r.ts);
      writeFileSync(resolve(outDir, `${r.key}.lock.json`), r.lock);
      console.log(`✓ ${label} (written)`);
    }
  }
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv);
}
