// The platform documentation in docs/platform (docs/platform/README.md) and the guides generated from
// it. What this test guarantees, so a page cannot quietly stop being true:
//
//   1. front matter is valid (zod): known personas, roles, modules and gap ids; status current|reference
//   2. every `sources` file exists
//   3. every route (front matter, Where, step arrows) is a route in src/App.tsx, the page's roles pass
//      its role gate, its modules include the route's module; prtcas-operator pages route only to
//      PRTCAS-only, platform_admin-only or allow-listed pages
//   4. every **bold** label in Before you start / Where / Steps / What you see after / If something
//      goes wrong / Not available is in one of the page's sources (tolerant match)
//   5. every quoted message (What you see after, Not available, the error table's "You see" column)
//      is in one source file, fragment by fragment around {placeholders}
//   6. every Rules behind it bullet cites an existing file and a snippet that is in it
//   7. cited gaps exist; _forbidden.json patterns appear only inside Not available callouts
//   8. every page is linked from its folder README, and links (with #anchors) resolve
//   9. running the generator in memory reproduces src/lib/help/generated exactly
//  10. coverage: every workflow id in _coverage.json is covered by exactly one page, and every Related
//      guide id exists — on the real tree a failure when DOCS_COVERAGE_STRICT=1 (CI sets it), otherwise a
//      report. The temporary trees below are checked with strict off unless a test turns it on, so the
//      flag in the environment never makes them demand the real plan.
//
// Plus the page format itself (sections, order, tables), and unit tests of the parser and generator on
// docs/platform/_example.md.

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { z } from "zod";
import { MODULE_REGISTRY } from "@/lib/modules";
import { HELP_GUIDES } from "@/lib/help/guides";
import { REPO_ROOT, appRoutes, matchRoute } from "./helpers/app-routes";
import * as P from "../../scripts/docs/parse-docs.mjs";
import * as B from "../../scripts/docs/build-guides.mjs";

const DOCS = resolve(REPO_ROOT, "docs/platform");
const STRICT = process.env.DOCS_COVERAGE_STRICT === "1";
const ROUTES = appRoutes();
const read = P.createSourceReader(REPO_ROOT);
const readDoc = (root: string, rel: string) => P.normaliseNewlines(readFileSync(join(root, rel), "utf8"));

// Owner decisions (design §7.1) at their §7.2 defaults until the owner decides:
//   D3 — no in-app guides for applicant firms yet; D5 — no guide list for participants and families.
const OWNER_D3_APPLICANT_GUIDES = false;
const OWNER_D5_FAMILY_GUIDES = false;

const DOC_PERSONAS = [
  "staff_admin", "staff_employee", "worker", "plan_manager", "support_coordinator", "provider", "applicant",
  "prtcas_operator", "participant", "family",
] as const;
const WEB_ROLES = ["platform_admin", "company_admin", "manager", "employee", "viewer"];
const PORTAL_PERSONAS = ["worker", "provider", "plan_manager", "support_coordinator"];
const MODULE_IDS = new Set(MODULE_REGISTRY.map((m) => m.id));
const CORE_MODULES = new Set(MODULE_REGISTRY.filter((m) => m.isCore).map((m) => m.id));
const ENTITY_SECTIONS = new Set(
  Array.from(readFileSync(resolve(REPO_ROOT, "src/lib/entity-sections.ts"), "utf8").matchAll(/\{ id: "([a-z-]+)"/g), (m) => m[1]),
);
/** prtcas-operator pages may also send people to these (design §2.10), besides PRTCAS-only and platform_admin pages. */
const OPERATOR_ALLOWED_ROUTES = ["/signup", "/apps", "/admin", "/settings/integrations", "/admin/subcontractor-claims", "/knowledge-admin"];
const GAP_RE = new RegExp(`^${P.GAP_ID_SOURCE}$`);

const FrontMatter = z.strictObject({
  title: z.string().min(3),
  personas: z.array(z.enum(DOC_PERSONAS)).min(1),
  roles: z.array(z.string().refine((r) => WEB_ROLES.includes(r), { message: `a role is one of ${WEB_ROLES.join(", ")}` })),
  modules: z.array(z.string().refine((m) => MODULE_IDS.has(m), { message: "not a module id in src/lib/modules.ts" })),
  routes: z.array(z.string().startsWith("/")),
  sources: z.array(z.string().min(1)).min(1),
  covers: z.array(z.string().min(1)),
  gaps: z.array(z.string().regex(GAP_RE, "a gap id is GAP-nnn or NEW-<folder-key>-n")),
  status: z.enum(["current", "reference"]),
  last_verified: z.string().regex(/^[0-9a-f]{7,40}$/, "last_verified is the short sha you checked against"),
});

type Forbidden = { id: string; pattern: string; flags?: string; gaps: string[]; why: string };
type Report = { problems: string[]; warnings: string[] };

/** GAP-nnn ids defined in _gaps.md (table rows). */
function gapIds(docsRoot: string): Set<string> {
  const f = join(docsRoot, "_gaps.md");
  if (!existsSync(f)) return new Set();
  return new Set(Array.from(readDoc(docsRoot, "_gaps.md").matchAll(/^\|\s*(GAP-\d{3})\s*\|/gm), (m) => m[1]));
}

/** NEW-… ids under a "New gaps found" heading, per folder README (its path relative to the docs root). */
function newGapIdsByReadme(docsRoot: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const f of P.listFiles(docsRoot).filter((x: string) => /(^|\/)README\.md$/.test(x) && x.includes("/"))) {
    const ids = new Set<string>();
    let level = 0;
    for (const line of readDoc(docsRoot, f).split("\n")) {
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) level = /^new gaps found$/i.test(h[2].trim()) ? h[1].length : level && h[1].length <= level ? 0 : level;
      else if (level) for (const id of P.gapIdsIn(line)) if (id.startsWith("NEW-")) ids.add(id);
    }
    out.set(f, ids);
  }
  return out;
}

/** NEW-… ids defined under a "New gaps found" heading in any folder README. */
function newGapIds(docsRoot: string): Set<string> {
  return new Set([...newGapIdsByReadme(docsRoot).values()].flatMap((ids) => [...ids]));
}

