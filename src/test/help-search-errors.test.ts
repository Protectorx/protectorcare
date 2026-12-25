// searchGuides scores a guide's error messages (errors[].message) like its keywords, so someone who pastes
// what the app told them ("Cannot roster …", "Insufficient funding: …") finds the guide that explains it.
// The guides here are test fixtures; each message is quoted from the file named in its check.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { HelpGuide } from "@/lib/help/guide-types";
import { searchGuides } from "@/lib/help/search";

const ROOT = resolve(__dirname, "../..");

function fixture(g: Partial<HelpGuide> & Pick<HelpGuide, "id" | "title" | "summary">): HelpGuide {
  return {
    version: 1, keywords: [g.id], roles: ["platform_admin", "company_admin", "manager"], modules: [], surface: "desktop", route: "/hr",
    steps: [{ text: "Fixture step one." }, { text: "Fixture step two." }],
    checks: [],
    ...g,
  };
}

const ROSTER_GATE = fixture({
  id: "fix-cannot-roster",
  title: "Fix \"Cannot roster …\": add the missing checks",
  summary: "Which checks rostering needs and how to clear the block.",
  keywords: ["cannot roster", "blocked", "roster gate", "required qualifications", "override"],
  errors: [
    { message: "Cannot roster {name}: missing qualifications: {list}", meaning: "Fixture meaning.", fix: "Fixture fix." },
    { message: "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)", meaning: "Fixture meaning.", fix: "Fixture fix." },
  ],
  checks: [
    { file: "supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql", text: "': missing qualifications: '" },
    { file: "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql", text: "Cannot roster this worker: % (screening gate — no role may override; renew the document or choose another worker)" },
  ],
});

// A guide whose title, keywords and summary share no word with its error message.
const FUNDING = fixture({
  id: "fixture-funding-gate",
  title: "Fixture: keep within the plan",
  summary: "Fixture summary.",
  keywords: ["spending"],
  errors: [
    { message: "Insufficient funding: {amount} exceeds the {person}'s remaining {budget} for this category.", meaning: "Fixture meaning.", fix: "Fixture fix." },
  ],
  checks: [{ file: "src/lib/schedule-actions.ts", text: "Insufficient funding: $${gate.cost.toFixed(2)} exceeds the ${t.person}'s remaining ${t.budget} for this category." }],
});

const MODULE_OFF = fixture({
  id: "fixture-module-switched-off",
  title: "Fixture: open a page your plan includes",
  summary: "Fixture summary about the App Store.",
  keywords: ["app store"],
  errors: [{ message: "{Module} is not switched on", meaning: "Fixture meaning.", fix: "Fixture fix." }],
  checks: [{ file: "src/components/ProtectedRoute.tsx", text: '{mod?.name || "Module"} is not switched on' }],
});

const PLAIN = fixture({ id: "fixture-plain", title: "Fixture: approve a timesheet", summary: "Fixture summary with no error messages.", keywords: ["timesheet"] });

const GUIDES = [ROSTER_GATE, FUNDING, MODULE_OFF, PLAIN];
const top = (q: string, guides: HelpGuide[] = GUIDES) => searchGuides(q, guides)[0];

describe("searchGuides — error messages", () => {
  it("the fixtures quote real messages", () => {
    for (const g of GUIDES) for (const c of g.checks) expect(readFileSync(resolve(ROOT, c.file), "utf8"), `${g.id}: ${c.file}`).toContain(c.text);
  });

  it("a pasted error finds the guide that explains it, even when only the error shares its words", () => {
    // The title, keywords and summary share no word with this message: only errors[].message matches.
    expect(searchGuides("Insufficient funding", [{ ...FUNDING, errors: [] }])).toEqual([]);
    expect(top("Insufficient funding: $120.00 exceeds the participant's remaining Core budget for this category.")?.guide.id).toBe(FUNDING.id);
  });

  it("the roster gate's messages lead to fix-cannot-roster", () => {
    expect(top("Cannot roster this worker: no current screening (screening gate — no role may override; renew the document or choose another worker)")?.guide.id).toBe(ROSTER_GATE.id);
    expect(top("cannot roster: missing qualifications first aid")?.guide.id).toBe(ROSTER_GATE.id);
  });

  it("error words weigh the same as keywords (2): an error-only match scores like a keyword-only match", () => {
    const viaError = fixture({ id: "fixture-a", title: "Fixture alpha", summary: "Fixture alpha summary.", keywords: ["alpha"], errors: [{ message: "Payroll locked", meaning: "m", fix: "f" }] });
    const viaKeyword = fixture({ id: "fixture-b", title: "Fixture bravo", summary: "Fixture bravo summary.", keywords: ["bravo", "payroll locked"] });
    const [a, b] = [searchGuides("payroll locked", [viaError])[0], searchGuides("payroll locked", [viaKeyword])[0]];
    expect(a.score).toBe(b.score);
    expect(a.score).toBe(2 + 2 + 1); // two words at weight 2, plus every word matched
  });

  it("placeholder names are not searchable words", () => {
    // "{Module} is not switched on": the fixed text matches, the placeholder's name does not.
    expect(top("module")).toBeUndefined();
    expect(top("not switched on")?.guide.id).toBe(MODULE_OFF.id);
  });

  it("typos are corrected against error words too", () => {
    expect(top("insuficient funding")?.guide.id).toBe(FUNDING.id);
  });

  it("steps are still not searched", () => {
    const g = fixture({ id: "fixture-steps", title: "Fixture: nothing here", summary: "Fixture summary.", keywords: ["nothing"], steps: [{ text: "Click Reconcile ledger now." }, { text: "Fixture step two." }] });
    expect(searchGuides("reconcile ledger", [g])).toEqual([]);
  });

  it("guides without errors score exactly as before", () => {
    expect(searchGuides("approve timesheet", [PLAIN])[0].score).toBe(3 + 3 + 1); // "approve" and "timesheet" in the title
  });

  it("politeness is not a search word: 'please' doesn't find a guide through its 'Please fix …' message, nor 'thanks' as 'than'", () => {
    // The incident guide's messages, as the docs quote them (staff-admin/compliance); its summary has "than".
    const incident = fixture({
      id: "fixture-incident", title: "Fixture: report an incident", summary: "Fixture summary: more than one step.", keywords: ["incident"],
      errors: [
        { message: "No clients yet — add a client first", meaning: "Fixture meaning.", fix: "Fixture fix." },
        { message: "Please fix the {n} highlighted fields", meaning: "Fixture meaning.", fix: "Fixture fix." },
      ],
      checks: [
        { file: "src/components/client-management/IncidentsTab.tsx", text: 'emptyText="No clients yet — add a client first"' },
        { file: "src/lib/form-feedback.ts", text: "`Please fix the ${keys.length} highlighted fields`" },
      ],
    });
    for (const c of incident.checks) expect(readFileSync(resolve(ROOT, c.file), "utf8"), c.file).toContain(c.text);
    // "add" (in "add a client first") and "please" were half of these words: enough to match before.
    expect(searchGuides("how do I add a vehicle to the fleet please", [incident])).toEqual([]);
    expect(searchGuides("please help", [incident])).toEqual([]);
    expect(searchGuides("thanks", [incident])).toEqual([]);
    expect(searchGuides("thank you", [incident])).toEqual([]);
    // The message itself, pasted, still finds its guide on its other words.
    expect(top("Please fix the 3 highlighted fields", [incident])?.guide.id).toBe(incident.id);
  });
});
