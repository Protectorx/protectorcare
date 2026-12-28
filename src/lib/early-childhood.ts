/**
 * Early childhood key worker teams (R06).
 *
 * A child in the NDIA's early childhood approach works with a team of therapists, one of whom is the
 * key worker: the family's main contact, who carries the other disciplines' strategies into the
 * child's everyday routines. Here the team is the child's care team (`client_assignments` rows that
 * carry a discipline), one member is marked key worker, each goal is split into the parts each
 * discipline works on, and the key worker collates the team's input into one report.
 *
 * The server holds every rule (who may write, the age limit, one key worker, draft-only edits); this
 * module only names things and lays the collated report out.
 */
import { dbRpc } from "@/integrations/supabase/db";

export const EC_DISCIPLINES = [
  "speech_pathology",
  "occupational_therapy",
  "physiotherapy",
  "psychology",
  "early_childhood_teacher",
  "social_work",
  "dietetics",
  "audiology",
  "nursing",
  "other",
] as const;
export type EcDiscipline = (typeof EC_DISCIPLINES)[number];

export const EC_DISCIPLINE_LABEL: Record<EcDiscipline, string> = {
  speech_pathology: "Speech pathology",
  occupational_therapy: "Occupational therapy",
  physiotherapy: "Physiotherapy",
  psychology: "Psychology",
  early_childhood_teacher: "Early childhood teacher",
  social_work: "Social work",
  dietetics: "Dietetics",
  audiology: "Audiology",
  nursing: "Nursing",
  other: "Other",
};

export function disciplineLabel(d: string | null | undefined): string {
  if (!d) return "No discipline";
  return (EC_DISCIPLINE_LABEL as Record<string, string>)[d] ?? d;
}

/** A YYYY-MM-DD day as "4 Dec 2026", read as a calendar date (never shifted by a time zone). */
export function fmtDay(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  if (!m) return "-";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** The age limit the server enforces for naming a key worker (younger than 9). */
export const EC_AGE_LIMIT = 9;

/** Whole years between a YYYY-MM-DD birth date and a YYYY-MM-DD day; null when either is missing or bad. */
export function ageOn(dateOfBirth: string | null | undefined, onIso: string): number | null {
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth ?? "");
  const o = /^(\d{4})-(\d{2})-(\d{2})/.exec(onIso ?? "");
  if (!b || !o) return null;
  const [by, bm, bd] = [Number(b[1]), Number(b[2]), Number(b[3])];
  const [oy, om, od] = [Number(o[1]), Number(o[2]), Number(o[3])];
  let age = oy - by;
  if (om < bm || (om === bm && od < bd)) age -= 1;
  return age < 0 ? null : age;
}

export type EcTeamMember = {
  assignment_id: string;
  employee_id: string;
  name: string;
  discipline: string | null;
  qualification: string | null;
  is_key_worker: boolean;
  /** False when the person's employee record is inactive: still assigned, but they cannot act on the team. */
  employee_active?: boolean;
};

export type EcGoalPart = {
  id: string;
  discipline: string;
  owner_employee_id: string | null;
  owner_name: string | null;
  strategy: string;
  routine: string | null;
  status: "active" | "achieved" | "stopped";
};

export type EcContribution = {
  id: string;
  employee_id: string;
  name: string;
  discipline: string;
  goal_id: string | null;
  progress: string;
  baseline: string | null;
  outcome_measure: string | null;
  recommendations: string | null;
  updated_at: string;
};

export type EcGoal = {
  id: string;
  goal_text: string;
  status: string;
  target_date: string | null;
  parts: EcGoalPart[];
};

export type EcReport = {
  id: string;
  title: string;
  period_start: string;
  period_end: string;
  status: "draft" | "final";
  summary: string | null;
  next_steps: string | null;
  people_involved: string | null;
  services_started: string | null;
  finalised_at: string | null;
  finalised_by_name: string | null;
  contributions: EcContribution[];
  /** The team, goals and contributions as they stood when the report was finalised (null for a draft). */
  collated: EcCollated | null;
};

