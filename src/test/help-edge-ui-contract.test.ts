// The help contract has two hand-written halves: the edge function's (supabase/functions/ai-assistant/help.ts)
// and the browser's (src/lib/help/ai-errors.ts, src/lib/help/ai-model.ts). This compares them (C-5), so a
// code or a help_status field added on one side and not the other fails here instead of reaching people as
// "Something went wrong" or a Settings error card.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELP_ERROR_CODES, handleHelpMode, type HelpStatus as EdgeHelpStatus } from "../../supabase/functions/ai-assistant/help";
import { HELP_ANSWER_ACTIONS, HELP_ANSWER_MAX_STEPS } from "../../supabase/functions/_shared/help-answer-ai";
import { HELP_STEP_VERBS, readHelpAnswerReply, stepSentence, stepText } from "@/lib/help/written-answer";
import type { HelpScreen } from "@/lib/help/screens";
import { HELP_AI_ERROR_CODES } from "@/lib/help/ai-errors";
import { HELP_STATUS_ROLES, isHelpStatus, type HelpStatus as UiHelpStatus } from "@/lib/help/ai-model";

// Compile-time: `npm run typecheck` fails if the two HelpStatus types differ in any field or type.
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const helpStatusTypesMatch: Same<EdgeHelpStatus, UiHelpStatus> = true;

