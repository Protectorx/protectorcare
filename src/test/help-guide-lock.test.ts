// The generated guide files and their locks (src/lib/help/generated/<key>.ts + <key>.lock.json), and the
// library version built from them. The generator (scripts/docs/build-guides.mjs) writes each pair
// together; this test fails when they disagree, which is what a hand edit or a half-committed run leaves:
//
//   * a guide whose reader-facing text changed must have a higher version than its lock records
//     (feedback is stored per guide version, so changed words under the same version mix up the votes);
//   * versions never go down;
//   * the file's guide ids are exactly its lock's ids. The lock records no REVISION, so the "ids changed,
//     so REVISION went up" rule is applied by the generator, which compares against the committed file
//     when it rewrites both; a committed pair whose ids disagree was not written by it;
//   * HELP_LIBRARY_VERSION is guides.ts's base plus every file's REVISION.

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { HelpGuide } from "@/lib/help/guide-types";
import { HELP_GUIDES, HELP_LIBRARY_VERSION as GUIDES_TS_VERSION } from "@/lib/help/guides";
import {
  ALL_GUIDES, GENERATED_GUIDE_FILES, GENERATED_GUIDE_MODULES, HELP_LIBRARY_BASE_VERSION, HELP_LIBRARY_VERSION,
  composeHelpLibrary, generatedGuideFiles, type GeneratedGuideFile,
} from "@/lib/help/library";
import { guideHash } from "../../scripts/docs/build-guides.mjs";
import { FOLDER_KEYS } from "../../scripts/docs/parse-docs.mjs";

const ROOT = resolve(__dirname, "../..");
const GENERATED_DIR = resolve(ROOT, "src/lib/help/generated");

type Lock = Record<string, { version: number; hash: string }>;

/** What is wrong between one generated file and its lock (null lock = the lock file is missing). */
function lockProblems(file: Pick<GeneratedGuideFile, "key" | "guides" | "revision">, lock: Lock | null): string[] {
  const p: string[] = [];
  const at = `generated/${file.key}`;
  if (lock === null) return [`${at}.lock.json is missing: run npm run docs:guides`];
  if (file.guides.length > 0 && !(Number.isInteger(file.revision) && file.revision >= 1)) p.push(`${at}.ts: REVISION must be 1 or more once the file has guides`);
  const ids = file.guides.map((g) => g.id).sort();
  const locked = Object.keys(lock).sort();
  if (ids.join("\n") !== locked.join("\n")) {
    p.push(`${at}: guide ids [${ids.join(", ")}] differ from the lock's [${locked.join(", ")}] — run npm run docs:guides (it raises REVISION when ids change)`);
  }
  for (const g of file.guides) {
    const was = lock[g.id];
    if (!was) continue;
    if (g.version < was.version) p.push(`${at}: "${g.id}" version ${g.version} is lower than the locked ${was.version}; versions only go up`);
    else if (guideHash(g) !== was.hash && g.version <= was.version) p.push(`${at}: "${g.id}" changed but is still version ${g.version}; raise its version in the documentation's help-guide block`);
  }
  return p;
}

