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

// Politeness is filler too. Error messages say "Please fix the {n} highlighted fields", so as a searchable word
// "please" made "how do I add a vehicle please" find the incident guide through its errors; "thanks" was
// typo-corrected to "than". Checked before stemming, so "thanks" is listed as typed.
const STOP = new Set([
  "how", "do", "i", "to", "a", "an", "the", "my", "can", "where", "is", "what", "in", "of", "for", "and", "or", "me", "we", "our", "you", "it", "with", "set", "up",
  "please", "thanks", "thank",
]);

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
 * Words people type before a pasted message ("it says …", "I get the error …", "error:"). They are not part of
 * what they saw, so they don't count when judging whether the question IS the message.
 */
const LEAD_IN = /^(?:(?:it|this|that|the (?:app|page|screen|system))\s+(?:says|said|shows|showed)|i\s+(?:get|got|see|saw|keep getting|am getting)(?:\s+(?:this|the|an|a))?(?:\s+(?:error|message|warning))?|(?:the\s+)?(?:error|message|warning)(?:\s+(?:says|is|was))?|getting|says)\s+/;

/** What was typed, comparable and without a lead-in. */
const typedText = (query: string) => {
  let q = comparable(query);
  for (let m = LEAD_IN.exec(q); m && m[0].length < q.length; m = LEAD_IN.exec(q)) q = q.slice(m[0].length);
  return q;
};

const fixedFragments = (e: HelpGuideError) => e.message.split(/{[^}]*}/).map(comparable).filter(Boolean);
const wordCount = (s: string) => (s ? s.split(" ").length : 0);

/**
 * Words too common in messages to show that a question is about one ("cannot", "this", "not" …): a typed piece
 * of a message must hold meaningful words, not just these (or GENERIC verbs). Stems as tokenize leaves them:
 * "this" → "thi"; "has" is too short to be stemmed.
 */
const STOCK = new Set(["cannot", "not", "thi", "that", "these", "those", "already", "been", "has", "any", "all", "no", "yet", "only", "when", "then"]);
const meaningfulWords = (text: string) => tokenize(text).filter((w) => !GENERIC.has(w) && !STOCK.has(w)).length;

/**
 * The words a pasted message has where its {placeholders} were — a worker's name and times, the reason the app
 * gave ("the worker's NDIS screening clearance is barred, suspended, excluded or expired"), module names. They
 * are part of the message the person saw, so up to this many per placeholder never count against the quote.
 */
const FILL_MAX = 16;

/**
 * How the question lines up with the message, after any lead-in: the message's fixed fragments (the text
 * between {placeholders}) found in order, each placeholder's words in between. `fixed`: the message's own
 * words typed. `outside`: typed words that are not the message — before its first fragment (unless the
 * message starts with a placeholder), after its last (unless it ends with one), and any placeholder's words
 * beyond FILL_MAX. `complete`: every fragment was found. A paste that stops early (`complete` false) still
 * holds the first fragment whole, then a placeholder's words and perhaps the start of the next fragment;
 * `crossed`: it went on past that first fragment.
 */
type QuoteMatch = { fixed: number; meaningful: boolean; outside: number; complete: boolean; crossed: boolean };

function matchQuote(query: string, e: HelpGuideError): QuoteMatch | null {
  const parts = e.message.split(/{[^}]*}/).map(comparable);
  const frags = parts.filter(Boolean).map((f) => f.split(" "));
  if (frags.length === 0) return null;
  const startsOpen = parts.length > 1 && !parts[0];
  const endsOpen = parts.length > 1 && !parts[parts.length - 1];
  const typed = typedText(query);
  const words = typed ? typed.split(" ") : [];
  const find = (frag: string[], from: number) => {
    for (let i = from; i + frag.length <= words.length; i++) if (frag.every((w, k) => words[i + k] === w)) return i;
    return -1;
  };
  const first = find(frags[0], 0);
  if (first < 0) return null;
  let outside = startsOpen ? Math.max(0, first - FILL_MAX) : first;
  const fill = (n: number) => { outside += Math.max(0, n - FILL_MAX); };
  const fixedWords = [...frags[0]];
  const result = (complete: boolean, crossed: boolean): QuoteMatch => ({
    fixed: fixedWords.length, meaningful: meaningfulWords(fixedWords.join(" ")) > 0, outside, complete, crossed,
  });
  let pos = first + frags[0].length;
  for (let i = 1; i < frags.length; i++) {
    const at = find(frags[i], pos);
    if (at >= 0) { fill(at - pos); fixedWords.push(...frags[i]); pos = at + frags[i].length; continue; }
    // The paste stops early: what is left is this placeholder's words, perhaps then the start of the next fragment.
    const tail = words.slice(pos);
    let cut = tail.length;
    for (let s = 0; s < tail.length; s++) {
      const rest = tail.slice(s);
      if (rest.length <= frags[i].length && rest.every((w, k) => frags[i][k] === w)) { cut = s; break; }
    }
    fill(cut);
    fixedWords.push(...tail.slice(cut));
    return result(false, tail.length > 0);
  }
  const after = words.length - pos;
  if (endsOpen) fill(after); else outside += after;
  return result(true, true);
}

