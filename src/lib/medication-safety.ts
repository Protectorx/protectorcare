/**
 * Medication ↔ allergy cross-check.
 *
 * WHAT WAS WRONG. The eMAR would happily accept "Penicillin 500mg" as a medication for a person
 * with a recorded penicillin allergy, and then accept an administration against it, with no warning
 * anywhere. The allergy was on file in `client_allergies` and simply never consulted. This module is
 * the consultation: given a medication name and the person's recorded allergies, it says whether
 * giving that drug contradicts the record, and why.
 *
 * DESIGN NOTES
 *   • Pure TypeScript, no React / no Supabase, so it is unit-testable and can be called from any
 *     surface that prescribes or administers (eMAR today; shift completion and the worker app next).
 *   • Matching is token-based, not substring-based. A naive `includes()` matches "ace" inside
 *     "paracetamol" and an alert nobody believes is worse than no alert at all — clinicians switch
 *     off. Tokens shorter than 4 characters are ignored for the same reason.
 *   • Brand names, salts, dose strengths and dose forms are stripped before comparison, so
 *     "Amoxil 500mg capsules" and "amoxicillin" compare as the same drug.
 *   • A class alias list carries the cases that matter most in Australian community care: the
 *     penicillins, NSAIDs, sulfonamides ("sulfa"), opioids and the common antibiotic families. An
 *     allergy to "penicillin" therefore flags amoxicillin, which is the exact miss that hurts.
 *   • Cross-reactivity (penicillin ↔ cephalosporin) is reported, but as its own weaker basis so the
 *     UI can word it honestly rather than claiming a direct contradiction.
 *
 * This is a DECISION SUPPORT aid, not a prescribing authority. It never blocks — it demands an
 * explicit, recorded acknowledgement that a prescriber has confirmed the drug despite the record.
 */

import { severityRank } from "@/lib/clinical";

// ---------------------------------------------------------------------------------------------
// 1. Vocabulary
// ---------------------------------------------------------------------------------------------

/**
 * Words that are never a drug identity: dose forms, routes, schedule words, salt suffixes, and the
 * words people type into an allergy field alongside the allergen ("Penicillin — severe rash").
 * Removing them stops "rash" or "sodium" from matching a medication and crying wolf.
 */
const NON_DRUG_TOKENS = new Set<string>([
  // dose forms / routes / presentation
  "tablet", "tablets", "caplet", "caplets", "capsule", "capsules", "oral", "orally", "liquid",
  "solution", "suspension", "syrup", "elixir", "injection", "injectable", "infusion", "cream",
  "ointment", "lotion", "gel", "patch", "patches", "spray", "drops", "inhaler", "inhalation",
  "nebule", "nebules", "nebuliser", "nebulizer", "suppository", "suppositories", "pessary",
  "sachet", "sachets", "powder", "granules", "lozenge", "lozenges", "topical", "subcutaneous",
  "intramuscular", "sublingual", "rectal", "transdermal",
  // release / strength modifiers
  "modified", "release", "sustained", "extended", "controlled", "slow", "forte", "plus", "compound",
  "strength", "dose", "doses", "dosage", "units", "unit", "micrograms", "microgram", "milligram",
  "milligrams", "millilitre", "millilitres",
  // schedule words
  "daily", "twice", "three", "four", "times", "once", "morning", "midday", "evening", "night",
  "nocte", "mane", "when", "required", "needed", "regular", "review",
  // salts and hydrates — chemistry, not identity
  "sodium", "potassium", "calcium", "magnesium", "hydrochloride", "chloride", "sulfate", "sulphate",
  "tartrate", "bitartrate", "maleate", "besylate", "mesylate", "citrate", "succinate", "fumarate",
  "phosphate", "acetate", "nitrate", "bromide", "carbonate", "gluconate", "lactate", "stearate",
  "trihydrate", "monohydrate", "dihydrate", "hemihydrate", "hydrate", "anhydrous", "base", "salt",
  // words people write in an allergy / reaction field
  "allergy", "allergies", "allergic", "reaction", "reactions", "intolerance", "intolerant",
  "sensitive", "sensitivity", "adverse", "unknown", "severe", "moderate", "mild", "none", "nkda",
  "known", "suspected", "possible", "probable", "history", "reported", "patient", "client",
  "participant", "rash", "hives", "urticaria", "itch", "itching", "itchy", "swelling", "swollen",
  "nausea", "vomiting", "diarrhoea", "diarrhea", "wheeze", "wheezing", "breathless", "airway",
  "anaphylaxis", "anaphylactic", "angioedema", "blister", "blistering",
  // filler
  "with", "and", "for", "the", "this", "that", "from", "only", "other", "type", "brand", "generic",
]);