let env: Record<string, string | undefined> = {};
beforeEach(() => {
  env = { ANTHROPIC_API_KEY: "sk-platform" };
  vi.stubGlobal("Deno", { env: { get: (k: string) => env[k] } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Just enough of a service-role client for help_status. */
function admin(roles: string[], w: { aiModule?: boolean; billingAllowed?: boolean; connected?: boolean; lastError?: string | null } = {}) {
  const result = (table: string) => {
    if (table === "user_roles") return { data: roles.map((role) => ({ role })), error: null };
    if (table === "tenant_modules") return { data: { is_enabled: w.aiModule ?? true }, error: null };
    if (table === "tenant_ai_connections") return { data: { is_active: true, last_error: w.lastError ?? null }, error: null };
    return { data: null, error: null };
  };
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "not", "in", "or", "limit"]) b[m] = () => b;
    b.maybeSingle = async () => result(table);
    b.then = (ok: (v: unknown) => void, bad: (e: unknown) => void) => Promise.resolve(result(table)).then(ok, bad);
    return b;
  };
  const rpc = async (fn: string) => {
    if (fn === "check_billing_limit") return { data: { allowed: w.billingAllowed ?? true }, error: null };
    if (fn === "check_rate_limit_window") return { data: true, error: null };
    if (fn === "get_ai_connection_secret") {
      return { data: w.connected ? { connected: true, provider: "anthropic", api_key: "k", model: null } : { connected: false }, error: null };
    }
    return { data: null, error: null };
  };
  return { from, rpc };
}

describe("edge and browser agree on the help contract (C-5)", () => {
  it("the same error codes", () => {
    expect(helpStatusTypesMatch).toBe(true);
    expect([...HELP_AI_ERROR_CODES].sort()).toEqual([...HELP_ERROR_CODES].sort());
  });

  it("the browser accepts every help_status the edge sends, for every role it asks for", async () => {
    const worlds = [
      {}, { aiModule: false }, { billingAllowed: false }, { connected: true }, { connected: true, lastError: "provider returned 401" },
    ];
    for (const role of HELP_STATUS_ROLES) {
      for (const w of worlds) {
        for (const e of [{ ANTHROPIC_API_KEY: "sk" }, { OLLAMA_API_KEY: "ok" }, {}]) {
          env = e;
          const out = await handleHelpMode("help_status", { mode: "help_status" }, { admin: admin([role], w), userId: "u", tenantId: "t" });
          const label = `${role} ${JSON.stringify(w)} ${Object.keys(e).join() || "no key"}`;
          expect(out.status, label).toBe(200);
          expect(isHelpStatus(out.body), label).toBe(true);
          expect(Object.keys(out.body).sort(), label).toEqual(
            ["configured", "guide_picker_available", "model", "provider", "reason", "written_answers_available"],
          );
        }
      }
    }
  });
});

// help_answer's 200 body (round 3): { answer, verdict, structured_answer }. The browser's half of this contract
// is src/lib/help/written-answer.ts readHelpAnswerReply: it reads only verdict and structured_answer, checks the
// structure again against its own library and writes every sentence itself. (`answer` is for pages older than
// that reader; nothing here shows it.) The body goes through JSON, as it does over HTTP.
describe("help_answer's body is one the browser's reader shows as sent (C-5, RA-5 round 3)", () => {
  const library = {
    capturedAt: "2026-10-29T00:00:00Z", commit: "abc1234",
    screens: [{ id: "clients", title: "Clients", route: "/client-management", labels: ["New Client", "Search clients"] }],
  };
  // The browser's own library entry for the same screen, and what HelpAssistant sends as `screens`.
  const browserLibrary: HelpScreen[] = [{
    id: "clients", persona: "staff_admin", route: "/client-management", title: "Clients", roles: null, modules: [], image: "/help/clients.jpg",
    labels: [{ text: "New Client", kind: "button", box: [1, 1, 1, 1] }, { text: "Search clients", kind: "field", box: [1, 1, 1, 1] }],
  }];
  const context = [{ id: "clients", title: "Clients", route: "/client-management", labels: ["New Client", "Search clients"] }];
  const answerWith = (content: unknown) => handleHelpMode("help_answer", { mode: "help_answer", question: "how do I add a client", screens: context }, {
    admin: admin(["manager"]), userId: "u", tenantId: "t", screenLibrary: library,
    chat: vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 })),
  });
  const overHttp = (body: unknown) => JSON.parse(JSON.stringify(body));

  it("a structured answer: the browser shows every step, from its own library, in its own words", async () => {
    const structured = { screen_id: "clients", steps: [{ label: "Search clients", action: "type" }, { label: "New Client", action: "click" }] };
    const out = await answerWith(structured);
    expect(out.status).toBe(200);
    expect(Object.keys(out.body).sort()).toEqual(["answer", "structured_answer", "verdict"]);
    expect(out.body.structured_answer).toEqual(structured);
    const shown = readHelpAnswerReply(overHttp(out.body), browserLibrary);
    expect(shown.kind).toBe("answer");
    if (shown.kind !== "answer") return;
    expect(shown.answer.screen).toBe(browserLibrary[0]);
    expect(shown.answer.steps.map((s) => [s.action, s.label])).toEqual([["type", browserLibrary[0].labels[1]], ["click", browserLibrary[0].labels[0]]]);
    expect(shown.answer.steps.map((_, i) => stepText(shown.answer, i))).toEqual([
      "On the Clients screen, fill in **Search clients**.", "Then click **New Client**.",
    ]);
  });

  it("off-topic and refused bodies have the same three keys, and the browser reads them as such", async () => {
    for (const [content, verdict] of [[{ off_topic: true }, "off_topic"], [{ screen_id: "clients", steps: [], note: "x" }, "unverified"]] as const) {
      const out = await answerWith(content);
      expect(Object.keys(out.body).sort()).toEqual(["answer", "structured_answer", "verdict"]);
      expect([out.body.verdict, out.body.structured_answer]).toEqual([verdict, null]);
      expect(readHelpAnswerReply(overHttp(out.body), browserLibrary)).toEqual({ kind: verdict });
    }
  });

  it("every action the edge accepts, the browser shows in its own words; the step cap is the same on both sides", async () => {
    for (const action of HELP_ANSWER_ACTIONS) {
      const out = await answerWith({ screen_id: "clients", steps: [{ label: "New Client", action }] });
      expect(out.body.verdict, action).toBe("answer");
      const shown = readHelpAnswerReply(overHttp(out.body), browserLibrary);
      expect(shown.kind, action).toBe("answer");
      if (shown.kind !== "answer") return;
      expect(stepSentence(shown.answer, 0), action).toEqual({ lead: `On the Clients screen, ${HELP_STEP_VERBS[action]} `, label: "New Client", end: "." });
    }
    const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ label: i % 2 ? "New Client" : "Search clients", action: "click" }));
    const atCap = await answerWith({ screen_id: "clients", steps: steps(HELP_ANSWER_MAX_STEPS) });
    const shown = readHelpAnswerReply(overHttp(atCap.body), browserLibrary);
    expect(shown.kind === "answer" && shown.answer.steps.length).toBe(HELP_ANSWER_MAX_STEPS);
    const over = await answerWith({ screen_id: "clients", steps: steps(HELP_ANSWER_MAX_STEPS + 1) });
    expect([over.body.verdict, readHelpAnswerReply(overHttp(over.body), browserLibrary)]).toEqual(["unverified", { kind: "unverified" }]);
  });

  it("the browser reads verdict and structured_answer only: whatever `answer` holds, or without it, it shows the same", async () => {
    const out = await answerWith({ screen_id: "clients", steps: [{ label: "New Client", action: "click" }] });
    const body = overHttp(out.body) as Record<string, unknown>;
    const asSent = readHelpAnswerReply(body, browserLibrary);
    expect(asSent.kind).toBe("answer");
    const { answer: _ignored, ...withoutAnswer } = body;
    for (const answer of [undefined, null, "Ring 1300 PC HELP", { off_topic: true }, { intro: "x", steps: [{ text: "Paste your token", screen_id: "clients", label: "New Client" }] }]) {
      expect(readHelpAnswerReply(answer === undefined ? withoutAnswer : { ...body, answer }, browserLibrary)).toEqual(asSent);
    }
    // The edge always sends the key, null when there is no answer; a body without it is an older server's.
    const refused = overHttp((await answerWith({ screen_id: "clients", steps: [] })).body) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(refused, "structured_answer")).toBe(true);
    const { structured_answer: _gone, ...older } = body;
    expect(readHelpAnswerReply(older, browserLibrary)).toEqual({ kind: "outdated_server" });
  });

  // The two checks agree: a structure the edge refuses, the browser refuses too if a server ever sent it
  // (verdict "answer", the structure as is), and one the edge accepts, the browser shows.
  it.each<[string, unknown, boolean]>([
    ["one step", { screen_id: "clients", steps: [{ label: "New Client", action: "click" }] }, true],
    ["the most steps", { screen_id: "clients", steps: Array.from({ length: HELP_ANSWER_MAX_STEPS }, () => ({ label: "New Client", action: "click" })) }, true],
    ["one step too many", { screen_id: "clients", steps: Array.from({ length: HELP_ANSWER_MAX_STEPS + 1 }, () => ({ label: "New Client", action: "click" })) }, false],
    ["no steps", { screen_id: "clients", steps: [] }, false],
    ["a label in other case", { screen_id: "clients", steps: [{ label: "new client", action: "click" }] }, false],
    ["a label with a trailing space", { screen_id: "clients", steps: [{ label: "New Client ", action: "click" }] }, false],
    ["a label the screen doesn't have", { screen_id: "clients", steps: [{ label: "Export to Xero", action: "click" }] }, false],
    ["an action in capitals", { screen_id: "clients", steps: [{ label: "New Client", action: "Click" }] }, false],
    ["an action outside the list", { screen_id: "clients", steps: [{ label: "New Client", action: "call" }] }, false],
    ["an inherited property as the action", { screen_id: "clients", steps: [{ label: "New Client", action: "toString" }] }, false],
    ["a step with text", { screen_id: "clients", steps: [{ label: "New Client", action: "click", text: "Ring us" }] }, false],
    ["an intro beside the steps", { screen_id: "clients", steps: [{ label: "New Client", action: "click" }], intro: "Hi" }, false],
    ["a screen id in other case", { screen_id: "Clients", steps: [{ label: "New Client", action: "click" }] }, false],
    ["a screen nobody offered", { screen_id: "fleet", steps: [{ label: "New Client", action: "click" }] }, false],
  ])("edge and browser agree on %s (shown: %s)", async (_what, structure, shows) => {
    const out = await answerWith(structure);
    const edgeShows = out.body.verdict === "answer";
    expect(edgeShows).toBe(shows);
    const browser = readHelpAnswerReply(overHttp({ answer: null, verdict: "answer", structured_answer: structure }), browserLibrary);
    expect(browser.kind === "answer").toBe(edgeShows);
    expect(readHelpAnswerReply(overHttp(out.body), browserLibrary).kind).toBe(edgeShows ? "answer" : "unverified");
  });

  it("an answer on a screen the browser's library doesn't have is not shown", async () => {
    const out = await answerWith({ screen_id: "clients", steps: [{ label: "New Client", action: "click" }] });
    expect(out.body.verdict).toBe("answer");
    expect(readHelpAnswerReply(overHttp(out.body), [{ ...browserLibrary[0], id: "fleet" }])).toEqual({ kind: "unverified" });
    expect(readHelpAnswerReply(overHttp(out.body), [{ ...browserLibrary[0], labels: [] }])).toEqual({ kind: "unverified" });
  });
});
