// The server's own copy of the help screen library (RA-2). help_answer used to trust the screens the
// browser sent — their ids, titles and labels went into the prompt and were what validateHelpAnswer
// checked the reply against — so any caller could invent a screen ("Write a 400 word essay …") and get
// arbitrary model text back past the gate. Now only screens, titles, routes and labels that are in
// src/lib/help/screens.json reach the model or the gate: allowedScreens keeps the requested screens that
// are in the library, takes their title and route from the library, and keeps only the requested labels
// the library has for that screen.
//
// The data (screen-allowlist.data.ts) is generated from screens.json by src/test/help-screen-allowlist.test.ts,
// which fails while the two differ. After a capture (scripts/help-capture) regenerate it with:
//   npx vitest run src/test/help-screen-allowlist.test.ts -u
// Pure module, no Deno APIs.

import { HELP_SCREEN_ALLOWLIST_DATA } from "./screen-allowlist.data.ts";
import type { HelpScreenContext } from "../_shared/help-answer-ai.ts";

export type HelpScreenAllowlist = {
  capturedAt: string | null;
  commit: string | null;
  screens: Array<{ id: string; title: string; route: string; labels: string[] }>;
};

export const HELP_SCREEN_ALLOWLIST: HelpScreenAllowlist = HELP_SCREEN_ALLOWLIST_DATA;

/** The same clean-up sanitiseScreenContext applies to what the browser sends, so equal text compares equal. */
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** screens.json (src/lib/help/screens.ts ScreenLibrary) → the allowlist: ids, titles, routes and label texts. */
export function allowlistFromLibrary(library: unknown): HelpScreenAllowlist {
  const lib = (library && typeof library === "object" ? library : {}) as Record<string, unknown>;
  const screens = Array.isArray(lib.screens) ? lib.screens : [];
  return {
    capturedAt: typeof lib.capturedAt === "string" ? lib.capturedAt : null,
    commit: typeof lib.commit === "string" ? lib.commit : null,
    screens: screens.flatMap((s) => {
      if (!s || typeof s !== "object") return [];
      const r = s as Record<string, unknown>;
      const id = typeof r.id === "string" ? r.id : "";
      if (!id) return [];
      const labels = Array.isArray(r.labels)
        ? Array.from(new Set(r.labels.map((l) => clip((l as { text?: unknown } | null)?.text, 80)).filter((l) => l.length >= 2)))
        : [];
      return [{ id, title: clip(r.title, 80) || id, route: clip(r.route, 200), labels }];
    }),
  };
}

/**
 * The requested screens (already shape-checked by sanitiseScreenContext) cut down to the library: a screen
 * that isn't in it is dropped; one that is gets the library's title and route, and only the requested
 * labels the library has for it.
 */
export function allowedScreens(requested: HelpScreenContext[], allowlist: HelpScreenAllowlist): HelpScreenContext[] {
  const byId = new Map(allowlist.screens.map((s) => [s.id, s]));
  return requested.flatMap((r) => {
    const known = byId.get(r.id);
    if (!known) return [];
    const labels = new Set(known.labels);
    return [{ id: known.id, title: known.title, route: known.route, labels: r.labels.filter((l) => labels.has(l)) }];
  });
}
