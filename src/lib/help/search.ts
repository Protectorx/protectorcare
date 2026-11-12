// Search and filtering over the help guide library (src/lib/help/library.ts: guides.ts plus the guides
// generated from the platform documentation). Pure functions, no network: the help assistant works
// without AI and for every tenant.

import type { HelpGuide, HelpGuideError, HelpPortalPersona, HelpRole, HelpSurface } from "./guide-types";
import { HELP_PORTAL_PERSONAS } from "./guide-types";
import { ALL_GUIDES } from "./library";
import type { HelpPersona, HelpScreen } from "./screens";
import type { EntityCaps } from "../entity-sections";
import { redactHelpQuestion } from "../../../supabase/functions/_shared/help-answer-ai";

const HELP_ROLE_SET = new Set<string>(["platform_admin", "company_admin", "manager", "employee", "viewer"]);
const STAFF_PERSONAS = new Set<string>(["staff_admin", "staff_employee"]);
const PORTAL_PERSONAS = new Set<string>(HELP_PORTAL_PERSONAS);

export interface GuidesForOptions {
  /** The person's web roles (anything that isn't a help role, such as auditor, is ignored). */
  roles: readonly string[];
  /** The tenant's switched-on modules; null while unknown (module guides stay hidden). */
  enabledModules: readonly string[] | null;
  surface: HelpSurface;
  /** Defaults to the whole library (ALL_GUIDES). */
  guides?: readonly HelpGuide[];
  /**
   * The panel's answer personas (src/lib/help/personas.ts). Role-audience guides need a staff persona
   * (staff_admin or staff_employee) among them; portal guides need their own persona. Leaving it out
   * means a staff caller, which is how every caller worked before personas existed.
   */
  personas?: readonly HelpPersona[];
  /** /entity sections this person can open (entitySections(caps) ids). A guide tied to a section needs it. */
  entitySections?: readonly string[];
  /** Owner/admin capabilities in their firm or provider space. A guide with entityCap needs that cap. */
  entityCaps?: Partial<Pick<EntityCaps, "pmAdmin" | "owner">>;
  /** usePrtcasOperator(). A platform_admin is an operator by definition, so their role counts too. */
  isPrtcasOperator?: boolean;
}

/**
 * Guides this person can actually follow, on this surface. A guide is shown when:
 *  - its audience matches: it shares a role with them and they are a staff caller, or it shares a portal
 *    persona with them (an account guide can have both, and either is enough);
 *  - on the role path only, its modules are switched on (platform admins see every module's guides);
 *    portal pages have no module gate;
 *  - its entitySection is one they can open, its entityCap is one they hold, and a prtcasOnly guide is
 *    shown to PRTCAS operators only (platform admins included in that rule: they are operators).
 */
export function guidesFor(opts: GuidesForOptions): HelpGuide[] {
  const { roles, enabledModules, surface, guides = ALL_GUIDES, personas, entitySections, entityCaps, isPrtcasOperator } = opts;
  const mine = roles.filter((r) => HELP_ROLE_SET.has(r)) as HelpRole[];
  const isPlatformAdmin = mine.includes("platform_admin");
  const staffCaller = personas === undefined || personas.some((p) => STAFF_PERSONAS.has(p));
  const portal = new Set<string>((personas ?? []).filter((p) => PORTAL_PERSONAS.has(p)));
  const sections = new Set<string>(entitySections ?? []);
  const operator = isPrtcasOperator === true || isPlatformAdmin;
  return guides.filter((g) => {
    if (g.surface !== surface) return false;
    if (g.entitySection && !sections.has(g.entitySection)) return false;
    if (g.entityCap && entityCaps?.[g.entityCap] !== true) return false;
    if (g.prtcasOnly && !operator) return false;
    if ((g.personas ?? []).some((p: HelpPortalPersona) => portal.has(p))) return true;
    if (!staffCaller || !g.roles.some((r) => mine.includes(r))) return false;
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

/** An error message's searchable words: its fixed text, without the {placeholder} names. */
function errorWords(e: HelpGuideError): string[] {
  return tokenize(e.message.replace(/\{[^}]*\}/g, " "));
}

/**
 * Ranked guides for a free-text question. Empty when nothing is a reasonable match. Words in the title
 * count 3, keywords and error messages (errors[].message, so a pasted "Cannot roster …" finds its guide)
 * 2, the summary 1. Steps are not searched.
 */
export function searchGuides(query: string, guides: readonly HelpGuide[], limit = 5): HelpMatch[] {
  const vocab = new Set(guides.flatMap((g) => [
    ...tokenize(g.title), ...g.keywords.flatMap((k) => tokenize(k)), ...tokenize(g.summary), ...(g.errors ?? []).flatMap(errorWords),
  ]));
  const q = Array.from(new Set(correctTypos(tokenize(query), vocab)));
  if (q.length === 0) return [];
  const out: HelpMatch[] = [];
  for (const g of guides) {
    const title = new Set(tokenize(g.title));
    const keys = new Set(g.keywords.flatMap((k) => tokenize(k)));
    const summary = new Set(tokenize(g.summary));
    const errors = new Set((g.errors ?? []).flatMap(errorWords));
    let score = 0;
    let hits = 0;
    let topical = false;
    for (const w of q) {
      let s = 0;
      if (title.has(w)) s = Math.max(s, 3);
      if (keys.has(w) || errors.has(w)) s = Math.max(s, 2);
      if (summary.has(w)) s = Math.max(s, 1);
      if (s > 0) { hits += 1; if (!GENERIC.has(w)) topical = true; }
      score += s;
    }
    // Most of the question's meaningful words should land somewhere in the guide.
    if (topical && hits / q.length >= 0.34) out.push({ guide: g, score: score + hits / q.length });
  }
  return out.sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title)).slice(0, limit);
}

