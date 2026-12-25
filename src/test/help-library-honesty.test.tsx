// CI check (TC-02, W1, AI-6): the help assistant may only advertise written answers to a persona the
// screen library (src/lib/help/screens.json) actually has screens for. Runs on the REAL guide and screen
// libraries, so it fails if the library is empty (as it is until `npm run help:capture` is run) while the
// panel, its AI calls or Settings claim written answers — and it pins what a persona with nothing to answer
// from gets instead: a plain "can't answer on this page yet" and a person first, never "try asking another
// way" and never another persona's examples.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SCREEN_LIBRARY, type HelpPersona } from "@/lib/help/screens";
import { ALL_GUIDES } from "@/lib/help/library";
import { guidesFor, searchGuides } from "@/lib/help/search";
import { helpEntityCaps, helpEntitySectionIds } from "@/lib/help/help-caps";
import { describeHelpStatus } from "@/lib/help/ai-model";
import { helpAiFailureText } from "@/lib/help/ai-errors";

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
let entityTypes: string[] = [];
/** business_entities.status of the firms in entityTypes ("active" unless a test says otherwise). */
let entityStatus: string | null = "active";
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }) }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  // Every module on: the most a persona could ever be offered.
  useTenantModules: () => ({ isModuleEnabled: () => true, isLoading: false, error: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import { HelpAssistant } from "@/components/help/HelpAssistant";

const PERSONAS: Array<{ persona: HelpPersona; path: string; roles: string[]; tenant: boolean; entity?: string }> = [
  { persona: "staff_admin", path: "/dashboard", roles: ["manager"], tenant: true },
  { persona: "staff_employee", path: "/dashboard", roles: ["employee"], tenant: true },
  { persona: "worker", path: "/worker", roles: ["employee"], tenant: true },
  { persona: "provider", path: "/provider-portal", roles: ["provider"], tenant: false },
  { persona: "plan_manager", path: "/entity", roles: [], tenant: false, entity: "plan_management" },
  { persona: "support_coordinator", path: "/entity", roles: [], tenant: false, entity: "support_coordination" },
];
const screensOf = (p: HelpPersona) => SCREEN_LIBRARY.screens.filter((s) => s.persona === p).length;
/**
 * The guides the panel shows this persona, worked out as the panel works them out (every module on, as
 * mocked below): the real guidesFor, the persona's own firm caps (a plain active member, as get_my_entities
 * answers here) and the /entity sections those caps open. Not a PRTCAS operator.
 */
const visibleGuidesOf = (p: HelpPersona, roles: string[], entity?: string) => {
  const memberships = entity ? [{ entity_type: entity, status: "active" }] : [];
  const caps = helpEntityCaps(memberships);
  return guidesFor({
    personas: [p], roles, enabledModules: null, surface: "desktop", guides: ALL_GUIDES.map((g) => ({ ...g, modules: [] })),
    entitySections: helpEntitySectionIds(memberships, caps), entityCaps: caps, isPrtcasOperator: false,
  });
};
const guidesOf = (p: HelpPersona, roles: string[], entity?: string) => visibleGuidesOf(p, roles, entity).length;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue({ data: { guide_ids: [] }, error: null });
  rpc.mockReset();
  let seq = 0;
  rpc.mockImplementation(async (fn: string) =>
    fn === "get_my_entities" ? { data: entityTypes.map((entity_type) => ({ entity_type, status: entityStatus })), error: null }
    : fn === "help_conversation_start" ? { data: "conv-1", error: null }
    : fn === "help_conversation_add_turn" ? { data: { id: `turn-${++seq}`, seq }, error: null }
    : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
    : { data: null, error: null });
});

