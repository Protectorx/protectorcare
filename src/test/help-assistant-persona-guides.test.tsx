// The help panel for every persona (docs programme WP1b, design §3.3): which guides each person is shown —
// firm caps from get_my_entities' member_role, a provider space's owner from get_my_space, PRTCAS-only
// guides for operators only — the AI picker's catalogue capped at 40, keyword answers without the AI for
// portal personas, and how a guide card shows "Before you start", explainers and a quoted error message.
// Runs on a fixture library (the real one fills in as the documentation packages land), so each rule is
// tested on its own.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { HelpGuide } from "@/lib/help/guide-types";

const { FIXTURES } = vi.hoisted(() => {
  const g = (o: Partial<HelpGuide> & Pick<HelpGuide, "id" | "title">): HelpGuide => ({
    version: 1, summary: `${o.title}.`, keywords: [], roles: [], modules: [], surface: "desktop", route: "/dashboard",
    steps: [{ text: "Do the thing." }], checks: [{ file: "src/App.tsx", text: "x" }], ...o,
  });
  const bulk = Array.from({ length: 50 }, (_, i) => g({ id: `bulk-${String(i).padStart(2, "0")}`, title: `Bulk guide ${String(i).padStart(2, "0")}`, roles: ["platform_admin"] }));
  return {
    FIXTURES: [
      g({ id: "staff-task", title: "Fixture staff task", roles: ["platform_admin", "company_admin", "manager"] }),
      g({ id: "prtcas-approve", title: "Approve a subcontractor business", roles: ["platform_admin", "company_admin"], prtcasOnly: true }),
      g({ id: "pm-claims", title: "Track a claim on the claims board", personas: ["plan_manager"], entitySection: "claims", route: "/entity?s=claims" }),
      g({ id: "pm-enter-invoice", title: "Enter a provider invoice", personas: ["plan_manager"], entitySection: "invoices", entityCap: "pmAdmin", route: "/entity?s=invoices" }),
      g({ id: "sc-notes", title: "Write a case note", personas: ["support_coordinator"], entitySection: "notes", route: "/entity?s=notes" }),
      g({ id: "firm-rfs", title: "Open a request for service", personas: ["plan_manager", "support_coordinator"], entitySection: "rfs", route: "/entity?s=rfs" }),
      g({ id: "firm-team", title: "Invite someone to your team", personas: ["plan_manager", "support_coordinator"], entitySection: "team", entityCap: "owner", route: "/entity?s=team" }),
      g({ id: "provider-visits", title: "See your upcoming visits", personas: ["provider"], route: "/provider-portal" }),
      g({ id: "provider-add-worker", title: "Add a worker to your space", personas: ["provider"], entityCap: "owner", route: "/provider-portal" }),
      g({
        id: "worker-submit-timesheet", title: "Submit your timesheet", personas: ["worker"], route: "/worker?tab=timesheets",
        when: ["Every shift in the week has finished."],
        steps: [{ text: "Open Timesheets." }, { text: "Press Submit week." }],
        errors: [
          { message: "Timesheet for {week} is already submitted", meaning: "You sent this week already.", fix: "Ask your manager to reopen it." },
          { message: "Shift times overlap with another shift booked for this worker", meaning: "Two shifts cover the same time.", fix: "Fix the times, then submit." },
        ],
      }),
      g({
        id: "worker-pay-periods", title: "How pay periods work", personas: ["worker"], kind: "explainer", route: "/worker?tab=payslips",
        steps: [{ text: "Pay periods run Monday to Sunday." }, { text: "Payslips arrive the Thursday after." }],
      }),
      g({ id: "zz-roster", title: "Zebra roster swap", roles: ["platform_admin"] }),
      ...bulk,
    ],
  };
});

vi.mock("@/lib/help/library", () => ({ ALL_GUIDES: FIXTURES, HELP_LIBRARY_VERSION: 7 }));

let auth: { user: { id: string } | null; roles: string[]; isReadOnly: boolean; tenant: { id: string; is_platform?: boolean } | null };
let enabled: string[];
const invoke = vi.fn();
const rpc = vi.fn();
let rpcAnswers: Record<string, unknown>;
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }) }));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: (id: string) => enabled.includes(id), isLoading: false, error: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import { HelpAssistant } from "@/components/help/HelpAssistant";
import { HELP_PICKER_CATALOGUE_MAX } from "@/lib/help/search";

const openAt = async (path: string) => {
  render(<MemoryRouter initialEntries={[path]}><HelpAssistant /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "Open the help assistant" }));
  return screen.getByRole("dialog");
};
/** The titles in the panel's "All guides" list. */
const listed = (dialog: HTMLElement): string[] => {
  const summary = within(dialog).queryByText(/^All guides \(\d+\)$/);
  if (!summary) return [];
  return within(summary.closest("details") as HTMLElement).getAllByRole("button").map((b) => b.textContent ?? "");
};
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
};
const entities = (...rows: Array<{ entity_type: string; status: string; member_role: string }>) => ({ data: rows, error: null });

