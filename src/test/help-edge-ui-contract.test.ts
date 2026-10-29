// The help contract has two hand-written halves: the edge function's (supabase/functions/ai-assistant/help.ts)
// and the browser's (src/lib/help/ai-errors.ts, src/lib/help/ai-model.ts). This compares them (C-5), so a
// code or a help_status field added on one side and not the other fails here instead of reaching people as
// "Something went wrong" or a Settings error card.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELP_ERROR_CODES, handleHelpMode, type HelpStatus as EdgeHelpStatus } from "../../supabase/functions/ai-assistant/help";
import { validateHelpAnswer } from "../../supabase/functions/_shared/help-answer-ai";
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

// help_answer's 200 body (round 3): { answer, verdict, structured_answer }. `answer` keeps the shape the
// browser renders and re-validates (HelpAssistant → validateHelpAnswer); structured_answer is new and the
// browser may ignore it. Steps are the server's own sentences, so the browser's gate keeps all of them.
describe("help_answer's body is one the browser renders as sent (C-5, RA-5 round 3)", () => {
  const library = {
    capturedAt: "2026-10-29T00:00:00Z", commit: "abc1234",
    screens: [{ id: "clients", title: "Clients", route: "/client-management", labels: ["New Client", "Search clients"] }],
  };
  // What HelpAssistant sends as `screens` (and validates the reply against).
  const context = [{ id: "clients", title: "Clients", route: "/client-management", labels: ["New Client", "Search clients"] }];
  const answerWith = (content: unknown) => handleHelpMode("help_answer", { mode: "help_answer", question: "how do I add a client", screens: context }, {
    admin: admin(["manager"]), userId: "u", tenantId: "t", screenLibrary: library,
    chat: vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 })),
  });

  it("a structured answer: every step survives the browser's own gate, with no intro or note", async () => {
    const structured = { screen_id: "clients", steps: [{ label: "Search clients", action: "type" }, { label: "New Client", action: "click" }] };
    const out = await answerWith(structured);
    expect(out.status).toBe(200);
    expect(Object.keys(out.body).sort()).toEqual(["answer", "structured_answer", "verdict"]);
    expect(out.body.structured_answer).toEqual(structured);
    const shown = validateHelpAnswer(out.body.answer as Parameters<typeof validateHelpAnswer>[0], context);
    expect(shown).toEqual({
      kind: "answer", intro: null, note: null, dropped: 0,
      steps: [
        { text: "Fill in **Search clients**.", screenId: "clients", label: "Search clients" },
        { text: "Click **New Client**.", screenId: "clients", label: "New Client" },
      ],
    });
  });

  it("off-topic and refused bodies have the same three keys", async () => {
    for (const [content, verdict] of [[{ off_topic: true }, "off_topic"], [{ screen_id: "clients", steps: [], note: "x" }, "unverified"]] as const) {
      const out = await answerWith(content);
      expect(Object.keys(out.body).sort()).toEqual(["answer", "structured_answer", "verdict"]);
      expect([out.body.verdict, out.body.structured_answer]).toEqual([verdict, null]);
    }
  });
});
