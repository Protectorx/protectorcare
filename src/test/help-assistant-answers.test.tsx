// The help assistant's written answers (PR B): a question no curated guide covers is answered by AI from
// the captured screens of the asker's own persona, every step is re-validated in the browser, the cited
// button is boxed on the screenshot, and anything unverifiable falls back to the closest screen. Runs on
// a fixture screen library; help-assistant.test.tsx covers the guide flow on the real (empty) library.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { HelpScreen } from "@/lib/help/screens";

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string } | null };
const invoke = vi.fn();
const rpc = vi.fn();

const { FIXTURE } = vi.hoisted(() => {
  const shot = (id: string, persona: HelpScreen["persona"], title: string, route: string, labels: string[]): HelpScreen => ({
    id, persona, route, title, roles: null, modules: [], image: `/help/screens/${id}.jpg`,
    labels: labels.map((text, i) => ({ text, kind: "button", box: [10 + i, 10, 12, 5] as [number, number, number, number] })),
  });
  return {
    FIXTURE: [
      shot("fleet", "staff_admin", "Fleet", "/fleet", ["Add Vehicle", "Service due"]),
      shot("pm-claims", "plan_manager", "Claims board", "/entity?section=claims", ["Claims board", "Submit batch"]),
      shot("provider-shifts", "provider", "Shifts", "/provider-portal/shifts", ["Shifts", "Accept shift"]),
    ],
  };
});

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: () => false, isLoading: false, error: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("@/lib/help/screens", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/help/screens")>();
  return {
    ...actual,
    SCREEN_LIBRARY: { ...actual.SCREEN_LIBRARY, screens: FIXTURE },
    screensFor: (o: Parameters<typeof actual.screensFor>[0]) => actual.screensFor({ ...o, screens: FIXTURE }),
  };
});

import { HelpAssistant } from "@/components/help/HelpAssistant";

const renderAt = (path = "/dashboard") => render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
const openPanel = () => fireEvent.click(screen.getByRole("button", { name: "Open the help assistant" }));
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};
const answer = (body: Record<string, unknown>) => invoke.mockResolvedValueOnce({ data: { answer: { off_topic: false, intro: null, steps: [], note: null, ...body } }, error: null });
const missCalls = () => rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss");

beforeEach(() => {
  auth = { user: { id: "u1" }, roles: ["manager"], isReadOnly: false, tenant: { id: "t1" } };
  invoke.mockReset();
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("HelpAssistant — written answers", () => {
  it("answers from the persona's screens and boxes the cited button on the screenshot", async () => {
    answer({ intro: "Vehicles live under **Fleet**.", steps: [{ text: "Click **Add Vehicle**.", screen_id: "fleet", label: "add vehicle" }] });
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText(/Written by AI from this app's screens/)).toBeTruthy();
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { mode: string; screens: Array<{ id: string }> } }];
    expect(fn).toBe("ai-assistant");
    expect(opts.body.mode).toBe("help_answer");
    expect(opts.body.screens.map((s) => s.id)).toEqual(["fleet"]); // never another persona's screens
    expect(screen.getByAltText("Screenshot of Fleet, with Add Vehicle highlighted")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fleet" }).getAttribute("href")).toBe("/fleet");
  });

  it("never shows an invented button: it falls back to the closest screen and records the miss", async () => {
    answer({ steps: [{ text: "Click **Delete Vehicle**.", screen_id: "fleet", label: "Delete Vehicle" }] });
    renderAt();
    openPanel();
    ask("how do I scrap a vehicle in the fleet");
    expect(await screen.findByText("I couldn't find a sure answer.")).toBeTruthy();
    expect(screen.queryByText(/Delete Vehicle/)).toBeNull();
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "no_answer", _guide_ids: ["fleet"] });
  });

  it("says it only helps with the app for an off-topic question", async () => {
    invoke.mockResolvedValueOnce({ data: { answer: { off_topic: true, intro: null, steps: [], note: null } }, error: null });
    renderAt();
    openPanel();
    ask("which vehicle is the fastest in the fleet");
    expect(await screen.findByText(/I can only help with using this app/)).toBeTruthy();
  });

  it("records a 'No' to 'Did that answer your question?'", async () => {
    answer({ steps: [{ text: "Click **Add Vehicle**.", screen_id: "fleet", label: "Add Vehicle" }] });
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    await screen.findByText(/Written by AI/);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(missCalls()).toHaveLength(1));
    expect(missCalls()[0][1]).toMatchObject({ _reason: "not_answered", _guide_ids: ["fleet"] });
    expect(screen.getByRole("status").textContent).toMatch(/try asking another way/);
  });

  it("reports an unreachable AI with the closest screen instead of failing silently", async () => {
    invoke.mockResolvedValueOnce({ data: null, error: new Error("503") });
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(await screen.findByText(/The AI couldn't be reached just now/)).toBeTruthy();
    expect(screen.getByAltText("Screenshot of Fleet")).toBeTruthy();
  });

  it("gives read-only auditors no AI answers", () => {
    auth.isReadOnly = true;
    renderAt();
    openPanel();
    ask("how do I add a vehicle to the fleet");
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByText("I don't have a guide for that.")).toBeTruthy();
  });

  it("helps a plan manager on /entity from plan-manager screens only", async () => {
    auth = { user: { id: "u2" }, roles: [], isReadOnly: false, tenant: null };
    rpc.mockImplementation(async (fn: string) =>
      fn === "get_my_entities" ? { data: [{ entity_type: "plan_management" }], error: null } : { data: null, error: null });
    answer({ steps: [{ text: "Click **Submit batch**.", screen_id: "pm-claims", label: "Submit batch" }] });
    renderAt("/entity?section=claims");
    fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
    ask("how do I submit a batch of claims");
    await screen.findByText(/Written by AI/);
    const opts = invoke.mock.calls[0][1] as { body: { screens: Array<{ id: string }> } };
    expect(opts.body.screens.map((s) => s.id)).toEqual(["pm-claims"]);
  });

  it("is offered to a provider on the provider portal, with no organisation", () => {
    auth = { user: { id: "u3" }, roles: ["provider"], isReadOnly: false, tenant: null };
    renderAt("/provider-portal/shifts");
    expect(screen.getByRole("button", { name: "Open the help assistant" })).toBeTruthy();
  });
});