beforeEach(() => {
  enabled = [];
  invoke.mockReset();
  rpc.mockReset();
  rpcAnswers = {};
  rpc.mockImplementation(async (fn: string) =>
    fn in rpcAnswers ? rpcAnswers[fn]
    : fn === "help_conversation_start" ? { data: "conv-1", error: null }
    : fn === "help_conversation_add_turn" ? { data: { id: "turn-1", seq: 1 }, error: null }
    : { data: null, error: null });
});

describe("plan managers and support coordinators on /entity: firm caps from member_role", () => {
  beforeEach(() => { auth = { user: { id: "pm1" }, roles: [], isReadOnly: false, tenant: null }; });

  it("a plain member of an active plan-management firm sees the claims guide, not invoice intake (pmAdmin) or team (owner)", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "active", member_role: "member" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(listed(dialog)).toEqual(["Track a claim on the claims board"]));
  });

  it("an owner of the firm also sees the owner/admin guides", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "active", member_role: "owner" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(listed(dialog).sort()).toEqual(["Enter a provider invoice", "Invite someone to your team", "Track a claim on the claims board"]));
    // The plan manager's own starter chip (pm-enter-invoice), and their own example.
    expect(within(dialog).getByText("Ask how to do something — for example “enter an invoice”.")).toBeTruthy();
  });

  it("a support coordinator sees no plan-management guides, and the guides of sections only coordinators have", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "support_coordination", status: "active", member_role: "admin" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(listed(dialog).sort()).toEqual(["Invite someone to your team", "Open a request for service", "Write a case note"]));
  });

  it("asking gets a guide card from keyword search; the AI is never called for a portal persona", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "active", member_role: "member" });
    await openAt("/entity");
    await waitFor(() => expect(screen.getByText(/^All guides/)).toBeTruthy());
    ask("track my claim");
    expect(await screen.findByRole("region", { name: "Track a claim on the claims board" })).toBeTruthy();
    ask("enter a provider invoice"); // pmAdmin only: not this member's
    expect(await screen.findByText("I don't have a guide for that.")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    // The unanswered question is reported with the whole library's version (library.ts), not guides.ts's.
    await waitFor(() => expect(rpc.mock.calls.filter((c) => c[0] === "submit_help_guide_miss").map((c) => c[1]._library_version)).toEqual([7]));
  });

  it("an owner of a firm that isn't active yet gets no firm guides — applicant guides wait for owner decision D3", async () => {
    rpcAnswers.get_my_entities = entities({ entity_type: "plan_management", status: "onboarding", member_role: "owner" });
    const dialog = await openAt("/entity");
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "get_my_entities")).toBe(true));
    expect(await within(dialog).findByText(/I can't answer questions on this page/)).toBeTruthy();
    expect(listed(dialog)).toEqual([]);
  });
});

describe("providers on /provider-portal: the space owner from get_my_space", () => {
  beforeEach(() => { auth = { user: { id: "p1" }, roles: [], isReadOnly: false, tenant: null }; });

  it("someone who isn't a space owner or admin (get_my_space: null) sees no owner guides", async () => {
    rpcAnswers.get_my_space = { data: null, error: null };
    const dialog = await openAt("/provider-portal");
    await waitFor(() => expect(rpc.mock.calls.some((c) => c[0] === "get_my_space")).toBe(true));
    expect(listed(dialog)).toEqual(["See your upcoming visits"]);
  });

  it("a space owner sees them", async () => {
    rpcAnswers.get_my_space = { data: { entity_id: "e1", name: "Acme Care", status: "active" }, error: null };
    const dialog = await openAt("/provider-portal");
    await waitFor(() => expect(listed(dialog).sort()).toEqual(["Add a worker to your space", "See your upcoming visits"]));
  });

  it("a failed lookup is said, never shown as 'not an owner' in silence; the other guides stay", async () => {
    rpcAnswers.get_my_space = { data: null, error: { message: "canceling statement due to statement timeout" } };
    const dialog = await openAt("/provider-portal");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn't check whether you run this provider space (canceling statement due to statement timeout), so guides for space owners are hidden. Reload to try again.",
    );
    expect(listed(dialog)).toEqual(["See your upcoming visits"]);
  });
});

describe("PRTCAS-only guides", () => {
  it("a company_admin of an ordinary organisation never sees them", async () => {
    auth = { user: { id: "c1" }, roles: ["company_admin"], isReadOnly: false, tenant: { id: "t1" } };
    const dialog = await openAt("/dashboard");
    expect(listed(dialog)).toEqual(["Fixture staff task"]);
  });

  it("a company_admin of the PRTCAS organisation (a PRTCAS operator) does", async () => {
    auth = { user: { id: "c2" }, roles: ["company_admin"], isReadOnly: false, tenant: { id: "prtcas", is_platform: true } };
    const dialog = await openAt("/dashboard");
    expect(listed(dialog).sort()).toEqual(["Approve a subcontractor business", "Fixture staff task"]);
  });
});

