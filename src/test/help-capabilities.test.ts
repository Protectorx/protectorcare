// What the help assistant offers, and who it offers AI answers to (task #7, round 2):
// - decision 1: after a help_answer failure asking again can't fix, written answers are neither offered nor
//   described for the rest of the session, and the words never say "nothing has been written" when screens exist;
// - decision 2 (RA-1, browser half): on /entity only members of active firms get AI answers; members of a firm
//   that isn't active keep the panel (and "Talk to a person").
import { describe, expect, it } from "vitest";
import {
  HELP_EXAMPLES, HELP_MAX_STARTERS, HELP_STARTERS, helpDescription, helpIntro, helpNoAnswer, helpOffer, helpStarters,
} from "@/lib/help/capabilities";
import { ALL_GUIDES } from "@/lib/help/library";
import { guidesFor, searchGuides } from "@/lib/help/search";
import type { HelpPersona } from "@/lib/help/screens";
import {
  HELP_ANSWER_ENTITY_STATUS, HELP_CLOSED_ENTITY_STATUSES, helpAnswerPersonasFor, helpPanelEntityTypes, helpPersonasFor,
} from "@/lib/help/personas";

const base = { guides: 0, screens: 0, staff: false, readOnly: false, aiModuleOn: false, picker: "unknown" as const };