const readLock = (key: string): Lock | null => {
  const f = resolve(GENERATED_DIR, `${key}.lock.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Lock) : null;
};
const onDisk = (suffix: string) => (existsSync(GENERATED_DIR) ? readdirSync(GENERATED_DIR).filter((f) => f.endsWith(suffix)) : []);

describe("generated guide files", () => {
  it("each exports GUIDES (an array) and REVISION (a whole number)", () => {
    for (const [path, m] of Object.entries(GENERATED_GUIDE_MODULES)) {
      expect(Array.isArray(m.GUIDES), `${path} GUIDES`).toBe(true);
      expect(Number.isInteger(m.REVISION) && (m.REVISION as number) >= 0, `${path} REVISION`).toBe(true);
    }
  });

  it("every generated file on disk is in the library, under a documentation folder's key", () => {
    const loaded = GENERATED_GUIDE_FILES.map((f) => `${f.key}.ts`);
    expect(loaded).toEqual(onDisk(".ts").sort());
    const keys = new Set<string>(Object.values(FOLDER_KEYS as Record<string, string>));
    for (const f of GENERATED_GUIDE_FILES) expect(keys.has(f.key), `${f.path} is not a documentation folder key`).toBe(true);
  });

  it("every lock file belongs to a generated file", () => {
    const keys = new Set(GENERATED_GUIDE_FILES.map((f) => f.key));
    for (const l of onDisk(".lock.json")) expect(keys.has(l.replace(/\.lock\.json$/, "")), `${l} has no generated .ts`).toBe(true);
  });

  it("each file agrees with its lock: same ids, and changed text only under a higher version", () => {
    expect(GENERATED_GUIDE_FILES.flatMap((f) => lockProblems(f, readLock(f.key)))).toEqual([]);
  });

  it("HELP_LIBRARY_VERSION is guides.ts's base plus every generated REVISION", () => {
    expect(HELP_LIBRARY_BASE_VERSION).toBe(GUIDES_TS_VERSION);
    const revisions = Object.values(GENERATED_GUIDE_MODULES).reduce((sum, m) => sum + (m.REVISION as number), 0);
    expect(HELP_LIBRARY_VERSION).toBe(GUIDES_TS_VERSION + revisions);
  });

  it("the library is guides.ts followed by every generated guide", () => {
    expect(ALL_GUIDES).toEqual([...HELP_GUIDES, ...GENERATED_GUIDE_FILES.flatMap((f) => f.guides)]);
  });
});

// ── The same rules on fixture files, so they are tested before any documentation folder has guides. ──
function guide(id: string, over: Partial<HelpGuide> = {}): HelpGuide {
  return {
    id, version: 1, title: `Fixture ${id}`, summary: "A fixture guide for the lock rules.", keywords: [id], roles: [], personas: ["worker"],
    modules: [], surface: "desktop", route: "/worker", steps: [{ text: "Fixture step one." }, { text: "Fixture step two." }],
    checks: [{ file: "src/App.tsx", text: "<Route path=" }], ...over,
  };
}
const lockOf = (guides: HelpGuide[]): Lock => Object.fromEntries(guides.map((g) => [g.id, { version: g.version, hash: guideHash(g) }]));

describe("lock rules (fixture files)", () => {
  const a = guide("fixture-a");
  const b = guide("fixture-b");
  const file = (guides: HelpGuide[], revision = 1) => ({ key: "worker", guides, revision });

  it("a file in step with its lock passes", () => {
    expect(lockProblems(file([a, b]), lockOf([a, b]))).toEqual([]);
  });

  it("changed text under the same version fails; under a higher version it passes", () => {
    const lock = lockOf([a]);
    for (const change of [
      { title: "Fixture a, retitled" }, { summary: "A different summary for the lock rules." }, { lead: "A new lead." },
      { when: ["A new precondition."] }, { notes: ["A new note."] }, { steps: [{ text: "Fixture step one." }, { text: "Fixture step two.", route: "/worker?tab=today" }] },
      { errors: [{ message: "A new message", meaning: "m", fix: "f" }] },
    ] as Partial<HelpGuide>[]) {
      expect(lockProblems(file([{ ...a, ...change }]), lock).join(), JSON.stringify(change)).toMatch(/changed but is still version 1/);
      expect(lockProblems(file([{ ...a, ...change, version: 2 }]), lock), JSON.stringify(change)).toEqual([]);
    }
  });

  it("metadata outside the reader-facing text does not count as a change", () => {
    expect(lockProblems(file([{ ...a, keywords: ["other"], modules: ["hr"] }]), lockOf([a]))).toEqual([]);
  });

  it("a version that goes down fails", () => {
    expect(lockProblems(file([{ ...a, version: 1 }]), lockOf([{ ...a, version: 2 }])).join()).toMatch(/lower than the locked 2/);
  });

  it("ids that differ from the lock fail, either way round", () => {
    expect(lockProblems(file([a, b]), lockOf([a])).join()).toMatch(/differ from the lock/);
    expect(lockProblems(file([a]), lockOf([a, b])).join()).toMatch(/differ from the lock/);
  });

  it("a missing lock, or a file with guides and REVISION 0, fails", () => {
    expect(lockProblems(file([a]), null).join()).toMatch(/lock\.json is missing/);
    expect(lockProblems(file([a], 0), lockOf([a])).join()).toMatch(/REVISION must be 1 or more/);
  });
});

describe("library composition (fixture files)", () => {
  const x = guide("fixture-x");
  const y = guide("fixture-y");

  it("orders files by path, names them by key, and adds their revisions to the base version", () => {
    const files = generatedGuideFiles({
      "./generated/worker.ts": { GUIDES: [y], REVISION: 3 },
      "./generated/firms.ts": { GUIDES: [x], REVISION: 2 },
    });
    expect(files.map((f) => f.key)).toEqual(["firms", "worker"]);
    const lib = composeHelpLibrary(HELP_GUIDES, 2, files);
    expect(lib.version).toBe(2 + 2 + 3);
    expect(lib.guides.map((g) => g.id)).toEqual([...HELP_GUIDES.map((g) => g.id), "fixture-x", "fixture-y"]);
  });

  it("with no generated files the library is guides.ts at its own version", () => {
    expect(composeHelpLibrary(HELP_GUIDES, GUIDES_TS_VERSION, generatedGuideFiles({}))).toEqual({ guides: HELP_GUIDES, version: GUIDES_TS_VERSION });
  });

  it("a malformed file adds nothing rather than breaking the app (and the export test above fails on it)", () => {
    const files = generatedGuideFiles({ "./generated/provider.ts": { REVISION: -1 } });
    expect(files).toEqual([{ path: "./generated/provider.ts", key: "provider", guides: [], revision: 0 }]);
  });
});