/**
 * Drug classes. An allergy to ANY member flags a medication that is ANY other member.
 *
 * Brand names sit alongside generics deliberately — an Australian care record says "Augmentin" at
 * least as often as "amoxicillin with clavulanic acid", and a class list that only knows generics
 * would miss it.
 */
export const DRUG_CLASSES: Readonly<Record<string, readonly string[]>> = {
  penicillins: [
    "penicillin", "penicillins",
    "amoxicillin", "amoxycillin", "amoxil", "moxiclav", "amoxiclav", "augmentin", "clavulanic",
    "ampicillin", "flucloxacillin", "dicloxacillin", "cloxacillin", "methicillin",
    "benzylpenicillin", "benzathine", "phenoxymethylpenicillin", "procaine",
    "piperacillin", "tazocin", "ticarcillin", "timentin", "alphapen", "cilicaine", "maxipime",
  ],
  cephalosporins: [
    "cephalosporin", "cephalosporins", "cephalexin", "cefalexin", "keflex", "ialex",
    "cefazolin", "cephazolin", "cefaclor", "ceclor", "cefuroxime", "ceftriaxone", "cefotaxime",
    "ceftazidime", "cefepime", "cefalothin", "cephalothin",
  ],
  nsaids: [
    "nsaid", "nsaids", "ibuprofen", "nurofen", "brufen", "advil", "naproxen", "naprosyn", "inza",
    "aspirin", "acetylsalicylic", "aspro", "astrix", "cartia", "disprin", "salicylate",
    "salicylates", "diclofenac", "voltaren", "fenac", "celecoxib", "celebrex", "meloxicam",
    "mobic", "indomethacin", "indocid", "ketoprofen", "ketorolac", "piroxicam", "mefenamic",
    "ponstan", "sulindac", "etoricoxib",
  ],
  sulfonamides: [
    "sulfa", "sulpha", "sulfonamide", "sulfonamides", "sulphonamide", "sulphonamides",
    "sulfamethoxazole", "sulphamethoxazole", "cotrimoxazole", "trimethoprim", "bactrim",
    "resprim", "septrin", "sulfasalazine", "salazopyrin", "sulfadiazine", "sulfadoxine",
  ],
  opioids: [
    "opioid", "opioids", "opiate", "opiates", "narcotic", "codeine", "morphine", "ordine",
    "kapanol", "msmono", "mscontin", "oxycodone", "oxycontin", "endone", "targin", "oxynorm",
    "hydromorphone", "dilaudid", "jurnista", "fentanyl", "durogesic", "sufentanil", "alfentanil",
    "tramadol", "tramal", "zydol", "tapentadol", "palexia", "buprenorphine", "norspan", "temgesic",
    "methadone", "physeptone", "pethidine", "dihydrocodeine", "panadeine", "mersyndol", "nyal",
  ],
  macrolides: [
    "macrolide", "macrolides", "erythromycin", "eryc", "clarithromycin", "klacid",
    "azithromycin", "zithromax", "roxithromycin", "rulide",
  ],
  tetracyclines: [
    "tetracycline", "tetracyclines", "doxycycline", "doryx", "vibramycin", "minocycline",
    "minomycin", "lymecycline",
  ],
  quinolones: [
    "quinolone", "quinolones", "fluoroquinolone", "fluoroquinolones", "ciprofloxacin", "ciproxin",
    "norfloxacin", "noroxin", "moxifloxacin", "avelox", "levofloxacin", "ofloxacin",
  ],
  aminoglycosides: [
    "aminoglycoside", "aminoglycosides", "gentamicin", "tobramycin", "amikacin", "neomycin",
    "streptomycin", "vancomycin" /* not an aminoglycoside, grouped for red-man awareness */,
  ],
  statins: [
    "statin", "statins", "atorvastatin", "lipitor", "simvastatin", "zocor", "rosuvastatin",
    "crestor", "pravastatin", "fluvastatin",
  ],
  ace_inhibitors: [
    "acei", "ramipril", "tritace", "perindopril", "coversyl", "enalapril", "renitec",
    "lisinopril", "captopril", "quinapril", "trandolapril", "fosinopril",
  ],
  paracetamol: [
    "paracetamol", "acetaminophen", "panadol", "panamax", "dymadon", "febridol", "herron",
  ],
  anticonvulsants: [
    "anticonvulsant", "anticonvulsants", "carbamazepine", "tegretol", "lamotrigine", "lamictal",
    "phenytoin", "dilantin", "sodiumvalproate", "valproate", "epilim", "phenobarbitone",
    "phenobarbital",
  ],
  heparins: [
    "heparin", "heparins", "enoxaparin", "clexane", "dalteparin", "fragmin", "fondaparinux",
  ],
  iodine_contrast: [
    "iodine", "iodinated", "povidone", "betadine", "contrast", "iohexol", "omnipaque", "ioversol",
  ],
};

