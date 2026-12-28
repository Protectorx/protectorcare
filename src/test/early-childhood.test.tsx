// Early childhood key worker teams (work board R06): the helpers that name and lay out the collated team report, the
// calls each screen makes, and what each person sees on the team panel. The server holds the rules; these tests pin
// that the screens send what was chosen and show the server's answer.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

type Res = { data: unknown; error: { message: string } | null };

const state = vi.hoisted(() => ({
  rpc: {} as Record<string, Res[]>,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  employees: [] as Array<{ id: string; full_name: string }>,
}));
const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toastFns) }));
// Q41: EcTeamSection reads register findings; these tests pin the server's answers, so the findings map is empty.
vi.mock("@/hooks/use-register-findings", () => ({ useRegisterFindings: () => new Map() }));
vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    const p: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve({ data: table === "employees" ? state.employees : [], error: null }).then(resolve, reject);
        }
        return () => p;
      },
    });
    return p;
  };
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, args });
        return state.rpc[fn]?.shift() ?? { data: null, error: null };
      },
    },
  };
});

import {
  ageOn, collateReport, disciplineLabel, ecApi, ecError, fmtDay, missingDisciplines,
  type EcReport, type EcWorkspace,
} from "@/lib/early-childhood";
import { EcWorkspacePanel } from "@/components/early-childhood/EcWorkspacePanel";
import { EcReportView } from "@/components/early-childhood/EcReportView";

const ok = (data: unknown): Res => ({ data, error: null });
const queueRpc = (fn: string, ...results: Res[]) => { (state.rpc[fn] ??= []).push(...results); };

const TEAM = [
  { assignment_id: "a1", employee_id: "kw", name: "Kim Speech", discipline: "speech_pathology", qualification: "Speech Pathologist", is_key_worker: true },
  { assignment_id: "a2", employee_id: "ot", name: "Olly OT", discipline: "occupational_therapy", qualification: "Occupational Therapist", is_key_worker: false },
  { assignment_id: "a4", employee_id: "pt", name: "Pat Physio", discipline: "physiotherapy", qualification: null, is_key_worker: false },
  { assignment_id: "a3", employee_id: "sw", name: "Sam Support", discipline: null, qualification: null, is_key_worker: false },
];
const GOALS = [
  { id: "g1", goal_text: "Eat a meal at the table", status: "active", target_date: null,
    parts: [{ id: "p1", discipline: "occupational_therapy", owner_employee_id: "ot", owner_name: "Olly OT",
              strategy: "Seating set-up", routine: "Family dinner", status: "active" as const }] },
  { id: "g2", goal_text: "Ask for help at kindy", status: "active", target_date: null, parts: [] },
];
const contribution = (over: Partial<EcReport["contributions"][number]>) => ({
  id: "c1", employee_id: "ot", name: "Olly OT", discipline: "occupational_therapy", goal_id: "g1",
  progress: "Sits for 10 minutes", baseline: null, outcome_measure: null, recommendations: null, updated_at: "2026-12-01T00:00:00Z",
  ...over,
});
const draft = (over: Partial<EcReport> = {}): EcReport => ({
  id: "r1", title: "Six-month report", period_start: "2026-06-23", period_end: "2026-12-23", status: "draft",
  summary: null, next_steps: null, people_involved: null, services_started: null, finalised_at: null, finalised_by_name: null,
  contributions: [], collated: null, ...over,
});
const workspace = (over: Partial<EcWorkspace> = {}): EcWorkspace => ({
  client_id: "kid", child_name: "Kid One", date_of_birth: "2022-12-23", age: 4, eligible: true,
  can_manage_team: false, can_lead: false, my_employee_id: null, my_discipline: null,
  team: TEAM, goals: GOALS, reports: [], ...over,
});

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  state.rpc = {};
  state.rpcCalls = [];
  state.employees = [];
  toastFns.success.mockReset();
  toastFns.error.mockReset();
});

