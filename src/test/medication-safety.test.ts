import { describe, it, expect } from "vitest";
import {
  allergyConflicts,
  normaliseDrugTokens,
  drugClassesOf,
  hasSevereConflict,
  conflictAllergenSummary,
  acknowledgementNote,
  classLabel,
  MIN_TOKEN_LENGTH,
  type AllergyLike,
} from "@/lib/medication-safety";

const allergy = (allergen: string, severity = "unknown", extra: Partial<AllergyLike> = {}): AllergyLike => ({
  allergen, severity, reaction: null, ended_at: null, ...extra,
});

describe("normaliseDrugTokens", () => {
  it("strips dose strength, dose form and case", () => {
    expect(normaliseDrugTokens("Penicillin V 500mg tablets")).toEqual(["penicillin"]);
    expect(normaliseDrugTokens("AMOXICILLIN 250 mg/5 mL oral suspension")).toEqual(["amoxicillin"]);
  });

  it("strips salt suffixes that are chemistry, not identity", () => {
    expect(normaliseDrugTokens("Diclofenac sodium 50mg")).toEqual(["diclofenac"]);
    expect(normaliseDrugTokens("Morphine sulfate injection")).toEqual(["morphine"]);
  });

  it("strips the reaction words people type into an allergy field", () => {
    expect(normaliseDrugTokens("Penicillin — severe rash and swelling")).toEqual(["penicillin"]);
    expect(normaliseDrugTokens("Sulfa (hives)")).toEqual(["sulfa"]);
  });

  it("drops tokens shorter than the identifying minimum", () => {
    expect(MIN_TOKEN_LENGTH).toBe(4);
    // "v" and "iv" carry no identity and would match half the formulary
    expect(normaliseDrugTokens("Penicillin V IV")).toEqual(["penicillin"]);
  });

  it("treats a plural as the same token", () => {
    expect(normaliseDrugTokens("Penicillins")).toEqual(["penicillin"]);
    expect(normaliseDrugTokens("NSAIDs")).toEqual(["nsaid"]);
  });

  it("folds accents", () => {
    expect(normaliseDrugTokens("Céfalexin")).toEqual(["cefalexin"]);
  });

  it("returns nothing for empty or meaningless input", () => {
    expect(normaliseDrugTokens("")).toEqual([]);
    expect(normaliseDrugTokens(null)).toEqual([]);
    expect(normaliseDrugTokens("unknown")).toEqual([]);
    expect(normaliseDrugTokens("500mg")).toEqual([]);
  });
});

describe("drugClassesOf", () => {
  it("maps generics and brands onto the same class", () => {
    expect(drugClassesOf("Amoxicillin 500mg")).toContain("penicillins");
    expect(drugClassesOf("Augmentin Duo Forte")).toContain("penicillins");
    expect(drugClassesOf("Nurofen")).toContain("nsaids");
    expect(drugClassesOf("Endone 5mg")).toContain("opioids");
    expect(drugClassesOf("Bactrim DS")).toContain("sulfonamides");
  });

  it("returns nothing for a drug outside the modelled classes", () => {
    expect(drugClassesOf("Metformin 500mg")).toEqual([]);
  });
});

describe("allergyConflicts — the QA defect", () => {
  it("flags the exact reported case: penicillin allergy + a medication named Penicillin", () => {
    const conflicts = allergyConflicts("Penicillin 500mg", [allergy("Penicillin", "severe")]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].basis).toBe("direct");
    expect(conflicts[0].allergen).toBe("Penicillin");
    expect(conflicts[0].message).toContain("Penicillin");
  });

  it("flags amoxicillin for a penicillin allergy — the miss that hurts", () => {
    const conflicts = allergyConflicts("Amoxicillin 500mg capsules", [allergy("Penicillin", "anaphylaxis")]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].basis).toBe("class");
    expect(conflicts[0].className).toBe("penicillins");
  });

  it("flags a brand name against a generic allergy", () => {
    expect(allergyConflicts("Augmentin Duo", [allergy("penicillin")])).toHaveLength(1);
    expect(allergyConflicts("Nurofen 200mg", [allergy("ibuprofen")])).toHaveLength(1);
  });

  it("flags an NSAID allergy against aspirin and diclofenac", () => {
    expect(allergyConflicts("Aspirin 100mg", [allergy("NSAIDs")])).toHaveLength(1);
    expect(allergyConflicts("Voltaren gel", [allergy("Ibuprofen", "moderate")])).toHaveLength(1);
  });

  it("flags a sulfa allergy against sulfamethoxazole / Bactrim", () => {
    expect(allergyConflicts("Bactrim DS tablets", [allergy("Sulfa", "severe")])).toHaveLength(1);
    expect(allergyConflicts("Sulfamethoxazole", [allergy("sulfa drugs")])).toHaveLength(1);
  });

  it("flags an opioid allergy against morphine and oxycodone", () => {
    expect(allergyConflicts("Morphine sulfate 10mg", [allergy("Codeine", "severe")])).toHaveLength(1);
    expect(allergyConflicts("Endone 5mg", [allergy("opioids")])).toHaveLength(1);
  });

  it("reports penicillin/cephalosporin as cross-reactivity, not a direct contradiction", () => {
    const conflicts = allergyConflicts("Cephalexin 500mg", [allergy("Penicillin", "severe")]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].basis).toBe("cross_class");
    expect(conflicts[0].message).toMatch(/cross-reactivity/i);
  });
});