/**
 * Tokens that LOOK like a class member but are a different drug entirely. Penicillamine is a
 * chelating agent, not a penicillin; leaving it in the class list would flag it for every
 * penicillin-allergic person and teach staff to click through the warning.
 */
const NOT_IN_CLASS: Readonly<Record<string, readonly string[]>> = {
  penicillins: ["penicillamine"],
};

/**
 * Classes with a documented, clinically-meaningful cross-sensitivity. Reported separately so the
 * warning can say "possible cross-reactivity" rather than overstating the case.
 */
const CROSS_REACTIVE: ReadonlyArray<readonly [string, string]> = [
  ["penicillins", "cephalosporins"],
];

/** Human wording for a class. */
export const CLASS_LABELS: Readonly<Record<string, string>> = {
  penicillins: "penicillins",
  cephalosporins: "cephalosporins",
  nsaids: "NSAIDs",
  sulfonamides: "sulfonamides (sulfa drugs)",
  opioids: "opioids",
  macrolides: "macrolide antibiotics",
  tetracyclines: "tetracyclines",
  quinolones: "quinolone antibiotics",
  aminoglycosides: "aminoglycosides",
  statins: "statins",
  ace_inhibitors: "ACE inhibitors",
  paracetamol: "paracetamol",
  anticonvulsants: "anticonvulsants",
  heparins: "heparins",
  iodine_contrast: "iodine / contrast media",
};

export function classLabel(className: string): string {
  return CLASS_LABELS[className] ?? className.replace(/_/g, " ");
}

// token → the classes it belongs to (a token may legitimately sit in more than one)
const TOKEN_CLASSES: Map<string, Set<string>> = (() => {
  const map = new Map<string, Set<string>>();
  for (const [className, members] of Object.entries(DRUG_CLASSES)) {
    const excluded = new Set(NOT_IN_CLASS[className] ?? []);
    for (const member of members) {
      if (excluded.has(member)) continue;
      const existing = map.get(member);
      if (existing) existing.add(className);
      else map.set(member, new Set([className]));
    }
  }
  return map;
})();

const CROSS_MAP: Map<string, Set<string>> = (() => {
  const map = new Map<string, Set<string>>();
  for (const [a, b] of CROSS_REACTIVE) {
    if (!map.has(a)) map.set(a, new Set());
    if (!map.has(b)) map.set(b, new Set());
    map.get(a)!.add(b);
    map.get(b)!.add(a);
  }
  return map;
})();