describe("helpers", () => {
  it("counts whole years and turns a year older on the birthday, not before", () => {
    expect(ageOn("2017-12-24", "2026-12-23")).toBe(8);
    expect(ageOn("2017-12-23", "2026-12-23")).toBe(9);
    expect(ageOn("2020-02-29", "2026-02-28")).toBe(5);
    expect(ageOn(null, "2026-12-23")).toBeNull();
    expect(ageOn("2027-01-01", "2026-12-23")).toBeNull();
  });

  it("prints a calendar day without shifting it", () => {
    expect(fmtDay("2026-12-04")).toBe("4 Dec 2026");
    expect(fmtDay(null)).toBe("-");
  });

  it("gives the server's refusals plain words and keeps unknown ones as written", () => {
    expect(ecError("ec_child_too_old: a key worker can only be named for a child younger than 9")).toMatch(/younger than 9/);
    expect(ecError("ec_not_team_member: you are not on this team")).toMatch(/not on this child's early childhood team/);
    expect(ecError("ec_report_final: this report is final")).toMatch(/final/);
    expect(ecError("something odd")).toBe("something odd");
    expect(disciplineLabel("occupational_therapy")).toBe("Occupational therapy");
    expect(disciplineLabel(null)).toBe("No discipline");
  });

  it("lays a draft out from the live goals: parts, each discipline's input, then general notes", () => {
    const r = draft({ contributions: [
      contribution({}),
      contribution({ id: "c2", employee_id: "kw", name: "Kim Speech", discipline: "speech_pathology", goal_id: "g1", progress: "Chooses between two foods" }),
      contribution({ id: "c3", goal_id: null, progress: "Family confident" }),
      contribution({ id: "c4", goal_id: "gone", progress: "On a goal since removed" }),
    ] });
    const s = collateReport(r, GOALS);
    expect(s.map((x) => x.heading)).toEqual(["Eat a meal at the table", "Ask for help at kindy", "Other observations from the team"]);
    expect(s[0].parts[0]).toMatchObject({ discipline: "Occupational therapy", owner: "Olly OT", routine: "Family dinner" });
    expect(s[0].entries.map((e) => e.discipline)).toEqual(["Occupational therapy", "Speech pathology"]);
    expect(s[1].entries).toEqual([]);
    expect(s[2].entries.map((e) => e.progress)).toEqual(["Family confident", "On a goal since removed"]);
  });

  it("lays a final report out from its snapshot, whatever the live goals say now", () => {
    const r = draft({
      status: "final", finalised_at: "2026-12-23T01:00:00Z",
      collated: {
        child_name: "Kid One", ndis_number_mask: "*****1234",
        key_worker: { employee_id: "kw", name: "Kim Speech", discipline: "speech_pathology", qualification: "Speech Pathologist" },
        team: [], general: [],
        goals: [{ ...GOALS[0], parts: [], contributions: [contribution({ progress: "As signed off" })] }],
      },
    });
    const s = collateReport(r, [{ ...GOALS[0], goal_text: "Changed later" }]);
    expect(s.map((x) => x.heading)).toEqual(["Eat a meal at the table"]);
    expect(s[0].entries[0].progress).toBe("As signed off");
  });

  it("lists the team members who have not written yet", () => {
    expect(missingDisciplines(draft({ contributions: [contribution({})] }), TEAM)).toEqual(["Kim Speech (Speech pathology)", "Pat Physio (Physiotherapy)"]);
    const gone = TEAM.map((m) => (m.employee_id === "pt" ? { ...m, employee_active: false } : m));
    expect(missingDisciplines(draft({ contributions: [contribution({})] }), gone)).toEqual(["Kim Speech (Speech pathology)"]);
  });
});

describe("calls", () => {
  it("sends each write to its server function with what was chosen", async () => {
    await ecApi.setTeamMember({ clientId: "kid", employeeId: "ot", discipline: "occupational_therapy", qualification: "OT", keyWorker: true });
    await ecApi.saveGoalPart({ partId: null, goalId: "g1", discipline: "physiotherapy", ownerEmployeeId: null, strategy: "s", routine: null, status: "active" });
    await ecApi.openReport({ clientId: "kid", periodStart: "2026-06-23", periodEnd: "2026-12-23", title: "T" });
    await ecApi.saveContribution({ reportId: "r1", goalId: null, progress: "p", baseline: "b", outcomeMeasure: "o", recommendations: null });
    await ecApi.finaliseReport({ reportId: "r1", summary: "s", nextSteps: null, peopleInvolved: "Mum", servicesStarted: "2026-02-02" });
    await ecApi.deleteReport("r1");
    expect(state.rpcCalls).toEqual([
      { fn: "set_ec_team_member", args: { p_client_id: "kid", p_employee_id: "ot", p_discipline: "occupational_therapy", p_qualification: "OT", p_key_worker: true } },
      { fn: "save_ec_goal_part", args: { p_part_id: null, p_goal_id: "g1", p_discipline: "physiotherapy", p_owner_employee_id: null, p_strategy: "s", p_routine: null, p_status: "active" } },
      { fn: "open_ec_team_report", args: { p_client_id: "kid", p_period_start: "2026-06-23", p_period_end: "2026-12-23", p_title: "T" } },
      { fn: "save_ec_report_contribution", args: { p_report_id: "r1", p_goal_id: null, p_progress: "p", p_baseline: "b", p_outcome_measure: "o", p_recommendations: null } },
      { fn: "finalise_ec_team_report", args: { p_report_id: "r1", p_summary: "s", p_next_steps: null, p_people_involved: "Mum", p_services_started: "2026-02-02" } },
      { fn: "delete_ec_team_report", args: { p_report_id: "r1" } },
    ]);
  });

  it("turns a refusal into a thrown error with plain words", async () => {
    queueRpc("set_ec_team_member", { data: null, error: { message: "ec_not_staff: only a manager" } });
    await expect(ecApi.setTeamMember({ clientId: "k", employeeId: "e", discipline: null, qualification: null, keyWorker: false }))
      .rejects.toThrow(/Only a manager or administrator/);
  });
});

describe("the team panel", () => {
  it("lets staff manage the team and name a key worker, and says why not for an older child", async () => {
    queueRpc("ec_child_workspace", ok(workspace({ can_manage_team: true, can_lead: true })));
    wrap(<EcWorkspacePanel clientId="kid" />);
    expect(await screen.findByText("Kid One")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop being key worker" })).toBeTruthy();
    // Olly has a discipline and a qualification; Pat has no qualification yet; Sam has no discipline
    expect(screen.getAllByRole("button", { name: "Make key worker" })).toHaveLength(1);
    expect(screen.getByText("Add their qualification to make them key worker.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make key worker" }));
    await waitFor(() => expect(state.rpcCalls.some((c) => c.fn === "set_ec_team_member")).toBe(true));
    expect(state.rpcCalls.find((c) => c.fn === "set_ec_team_member")?.args).toEqual({
      p_client_id: "kid", p_employee_id: "ot", p_discipline: "occupational_therapy", p_qualification: "Occupational Therapist", p_key_worker: true,
    });
  });

  it("offers no new key worker for a child who is 9", async () => {
    queueRpc("ec_child_workspace", ok(workspace({ can_manage_team: true, can_lead: true, age: 9, eligible: false,
      team: TEAM.map((m) => ({ ...m, is_key_worker: false })) })));
    wrap(<EcWorkspacePanel clientId="kid" />);
    expect(await screen.findByText(/younger than 9, so no new key worker can be named/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make key worker" })).toBeNull();
  });

  it("shows a team member their own input form, and no team, goal or sign-off controls", async () => {
    queueRpc("ec_child_workspace", ok(workspace({
      my_employee_id: "ot", my_discipline: "occupational_therapy", reports: [draft({ contributions: [contribution({})] })],
    })));
    wrap(<EcWorkspacePanel clientId="kid" />);
    expect(await screen.findByText("Your input as Occupational therapy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add to team" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a discipline's part" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Finalise report" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open a team report" })).toBeNull();
    expect(screen.getByText("Still to write: Kim Speech (Speech pathology), Pat Physio (Physiotherapy).")).toBeTruthy();
    // the existing entry for the first goal is filled in and updated in place
    const progress = screen.getByLabelText("Progress: Eat a meal at the table") as HTMLTextAreaElement;
    expect(progress.value).toBe("Sits for 10 minutes");
    fireEvent.change(progress, { target: { value: "Sits for 12 minutes" } });
    fireEvent.change(screen.getByLabelText("Baseline: Eat a meal at the table"), { target: { value: "2 minutes" } });
    const forms = screen.getAllByRole("button", { name: /^(Update|Save)$/ });
    fireEvent.click(forms[0]);
    await waitFor(() => expect(state.rpcCalls.some((c) => c.fn === "save_ec_report_contribution")).toBe(true));
    expect(state.rpcCalls.find((c) => c.fn === "save_ec_report_contribution")?.args).toEqual({
      p_report_id: "r1", p_goal_id: "g1", p_progress: "Sits for 12 minutes", p_baseline: "2 minutes",
      p_outcome_measure: null, p_recommendations: null,
    });
  });

  it("holds the key worker's sign-off until someone has written and there is a summary", async () => {
    queueRpc("ec_child_workspace", ok(workspace({ can_lead: true, my_employee_id: "kw", my_discipline: "speech_pathology", reports: [draft()] })));
    wrap(<EcWorkspacePanel clientId="kid" />);
    const finalise = await screen.findByRole("button", { name: "Finalise report" });
    expect((finalise as HTMLButtonElement).disabled).toBe(true);
  });

  it("finalises with the summary, next steps and people involved", async () => {
    queueRpc("ec_child_workspace", ok(workspace({
      can_lead: true, my_employee_id: "kw", my_discipline: "speech_pathology", reports: [draft({ contributions: [contribution({})] })],
    })));
    wrap(<EcWorkspacePanel clientId="kid" />);
    const finalise = await screen.findByRole("button", { name: "Finalise report" });
    expect((finalise as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Key worker summary"), { target: { value: " Good progress " } });
    fireEvent.change(screen.getByLabelText("People involved"), { target: { value: "Mum, kindy educator" } });
    fireEvent.change(screen.getByLabelText("Services started (the NDIA asks for it)"), { target: { value: "2027-01-05" } });
    expect(screen.getByText("Services cannot start after the report period ends.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Finalise report" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Services started (the NDIA asks for it)"), { target: { value: "2026-02-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Finalise report" }));
    await waitFor(() => expect(state.rpcCalls.some((c) => c.fn === "finalise_ec_team_report")).toBe(true));
    expect(state.rpcCalls.find((c) => c.fn === "finalise_ec_team_report")?.args).toEqual({
      p_report_id: "r1", p_summary: "Good progress", p_next_steps: null, p_people_involved: "Mum, kindy educator",
      p_services_started: "2026-02-02",
    });
  });

  it("shows the server's refusal when a save is refused", async () => {
    queueRpc("ec_child_workspace", ok(workspace({ can_manage_team: true, can_lead: true })));
    queueRpc("set_ec_team_member", { data: null, error: { message: "ec_child_too_old: too old" } });
    wrap(<EcWorkspacePanel clientId="kid" />);
    fireEvent.click(await screen.findByRole("button", { name: "Make key worker" }));
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith("A key worker can only be named for a child younger than 9."));
  });

  it("tells the office when the recorded key worker is no longer an active employee", async () => {
    queueRpc("ec_child_workspace", ok(workspace({ can_manage_team: true, can_lead: true,
      team: TEAM.map((m) => (m.employee_id === "kw" ? { ...m, employee_active: false } : m)) })));
    wrap(<EcWorkspacePanel clientId="kid" />);
    expect(await screen.findByText(/Kim Speech is recorded as key worker but is no longer an active employee/)).toBeTruthy();
    expect(screen.getAllByText("No longer active").length).toBeGreaterThan(0);
  });

  it("says so when the workspace cannot be read", async () => {
    queueRpc("ec_child_workspace", { data: null, error: { message: "ec_not_team_member: no" } });
    wrap(<EcWorkspacePanel clientId="kid" />);
    expect(await screen.findByText("You are not on this child's early childhood team.")).toBeTruthy();
  });
});

describe("the report view", () => {
  it("prints the final report from what was signed off, with the team's qualifications", () => {
    const r = draft({
      status: "final", summary: "Good progress", next_steps: "Kindy visit", people_involved: "Mum", services_started: "2026-01-10",
      finalised_at: "2026-12-23T01:00:00Z", finalised_by_name: "Kim Speech",
      collated: {
        child_name: "Kid One", ndis_number_mask: "*****1234",
        key_worker: { employee_id: "kw", name: "Kim Speech", discipline: "speech_pathology", qualification: "Speech Pathologist" },
        team: [{ employee_id: "kw", name: "Kim Speech", discipline: "speech_pathology", qualification: "Speech Pathologist", is_key_worker: true }],
        goals: [{ ...GOALS[0], contributions: [contribution({ baseline: "2 minutes", outcome_measure: "10 minutes" })] }],
        general: [],
      },
    });
    render(<EcReportView report={r} childName="Live name" liveGoals={[]} liveTeam={[]} />);
    const article = screen.getByRole("article", { name: "Team report: Six-month report" });
    const t = within(article);
    expect(t.getByText("Key worker: Kim Speech (Speech pathology)")).toBeTruthy();
    expect(t.getByText("Kim Speech, Speech pathology: Speech Pathologist (key worker)")).toBeTruthy();
    expect(t.getByText("NDIS number: *****1234")).toBeTruthy();
    expect(t.getByText("Services started: 10 Jan 2026")).toBeTruthy();
    expect(t.getByText("Baseline: 2 minutes")).toBeTruthy();
    expect(t.getByText("Now: 10 minutes")).toBeTruthy();
    expect(t.getByText("Also involved: Mum")).toBeTruthy();
    expect(t.getByText(/Finalised 23 Dec 2026 by Kim Speech/)).toBeTruthy();
    expect(t.getByText(/Kid One: 23 June 2026 to 23 Dec 2026/)).toBeTruthy();
  });
});
