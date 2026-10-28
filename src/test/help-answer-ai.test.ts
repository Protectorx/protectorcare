// @vitest-environment node
// Written help answers (supabase/functions/_shared/help-answer-ai.ts): the model writes, but only what the
// captured screens back up reaches the screen. These pin the gate.
import { describe, expect, it } from "vitest";
import {
  buildHelpAnswerMessages, parseHelpAnswerReply, redactHelpQuestion, sanitiseHelpHint, sanitiseHelpHistory, sanitiseScreenContext,
  validateHelpAnswer, HELP_ANSWER_MAX_HINT, HELP_ANSWER_MAX_LABELS, HELP_ANSWER_MAX_SCREENS, HELP_ANSWER_MAX_STEPS, type RawHelpAnswer,
} from "../../supabase/functions/_shared/help-answer-ai";
import { nearlySame, searchScreens } from "@/lib/help/search";
import { helpPersonasFor } from "@/lib/help/personas";
import type { HelpScreen } from "@/lib/help/screens";

const SCREENS = [
  { id: "clients", title: "Clients", route: "/client-management?tab=clients", labels: ["New Client", "Clients", "Search clients"] },
  { id: "clients-new", title: "New client form", route: "/client-management?tab=clients", labels: ["Name", "NDIS Number", "Create"] },
];
const raw = (over: Partial<RawHelpAnswer>): RawHelpAnswer => ({ off_topic: false, intro: null, steps: [], note: null, ...over });

describe("validateHelpAnswer — the gate", () => {
  it("keeps steps on offered screens with real labels and bold UI words", () => {
    const v = validateHelpAnswer(raw({
      intro: "You add a client from **Clients**.",
      steps: [
        { text: "Open **Clients** and click **New Client**.", screen_id: "clients", label: "new client" },
        { text: "Type the **Name**, then click **Create**.", screen_id: "clients-new", label: "Create" },
      ],
    }), SCREENS);
    expect(v.kind).toBe("answer");
    if (v.kind !== "answer") return;
    expect(v.steps).toHaveLength(2);
    expect(v.steps[0].label).toBe("New Client"); // canonical spelling from the screen
    expect(v.intro).toContain("Clients");
    expect(v.dropped).toBe(0);
  });

  it("drops a step on a screen that wasn't offered", () => {
    const v = validateHelpAnswer(raw({ steps: [
      { text: "Open Payroll.", screen_id: "payroll", label: null },
      { text: "Click **New Client**.", screen_id: "clients", label: "New Client" },
    ] }), SCREENS);
    expect(v.kind === "answer" && v.steps.map((s) => s.screenId)).toEqual(["clients"]);
    expect(v.kind === "answer" && v.dropped).toBe(1);
  });

  it("drops a step whose label isn't on its screen (an invented button)", () => {
    const v = validateHelpAnswer(raw({ steps: [{ text: "Click Archive client.", screen_id: "clients", label: "Archive client" }] }), SCREENS);
    expect(v.kind).toBe("unverified");
  });

  it("drops a step that bolds a UI word the screen doesn't have", () => {
    const v = validateHelpAnswer(raw({ steps: [{ text: "Click **Billing contact**.", screen_id: "clients-new", label: null }] }), SCREENS);
    expect(v.kind).toBe("unverified");
  });

  it("keeps the steps but drops an intro or note that names a button no used screen has", () => {
    const v = validateHelpAnswer(raw({
      intro: "Use **Export to Xero** for this.",
      steps: [{ text: "Click **New Client**.", screen_id: "clients", label: "New Client" }],
      note: "Then press **Create**.", // on clients-new, which this answer doesn't use
    }), SCREENS);
    expect(v.kind).toBe("answer");
    if (v.kind !== "answer") return;
    expect(v.intro).toBeNull();
    expect(v.note).toBeNull();
  });

  it("reports off-topic, and nothing usable as unverified", () => {
    expect(validateHelpAnswer(raw({ off_topic: true }), SCREENS).kind).toBe("off_topic");
    expect(validateHelpAnswer(raw({ steps: [] }), SCREENS).kind).toBe("unverified");
    expect(validateHelpAnswer(null, SCREENS).kind).toBe("unverified");
  });
});