// ---------------------------------------------------------------------------------------------
// 2. Normalisation
// ---------------------------------------------------------------------------------------------

/** Minimum token length considered identifying. Below this, matches are noise ("ace", "vit"). */
export const MIN_TOKEN_LENGTH = 4;

/** Drop a plural "s" so "penicillins" and "penicillin" are one token. Never touches "…ss". */
function singularise(token: string): string {
  if (token.length >= 5 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

/**
 * Identifying tokens of a drug / allergen string: lower-cased, accent-folded, with dose strengths,
 * dose forms, salts and reaction words removed.
 *
 *   normaliseDrugTokens("Penicillin V 500mg tablets")  → ["penicillin"]
 *   normaliseDrugTokens("Amoxil 500mg caps")           → ["amoxil"]
 *   normaliseDrugTokens("Severe rash — sulfa")         → ["sulfa"]
 */
export function normaliseDrugTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const folded = String(raw)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

  const out: string[] = [];
  const seen = new Set<string>();
  for (const piece of folded.split(/[^a-z0-9]+/)) {
    if (!piece) continue;
    // Anything carrying a digit is a strength, a pack size or an item code — never an identity.
    if (/\d/.test(piece)) continue;
    const token = singularise(piece);
    if (token.length < MIN_TOKEN_LENGTH) continue;
    if (NON_DRUG_TOKENS.has(token) || NON_DRUG_TOKENS.has(piece)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

/** The drug classes a name belongs to, via its tokens. */
export function drugClassesOf(raw: string | null | undefined): string[] {
  const classes = new Set<string>();
  for (const token of normaliseDrugTokens(raw)) {
    for (const c of TOKEN_CLASSES.get(token) ?? []) classes.add(c);
  }
  return [...classes].sort();
}

// ---------------------------------------------------------------------------------------------
// 3. The cross-check
// ---------------------------------------------------------------------------------------------

/** The shape this module needs from a `client_allergies` row. Extra columns are ignored. */
export interface AllergyLike {
  allergen: string | null;
  severity?: string | null;
  reaction?: string | null;
  /** A ceased allergy is history, not a contraindication — rows with a value here are skipped. */
  ended_at?: string | null;
}

export type ConflictBasis = "direct" | "class" | "cross_class";

export interface AllergyConflict {
  /** The allergen exactly as it was recorded, so the warning quotes the record. */
  allergen: string;
  severity: string | null;
  reaction: string | null;
  basis: ConflictBasis;
  /** The token (direct) or class key (class / cross_class) the match was made on. */
  matchedOn: string;
  /** Present for class / cross_class matches. */
  className?: string;
  /** One sentence naming the contradiction, suitable for a destructive inline warning. */
  message: string;
}

const BASIS_RANK: Record<ConflictBasis, number> = { direct: 3, class: 2, cross_class: 1 };

/**
 * Does giving `medicationName` contradict any of `allergies`?
 *
 * Returns one conflict per contradicted allergy, strongest first (severity, then how direct the
 * match is). An empty array means nothing on the record contradicts this drug — which is NOT the
 * same as "safe": an allergy nobody wrote down cannot be checked.
 */
export function allergyConflicts(
  medicationName: string | null | undefined,
  allergies: readonly AllergyLike[] | null | undefined,
): AllergyConflict[] {
  const medTokens = normaliseDrugTokens(medicationName);
  if (medTokens.length === 0 || !allergies?.length) return [];

  const medTokenSet = new Set(medTokens);
  const medClasses = new Set<string>();
  for (const token of medTokens) {
    for (const c of TOKEN_CLASSES.get(token) ?? []) medClasses.add(c);
  }

  const medLabel = String(medicationName ?? "").trim();
  const conflicts: AllergyConflict[] = [];

  for (const allergy of allergies) {
    if (allergy?.ended_at) continue;
    const allergen = (allergy?.allergen ?? "").trim();
    if (!allergen) continue;

    const allergenTokens = normaliseDrugTokens(allergen);
    if (allergenTokens.length === 0) continue;

    let hit: { basis: ConflictBasis; matchedOn: string; className?: string } | null = null;

    // (a) the same drug, however it was spelled or branded
    const direct = allergenTokens.find((t) => medTokenSet.has(t));
    if (direct) {
      hit = { basis: "direct", matchedOn: direct };
    } else {
      // (b) the same drug class — the penicillin ↔ amoxicillin case
      const allergenClasses = new Set<string>();
      for (const token of allergenTokens) {
        for (const c of TOKEN_CLASSES.get(token) ?? []) allergenClasses.add(c);
      }
      const shared = [...allergenClasses].find((c) => medClasses.has(c));
      if (shared) {
        hit = { basis: "class", matchedOn: shared, className: shared };
      } else {
        // (c) documented cross-sensitivity between two classes
        for (const c of allergenClasses) {
          const partner = [...(CROSS_MAP.get(c) ?? [])].find((p) => medClasses.has(p));
          if (partner) {
            hit = { basis: "cross_class", matchedOn: partner, className: partner };
            break;
          }
        }
      }
    }

    if (!hit) continue;

    const severity = allergy.severity ?? null;
    const reaction = allergy.reaction ?? null;
    const severityPhrase = severity && severity !== "unknown" ? `${severity} ` : "";
    const reactionPhrase = reaction ? ` (${reaction})` : "";
    const message =
      hit.basis === "direct"
        ? `${medLabel || "This medication"} is the drug this person has a recorded ${severityPhrase}allergy to: ${allergen}${reactionPhrase}.`
        : hit.basis === "class"
          ? `${medLabel || "This medication"} is ${aOrAn(classLabel(hit.className!))}, and this person has a recorded ${severityPhrase}allergy to ${allergen}${reactionPhrase}.`
          : `${medLabel || "This medication"} is ${aOrAn(classLabel(hit.className!))} — possible cross-reactivity with this person's recorded ${severityPhrase}allergy to ${allergen}${reactionPhrase}.`;

    conflicts.push({ allergen, severity, reaction, basis: hit.basis, matchedOn: hit.matchedOn, className: hit.className, message });
  }

  return conflicts.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      BASIS_RANK[b.basis] - BASIS_RANK[a.basis] ||
      a.allergen.localeCompare(b.allergen),
  );
}

function aOrAn(noun: string): string {
  return /^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`;
}

/** True when at least one conflict is severe enough that a prescriber sign-off is not optional. */
export function hasSevereConflict(conflicts: readonly AllergyConflict[]): boolean {
  return conflicts.some((c) => severityRank(c.severity) >= 3);
}

/** "penicillin (severe), amoxicillin" — the allergens a warning should name. */
export function conflictAllergenSummary(conflicts: readonly AllergyConflict[]): string {
  return conflicts
    .map((c) => (c.severity && c.severity !== "unknown" ? `${c.allergen} (${c.severity})` : c.allergen))
    .join(", ");
}

/**
 * The sentence written into the record when someone acknowledges the warning and proceeds. It has
 * to stand on its own in an audit years later, so it names the drug, the allergen and the basis.
 */
export function acknowledgementNote(
  medicationName: string | null | undefined,
  conflicts: readonly AllergyConflict[],
): string {
  if (!conflicts.length) return "";
  return (
    `ALLERGY OVERRIDE — prescriber confirmed ${String(medicationName ?? "this medication").trim()} ` +
    `despite recorded allergy: ${conflictAllergenSummary(conflicts)}` +
    (conflicts.some((c) => c.basis !== "direct")
      ? ` (${conflicts.filter((c) => c.basis !== "direct").map((c) => `${classLabel(c.className!)}${c.basis === "cross_class" ? " cross-reactivity" : " class"}`).join(", ")})`
      : "") +
    "."
  );
}