describe.each(PERSONAS)("help assistant for $persona on the real libraries", ({ persona, path, roles, tenant, entity }) => {
  /** Renders the assistant at `at` and opens it — with the button, or (a ?help= link) on its own. */
  const open = async (at = path) => {
    auth = { user: { id: "u1" }, roles, isReadOnly: false, tenant: tenant ? { id: "t1" } : null };
    entityTypes = entity ? [entity] : [];
    entityStatus = "active";
    const r = render(<MemoryRouter initialEntries={[at]}><HelpAssistant /></MemoryRouter>);
    if (!at.includes("help=")) fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    return { dialog: await screen.findByRole("dialog"), unmount: r.unmount };
  };

  it("advertises written answers only if screens.json has screens for this persona", async () => {
    const { dialog } = await open();
    const description = document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
    expect(description.length).toBeGreaterThan(10);
    if (/screenshots/i.test(description)) {
      expect(screensOf(persona), `screens.json has no ${persona} screens, but the help assistant tells ${persona}s its answers come from screenshots — run npm run help:capture`).toBeGreaterThan(0);
    }
    // And it never asks the AI for a written answer it has no screens for.
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "how do I find my roster for next week" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(screen.queryByText(/Looking for an answer/)).toBeNull());
    const asked = invoke.mock.calls.filter((c) => (c[1] as { body?: { mode?: string } })?.body?.mode === "help_answer");
    if (asked.length) expect(screensOf(persona), `help_answer was called for ${persona} with no ${persona} screens captured`).toBeGreaterThan(0);
  });

  it("with guides but no screens: described as step-by-step guides, and a matching question gets a guide card, not the AI", async () => {
    const guides = visibleGuidesOf(persona, roles, entity);
    if (guides.length === 0 || screensOf(persona) > 0) return; // nothing written yet, or written answers apply
    const { dialog } = await open();
    const description = document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent ?? "";
    expect(description).toMatch(/^Step-by-step guides for this app\./);
    expect(within(dialog).queryByText(/can't answer questions/)).toBeNull();
    // A guide its own title finds — what someone typing that task would ask.
    const target = guides.find((g) => searchGuides(g.title, guides, 3)[0]?.guide.id === g.id);
    expect(target, `no ${persona} guide is found by its own title`).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: target!.title } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByRole("region", { name: target!.title })).toBeTruthy();
    const modes = invoke.mock.calls.map((c) => (c[1] as { body?: { mode?: string } })?.body?.mode);
    expect(modes.filter((m) => m === "help_guide" || m === "help_answer")).toEqual([]);
    // The AI picker is staff-only (D4): a portal persona's panel never calls ai-assistant at all.
    if (persona !== "staff_admin" && persona !== "staff_employee") expect(invoke).not.toHaveBeenCalled();
  });

  it("with nothing to answer from, says so plainly and offers a person first", async () => {
    if (screensOf(persona) > 0 || guidesOf(persona, roles, entity) > 0) return; // this persona has answers
    const { dialog } = await open();
    expect(within(dialog).getByText(/can't answer questions here/)).toBeTruthy();
    expect(within(dialog).queryByText(/Step-by-step guides|screenshots/)).toBeNull();
    // The examples are never another persona's (the admin tasks "add prices" / "MFA").
    expect(within(dialog).queryByText(/add prices|MFA/)).toBeNull();
    expect(within(dialog).getByText(/I can't answer questions on this page yet/)).toBeTruthy();
    // A person is offered before anything is asked.
    expect(within(dialog).getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "how do I update my bank details" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText(/A person can answer instead/)).toBeTruthy();
    expect(screen.queryByText(/Try asking another way|try other words/i)).toBeNull();
    expect(await screen.findByRole("region", { name: "Talk to a person" })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("a reopened conversation says the same — from Your questions and from a reply's ?help= link (UX-R1)", async () => {
    if (screensOf(persona) > 0 || guidesOf(persona, roles, entity) > 0) return; // this persona has answers
    const turn = (seq: number, kind: string, text: string | null) =>
      ({ id: `s${seq}`, seq, kind, text, guide_ids: [], screen_ids: [], answer: null, verdict: null });
    // As the live panel stored it: the unanswered turn has no text (and an off-topic turn, which only the AI gives).
    const stored = {
      id: "conv-9", title: "how do I update my bank details", status: "unanswered", persona, updated_at: "2026-10-28T12:00:00Z",
      turns: [turn(1, "question", "how do I update my bank details"), turn(2, "none", null), turn(3, "question", "tell me a joke"), turn(4, "off_topic", null)],
    };
    const base = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (fn: string, args: unknown) =>
      fn === "help_conversations_mine" ? { data: [stored], error: null }
      : fn === "help_conversation_get" ? { data: stored, error: null }
      : base(fn, args));
    const honest = async () => {
      expect(await screen.findByText("I can't answer questions on this page yet.")).toBeTruthy();
      expect(screen.getByText(/Nothing has been written for these pages yet, so I won't guess/)).toBeTruthy();
      expect(screen.getByText("I can only help with using this app.")).toBeTruthy();
      expect(screen.queryByText(/Try asking another way|try other words|Try asking how to do something|I don't have a guide/i)).toBeNull();
      // A person is on offer from the intro and from each unanswered turn.
      expect(screen.getAllByRole("button", { name: /Talk to a person/ }).length).toBeGreaterThanOrEqual(3);
    };

    const first = await open();
    fireEvent.mouseDown(within(first.dialog).getByRole("tab", { name: "Your questions" }));
    fireEvent.click(await screen.findByRole("button", { name: /how do I update my bank details/ }));
    await honest();
    first.unmount();

    await open(`${path}?help=conv-9`);
    await honest();
    expect(rpc.mock.calls.filter((c) => c[0] === "help_conversation_get")).toHaveLength(2);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe.each(PERSONAS.filter((p) => p.entity))("a $persona whose firm isn't active, on the real libraries (RA-1)", ({ path, entity }) => {
  it.each([["invited"], ["onboarding"], ["suspended"]])("status %s: the panel and a person, never an AI answer or a word about screenshots", async (status) => {
    auth = { user: { id: "u1" }, roles: [], isReadOnly: false, tenant: null };
    entityTypes = [entity!];
    entityStatus = status;
    render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/screenshots/i)).toBeNull();
    expect(within(dialog).getByText(/can't answer questions here/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /Talk to a person/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "how do I submit a batch of claims" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText(/A person can answer instead/)).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Talk to a person" })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("Settings and the screen library", () => {
  it("while the library is empty, no copy says answers come from screenshots (decision 1)", () => {
    if (SCREEN_LIBRARY.screens.length > 0) return; // captured: describing them is true
    const all = { configured: true, provider: "anthropic" as const, model: "claude-haiku-4-5-20251001", written_answers_available: true, guide_picker_available: true, reason: null };
    expect(describeHelpStatus(all).written.text).not.toMatch(/screenshot|captured/i);
    expect(helpAiFailureText({ code: "screens_not_captured" }, "answer").text).not.toMatch(/screenshot|captured/i);
  });

  it("Settings only calls written answers 'on' when staff screens are captured", () => {
    const staffScreens = screensOf("staff_admin") + screensOf("staff_employee");
    const all = { configured: true, provider: "anthropic" as const, model: "claude-haiku-4-5-20251001", written_answers_available: true, guide_picker_available: true, reason: null };
    // The card passes whether this person's own screens are captured; with the real library that is:
    const view = describeHelpStatus(all, staffScreens > 0);
    if (view.written.on) expect(staffScreens, "Settings says written answers are on, but screens.json has no staff screens").toBeGreaterThan(0);
    // The default (no argument) reads the real library too.
    if (describeHelpStatus(all).written.on) expect(SCREEN_LIBRARY.screens.length).toBeGreaterThan(0);
  });
});
