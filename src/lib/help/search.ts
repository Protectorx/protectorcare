// Search and filtering over the curated help guide library (src/lib/help/guides.ts). Pure functions,
// no network: the help assistant works without AI and for every tenant.

import { HELP_GUIDES, type HelpGuide, type HelpRole, type HelpSurface } from "./guides";
import type { HelpScreen } from "./screens";
import { redactHelpQuestion } from "../../../supabase/functions/_shared/help-answer-ai";

const HELP_ROLE_SET = new Set<string>(["platform_admin", "company_admin", "manager", "employee", "viewer"]);

/** Guides this person can actually follow: their role, their surface, and their tenant's modules. */
export function guidesFor(opts: {
  roles: readonly string[];
  enabledModules: readonly string[] | null;
  surface: HelpSurface;
  guides?: HelpGuide[];
}): HelpGuide[] {
  const { roles, enabledModules, surface, guides = HELP_GUIDES } = opts;
  const mine = roles.filter((r) => HELP_ROLE_SET.has(r)) as HelpRole[];
  const isPlatformAdmin = mine.includes("platform_admin");
  return guides.filter((g) => {
    if (g.surface !== surface) return false;
    if (!g.roles.some((r) => mine.includes(r))) return false;
    // Platform admins see every module's guides (they administer every tenant). Others only see
    // guides whose modules are switched on — a guide to a page they can't open would be a dead end.
    if (isPlatformAdmin || g.modules.length === 0) return true;
    if (!enabledModules) return false;
    return g.modules.every((m) => enabledModules.includes(m));
  });
}

const SYNONYMS: Record<string, string[]> = {
  price: ["pricing", "rate", "cost", "fee", "charge"],
  client: ["participant", "customer", "resident"],
  mfa: ["2fa", "authenticator", "totp", "factor"],
  details: ["profile", "name", "info", "information"],
  edit: ["update", "change", "modify"],
  add: ["create", "new", "make"],
  on: ["enable", "activate", "activated", "enabled"],
  off: ["disable", "deactivate", "disabled"],
  employee: ["worker", "staff", "carer"],
  leave: ["holiday", "vacation"],
  password: ["passcode"],
  delete: ["archive", "erase"],
  assign: ["allocate", "allocated", "allocating", "assigned"],
};
const CANON = new Map<string, string>();
for (const [k, vs] of Object.entries(SYNONYMS)) { CANON.set(k, k); for (const v of vs) CANON.set(v, k); }

const STOP = new Set(["how", "do", "i", "to", "a", "an", "the", "my", "can", "where", "is", "what", "in", "of", "for", "and", "or", "me", "we", "our", "you", "it", "with", "set", "up"]);

/** Lower-cases, strips punctuation, drops filler words, stems simple plurals and maps synonyms. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/two[\s-]factor/g, "mfa")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .map((w) => CANON.get(w) ?? w);
}

// Verbs that say what to do but not what to do it to — a guide matching only these is not a match.
const GENERIC = new Set(["add", "edit", "on", "off", "turn", "see", "find", "get", "use", "help"]);

/** One typo apart: a letter added, dropped or changed, or two neighbours swapped ("deelete", "shfit"). */
export function nearlySame(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0, j = 0, skipped = false; j < l.length; j++) {
    if (s[i] === l[j]) { i++; continue; }
    if (skipped) return false;
    skipped = true;
  }
  return true;
}

/** Words of five letters or more that match nothing are swapped for the vocabulary word one typo away. */
function correctTypos(words: string[], vocab: Set<string>): string[] {
  return words.map((w) => {
    if (w.length < 5 || vocab.has(w)) return w;
    for (const v of vocab) if (v.length >= 4 && nearlySame(w, v)) return v;
    return w;
  });
}

export type HelpMatch = { guide: HelpGuide; score: number };

/** Ranked guides for a free-text question. Empty when nothing is a reasonable match. */
export function searchGuides(query: string, guides: HelpGuide[], limit = 5): HelpMatch[] {
  const vocab = new Set(guides.flatMap((g) => [...tokenize(g.title), ...g.keywords.flatMap((k) => tokenize(k)), ...tokenize(g.summary)]));
  const q = Array.from(new Set(correctTypos(tokenize(query), vocab)));
  if (q.length === 0) return [];
  const out: HelpMatch[] = [];
  for (const g of guides) {
    const title = new Set(tokenize(g.title));
    const keys = new Set(g.keywords.flatMap((k) => tokenize(k)));
    const summary = new Set(tokenize(g.summary));
    let score = 0;
    let hits = 0;
    let topical = false;
    for (const w of q) {
      let s = 0;
      if (title.has(w)) s = Math.max(s, 3);
      if (keys.has(w)) s = Math.max(s, 2);
      if (summary.has(w)) s = Math.max(s, 1);
      if (s > 0) { hits += 1; if (!GENERIC.has(w)) topical = true; }
      score += s;
    }
    // Most of the question's meaningful words should land somewhere in the guide.
    if (topical && hits / q.length >= 0.34) out.push({ guide: g, score: score + hits / q.length });
  }
  return out.sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title)).slice(0, limit);
}

export type ScreenMatch = { screen: HelpScreen; score: number };

/**
 * Screens most likely to show how to do what the question asks, best first: words in the screen's title
 * count most, words on its buttons / tabs / fields count too (capped, so a busy screen doesn't win on
 * volume). Typos are corrected against the screens' own words. Empty when nothing topical matches.
 */
export function searchScreens(query: string, screens: HelpScreen[], limit = 6): ScreenMatch[] {
  const indexed = screens.map((s) => ({
    screen: s,
    title: new Set(tokenize(s.title)),
    labels: new Set(s.labels.flatMap((l) => tokenize(l.text))),
  }));
  const vocab = new Set(indexed.flatMap((i) => [...i.title, ...i.labels]));
  const q = Array.from(new Set(correctTypos(tokenize(query), vocab)));
  if (q.length === 0) return [];
  const out: ScreenMatch[] = [];
  for (const i of indexed) {
    let titleHits = 0;
    let labelHits = 0;
    let topical = false;
    for (const w of q) {
      const inTitle = i.title.has(w);
      const inLabels = i.labels.has(w);
      if (inTitle) titleHits++;
      else if (inLabels) labelHits++;
      if ((inTitle || inLabels) && !GENERIC.has(w)) topical = true;
    }
    if (!topical) continue;
    out.push({ screen: i.screen, score: titleHits * 3 + Math.min(labelHits, 4) + (titleHits + labelHits) / q.length });
  }
  return out.sort((a, b) => b.score - a.score || a.screen.title.localeCompare(b.screen.title)).slice(0, limit);
}

/**
 * Strip things that look like personal data before a question leaves the browser. It IS the server's
 * own question scrubber (help-answer-ai.ts redactHelpQuestion: the one help redactor in
 * supabase/functions/_shared/pii-redact.ts — emails, dates, phone and ID numbers, BSBs, account numbers —
 * then the same 300-character cut), imported rather than copied: both files are plain TypeScript with no
 * Deno APIs, so the browser build bundles them (as it does help-answer-ai.ts's HELP_ANSWER_ACTIONS and limits
 * for written-answer.ts). Redacted first, shortened after, so a cut never leaves half a number.
 */
export function redactQuestion(text: string): string {
  return redactHelpQuestion(text);
}
