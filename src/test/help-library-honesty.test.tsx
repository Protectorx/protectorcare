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
import { HELP_GUIDES } from "@/lib/help/guides";
import { guidesFor } from "@/lib/help/search";
import { describeHelpStatus } from "@/lib/help/ai-model";

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
let entityTypes: string[] = [];
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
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
const guidesOf = (p: HelpPersona, roles: string[]) =>
  p === "staff_admin" || p === "staff_employee" ? guidesFor({ roles, enabledModules: null, surface: "desktop", guides: HELP_GUIDES.map((g) => ({ ...g, modules: [] })) }).length : 0;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue({ data: { guide_ids: [] }, error: null });
  rpc.mockReset();
  let seq = 0;
  rpc.mockImplementation(async (fn: string) =>
    fn === "get_my_entities" ? { data: entityTypes.map((entity_type) => ({ entity_type })), error: null }
    : fn === "help_conversation_start" ? { data: "conv-1", error: null }
    : fn === "help_conversation_add_turn" ? { data: { id: `turn-${++seq}`, seq }, error: null }
    : fn === "help_handover_route" ? { data: { to: "protectorcare" }, error: null }
    : { data: null, error: null });
});

describe.each(PERSONAS)("help assistant for $persona on the real libraries", ({ persona, path, roles, tenant, entity }) => {
  const open = async () => {
    auth = { user: { id: "u1" }, roles, isReadOnly: false, tenant: tenant ? { id: "t1" } : null };
    entityTypes = entity ? [entity] : [];
    render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    return screen.getByRole("dialog");
  };

  it("advertises written answers only if screens.json has screens for this persona", async () => {
    const dialog = await open();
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

  it("with nothing to answer from, says so plainly and offers a person first", async () => {
    if (screensOf(persona) > 0 || guidesOf(persona, roles) > 0) return; // this persona has answers
    const dialog = await open();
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
});

describe("Settings and the screen library", () => {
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
