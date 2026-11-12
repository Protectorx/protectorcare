// The whole help guide library: the hand-written guides in guides.ts plus every guide generated from the
// platform documentation (src/lib/help/generated/<folder-key>.ts, written by `npm run docs:guides`).
//
// Each generated file exports GUIDES (its guides) and REVISION (raised by the generator whenever that
// file's set of guide ids changes). The files are collected with import.meta.glob, so a documentation
// folder that starts producing guides never needs an edit here, and two work packages never write the
// same file. The library version is guides.ts's base version plus every file's REVISION: it only goes up,
// and no package has to edit a shared constant (src/test/help-guide-lock.test.ts keeps it honest).

import { HELP_GUIDES, HELP_LIBRARY_VERSION as GUIDES_TS_VERSION } from "./guides";
import type { HelpGuide } from "./guide-types";

/** What a generated file exports. */
export interface GeneratedGuideModule {
  GUIDES: HelpGuide[];
  REVISION: number;
}

/** One generated file, as it was loaded. */
export interface GeneratedGuideFile {
  /** Path relative to src/lib/help, e.g. "./generated/worker.ts". */
  path: string;
  /** The documentation folder key, e.g. "worker" (its lock file is generated/<key>.lock.json). */
  key: string;
  guides: HelpGuide[];
  revision: number;
}

/** Turns import.meta.glob's result into a stable, path-sorted list. Exported for the library tests. */
export function generatedGuideFiles(modules: Record<string, Partial<GeneratedGuideModule>>): GeneratedGuideFile[] {
  return Object.keys(modules)
    .sort()
    .map((path) => {
      const m = modules[path];
      return {
        path,
        key: path.replace(/^.*\//, "").replace(/\.ts$/, ""),
        // A malformed file must not take the app down; the lock test fails on it instead.
        guides: Array.isArray(m.GUIDES) ? m.GUIDES : [],
        revision: Number.isInteger(m.REVISION) && (m.REVISION as number) >= 0 ? (m.REVISION as number) : 0,
      };
    });
}

/** The library from its parts: base guides first, then each generated file's guides in path order. */
export function composeHelpLibrary(
  baseGuides: readonly HelpGuide[],
  baseVersion: number,
  files: readonly GeneratedGuideFile[],
): { guides: HelpGuide[]; version: number } {
  return {
    guides: [...baseGuides, ...files.flatMap((f) => f.guides)],
    version: baseVersion + files.reduce((sum, f) => sum + f.revision, 0),
  };
}

/** The raw generated modules, exactly as loaded (the lock test checks their exports). */
export const GENERATED_GUIDE_MODULES = import.meta.glob<Partial<GeneratedGuideModule>>("./generated/*.ts", { eager: true });

export const GENERATED_GUIDE_FILES: readonly GeneratedGuideFile[] = generatedGuideFiles(GENERATED_GUIDE_MODULES);

/** guides.ts's own version: the base the generated files' revisions are added to. */
export const HELP_LIBRARY_BASE_VERSION = GUIDES_TS_VERSION;

const LIBRARY = composeHelpLibrary(HELP_GUIDES, HELP_LIBRARY_BASE_VERSION, GENERATED_GUIDE_FILES);

/** Every guide: guides.ts plus all generated guides. */
export const ALL_GUIDES: HelpGuide[] = LIBRARY.guides;

/** Sent with guide feedback and unanswered-question reports: base + Σ generated REVISION. */
export const HELP_LIBRARY_VERSION: number = LIBRARY.version;