function anchorsOf(abs: string): Set<string> {
  return new Set(P.parsePage(readFileSync(abs, "utf8"), "").headings.map((h: { slug: string }) => h.slug));
}

/**
 * Every check of §1.5 (1–8 and 10) over a docs tree. Pure: the tree root and the strictness are parameters
 * (never the environment). `strict`: coverage and Related guide ids (check 10) are problems, not warnings.
 */
function checkDocs(docsRoot: string, { strict = false }: { strict?: boolean } = {}): Report {
  const problems: string[] = [];
  const warnings: string[] = [];
  const at = (path: string, line: number, msg: string) => `docs/platform/${path}:${line}: ${msg}`;
  const knownGaps = gapIds(docsRoot);
  const newGaps = newGapIds(docsRoot);
  const forbidden: Forbidden[] = existsSync(join(docsRoot, "_forbidden.json")) ? JSON.parse(readDoc(docsRoot, "_forbidden.json")).patterns : [];
  const coverage: Record<string, string> = existsSync(join(docsRoot, "_coverage.json")) ? JSON.parse(readDoc(docsRoot, "_coverage.json")).workflows : {};
  const pages: string[] = P.listPages(docsRoot);
  const checked = existsSync(join(docsRoot, "_example.md")) ? [...pages, "_example.md"] : pages;
  const anchorCache = new Map<string, Set<string>>();
  const guideIds = new Set<string>(HELP_GUIDES.map((g) => g.id));
  const relatedRefs: { path: string; line: number; id: string }[] = [];
  const coveredBy = new Map<string, string[]>();

  const checkLink = (from: string, href: string, line: number) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
    const hash = href.indexOf("#");
    const file = hash === -1 ? href : href.slice(0, hash);
    const anchor = hash === -1 ? "" : decodeURIComponent(href.slice(hash + 1));
    const target = file === "" ? from : posix.normalize(posix.join(posix.dirname(from), file));
    const abs = resolve(docsRoot, target);
    if (!existsSync(abs)) return problems.push(at(from, line, `link ${href}: ${target} does not exist`));
    if (anchor && target.endsWith(".md")) {
      if (!anchorCache.has(abs)) anchorCache.set(abs, anchorsOf(abs));
      if (!anchorCache.get(abs)!.has(anchor)) problems.push(at(from, line, `link ${href}: no heading with the anchor #${anchor}`));
    }
  };

  for (const path of checked) {
    const page = P.parsePage(readDoc(docsRoot, path), path);
    const folder = path === "_example.md" ? null : P.folderOf(path);
    if (folder !== null && !P.PAGE_FOLDERS.includes(folder)) {
      problems.push(at(path, 1, `pages live in one of the folders ${P.PAGE_FOLDERS.join(", ")}`));
    }
    for (const s of P.structureProblems(page)) problems.push(at(path, s.line, s.message));
    for (const l of page.links) checkLink(path, l.href, l.line);

    const parsed = FrontMatter.safeParse(page.frontMatter ?? {});
    if (!parsed.success) {
      for (const i of parsed.error.issues) problems.push(at(path, 1, `front matter ${i.path.join(".") || "(root)"}: ${i.message}`));
      continue;
    }
    const fm = parsed.data;

    // 2. sources
    for (const s of fm.sources) if (read(s) == null) problems.push(at(path, 1, `source ${s} is not a file in the repository`));

    // 3. routes and gates
    for (const r of P.routesOf(page)) {
      const hit = matchRoute(ROUTES, r.route);
      if (!hit) {
        problems.push(at(path, r.line, `${r.where}: ${r.route} is not a route in src/App.tsx`));
        continue;
      }
      if (hit.info.roles) {
        for (const role of fm.roles) {
          if (!hit.info.roles.includes(role)) problems.push(at(path, r.line, `${r.where}: ${r.route} does not admit ${role} (gate: ${hit.info.roles.join(", ")}); fix the page's roles`));
        }
      }
      const mod = hit.info.moduleId;
      if (mod && !CORE_MODULES.has(mod) && !fm.modules.includes(mod)) problems.push(at(path, r.line, `${r.where}: ${r.route} needs module "${mod}" in the page's modules`));
      if (folder === "prtcas-operator") {
        const ok = hit.info.prtcasOnly || (hit.info.roles?.length === 1 && hit.info.roles[0] === "platform_admin") || OPERATOR_ALLOWED_ROUTES.includes(hit.path);
        if (!ok) problems.push(at(path, r.line, `${r.where}: ${r.route} is not a PRTCAS-only or platform_admin page (or on the operator allow-list)`));
      }
    }

    // 4–5. labels and messages
    for (const t of P.pinnedText(page)) {
      if (P.findInSources(t.text, fm.sources, read)) continue;
      const rule = t.kind === "label" ? "bold means an exact UI label" : "quoted messages are verbatim ({placeholders} for dynamic parts)";
      problems.push(at(path, t.line, `${t.section}: ${t.kind} "${t.text}" is not in any of the page's sources (${rule})`));
    }

    // 6. rules carry evidence
    for (const task of page.tasks) {
      for (const r of P.rulesOf(task)) {
        for (const ev of r.evidence) {
          const content = read(ev.file);
          if (content == null) problems.push(at(path, r.line, `Rules behind it: ${ev.file} is not a file in the repository`));
          else if (ev.snippet != null && !P.labelRegex(ev.snippet).test(content)) problems.push(at(path, r.line, `Rules behind it: "${ev.snippet}" is not in ${ev.file}`));
        }
      }
    }

    // 7. gaps and forbidden promises
    const cited: { id: string; line: number }[] = P.gapCitations(page);
    for (const g of fm.gaps) {
      if (g.startsWith("GAP-") ? !knownGaps.has(g) : !newGaps.has(g)) problems.push(at(path, 1, `front matter gaps: ${g} is not in _gaps.md or a folder README's "New gaps found"`));
    }
    for (const c of cited) {
      if (c.id.startsWith("GAP-") ? !knownGaps.has(c.id) : !newGaps.has(c.id)) problems.push(at(path, c.line, `${c.id} is not in _gaps.md or a folder README's "New gaps found"`));
      if (!fm.gaps.includes(c.id)) problems.push(at(path, c.line, `${c.id} is cited but missing from the front matter gaps`));
    }
    for (const h of P.forbiddenHits(page, forbidden)) {
      problems.push(at(path, h.line, `"${h.match}" (${h.id}) may appear only inside a Not available callout`));
    }

    // help-guide values, and the owner's decisions on which folders get guides
    for (const task of page.tasks) {
      const block = P.helpGuideBlock(task);
      if (!block?.data) continue;
      const b = block.data;
      if (b.id) guideIds.add(b.id);
      if (folder === "participant-family" && !OWNER_D5_FAMILY_GUIDES) problems.push(at(path, block.line, "participant-family pages have no help-guide blocks (owner decision D5)"));
      if (folder === "applicant" && !OWNER_D3_APPLICANT_GUIDES) problems.push(at(path, block.line, "applicant pages have no help-guide blocks until the owner decides D3"));
      for (const r of Array.isArray(b.roles) ? b.roles : []) if (!WEB_ROLES.includes(r)) problems.push(at(path, block.line, `help-guide roles: unknown role ${r}`));
      for (const p of Array.isArray(b.personas) ? b.personas : []) if (!PORTAL_PERSONAS.includes(p)) problems.push(at(path, block.line, `help-guide personas: ${p} is not one of ${PORTAL_PERSONAS.join(", ")}`));
      for (const m of Array.isArray(b.modules) ? b.modules : []) if (!MODULE_IDS.has(m)) problems.push(at(path, block.line, `help-guide modules: ${m} is not a module id`));
      if (b.entitySection != null && !ENTITY_SECTIONS.has(b.entitySection)) problems.push(at(path, block.line, `help-guide entitySection: ${b.entitySection} is not in src/lib/entity-sections.ts`));
      if (typeof b.route === "string" && !matchRoute(ROUTES, b.route)) problems.push(at(path, block.line, `help-guide route: ${b.route} is not a route in src/App.tsx`));
    }
    for (const task of page.tasks) {
      for (const e of task.sections.get("Related")?.entries ?? []) {
        for (const m of String(e.text).matchAll(/\bGuide\s+`([a-z0-9-]+)`/g)) relatedRefs.push({ path, line: e.n, id: m[1] });
      }
    }

    if (folder !== null) for (const id of fm.covers) coveredBy.set(id, [...(coveredBy.get(id) ?? []), path]);
  }

  // 8. indexes: each folder README lists its pages; every README link resolves
  const readmes: string[] = P.listFiles(docsRoot).filter((f: string) => /(^|\/)README\.md$/.test(f));
  for (const folder of [...new Set(pages.map((p) => P.folderOf(p)))]) {
    const readme = `${folder}/README.md`;
    if (!existsSync(join(docsRoot, readme))) {
      problems.push(`docs/platform/${readme}: missing — every folder has a README listing its pages`);
      continue;
    }
    const linked = new Set(
      P.parsePage(readDoc(docsRoot, readme), readme).links.map((l: { href: string }) => posix.normalize(posix.join(folder, l.href.split("#")[0]))),
    );
    for (const p of pages.filter((x) => P.folderOf(x) === folder)) if (!linked.has(p)) problems.push(`docs/platform/${readme}: does not link ${p.slice(folder.length + 1)}`);
  }
  for (const r of readmes) for (const l of P.parsePage(readDoc(docsRoot, r), r).links) checkLink(r, l.href, l.line);

  // 10. coverage, and Related guide ids — reports unless strict
  const report = strict ? problems : warnings;
  for (const id of Object.keys(coverage)) {
    const by = coveredBy.get(id) ?? [];
    if (by.length === 0) report.push(`coverage: ${id} is not covered (planned for ${coverage[id]})`);
    if (by.length > 1) report.push(`coverage: ${id} is covered by ${by.length} pages: ${by.join(", ")}`);
  }
  for (const [id, by] of coveredBy) if (!(id in coverage)) report.push(`coverage: ${by.join(", ")} cover ${id}, which is not in _coverage.json`);
  for (const r of relatedRefs) if (!guideIds.has(r.id)) report.push(`docs/platform/${r.path}:${r.line}: Related names guide ${r.id}, which does not exist`);

  return { problems, warnings };
}