export type EcCollated = {
  child_name: string;
  ndis_number_mask: string | null;
  key_worker: { employee_id: string; name: string; discipline: string | null; qualification: string | null } | null;
  team: Array<{ employee_id: string; name: string; discipline: string | null; qualification: string | null; is_key_worker: boolean }>;
  goals: Array<EcGoal & { contributions: EcContribution[] }>;
  general: EcContribution[];
};

export type EcWorkspace = {
  client_id: string;
  child_name: string;
  date_of_birth: string | null;
  age: number | null;
  eligible: boolean;
  /** What the caller may do here: the server's own answer, used only to show or hide controls. */
  can_manage_team: boolean;
  can_lead: boolean;
  my_employee_id: string | null;
  my_discipline: string | null;
  team: EcTeamMember[];
  goals: EcGoal[];
  reports: EcReport[];
};

export type EcMyChild = {
  client_id: string;
  child_name: string;
  discipline: string | null;
  is_key_worker: boolean;
  open_reports: number;
};

/** Plain words for the server's refusals. Anything unknown is shown as the server wrote it. */
export function ecError(message: string | null | undefined): string {
  const m = message ?? "";
  const known: Array<[RegExp, string]> = [
    [/ec_not_staff/, "Only a manager or administrator can change the child's team."],
    [/ec_worker_inactive/, "This person's employee record is inactive: they can only be taken off the team or stop being key worker."],
    [/ec_banning_order_in_force/, "A banning order is in force against this worker: they cannot join a child's early childhood team or be named key worker."],
    [/ec_not_lead/, "Only the child's key worker, a manager or an administrator can do this."],
    [/ec_not_team_member/, "You are not on this child's early childhood team."],
    [/ec_no_discipline/, "Your discipline is not recorded on this child's team. Ask the office to add it."],
    [/ec_child_too_old/, "A key worker can only be named for a child younger than 9."],
    [/ec_no_birth_date/, "Record the child's date of birth first: the key worker role is for children younger than 9."],
    [/ec_key_worker_needs_discipline/, "Choose the key worker's discipline first."],
    [/ec_key_worker_needs_qualification/, "Record the key worker's qualification first: the team report names it."],
    [/ec_not_ndis/, "Early childhood teams are for NDIS participants."],
    [/ec_bad_discipline/, "Choose a discipline from the list."],
    [/ec_report_final/, "This report is final and can no longer be changed."],
    [/ec_report_empty/, "Add the key worker's summary and at least one team contribution before finalising."],
    [/ec_bad_period: services/, "Services must start between the child's birth and the end of the report period."],
    [/ec_bad_period/, "The report period must start on or before its end and cover at most a year."],
    [/ec_goal_not_found/, "That goal is not one of this child's goals."],
    [/ec_owner_not_on_team/, "The person responsible must be on the child's team."],
    [/ec_text_too_long/, "That text is too long."],
    [/ec_text_required/, "Fill in the text first."],
    [/ec_bad_status/, "Choose a status from the list."],
    [/ec_not_found/, "Not found, or not in your organisation."],
  ];
  for (const [re, words] of known) if (re.test(m)) return words;
  return m || "Something went wrong.";
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(ecError(error.message));
  return data as T;
}