describe("the AI picker's catalogue", () => {
  it("a platform admin sees every guide, but the browser sends the picker at most 40 — the closest by words first", async () => {
    auth = { user: { id: "pa" }, roles: ["platform_admin"], isReadOnly: false, tenant: { id: "t1" } };
    enabled = ["ai"];
    const PICKER_ON = { configured: true, provider: "anthropic", model: "m", written_answers_available: false, guide_picker_available: true, reason: null };
    invoke.mockImplementation(async (_fn: string, opts: { body?: { mode?: string } }) =>
      opts?.body?.mode === "help_status" ? { data: PICKER_ON, error: null } : { data: { guide_ids: ["zz-roster"] }, error: null });
    const dialog = await openAt("/dashboard");
    expect(listed(dialog).length).toBe(53); // staff task, the PRTCAS guide (platform admins are operators), Zebra, 50 bulk
    // One word in common with one guide: below keyword search's threshold, so the picker is asked.
    ask("zebra stripes paperwork elephants");
    expect(await screen.findByRole("region", { name: "Zebra roster swap" })).toBeTruthy();
    const call = invoke.mock.calls.find((c) => (c[1] as { body?: { mode?: string } })?.body?.mode === "help_guide");
    const catalogue = (call?.[1] as { body: { catalogue: Array<{ id: string }> } }).body.catalogue;
    expect(HELP_PICKER_CATALOGUE_MAX).toBe(40);
    expect(catalogue).toHaveLength(40);
    expect(catalogue[0].id).toBe("zz-roster");
    expect(new Set(catalogue.map((e) => e.id)).size).toBe(40);
  });
});

describe("a worker's guide cards", () => {
  beforeEach(() => { auth = { user: { id: "w1" }, roles: ["employee"], isReadOnly: false, tenant: { id: "t1" } }; });

  it("a pasted error message leads the card with what it means and what to do; the steps follow", async () => {
    await openAt("/worker");
    ask("it says Timesheet for week 12 is already submitted");
    const card = await screen.findByRole("region", { name: "Submit your timesheet" });
    expect(within(card).getByText(/The message you saw:/).closest("div")?.textContent).toBe(
      "The message you saw: “Timesheet for … is already submitted”It means: You sent this week already.What to do: Ask your manager to reopen it.",
    );
    expect(within(card).getByText("Before you start")).toBeTruthy();
    expect(within(card).getByText("Every shift in the week has finished.")).toBeTruthy();
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toContain("Press Submit week.");
    // The other error is still there, under "If something goes wrong"; the quoted one isn't repeated.
    expect(within(card).getByText("If something goes wrong")).toBeTruthy();
    expect(within(card).getAllByText(/Timesheet for … is already submitted/)).toHaveLength(1);
    expect(within(card).getByText(/Shift times overlap with another shift/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("a question that only shares words with an error doesn't lead with it", async () => {
    await openAt("/worker");
    ask("how do I submit my timesheet");
    const card = await screen.findByRole("region", { name: "Submit your timesheet" });
    expect(within(card).queryByText(/The message you saw/)).toBeNull();
    expect(within(card).getByText("If something goes wrong")).toBeTruthy();
  });

  it("two words in common with a long message isn't quoting it (most of the message's words are needed)", async () => {
    await openAt("/worker");
    // "shift" and "time" are in "Shift times overlap with another shift booked for this worker" — a third of its words.
    ask("timesheet shift times");
    const card = await screen.findByRole("region", { name: "Submit your timesheet" });
    expect(within(card).queryByText(/The message you saw/)).toBeNull();
    // Pasting the message itself does lead with it.
    ask("Shift times overlap with another shift booked for this worker");
    await waitFor(() => expect(screen.getAllByText(/The message you saw:/)).toHaveLength(1));
  });

  it("an explainer reads as paragraphs, not numbered steps; worker starter chips are the worker's", async () => {
    const dialog = await openAt("/worker");
    expect(listed(dialog).sort()).toEqual(["How pay periods work", "Submit your timesheet"]);
    // The starter chip (worker-submit-timesheet) plus the "All guides" entry.
    expect(within(dialog).getAllByRole("button", { name: "Submit your timesheet" })).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "How pay periods work" }));
    const card = await screen.findByRole("region", { name: "How pay periods work" });
    expect(within(card).getByText("Pay periods run Monday to Sunday.").tagName).toBe("P");
    expect(within(card).queryAllByRole("listitem")).toHaveLength(0);
  });
});