describe("parseHelpAnswerReply / sanitiseScreenContext / messages", () => {
  it("parses JSON, with or without code fences, and refuses anything else", () => {
    const body = { off_topic: false, intro: "Hi", steps: [{ text: "Click it.", screen_id: "clients", label: "New Client" }], note: null };
    expect(parseHelpAnswerReply(JSON.stringify(body))?.steps).toHaveLength(1);
    expect(parseHelpAnswerReply("```json\n" + JSON.stringify(body) + "\n```")?.intro).toBe("Hi");
    expect(parseHelpAnswerReply("Sure! Here's how…")).toBeNull();
    expect(parseHelpAnswerReply(42)).toBeNull();
  });

  it("caps the number of steps and drops malformed ones", () => {
    const steps = Array.from({ length: 20 }, (_, i) => ({ text: `Step ${i}.`, screen_id: "clients", label: null }));
    const parsed = parseHelpAnswerReply({ steps: [...steps, { text: "", screen_id: "clients" }, "nope"] });
    expect(parsed?.steps.length).toBe(HELP_ANSWER_MAX_STEPS);
  });

  it("sanitises the screen context: ids, routes, label caps", () => {
    const many = Array.from({ length: 200 }, (_, i) => `Label ${i}`);
    const ctx = sanitiseScreenContext([
      { id: "clients", title: "Clients", route: "/client-management", labels: many },
      { id: "Bad Id!", title: "x", route: "/x", labels: [] },
      { id: "no-route", title: "x", route: "javascript:alert(1)", labels: [] },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `s-${i}`, title: "S", route: "/s", labels: [] })),
    ]);
    expect(ctx?.[0].labels.length).toBe(HELP_ANSWER_MAX_LABELS);
    expect(ctx?.some((s) => s.id === "no-route")).toBe(false);
    expect((ctx ?? []).length).toBeLessThanOrEqual(HELP_ANSWER_MAX_SCREENS);
    expect(sanitiseScreenContext([])).toBeNull();
    expect(sanitiseScreenContext("x")).toBeNull();
  });

  it("redacts the question before it reaches the model", () => {
    const msgs = buildHelpAnswerMessages("add jane@example.com, ph 0412 345 678", SCREENS);
    expect(msgs[1].content).not.toMatch(/jane@example\.com|0412 345 678/);
    expect(redactHelpQuestion("x".repeat(500)).length).toBe(300);
  });
});

describe("follow-up context and the learning hint (PR C)", () => {
  it("keeps the last two turns, redacted and capped", () => {
    const h = sanitiseHelpHistory([
      { question: "first", answer: "a" },
      { question: "email jane@example.com", answer: "x".repeat(900) },
      { question: "third", answer: "c" },
      { question: "", answer: "dropped" },
      "junk",
    ]);
    // The last two VALID turns: trailing junk doesn't crowd out real ones.
    expect(h.map((t) => t.question)).toEqual(["email [email]", "third"]);
    const two = sanitiseHelpHistory([{ question: "email jane@example.com", answer: "x".repeat(900) }, { question: "next", answer: "y" }]);
    expect(two[0].question).toBe("email [email]");
    expect(two[0].answer.length).toBe(400);
    expect(sanitiseHelpHistory("nope")).toEqual([]);
  });

  it("caps and redacts the hint, and only adds it to the system prompt when there is one", () => {
    expect(sanitiseHelpHint("x".repeat(5000)).length).toBeLessThanOrEqual(HELP_ANSWER_MAX_HINT);
    expect(sanitiseHelpHint(42)).toBe("");
    const withHint = buildHelpAnswerMessages("q?", SCREENS, [{ question: "before", answer: "Use Clients." }], "don't use Fleet");
    expect(withHint[0].content).toContain("didn't help");
    expect(JSON.parse(withHint[1].content).earlier_in_this_conversation).toEqual([{ question: "before", answer: "Use Clients." }]);
    const plain = buildHelpAnswerMessages("q?", SCREENS);
    expect(plain[0].content).not.toContain("didn't help");
    expect(JSON.parse(plain[1].content).earlier_in_this_conversation).toBeUndefined();
  });
});

describe("screen search and personas", () => {
  const scr = (id: string, title: string, labels: string[]): HelpScreen => ({
    id, persona: "staff_admin", route: `/${id}`, title, roles: null, modules: [], image: `/help/screens/${id}.jpg`,
    labels: labels.map((text) => ({ text, kind: "button", box: [0, 0, 1, 1] })),
  });
  const lib = [
    scr("clients", "Clients", ["New Client", "Delete client"]),
    scr("schedule", "Schedule", ["Add Shift", "Cancel shift"]),
    scr("payroll", "Payroll", ["Generate pay run"]),
  ];

  it("ranks title matches first and tolerates a typo", () => {
    expect(searchScreens("how do I add a shift", lib)[0]?.screen.id).toBe("schedule");
    expect(searchScreens("how do i deelete a client", lib)[0]?.screen.id).toBe("clients");
    expect(searchScreens("what's the weather", lib)).toEqual([]);
  });

  it("nearlySame allows exactly one typo", () => {
    expect(nearlySame("deelete", "delete")).toBe(true);
    expect(nearlySame("shfit", "shift")).toBe(true);
    expect(nearlySame("payrol", "payroll")).toBe(true);
    expect(nearlySame("client", "clients")).toBe(true);
    expect(nearlySame("invoice", "income")).toBe(false);
  });

  it("maps each portal to its persona", () => {
    const p = (pathname: string, roles: string[], hasTenant = true, entityTypes: string[] = []) =>
      helpPersonasFor({ pathname, roles, hasTenant, entityTypes });
    expect(p("/dashboard", ["manager"])).toEqual(["staff_admin"]);
    expect(p("/time-off", ["employee"])).toEqual(["staff_employee"]);
    expect(p("/entity", [], false, ["plan_management", "support_coordination"])).toEqual(["plan_manager", "support_coordinator"]);
    expect(p("/entity", [], false, [])).toEqual([]);
    expect(p("/provider-portal/shifts", ["provider"], false)).toEqual(["provider"]);
    expect(p("/worker-portal", ["employee"])).toEqual(["worker"]);
    expect(p("/worker", ["employee"])).toEqual(["worker"]); // where /worker-portal actually lands
    expect(p("/workers", ["manager"])).toEqual(["staff_admin"]);
    expect(p("/dashboard", ["company_admin"], false)).toEqual([]); // no organisation yet
  });
});