// ── The real tree ───────────────────────────────────────────────────────────────────────────────

describe("platform docs — framework files", () => {
  it("has the README, template, glossary, gap register, forbidden list, coverage list and worked example", () => {
    for (const f of ["README.md", "_template.md", "_glossary.md", "_gaps.md", "_forbidden.json", "_coverage.json", "_example.md"]) {
      expect(existsSync(join(DOCS, f)), f).toBe(true);
    }
  });

  it("the gap register has unique GAP-nnn rows with four cells, GAP-001…096 and GAP-100", () => {
    const rows = readDoc(DOCS, "_gaps.md").split("\n").filter((l) => /^\|\s*GAP-/.test(l));
    const ids = rows.map((l) => l.match(/GAP-\d{3}/)![0]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const l of rows) expect(l.split(/(?<!\\)\|/).length - 2, l.slice(0, 20)).toBe(4);
    for (let n = 1; n <= 96; n++) expect(ids, `GAP-${String(n).padStart(3, "0")}`).toContain(`GAP-${String(n).padStart(3, "0")}`);
    expect(ids).toContain("GAP-100");
  });

  it("forbidden patterns compile, have unique ids and cite known gaps", () => {
    const { patterns } = JSON.parse(readDoc(DOCS, "_forbidden.json")) as { patterns: Forbidden[] };
    const known = gapIds(DOCS);
    expect(patterns.length).toBeGreaterThanOrEqual(8);
    expect(new Set(patterns.map((p) => p.id)).size).toBe(patterns.length);
    for (const p of patterns) {
      expect(() => new RegExp(p.pattern, p.flags ?? "i"), p.id).not.toThrow();
      expect(p.gaps.length, p.id).toBeGreaterThan(0);
      for (const g of p.gaps) expect(known.has(g), `${p.id} cites ${g}`).toBe(true);
      expect(p.why.trim().length, p.id).toBeGreaterThan(10);
    }
  });

  it("the coverage list has unique workflow ids, each planned for a page in a known folder", () => {
    const raw = readDoc(DOCS, "_coverage.json");
    const { workflows } = JSON.parse(raw) as { workflows: Record<string, string> };
    const keys = Object.keys(workflows);
    expect(keys.length).toBeGreaterThan(200);
    expect(Array.from(raw.matchAll(/^ {4}"([^"]+)":/gm)).length, "duplicate keys in _coverage.json").toBe(keys.length);
    for (const [id, page] of Object.entries(workflows)) {
      expect(id, id).toMatch(/^[A-Za-z0-9][A-Za-z0-9-]*$/);
      expect(P.PAGE_FOLDERS.includes(P.folderOf(page)) && page.endsWith(".md"), `${id} → ${page}`).toBe(true);
    }
  });

  it("the template's sections are the parser's sections, in order", () => {
    const tpl = P.parsePage(readDoc(DOCS, "_template.md"), "_template.md");
    expect(tpl.tasks).toHaveLength(1);
    expect(tpl.tasks[0].order).toEqual(P.SECTION_ORDER);
    expect(Object.keys(FrontMatter.shape)).toEqual(Object.keys(tpl.frontMatter));
  });
});

describe("platform docs — pages (checks 1–8, 10)", () => {
  const report = checkDocs(DOCS, { strict: STRICT });

  it("every page passes: front matter, sources, routes, labels, messages, rules, gaps, forbidden promises, indexes, links", () => {
    expect(report.problems, report.problems.join("\n")).toEqual([]);
  });

  it(`coverage ${STRICT ? "(strict)" : "(report only until DOCS_COVERAGE_STRICT=1)"}`, () => {
    if (report.warnings.length) {
      const shown = report.warnings.slice(0, 15).join("\n  ");
      console.warn(`platform docs coverage: ${report.warnings.length} open item(s)\n  ${shown}${report.warnings.length > 15 ? "\n  …" : ""}`);
    }
    expect(STRICT ? report.problems : []).toEqual([]);
  });

  it("passes on an empty docs tree: nothing at all, and the framework files with no pages", () => {
    const tmp = mkdtempSync(join(tmpdir(), "platform-docs-empty-"));
    try {
      expect(checkDocs(tmp).problems).toEqual([]);
      for (const f of ["README.md", "_template.md", "_glossary.md", "_gaps.md", "_forbidden.json", "_coverage.json", "_example.md"]) copyFileSync(join(DOCS, f), join(tmp, f));
      const r = checkDocs(tmp);
      expect(r.problems, r.problems.join("\n")).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("platform docs — the checks catch real faults (temporary tree)", () => {
  const FRAMEWORK = ["README.md", "_template.md", "_glossary.md", "_gaps.md", "_forbidden.json", "_coverage.json", "_example.md"];
  const tree = (files: Record<string, string>) => {
    const tmp = mkdtempSync(join(tmpdir(), "platform-docs-tree-"));
    for (const f of FRAMEWORK) copyFileSync(join(DOCS, f), join(tmp, f));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(tmp, posix.dirname(rel)), { recursive: true });
      writeFileSync(join(tmp, rel), text);
    }
    return tmp;
  };
  const inFolder = (text: string) => text.replace("covers: []", "covers: [change-password]");
  const readme = (title: string, links: string[], newGaps: string[] = []) =>
    `# ${title}\n\n${links.map((l) => `- [${l}](${l})`).join("\n")}\n\n## New gaps found\n\n${newGaps.map((g) => `- ${g}: a gap found while writing`).join("\n")}\n`;

  it("a correct page in a folder passes and counts towards coverage", () => {
    const tmp = tree({ "shared/good.md": inFolder(EXAMPLE), "shared/README.md": readme("Shared", ["good.md"]) });
    try {
      const r = checkDocs(tmp);
      expect(r.problems, r.problems.join("\n")).toEqual([]);
      expect(r.warnings.some((w) => w.includes(" change-password "))).toBe(false);
      expect(r.warnings.some((w) => w.includes(" turn-on-mfa "))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports routes, gates, labels, evidence, gaps, forbidden promises, indexes, folders and owner decisions", () => {
    const bad = inFolder(EXAMPLE)
      .replace("Page: `/settings?tab=security`", "Page: `/settingz?tab=security`")
      .replace("4. Click **Update Password**.", "4. Click **Update password now**. They get an email to set up their login.")
      .replace("(GAP-067)", "(GAP-067, GAP-999, NEW-shared-9, NEW-shared-1)")
      .replace('`"Math.floor(Number(e.target.value))"`', '`"Math.ceil(Number(e.target.value))"`')
      .replace("routes: [/settings?tab=security, /settings?tab=customize]", "routes: [/settings?tab=security, /settings?tab=customize, /admin]")
      .replace("gaps: [GAP-067]", "gaps: [GAP-067, NEW-shared-1]");
    const tmp = tree({
      "shared/good.md": inFolder(EXAMPLE),
      "shared/bad.md": bad,
      "shared/README.md": readme("Shared", ["good.md"], ["NEW-shared-1"]),
      "prtcas-operator/op.md": EXAMPLE.replace("roles: [platform_admin, company_admin, manager, employee, viewer]", "roles: [platform_admin, company_admin]"),
      "applicant/apply.md": EXAMPLE,
      "applicant/README.md": readme("Applicant", ["apply.md"]),
      "participant-family/family.md": EXAMPLE,
      "participant-family/README.md": readme("Family", ["family.md"]),
      "staff-admin/loose.md": EXAMPLE,
    });
    try {
      const { problems, warnings } = checkDocs(tmp);
      const all = problems.join("\n");
      const expectations: [RegExp, string][] = [
        [/shared\/bad\.md:\d+: "Change your password" → Where: \/settingz\?tab=security is not a route/, "unknown route"],
        [/shared\/bad\.md:1: front matter routes: \/admin does not admit manager/, "role gate"],
        [/shared\/bad\.md:\d+: Steps: label "Update password now" is not in any of the page's sources/, "label"],
        [/shared\/bad\.md:\d+: Rules behind it: "Math\.ceil\(Number\(e\.target\.value\)\)" is not in src\/pages\/Settings\.tsx/, "evidence"],
        [/shared\/bad\.md:\d+: GAP-999 is not in _gaps\.md/, "unknown gap"],
        [/shared\/bad\.md:\d+: GAP-999 is cited but missing from the front matter gaps/, "gap not in front matter"],
        [/shared\/bad\.md:\d+: NEW-shared-9 is not in _gaps\.md or a folder README/, "unknown new gap"],
        [/shared\/bad\.md:50: "They get an email" \(they-get-an-email\) may appear only inside a Not available callout/, "forbidden, on its own line"],
        [/shared\/README\.md: does not link bad\.md/, "index"],
        [/prtcas-operator\/README\.md: missing/, "folder README"],
        [/prtcas-operator\/op\.md:\d+: .*\/settings\?tab=security is not a PRTCAS-only or platform_admin page/, "operator routes"],
        [/applicant\/apply\.md:\d+: applicant pages have no help-guide blocks until the owner decides D3/, "D3"],
        [/participant-family\/family\.md:\d+: participant-family pages have no help-guide blocks \(owner decision D5\)/, "D5"],
        [/staff-admin\/loose\.md:1: pages live in one of the folders/, "folder"],
      ];
      for (const [re, what] of expectations) expect(all, what).toMatch(re);
      expect(all).not.toMatch(/NEW-shared-1 is not/);
      expect(all).not.toMatch(/shared\/good\.md/);
      expect(warnings.join("\n")).toMatch(/coverage: change-password is covered by 2 pages: shared\/bad\.md, shared\/good\.md/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("strict mode fails the real tree when a planned page is missing, and only strict mode does", () => {
    // A copy of the real docs tree without one planned page (HELP-01 is planned for shared/help-assistant.md).
    const tmp = mkdtempSync(join(tmpdir(), "platform-docs-strict-"));
    try {
      cpSync(DOCS, tmp, { recursive: true });
      rmSync(join(tmp, "shared/help-assistant.md"));
      const missing = "coverage: HELP-01 is not covered (planned for shared/help-assistant.md)";
      const lenient = checkDocs(tmp);
      const strict = checkDocs(tmp, { strict: true });
      // Strict off: the missing coverage is a warning, never a problem.
      expect(lenient.warnings).toContain(missing);
      expect(lenient.problems.filter((p) => p.startsWith("coverage:"))).toEqual([]);
      // Strict on: the same items fail the check — every warning becomes a problem, nothing else changes.
      expect(strict.problems).toContain(missing);
      expect(strict.warnings).toEqual([]);
      expect(strict.problems).toEqual([...lenient.problems, ...lenient.warnings]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("platform docs — the index of new gaps (_gaps-found.md)", () => {
  it("lists every NEW-* gap of the folder READMEs once, each linked to a section of the README that records it", () => {
    const rows = Array.from(
      readDoc(DOCS, "_gaps-found.md").matchAll(/^\| \[(NEW-[^\]]+)\]\(([^)#]+)#([^)]+)\)/gm),
      (m) => ({ id: m[1], file: m[2], anchor: m[3] }),
    );
    const ids = rows.map((r) => r.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i), "listed more than once").toEqual([]);
    expect([...ids].sort()).toEqual([...newGapIds(DOCS)].sort());
    const byReadme = newGapIdsByReadme(DOCS);
    for (const r of rows) {
      expect(byReadme.get(r.file)?.has(r.id), `${r.id} is not in ${r.file}'s New gaps found`).toBe(true);
      expect(anchorsOf(join(DOCS, r.file)).has(r.anchor), `${r.id}: ${r.file} has no heading #${r.anchor}`).toBe(true);
    }
  });
});

describe("platform docs — generated guides are up to date (check 9)", () => {
  it("running the generator in memory reproduces src/lib/help/generated (otherwise run npm run docs:guides)", () => {
    const problems: string[] = [];
    for (const r of B.generateAll({ repoRoot: REPO_ROOT })) {
      if (r.errors.length) problems.push(...r.errors);
      else if (r.ts !== r.onDiskTs || r.lock !== r.onDiskLock) problems.push(`src/lib/help/generated/${r.key}.ts is out of date: run npm run docs:guides -- ${r.folder}`);
    }
    for (const f of B.strayGeneratedFiles(resolve(REPO_ROOT, B.GENERATED_DIR))) problems.push(`src/lib/help/generated/${f} belongs to no documentation folder`);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

// ── Parser unit tests on the worked example ────────────────────────────────────────────────────

const EXAMPLE = readDoc(DOCS, "_example.md");
const examplePage = (text = EXAMPLE) => P.parsePage(text, "_example.md");
const exampleGuides = (text = EXAMPLE) => B.buildPageGuides(examplePage(text), read);
const SOURCES: string[] = examplePage().frontMatter.sources;

describe("parser — the worked example (_example.md)", () => {
  it("reads the front matter, the title and two tasks with their anchors", () => {
    const page = examplePage();
    expect(page.frontMatterErrors).toEqual([]);
    expect(page.frontMatter.status).toBe("current");
    expect(page.frontMatter.roles).toEqual(WEB_ROLES);
    expect(page.h1.text).toBe(page.frontMatter.title);
    expect(page.tasks.map((t: { slug: string }) => t.slug)).toEqual(["change-your-password", "set-how-long-approvals-wait-before-they-escalate"]);
    expect(P.structureProblems(page)).toEqual([]);
  });

  it("finds every label and message in the page's sources", () => {
    const pinned = P.pinnedText(examplePage());
    expect(pinned.length).toBeGreaterThan(20);
    for (const t of pinned) expect(P.findInSources(t.text, SOURCES, read), `${t.kind} ${t.text}`).not.toBeNull();
  });

  it("reports a label that is not in the sources, with its line", () => {
    const changed = EXAMPLE.replace("4. Click **Update Password**.", "4. Click **Update password now**.");
    const missing = P.pinnedText(examplePage(changed)).filter((t: { text: string }) => !P.findInSources(t.text, SOURCES, read));
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ text: "Update password now", kind: "label", section: "Steps" });
    expect(changed.split("\n")[missing[0].line - 1]).toContain("Update password now");
  });

  it("decodes entities: **Profile & settings** is found as the raw `Profile &amp; settings`", () => {
    expect(P.findInSources("Profile & settings", SOURCES, read)).toEqual({ file: "src/components/AccountMenu.tsx", raws: ["Profile &amp; settings"] });
  });

  it("splits messages around {placeholders}; all fragments must be in one file", () => {
    expect(P.fragmentsOf("Approvals escalate after {hours} h")).toEqual(["Approvals escalate after"]);
    expect(P.fragmentsOf("Moved to {stage}")).toEqual(["Moved to"]);
    expect(P.fragmentsOf("{a} {b}")).toEqual([]);
    expect(P.findInSources("Approvals escalate after {hours} h", SOURCES, read)).toEqual({ file: "src/pages/Settings.tsx", raws: ["Approvals escalate after"] });
    // Each fragment exists, but in different files: not a real message.
    expect(P.findInSources("Profile & settings {x} Update Password", SOURCES, read)).toBeNull();
  });

  it("matches labels tolerantly but not loosely", () => {
    const m = (label: string, src: string) => P.labelRegex(label).test(src);
    for (const src of ["Don't", "Don&apos;t", "Don&#39;t", "Don’t", "Don\\'t", `Don{"'"}t`]) expect(m("Don't", src), src).toBe(true);
    expect(m("Don’t", "Don't")).toBe(true);
    expect(m("Profile & settings", "Profile &amp; settings")).toBe(true);
    expect(m("Turn on two-factor authentication", "Turn on two-factor\n          authentication")).toBe(true);
    expect(m("Save details", `Save{" "}details`)).toBe(true);
    expect(m("Full name *", "<Label>Full name</Label>")).toBe(true);
    expect(m("Add role...", "Add role…")).toBe(true);
    expect(m("Save", "Saved")).toBe(false);
    expect(m("Save", "Unsave")).toBe(false);
    expect(m("Save", "save")).toBe(false);
  });

  it("parses the step arrow into the step's route", () => {
    expect(P.splitStepArrow("Open the **Security** tab. `→ /settings?tab=security`")).toEqual({ text: "Open the **Security** tab.", route: "/settings?tab=security" });
    expect(P.splitStepArrow("Click **Save**.")).toEqual({ text: "Click **Save**.", route: undefined });
    const { guides } = exampleGuides();
    expect(guides[0].steps[1]).toEqual({ text: "Open the Security tab.", route: "/settings?tab=security" });
    expect(P.routesOf(examplePage()).filter((r: { where: string }) => r.where.endsWith("Steps")).map((r: { route: string }) => r.route)).toEqual([
      "/settings?tab=security", "/settings?tab=customize",
    ]);
  });

  it("turns the error table into errors[] and checks each message", () => {
    const { guides, errors } = exampleGuides();
    expect(errors).toEqual([]);
    expect(guides[0].errors).toEqual([
      { message: "Passwords don't match", meaning: "The two boxes hold different text.", fix: "Type the same new password in both boxes." },
      { message: "Password must be at least 10 characters", meaning: "The new password is shorter than 10 characters.", fix: "Choose a longer password." },
      { message: "Password must contain at least one lower-case letter", meaning: "The new password has no small letter.", fix: "Add at least one small letter." },
      { message: "Password must contain at least one upper-case letter", meaning: "The new password has no capital letter.", fix: "Add at least one capital letter." },
      { message: "Password must contain at least one number", meaning: "The new password has no digit.", fix: "Add at least one number." },
    ]);
    for (const e of guides[0].errors) expect(guides[0].checks.some((c: { text: string }) => e.message.includes(c.text)), e.message).toBe(true);
  });

  it("allows a forbidden promise inside a Not available callout, and nowhere else", () => {
    const forbidden = (JSON.parse(readDoc(DOCS, "_forbidden.json")) as { patterns: Forbidden[] }).patterns;
    const promise = "They get an email to set up their login.";
    expect(P.forbiddenHits(examplePage(), forbidden)).toEqual([]);
    const inCallout = EXAMPLE.replace("(GAP-067)\n", `(GAP-067) ${promise}\n`);
    expect(P.forbiddenHits(examplePage(inCallout), forbidden)).toEqual([]);
    const inline = EXAMPLE.replace("### Related\n- [Change your password]", `### Related\n> Not available: ${promise} (GAP-001)\n\n- [Change your password]`);
    expect(inline).not.toBe(EXAMPLE);
    expect(P.forbiddenHits(examplePage(inline), forbidden)).toEqual([]);
    const intro = EXAMPLE.replace("## Change your password\n", `> Not available: ${promise} (GAP-001)\n\n## Change your password\n`);
    expect(P.forbiddenHits(examplePage(intro), forbidden)).toEqual([]);
    const plainQuote = EXAMPLE.replace("## Change your password\n", `> ${promise}\n\n## Change your password\n`);
    expect(P.forbiddenHits(examplePage(plainQuote), forbidden).map((h: { id: string }) => h.id)).toEqual(["they-get-an-email"]);
    const inSteps = EXAMPLE.replace("4. Click **Update Password**.", `4. Click **Update Password**. ${promise}`);
    expect(P.forbiddenHits(examplePage(inSteps), forbidden).map((h: { id: string }) => h.id)).toEqual(["they-get-an-email"]);
    const inEvidence = EXAMPLE.replace('`"const problem = passwordProblem(newPassword);"`', '`"const problem = passwordProblem(newPassword);"` ; `README.md` · `"Email invites"`');
    expect(inEvidence).not.toBe(EXAMPLE);
    expect(P.forbiddenHits(examplePage(inEvidence), forbidden)).toEqual([]);
  });

  it("checks the page format: order, required sections, numbered steps, the error table, evidence, callout gaps", () => {
    const problems = (text: string) => P.structureProblems(examplePage(text)).map((p: { message: string }) => p.message).join("\n");
    expect(problems(EXAMPLE.replace("### Where\n| You are | How to get there |\n|---|---|\n| Any back-office role", "### Wherever\n| You are | How to get there |\n|---|---|\n| Any back-office role"))).toMatch(/unknown section "### Wherever"[\s\S]*missing "### Where"/);
    expect(problems(EXAMPLE.replace(/### Related\n- Guide `change-password`[^\n]*\n- \[[^\n]*\n\n/, ""))).toMatch(/missing "### Related"/);
    const who = "### Who can do this\n- Anyone with a back-office login. The Security tab is shown to every role.\n\n";
    const swapped = EXAMPLE.replace(who, "").replace("### Steps\n1. Click your avatar", `${who}### Steps\n1. Click your avatar`);
    expect(swapped).not.toBe(EXAMPLE);
    expect(problems(swapped)).toMatch(/"### Who can do this" is out of order/);
    expect(problems(EXAMPLE.replace("1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.\n2. Open the **Security**", "- Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.\n2. Open the **Security**"))).toMatch(/Steps is a numbered list/);
    expect(problems(EXAMPLE.replace('| "Passwords don\'t match" |', "| Passwords don't match |"))).toMatch(/"You see" cell quotes the message/);
    expect(problems(EXAMPLE.replace(' — *Source:* `src/pages/Settings.tsx` · `"Math.floor(Number(e.target.value))"`', ""))).toMatch(/ends with — \*Source:\*/);
    expect(problems(EXAMPLE.replace("sign-in page instead. (GAP-067)", "sign-in page instead."))).toMatch(/callout cites a gap id/);
    expect(problems(EXAMPLE.replace("status: current", "status: reference"))).toMatch(/reference page has no Steps[\s\S]*reference page has no help-guide blocks/);
  });

  it("reads the help-guide block and Rules evidence", () => {
    const [t1, t2] = examplePage().tasks;
    expect(P.helpGuideBlock(t1)).toMatchObject({ errors: [], data: { id: "example-change-password", version: "1", surface: "desktop", modules: [] } });
    expect(P.rulesOf(t2).map((r: { evidence: unknown[] }) => r.evidence)).toEqual([
      [{ file: "supabase/migrations/20260929020100_approval_requests_sla.sql", snippet: "if new.due_at is null then" }],
      [{ file: "supabase/migrations/20260929020100_approval_requests_sla.sql", snippet: "where ts.tenant_id = _tenant), 48);" }],
      [{ file: "src/pages/Settings.tsx", snippet: "Math.floor(Number(e.target.value))" }],
    ]);
    expect(P.rulesOf(t1)[2].evidence).toHaveLength(2);
  });
});

describe("parser — helpers", () => {
  it("parses the YAML subset: scalars, quotes, comments, inline and block lists, lists of maps", () => {
    const { data, errors } = P.parseMiniYaml([
      'title: "A: quoted title"',
      "bare: some text # a comment",
      "single: 'it''s'",
      'list: [a, "b, c", d]',
      "empty: []",
      "block:",
      "  - one",
      '  - "two: quoted"',
      "checks:",
      "  - file: src/App.tsx",
      '    text: "<Route path="',
      "  - file: src/main.tsx",
      "    text: createRoot",
    ].join("\n"));
    expect(errors).toEqual([]);
    expect(data).toEqual({
      title: "A: quoted title", bare: "some text", single: "it's", list: ["a", "b, c", "d"], empty: [],
      block: ["one", "two: quoted"], checks: [{ file: "src/App.tsx", text: "<Route path=" }, { file: "src/main.tsx", text: "createRoot" }],
    });
    expect(P.parseMiniYaml("a: 1\na: 2").errors[0].message).toMatch(/duplicate key/);
    expect(P.parseMiniYaml("a: [x, y").errors[0].message).toMatch(/end with \]/);
    expect(P.parseMiniYaml('a: "open').errors[0].message).toMatch(/unclosed quote/);
    expect(P.parseMiniYaml("  stray: 1").errors[0].message).toMatch(/unexpected indentation/);
  });

  it("makes GitHub-style anchors", () => {
    expect(P.slugify("What it's for")).toBe("what-its-for");
    expect(P.slugify("Approve a worker's onboarding — or ask for changes")).toBe("approve-a-workers-onboarding--or-ask-for-changes");
    expect(P.slugify("Use **Take me there** (`/m/help`)")).toBe("use-take-me-there-mhelp");
    const page = P.parsePage("---\ntitle: T\n---\n# T\n## Same\n## Same\n", "x.md");
    expect(page.tasks.map((t: { slug: string }) => t.slug)).toEqual(["same", "same-1"]);
  });

  it("strips gap citations and Markdown from guide text", () => {
    expect(P.stripGapCitations("It isn't built (GAP-004).")).toBe("It isn't built.");
    expect(P.stripGapCitations("See both (GAP-001, NEW-worker-2) now")).toBe("See both now");
    expect(P.plain("Click **Save** in `Settings` — [read more](x.md#y) *now*")).toBe("Click Save in Settings — read more now");
    expect(P.plain("Raw `manual_entry_window` code")).toBe("Raw manual_entry_window code");
  });

  it("ignores headings inside fenced code", () => {
    const page = P.parsePage("---\ntitle: T\n---\n# T\n## Task\n### Steps\n```\n## not a task\n```\n", "x.md");
    expect(page.tasks).toHaveLength(1);
  });
});

// ── Generator ───────────────────────────────────────────────────────────────────────────────────

const asFolderPage = (text = EXAMPLE) => ({ path: "shared/example.md", text });
const gen = (pages: { path: string; text: string }[], previousTs: string | null = null, previousLock: string | null = null) =>
  B.generateFolder({ folder: "shared", pages, previousTs, previousLock, read });

describe("generator — scripts/docs/build-guides.mjs", () => {
  it("is deterministic: same input, same bytes; page order does not matter; a second run changes nothing", () => {
    const other = { path: "shared/another.md", text: EXAMPLE.replace(/example-change-password/, "example-other-a").replace(/example-approval-response-time/, "example-other-b") };
    const a = gen([asFolderPage(), other]);
    const b = gen([other, asFolderPage()]);
    expect(a.errors).toEqual([]);
    expect(b.ts).toBe(a.ts);
    expect(b.lock).toBe(a.lock);
    const again = gen([asFolderPage(), other], a.ts, a.lock);
    expect(again.ts).toBe(a.ts);
    expect(again.lock).toBe(a.lock);
    expect(a.revision).toBe(1);
  });

  it("writes REVISION, GUIDES typed from ../guide-types, and a lock of { id: { version, hash } }", () => {
    const r = gen([asFolderPage()]);
    expect(r.ts).toContain('import type { HelpGuide } from "../guide-types";');
    expect(r.ts).toMatch(/^export const REVISION = 1;$/m);
    const json = r.ts.slice(r.ts.indexOf("export const GUIDES: HelpGuide[] = ") + "export const GUIDES: HelpGuide[] = ".length).trim().replace(/;$/, "");
    expect(JSON.parse(json)).toEqual(r.guides);
    expect(JSON.parse(r.lock)).toEqual({
      "example-approval-response-time": { version: 1, hash: B.guideHash(r.guides[1]) },
      "example-change-password": { version: 1, hash: B.guideHash(r.guides[0]) },
    });
    expect(r.guides[0].doc).toBe("docs/platform/shared/example.md#change-your-password");
    // Every check is the raw text of its file, as help-guides.test.ts checks it.
    for (const g of r.guides) for (const c of g.checks) expect(read(c.file), `${g.id}: ${c.text}`).toContain(c.text);
  });

  it("refuses a changed guide without a version bump, and accepts it with one", () => {
    const first = gen([asFolderPage()]);
    const edited = EXAMPLE.replace("4. Click **Update Password**.", "4. Click **Update Password** to save it.");
    const refused = gen([asFolderPage(edited)], first.ts, first.lock);
    expect(refused.ts).toBeNull();
    expect(refused.errors.join("\n")).toMatch(/"example-change-password" changed but its version is still 1; set version: 2/);
    const bumped = edited.replace("id: example-change-password\nversion: 1", "id: example-change-password\nversion: 2");
    const ok = gen([asFolderPage(bumped)], first.ts, first.lock);
    expect(ok.errors).toEqual([]);
    expect(ok.revision).toBe(1); // same ids
    expect(JSON.parse(ok.lock)["example-change-password"].version).toBe(2);
    const lower = gen([asFolderPage(EXAMPLE)], ok.ts, ok.lock);
    expect(lower.errors.join("\n")).toMatch(/version 1 is lower than the locked version 2/);
  });

  it("only text a reader sees changes the hash", () => {
    const g = gen([asFolderPage()]).guides[0];
    expect(B.guideHash({ ...g, keywords: ["other"], checks: [] })).toBe(B.guideHash(g));
    expect(B.guideHash({ ...g, summary: `${g.summary} More.` })).not.toBe(B.guideHash(g));
    expect(B.guideHash({ ...g, steps: [...g.steps.slice(0, 1), { text: g.steps[1].text }] })).not.toBe(B.guideHash(g));
  });

  it("raises REVISION when the set of ids changes, and keeps an emptied file so the library version never drops", () => {
    const first = gen([asFolderPage()]);
    const oneGuide = EXAMPLE.slice(0, EXAMPLE.indexOf("### Help guide\n```help-guide\nid: example-approval-response-time"));
    const fewer = gen([asFolderPage(oneGuide)], first.ts, first.lock);
    expect(fewer.errors).toEqual([]);
    expect(fewer.revision).toBe(2);
    const none = EXAMPLE.split("### Help guide\n```help-guide").map((s, i) => (i === 0 ? s : s.slice(s.indexOf("```\n") + 4))).join("");
    const empty = gen([asFolderPage(none)], fewer.ts, fewer.lock);
    expect(empty.errors).toEqual([]);
    expect(empty.revision).toBe(3);
    expect(empty.ts).toContain("export const GUIDES: HelpGuide[] = [];");
    expect(empty.lock).toBe("{}\n");
    expect(gen([asFolderPage(none)])).toMatchObject({ ts: null, lock: null, errors: [] });
  });

  it("refuses a guide whose labels are not in the sources, or whose block is malformed", () => {
    expect(gen([asFolderPage(EXAMPLE.replace("**Update Password**.", "**Update password now**."))]).errors.join("\n")).toMatch(/label "Update password now" is not in any of the page's sources/);
    expect(gen([asFolderPage(EXAMPLE.replace("surface: desktop\nroute: /settings?tab=security", "surface: tablet\nroute: /settings?tab=security"))]).errors.join("\n")).toMatch(/surface is desktop or mobile/);
    expect(gen([asFolderPage(EXAMPLE.replace("modules: []\nsurface: desktop\nroute: /settings?tab=security", "modules: []\ncolour: red\nsurface: desktop\nroute: /settings?tab=security"))]).errors.join("\n")).toMatch(/unknown help-guide key "colour"/);
    expect(gen([asFolderPage(), { path: "shared/dup.md", text: EXAMPLE }]).errors.join("\n")).toMatch(/is used twice/);
  });

  it("knows every folder key of the design, and accepts folder paths or keys on the command line", () => {
    expect(Object.values(P.FOLDER_KEYS).sort()).toEqual([
      "applicant", "firms", "plan-manager", "provider", "prtcas-operator", "shared", "staff-admin-compliance", "staff-admin-finance",
      "staff-admin-operations", "staff-admin-people", "staff-admin-setup", "staff-employee", "support-coordinator", "worker",
    ]);
    expect(B.resolveFolder("staff-admin-setup")).toBe("staff-admin/setup");
    expect(B.resolveFolder("docs/platform/staff-admin/setup/")).toBe("staff-admin/setup");
    expect(B.resolveFolder("participant-family")).toBeNull();
  });

  it("the command line writes once, then reports unchanged; --check passes on the written files", () => {
    const tmp = mkdtempSync(join(tmpdir(), "platform-docs-cli-"));
    try {
      mkdirSync(join(tmp, "docs/shared"), { recursive: true });
      writeFileSync(join(tmp, "docs/shared/example.md"), EXAMPLE);
      const run = (...extra: string[]) =>
        execFileSync(process.execPath, [resolve(REPO_ROOT, "scripts/docs/build-guides.mjs"), "--repo", REPO_ROOT, "--docs", join(tmp, "docs"), "--out", join(tmp, "out"), ...extra], { encoding: "utf8" });
      expect(run("shared")).toMatch(/shared: 2 guides, REVISION 1 \(written\)/);
      const ts = readFileSync(join(tmp, "out/shared.ts"), "utf8");
      const lock = readFileSync(join(tmp, "out/shared.lock.json"), "utf8");
      expect(run()).toMatch(/shared: 2 guides, REVISION 1 \(unchanged\)/);
      expect(readFileSync(join(tmp, "out/shared.ts"), "utf8")).toBe(ts);
      expect(readFileSync(join(tmp, "out/shared.lock.json"), "utf8")).toBe(lock);
      expect(run("--check")).toMatch(/✓ shared/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
