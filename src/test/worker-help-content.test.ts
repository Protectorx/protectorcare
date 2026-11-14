// GAP-051: the web Worker Portal's Help tab articles (src/components/worker/help-content.ts) had drifted
// from the screens ("Timesheets tab", "Unavailability tab", clock-on wording for a check-in). Each article
// writes the on-screen labels it names in curly quotes, and this test holds every one of them to
// src/pages/WorkerPortal.tsx and the components it imports, so renaming a button or a tab fails here
// instead of leaving the help pointing at nothing. A quoted span may also name another article's title
// (a "see …" cross-reference). The step-by-step task pages for the same screens are docs/platform/worker/.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HELP_ARTICLES, HELP_CATEGORIES, HELP_FAQS } from "@/components/worker/help-content";
import { REPO_ROOT } from "./helpers/app-routes";

const PORTAL = "src/pages/WorkerPortal.tsx";

/** Curly and HTML-escaped apostrophes compare equal to a straight one; `&amp;` to `&`. */
const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&");
const read = (rel: string) => norm(readFileSync(join(REPO_ROOT, rel), "utf8"));

/** `@/x/y` → the repo-relative .tsx/.ts file it names, or null. */
function resolveAlias(spec: string): string | null {
  const base = `src/${spec.slice(2)}`;
  for (const ext of [".tsx", ".ts", "/index.tsx", "/index.ts"]) if (existsSync(join(REPO_ROOT, base + ext))) return base + ext;
  return null;
}

/** WorkerPortal.tsx plus every component module it imports: the tabs, dialogs and cards it renders. */
const SOURCE_FILES: string[] = [
  PORTAL,
  ...Array.from(read(PORTAL).matchAll(/from\s+"(@\/components\/[^"]+)"/g), (m) => resolveAlias(m[1])).filter((f): f is string => !!f),
];
const SOURCES = new Map(SOURCE_FILES.map((f) => [f, read(f)]));

const WORDISH = /[A-Za-z0-9]/;
/** True when `label` occurs in `text` as a whole label: no letter or digit runs into either end. */
function hasWholeLabel(text: string, label: string): boolean {
  for (let i = text.indexOf(label); i !== -1; i = text.indexOf(label, i + 1)) {
    const before = text[i - 1] ?? " ";
    const after = text[i + label.length] ?? " ";
    if (!WORDISH.test(before) && !WORDISH.test(after)) return true;
  }
  return false;
}
const filesWithLabel = (label: string) => [...SOURCES].filter(([, text]) => hasWholeLabel(text, norm(label))).map(([f]) => f);

/** The visible text of each <TabsTrigger> on the portal (the icon element is skipped). */
const TAB_LABELS: string[] = Array.from(
  read(PORTAL).matchAll(/<TabsTrigger value="[^"]+"[^>]*>\s*(?:<[A-Za-z]+[^>]*\/>)?\s*([^<]+?)\s*<\/TabsTrigger>/g),
  (m) => m[1],
);

const quotedIn = (text: string) => Array.from(text.matchAll(/“([^”]+)”/g), (m) => m[1]);
/** Every piece of reader-facing text, with where it came from. */
const PIECES: Array<{ where: string; text: string }> = [
  ...HELP_ARTICLES.flatMap((a) => [
    { where: `${a.id} title`, text: a.title },
    { where: `${a.id} summary`, text: a.summary },
    ...a.blocks.flatMap((b, i) => (b.type === "steps" ? b.items.map((t, j) => ({ where: `${a.id} block ${i} step ${j + 1}`, text: t })) : [{ where: `${a.id} block ${i}`, text: b.text }])),
  ]),
  ...HELP_FAQS.flatMap((f, i) => [{ where: `faq ${i + 1} q`, text: f.q }, { where: `faq ${i + 1} a`, text: f.a }]),
];
const TITLES = new Set(HELP_ARTICLES.map((a) => a.title));

describe("worker help centre articles (GAP-051)", () => {
  it("reads the portal and the components it renders", () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(10);
    for (const f of ["src/components/worker/WorkerTimesheetsTab.tsx", "src/components/worker/WorkerLeaveTab.tsx", "src/components/compliance/PreShiftComplianceDialog.tsx"]) {
      expect(SOURCE_FILES, f).toContain(f);
    }
    expect(TAB_LABELS).toEqual(expect.arrayContaining(["Today", "Timesheet", "Availability", "Leave", "Payslips", "Help"]));
  });

  it("every quoted label is on screen in WorkerPortal.tsx or a component it renders", () => {
    const problems: string[] = [];
    for (const p of PIECES) {
      for (const q of quotedIn(p.text)) {
        if (TITLES.has(q)) continue; // a cross-reference to another article
        if (filesWithLabel(q).length === 0) problems.push(`${p.where}: “${q}” is not a label in ${PORTAL} or the components it imports`);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("a tab is named by its exact tab label", () => {
    const problems: string[] = [];
    for (const p of PIECES) {
      for (const m of p.text.matchAll(/“([^”]+)”(?= tabs?\b)/g)) {
        if (!TAB_LABELS.includes(m[1])) problems.push(`${p.where}: “${m[1]}” tab is not a portal tab (${TAB_LABELS.join(", ")})`);
      }
    }
    // The tour of the tabs names only tabs.
    const welcome = HELP_ARTICLES.find((a) => a.id === "welcome");
    expect(welcome).toBeDefined();
    for (const b of welcome!.blocks) {
      if (b.type !== "steps") continue;
      for (const item of b.items) for (const q of quotedIn(item)) if (!TAB_LABELS.includes(q)) problems.push(`welcome: “${q}” is not a portal tab`);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("catches the drift GAP-051 recorded", () => {
    // The labels the articles used before the fix are not on the portal, so this test would have failed.
    for (const old of ["Timesheets", "Unavailability"]) expect(TAB_LABELS, old).not.toContain(old);
    expect(filesWithLabel("Clock On")).toEqual([]);
    // A label must stand alone: "Add" is not satisfied by "Address".
    expect(hasWholeLabel("Address", "Add")).toBe(false);
    expect(hasWholeLabel("<Button>Add</Button>", "Add")).toBe(true);
  });

  it("articles have unique ids and known categories", () => {
    const ids = HELP_ARTICLES.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of HELP_ARTICLES) expect(HELP_CATEGORIES, a.id).toContain(a.category);
  });
});
