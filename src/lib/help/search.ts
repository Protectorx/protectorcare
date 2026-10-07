// Search and filtering over the curated help guide library (src/lib/help/guides.ts). Pure functions,
// no network: the help assistant works without AI and for every tenant.

import { HELP_GUIDES, type HelpGuide, type HelpRole, type HelpSurface } from "./guides";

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

export type HelpMatch = { guide: HelpGuide; score: number };

/** Ranked guides for a free-text question. Empty when nothing is a reasonable match. */
export function searchGuides(query: string, guides: HelpGuide[], limit = 5): HelpMatch[] {
  const q = Array.from(new Set(tokenize(query)));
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

/** Strip things that look like personal data before a question leaves the browser. */
export function redactQuestion(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\+?\d[\d\s()-]{6,}\d/g, "[number]")
    .slice(0, 300)
    .trim();
}