export const ecApi = {
  workspace: (clientId: string) => call<EcWorkspace>("ec_child_workspace", { p_client_id: clientId }),
  myChildren: () => call<EcMyChild[]>("ec_my_children", {}),
  setTeamMember: (a: {
    clientId: string; employeeId: string; discipline: string | null; qualification: string | null; keyWorker: boolean;
  }) =>
    call<string>("set_ec_team_member", {
      p_client_id: a.clientId, p_employee_id: a.employeeId, p_discipline: a.discipline,
      p_qualification: a.qualification, p_key_worker: a.keyWorker,
    }),
  saveGoalPart: (a: {
    partId: string | null; goalId: string; discipline: string; ownerEmployeeId: string | null;
    strategy: string; routine: string | null; status: EcGoalPart["status"];
  }) =>
    call<string>("save_ec_goal_part", {
      p_part_id: a.partId, p_goal_id: a.goalId, p_discipline: a.discipline, p_owner_employee_id: a.ownerEmployeeId,
      p_strategy: a.strategy, p_routine: a.routine, p_status: a.status,
    }),
  openReport: (a: { clientId: string; periodStart: string; periodEnd: string; title: string }) =>
    call<string>("open_ec_team_report", {
      p_client_id: a.clientId, p_period_start: a.periodStart, p_period_end: a.periodEnd, p_title: a.title,
    }),
  saveContribution: (a: {
    reportId: string; goalId: string | null; progress: string; baseline: string | null;
    outcomeMeasure: string | null; recommendations: string | null;
  }) =>
    call<string>("save_ec_report_contribution", {
      p_report_id: a.reportId, p_goal_id: a.goalId, p_progress: a.progress, p_baseline: a.baseline,
      p_outcome_measure: a.outcomeMeasure, p_recommendations: a.recommendations,
    }),
  finaliseReport: (a: {
    reportId: string; summary: string; nextSteps: string | null; peopleInvolved: string | null; servicesStarted: string | null;
  }) =>
    call<void>("finalise_ec_team_report", {
      p_report_id: a.reportId, p_summary: a.summary, p_next_steps: a.nextSteps, p_people_involved: a.peopleInvolved,
      p_services_started: a.servicesStarted,
    }),
  deleteReport: (reportId: string) => call<void>("delete_ec_team_report", { p_report_id: reportId }),
};

/**
 * The collated report as sections: one per goal (its discipline parts, then what each discipline
 * reported), then the team's general notes. A draft is laid out from live goals and contributions;
 * a final report from its snapshot, so it reads as it was signed off.
 */
export type EcReportSection = {
  heading: string;
  parts: Array<{ discipline: string; owner: string | null; strategy: string; routine: string | null; status: string }>;
  entries: Array<{
    who: string; discipline: string; progress: string; baseline: string | null; outcome: string | null;
    recommendations: string | null;
  }>;
};

export function collateReport(report: EcReport, liveGoals: EcGoal[]): EcReportSection[] {
  const goals = report.collated ? report.collated.goals : liveGoals.map((g) => ({
    ...g,
    contributions: report.contributions.filter((c) => c.goal_id === g.id),
  }));
  const general = report.collated
    ? report.collated.general
    : report.contributions.filter((c) => c.goal_id === null || !liveGoals.some((g) => g.id === c.goal_id));
  const entry = (c: EcContribution) => ({
    who: c.name, discipline: disciplineLabel(c.discipline), progress: c.progress, baseline: c.baseline,
    outcome: c.outcome_measure, recommendations: c.recommendations,
  });
  const sections: EcReportSection[] = goals.map((g) => ({
    heading: g.goal_text,
    parts: g.parts.map((p) => ({
      discipline: disciplineLabel(p.discipline), owner: p.owner_name, strategy: p.strategy, routine: p.routine, status: p.status,
    })),
    entries: [...g.contributions].sort(byDiscipline).map(entry),
  }));
  if (general.length > 0) {
    sections.push({ heading: "Other observations from the team", parts: [], entries: [...general].sort(byDiscipline).map(entry) });
  }
  return sections;
}

function byDiscipline(a: EcContribution, b: EcContribution): number {
  return disciplineLabel(a.discipline).localeCompare(disciplineLabel(b.discipline)) || a.name.localeCompare(b.name);
}

/** Disciplines on the team that have not written anything for this report yet (the key worker's chase list). */
export function missingDisciplines(report: EcReport, team: EcTeamMember[]): string[] {
  const wrote = new Set(report.contributions.map((c) => c.employee_id));
  return team
    .filter((m) => m.discipline && m.employee_active !== false && !wrote.has(m.employee_id))
    .map((m) => `${m.name} (${disciplineLabel(m.discipline)})`);
}