/** The message's own words are most (60%) of what was typed — the rest is no description wrapped around it. */
const mostlyMessage = (m: QuoteMatch) => m.fixed / (m.fixed + m.outside) >= 0.6;

/**
 * The question IS the message, word for word: all its fixed fragments, in order, with whatever the app put in
 * its placeholders between them; at least three fixed words, so a short message such as "Not allowed" is never
 * "quoted"; and mostly the message (mostlyMessage), so a sentence that merely contains "the file … is too large
 * for upload" is a description, not a quote.
 */
function quotesVerbatim(query: string, e: HelpGuideError): boolean {
  const m = matchQuote(query, e);
  return !!m && m.complete && m.fixed >= 3 && mostlyMessage(m);
}

/**
 * The start of the message, cut off: its first fragment whole, then on into a placeholder's words and perhaps
 * part of the next fragment — "The worker already has Jane Smith 9:00 AM–5:00 PM on Mon 12 Nov — the hours
 * overlap" (the first sentence of a longer message). At least three fixed words, one of them meaningful.
 */
function quotesStart(query: string, e: HelpGuideError): boolean {
  const m = matchQuote(query, e);
  return !!m && !m.complete && m.crossed && m.fixed >= 3 && m.meaningful && mostlyMessage(m);
}

/**
 * A piece of the message: everything typed (after any lead-in) is one contiguous run of one of the message's
 * fixed fragments, of at least two words — two of them meaningful, or one when the run is three words or more
 * or is the whole fragment. "Cannot roster this worker", "Insufficient funding", "the hours overlap" and the
 * whole of "Not allowed" are pieces of their messages; "a worker" is not, and neither is "what time does a
 * shift start", which shares words with a message but is no run of it.
 */
function quotesPiece(query: string, e: HelpGuideError): boolean {
  const typed = typedText(query);
  const n = wordCount(typed);
  if (n < 2) return false;
  const meaningful = meaningfulWords(typed);
  if (meaningful === 0) return false;
  return fixedFragments(e).some((f) => ` ${f} `.includes(` ${typed} `) && (meaningful >= 2 || n >= 3 || typed === f));
}

/**
 * An error a guide card leads with. `verbatim`: the question is the whole message, so the card may say "the
 * message you saw"; otherwise it says "if you saw this message".
 */
export type HelpErrorLead = { error: HelpGuideError; verbatim: boolean };

/**
 * Which of the guide's errors its card should lead with for this question, or null. Design §3.3 says to lead
 * "when the match came from an error"; the one sure sign of that is the person typing the message itself:
 *  1. the question is the whole message, word for word (quotesVerbatim) — "the message you saw";
 *  2. the message's start, cut off (quotesStart), or everything typed is a piece of one message (quotesPiece)
 *     — "if you saw this message".
 * Sharing words with a message is not enough: "what time does a shift start" shares words with "The worker
 * already has … on … — the hours overlap" and is no question about it. So a card found by its own words, or
 * picked by the AI, opens with its steps and lists its errors after them, and a mistyped or paraphrased
 * message doesn't lead either (the error is still listed). Ties go to the longer message, so the message that
 * was pasted beats a shorter one contained in it.
 */
export function guideErrorLead(query: string, guide: HelpGuide): HelpErrorLead | null {
  const errors = guide.errors ?? [];
  if (errors.length === 0 || !query.trim()) return null;
  const longest = (list: HelpGuideError[]) =>
    [...list].sort((a, b) => fixedFragments(b).join(" ").length - fixedFragments(a).join(" ").length)[0];
  const verbatim = errors.filter((e) => quotesVerbatim(query, e));
  if (verbatim.length) return { error: longest(verbatim), verbatim: true };
  const pieces = errors.filter((e) => quotesStart(query, e) || quotesPiece(query, e));
  if (pieces.length) return { error: longest(pieces), verbatim: false };
  return null;
}

/**
 * A message as a reader sees it: a run of {placeholders} and the separators between them ("{start}–{end}")
 * becomes one "…", and a full stop that ends the message straight after one is dropped (a full stop with
 * more text after it stays). Returned as parts so the panel can tell a screen reader what the "…" is.
 */
export function errorMessageParts(message: string): Array<{ text: string } | { placeholder: true }> {
  const parts: Array<{ text: string } | { placeholder: true }> = [];
  const re = /\{[^}]*\}(?:[\s–—-]*\{[^}]*\})*(?:\.(?=\s*$))?/g;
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