/**
 * The most catalogue entries the browser sends the AI guide picker. The server's hard limit
 * (HELP_AI_MAX_CATALOGUE, 80) stays as a backstop; the browser never sends the whole visible library.
 */
export const HELP_PICKER_CATALOGUE_MAX = 40;

/**
 * The guides to offer the AI picker for a question keyword search couldn't answer: every visible guide,
 * ranked by a looser score than searchGuides (same weights, but no "most words must match" threshold and
 * no topical test, so a guide sharing one word still ranks above one sharing none), ties broken by title,
 * and cut to `limit`. Guides sharing no word are kept to fill the list: the picker exists for questions
 * worded differently from every guide.
 */
export function pickerCatalogue(query: string, guides: readonly HelpGuide[], limit = HELP_PICKER_CATALOGUE_MAX): HelpGuide[] {
  const q = Array.from(new Set(tokenize(query)));
  const scored = guides.map((g) => {
    const title = new Set(tokenize(g.title));
    const keys = new Set(g.keywords.flatMap((k) => tokenize(k)));
    const summary = new Set(tokenize(g.summary));
    const errors = new Set((g.errors ?? []).flatMap(errorWords));
    let score = 0;
    for (const w of q) score += title.has(w) ? 3 : keys.has(w) || errors.has(w) ? 2 : summary.has(w) ? 1 : 0;
    return { guide: g, score };
  });
  return scored
    .sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title))
    .slice(0, Math.max(0, limit))
    .map((s) => s.guide);
}

/** A message's fixed text in comparable form: lower case, punctuation as spaces, single spaces. */
const comparable = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The question contains the error message word for word: every fixed fragment between its {placeholders}
 * appears in the question, and those fragments hold at least two words between them (so a one-word
 * message such as "Error" is never "quoted").
 */
function quotesVerbatim(query: string, e: HelpGuideError): boolean {
  const fragments = e.message.split(/\{[^}]*\}/).map(comparable).filter(Boolean);
  if (fragments.join(" ").split(" ").length < 2) return false;
  const q = ` ${comparable(query)} `;
  return fragments.every((f) => q.includes(` ${f} `));
}

/** An error a guide card leads with, and whether the question quoted it word for word. */
export type HelpErrorLead = { error: HelpGuideError; verbatim: boolean };

/**
 * Which of the guide's errors its card should lead with for this question (design §3.3: "when the match came
 * from an error, lead with that error's meaning and fix"), or null:
 *  - the question contains an error message word for word (someone pasted what they saw): lead with it,
 *    as "the message you saw";
 *  - the guide matches the question only because of an error message — its own title, keywords and summary
 *    would not pass searchGuides' test — lead with the error that shares most words with the question, but
 *    never claim the person saw it (verbatim: false: "if you saw this message").
 * When the guide's own words match ("how do I roster a worker" → "Roster a shift"), the card leads with the
 * steps and lists the errors after them. Ties go to the error sharing more words with the question, so the
 * longer message that was pasted beats a shorter one contained in it.
 */
export function guideErrorLead(query: string, guide: HelpGuide): HelpErrorLead | null {
  const errors = guide.errors ?? [];
  const q = Array.from(new Set(tokenize(query)));
  if (errors.length === 0 || q.length === 0) return null;
  const qs = new Set(q);
  let best: { error: HelpGuideError; verbatim: boolean; shared: number; topical: boolean } | null = null;
  for (const e of errors) {
    const words = new Set(errorWords(e));
    const sharedWords = [...words].filter((w) => qs.has(w));
    const cand = { error: e, verbatim: quotesVerbatim(query, e), shared: sharedWords.length, topical: sharedWords.some((w) => !GENERIC.has(w)) };
    if (cand.shared === 0 && !cand.verbatim) continue;
    if (!best || (cand.verbatim && !best.verbatim) || (cand.verbatim === best.verbatim && cand.shared > best.shared)) best = cand;
  }
  if (!best) return null;
  if (best.verbatim) return { error: best.error, verbatim: true };
  // Would the guide match on its own words? (searchGuides' test, without the error messages.)
  const own = new Set([...tokenize(guide.title), ...guide.keywords.flatMap((k) => tokenize(k)), ...tokenize(guide.summary)]);
  const ownHits = q.filter((w) => own.has(w));
  const ownMatch = ownHits.some((w) => !GENERIC.has(w)) && ownHits.length / q.length >= 0.34;
  return !ownMatch && best.topical ? { error: best.error, verbatim: false } : null;
}

/**
 * A message as a reader sees it: a run of {placeholders} and the separators between them ("{start}–{end}")
 * becomes one "…", and a full stop straight after one is dropped. Returned as parts so the "…" can be
 * announced ("details") rather than skipped by screen readers.
 */
export function errorMessageParts(message: string): Array<{ text: string } | { placeholder: true }> {
  const parts: Array<{ text: string } | { placeholder: true }> = [];
  const re = /\{[^}]*\}(?:[\s–—-]*\{[^}]*\})*\.?/g;
  let last = 0;
  for (const m of message.matchAll(re)) {
    if (m.index! > last) parts.push({ text: message.slice(last, m.index) });
    parts.push({ placeholder: true });
    last = m.index! + m[0].length;
  }
  if (last < message.length) parts.push({ text: message.slice(last) });
  return parts;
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