describe("helpOffer — why nothing can be answered", () => {
  it("nothing written: no guides and no screens", () => {
    const o = helpOffer(base);
    expect(o).toMatchObject({ canAnswer: false, writtenAnswers: false, cantAnswer: "nothing_written", answersDown: null });
    expect(helpDescription(o)).toMatch(/^Nothing has been written for these pages yet/);
    expect(helpNoAnswer(o).title).toBe("I can't answer questions on this page yet.");
  });

  it("screens and a working AI: written answers, described as coming from screenshots", () => {
    const o = helpOffer({ ...base, screens: 2 });
    expect(o).toMatchObject({ canAnswer: true, writtenAnswers: true, cantAnswer: null });
    expect(helpDescription(o)).toMatch(/Answers come from screenshots of this app/);
  });

  it("written answers down this session: not offered, not described, and never 'nothing has been written'", () => {
    const down = "AI answers aren't set up yet, so the AI wasn't asked.";
    const o = helpOffer({ ...base, screens: 2, answersDown: down });
    expect(o).toMatchObject({ canAnswer: false, writtenAnswers: false, cantAnswer: "answers_down", answersDown: down });
    for (const text of [helpDescription(o), helpIntro(o, []), helpNoAnswer(o).title, helpNoAnswer(o).note]) {
      expect(text).not.toMatch(/screenshot|Nothing has been written|nothing has been written|try asking another way/i);
    }
    expect(helpNoAnswer(o)).toEqual({ title: "I can't answer questions on this page at the moment.", note: `${down} A person can answer instead.` });
    // Staff still have their guides: the panel is a guide panel, with no screenshot claim.
    const staff = helpOffer({ ...base, guides: 4, staff: true, screens: 2, answersDown: down });
    expect(staff).toMatchObject({ canAnswer: true, writtenAnswers: false, cantAnswer: null });
    expect(helpDescription(staff)).toBe("Step-by-step guides for this app.");
    // An empty sentence is not "down".
    expect(helpOffer({ ...base, screens: 2, answersDown: "" }).writtenAnswers).toBe(true);
  });

  it("a firm that isn't active: its screens are withheld, and it says so rather than 'nothing written'", () => {
    const o = helpOffer({ ...base, withheldScreens: 3 });
    expect(o).toMatchObject({ canAnswer: false, writtenAnswers: false, cantAnswer: "firm_not_active" });
    expect(helpDescription(o)).toBe("Your organisation isn't active on ProtectorCare, so the assistant can't answer questions here. It can pass your question to a person.");
    expect(helpIntro(o, [])).toMatch(/your organisation isn't active on ProtectorCare\. A person can help instead\.$/);
    expect(helpNoAnswer(o).note).toBe("Your organisation isn't active on ProtectorCare. A person can answer instead.");
    // With nothing written for anyone, "nothing written" is the truth (an active firm would get nothing either).
    expect(helpOffer({ ...base, withheldScreens: 0 }).cantAnswer).toBe("nothing_written");
  });

  it("read-only access never gets written answers", () => {
    expect(helpOffer({ ...base, screens: 2, readOnly: true }).writtenAnswers).toBe(false);
    expect(helpOffer({ ...base, withheldScreens: 2, readOnly: true }).cantAnswer).toBe("nothing_written");
  });
});

describe("helpAnswerPersonasFor — AI answers only for active firms (RA-1)", () => {
  const at = (pathname: string, entities: Array<{ entity_type: string; status?: string | null }>, roles: string[] = [], hasTenant = false) => ({
    panel: helpPersonasFor({ pathname, roles, hasTenant, entityTypes: entities.map((e) => e.entity_type) }),
    answers: helpAnswerPersonasFor({ pathname, roles, hasTenant, entities }),
  });

  it("matches the server's check: status 'active'", () => {
    expect(HELP_ANSWER_ENTITY_STATUS).toBe("active");
  });

  it("an active firm's members get the panel and answers", () => {
    expect(at("/entity", [{ entity_type: "plan_management", status: "active" }])).toEqual({ panel: ["plan_manager"], answers: ["plan_manager"] });
    expect(at("/entity/claims", [{ entity_type: "support_coordination", status: "active" }])).toEqual({ panel: ["support_coordinator"], answers: ["support_coordinator"] });
  });

  it.each([["invited"], ["onboarding"], ["suspended"], ["Active"], [null], [undefined]])("a %s firm's members keep the panel but get no answers", (status) => {
    const entity = status === undefined ? { entity_type: "plan_management" } : { entity_type: "plan_management", status };
    expect(at("/entity", [entity])).toEqual({ panel: ["plan_manager"], answers: [] });
  });

  it("with two firms, only the active one's persona gets answers", () => {
    expect(at("/entity", [{ entity_type: "plan_management", status: "invited" }, { entity_type: "support_coordination", status: "active" }]))
      .toEqual({ panel: ["plan_manager", "support_coordinator"], answers: ["support_coordinator"] });
  });

  it("changes nothing off /entity", () => {
    expect(at("/dashboard", [], ["manager"], true)).toEqual({ panel: ["staff_admin"], answers: ["staff_admin"] });
    expect(at("/worker", [], ["employee"], true)).toEqual({ panel: ["worker"], answers: ["worker"] });
    expect(at("/provider-portal", [{ entity_type: "provider", status: "invited" }], ["provider"])).toEqual({ panel: ["provider"], answers: ["provider"] });
  });
});

describe("helpPersonasFor — rejected and exited firms give no panel (N2)", () => {
  const panel = (entities: Array<{ entity_type: string; status?: string | null }>, pathname = "/entity") =>
    helpPersonasFor({ pathname, roles: [], hasTenant: false, entityTypes: [], entities });

  it("matches the server: only rejected and exited are closed, compared exactly", () => {
    expect(HELP_CLOSED_ENTITY_STATUSES).toEqual(["rejected", "exited"]);
  });

  it.each([["rejected"], ["exited"]])("a %s firm is left out — of the panel and so of 'Talk to a person'", (status) => {
    expect(panel([{ entity_type: "plan_management", status }])).toEqual([]);
    expect(panel([{ entity_type: "support_coordination", status }], "/entity/claims")).toEqual([]);
    expect(helpAnswerPersonasFor({ pathname: "/entity", roles: [], hasTenant: false, entities: [{ entity_type: "plan_management", status }] })).toEqual([]);
  });

  // Compared exactly, as the server does (business_entities.status not in ('active', 'rejected', 'exited')):
  // a status with a stray space or another case is not one of the closed ones (P05).
  it.each([["active"], ["invited"], ["onboarding"], ["submitted"], ["suspended"], ["Rejected"], ["rejected "], [" exited"], ["exited\n"], [null], [undefined]])("a %j firm keeps the panel", (status) => {
    const e = status === undefined ? { entity_type: "plan_management" } : { entity_type: "plan_management", status };
    expect(panel([e])).toEqual(["plan_manager"]);
  });

  it("only the closed firm's persona goes when the person has two", () => {
    expect(panel([{ entity_type: "plan_management", status: "exited" }, { entity_type: "support_coordination", status: "invited" }])).toEqual(["support_coordinator"]);
    expect(panel([{ entity_type: "plan_management", status: "rejected" }, { entity_type: "plan_management", status: "active" }])).toEqual(["plan_manager"]);
    expect(helpPanelEntityTypes([{ entity_type: "plan_management", status: "rejected" }, { entity_type: "support_coordination", status: "active" }]))
      .toEqual(["support_coordination"]);
  });

  it("the memberships win over entityTypes when given; without them entityTypes is used as before", () => {
    expect(helpPersonasFor({ pathname: "/entity", roles: [], hasTenant: false, entityTypes: ["plan_management"], entities: [] })).toEqual([]);
    expect(helpPersonasFor({ pathname: "/entity", roles: [], hasTenant: false, entityTypes: ["plan_management"] })).toEqual(["plan_manager"]);
  });

  it("changes nothing off /entity", () => {
    expect(helpPersonasFor({ pathname: "/dashboard", roles: ["manager"], hasTenant: true, entityTypes: [], entities: [{ entity_type: "plan_management", status: "rejected" }] }))
      .toEqual(["staff_admin"]);
  });
});

describe("portal personas with guides (docs programme WP1b)", () => {
  it("a non-staff persona with guides can be answered — by keyword search, never the AI picker (D4)", () => {
    const o = helpOffer({ ...base, guides: 6, staff: false, aiModuleOn: true, picker: "available" });
    expect(o).toMatchObject({ canAnswer: true, cantAnswer: null, guidePickerPossible: false, guidePicker: false, writtenAnswers: false });
    expect(helpDescription(o)).toBe("Step-by-step guides for this app.");
    // A persona that still has no guides (and no screens) keeps the plain "nothing written" copy.
    expect(helpOffer({ ...base, staff: false }).cantAnswer).toBe("nothing_written");
  });

  it("starter chips: the persona's own list, best first, only guides the person can open, at most six", () => {
    expect(helpStarters(["worker"], ["worker-payslip-download", "create-shift", "worker-check-in-web"]))
      .toEqual(["worker-check-in-web", "worker-payslip-download"]);
    // Another persona's starters never leak in, even when the guide is visible.
    expect(helpStarters(["plan_manager"], ["sc-accept-request", "pm-enter-invoice"])).toEqual(["pm-enter-invoice"]);
    // Two personas (a member of a PM and an SC firm): persona order, no repeats, capped.
    const both = helpStarters(["plan_manager", "support_coordinator"], [...HELP_STARTERS.plan_manager, ...HELP_STARTERS.support_coordinator]);
    expect(both).toHaveLength(HELP_MAX_STARTERS);
    expect(both.slice(0, 4)).toEqual([...HELP_STARTERS.plan_manager]);
    expect(helpStarters(["provider"], [])).toEqual([]);
  });

  it("examples are the persona's own, and a worker is never shown an admin task", () => {
    const offer = helpOffer({ ...base, guides: 6 });
    const workerVisible = ["change-password", "update-my-details", "turn-on-mfa", "add-prices"];
    expect(helpIntro(offer, workerVisible, ["worker"])).toBe("Ask how to do something — for example “change my password” or “update my details”.");
    expect(helpIntro(offer, workerVisible, ["staff_admin"])).toBe("Ask how to do something — for example “how do I add prices?” or “turn on MFA”.");
    // Default personas: organisation staff, as before.
    expect(helpIntro(offer, ["turn-on-mfa", "update-my-details"])).toBe("Ask how to do something — for example “turn on MFA” or “update my details”.");
    expect(helpIntro(offer, [], ["provider"])).toBe("Ask how to do something in this app.");
  });

  it("every example that names a guide in the library is answered by that guide (keyword search, its persona's view)", () => {
    for (const [persona, examples] of Object.entries(HELP_EXAMPLES) as Array<[HelpPersona, typeof HELP_EXAMPLES[HelpPersona]]>) {
      for (const [id, example] of examples) {
        const guide = ALL_GUIDES.find((g) => g.id === id);
        if (!guide) continue; // written by a later documentation package; checked once it exists
        const staffPersona = persona === "staff_admin" || persona === "staff_employee";
        const pool = guidesFor({
          personas: [persona], roles: staffPersona ? (persona === "staff_admin" ? ["platform_admin"] : ["employee"]) : [],
          enabledModules: null, surface: "desktop", entitySections: [...new Set(ALL_GUIDES.flatMap((g) => (g.entitySection ? [g.entitySection] : [])))],
          entityCaps: { pmAdmin: true, owner: true }, isPrtcasOperator: true,
        });
        expect(pool.map((g) => g.id), `${persona}: ${id} isn't visible to the persona whose example names it`).toContain(id);
        expect(searchGuides(example.replace(/[“”]/g, ""), pool, 3)[0]?.guide.id, `${persona}: ${example}`).toBe(id);
      }
    }
  });
});

describe("a failed lookup of which guides are the person's (provider workspace)", () => {
  it("is its own reason, never 'nothing has been written', and only when nothing else can be answered", () => {
    const o = helpOffer({ ...base, lookupFailed: true });
    expect(o.cantAnswer).toBe("lookup_failed");
    for (const text of [helpDescription(o), helpIntro(o, []), helpNoAnswer(o).title, helpNoAnswer(o).note]) {
      expect(text).not.toMatch(/Nothing has been written|nothing has been written/);
    }
    expect(helpNoAnswer(o)).toEqual({ title: "I can't answer questions on this page right now.", note: "I couldn't check which guides are yours, so I won't guess. A person can answer instead." });
    expect(helpOffer({ ...base, guides: 1, lookupFailed: true }).cantAnswer).toBeNull();
  });
});