describe("allergyConflicts — not crying wolf", () => {
  it("does not flag an unrelated drug", () => {
    expect(allergyConflicts("Metformin 500mg", [allergy("Penicillin", "severe")])).toEqual([]);
    expect(allergyConflicts("Paracetamol 500mg", [allergy("Peanuts", "anaphylaxis")])).toEqual([]);
  });

  it("does not match on a substring — paracetamol is not an ACE inhibitor", () => {
    expect(allergyConflicts("Paracetamol 500mg", [allergy("ACE inhibitors")])).toEqual([]);
  });

  it("does not flag penicillamine for a penicillin allergy", () => {
    expect(allergyConflicts("Penicillamine 250mg", [allergy("Penicillin", "severe")])).toEqual([]);
  });

  it("ignores an allergy that has been ended", () => {
    expect(
      allergyConflicts("Penicillin 500mg", [allergy("Penicillin", "severe", { ended_at: "2026-01-01T00:00:00Z" })]),
    ).toEqual([]);
  });

  it("ignores blank allergens and reaction-only rows", () => {
    expect(allergyConflicts("Penicillin", [allergy(""), allergy("   "), allergy("severe rash")])).toEqual([]);
  });

  it("returns nothing when there is no medication name or no allergy list", () => {
    expect(allergyConflicts("", [allergy("Penicillin")])).toEqual([]);
    expect(allergyConflicts("Penicillin", [])).toEqual([]);
    expect(allergyConflicts("Penicillin", null)).toEqual([]);
  });
});

describe("allergyConflicts — ordering and helpers", () => {
  it("puts the most severe allergy first", () => {
    const conflicts = allergyConflicts("Amoxicillin 500mg", [
      allergy("Penicillin", "mild"),
      allergy("Amoxicillin", "anaphylaxis"),
    ]);
    expect(conflicts.map((c) => c.allergen)).toEqual(["Amoxicillin", "Penicillin"]);
    expect(conflicts[0].basis).toBe("direct");
  });

  it("hasSevereConflict is true only for severe / anaphylaxis", () => {
    expect(hasSevereConflict(allergyConflicts("Penicillin", [allergy("Penicillin", "mild")]))).toBe(false);
    expect(hasSevereConflict(allergyConflicts("Penicillin", [allergy("Penicillin", "severe")]))).toBe(true);
    expect(hasSevereConflict(allergyConflicts("Penicillin", [allergy("Penicillin", "anaphylaxis")]))).toBe(true);
  });

  it("summarises the allergens a warning must name", () => {
    const conflicts = allergyConflicts("Amoxicillin", [allergy("Penicillin", "severe")]);
    expect(conflictAllergenSummary(conflicts)).toBe("Penicillin (severe)");
  });

  it("writes an acknowledgement that stands on its own in an audit", () => {
    const conflicts = allergyConflicts("Amoxicillin 500mg", [allergy("Penicillin", "severe")]);
    const note = acknowledgementNote("Amoxicillin 500mg", conflicts);
    expect(note).toContain("ALLERGY OVERRIDE");
    expect(note).toContain("Amoxicillin 500mg");
    expect(note).toContain("Penicillin (severe)");
    expect(note).toContain(classLabel("penicillins"));
  });

  it("writes nothing when there is nothing to acknowledge", () => {
    expect(acknowledgementNote("Metformin", [])).toBe("");
  });
});
