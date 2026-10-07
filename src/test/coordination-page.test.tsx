// The Coordination workspace shell: a failed caseload read is an ERROR (not "no participants"),
// an empty caseload says so plainly, upcoming assignments can't be opened, and a participant's record
// opens with its tabs and read-only funding. Heavy plan / eMAR editors are stubbed — they have their
// own paths and RLS; this pins the page's own states.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import type { CaseloadRow, ClientOverview } from "@/lib/coordination";

type Q<T> = { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => void; isFetching: boolean };
const q = <T,>(data: T | undefined, extra: Partial<Q<T>> = {}): Q<T> => ({ data, isLoading: false, error: null, refetch: vi.fn(), isFetching: false, ...extra });

let caseload: Q<CaseloadRow[]>;
let overview: Q<ClientOverview>;
vi.mock("@/hooks/use-coordination", () => ({
  useCaseload: () => caseload,
  useCoordinationAccess: () => q({ active_assignments: 1, upcoming_assignments: 1, is_support_worker: false, is_designated: true }),
  useClientOverview: () => overview,
  useClientTimeline: () => q([{ kind: "note", item_id: "n1", occurred_at: "2026-09-20T01:00:00Z", title: "General note", body: "Met with family.", author: "Grace Kim" }]),
}));
vi.mock("@/components/client-management/CarePlansTab", () => ({ default: () => <div>care plans editor</div> }));
vi.mock("@/components/client-management/GoalsTracker", () => ({ default: () => <div>goals editor</div> }));
vi.mock("@/components/client-management/CarePlanSupportsEditor", () => ({ default: () => <div>supports editor</div> }));
vi.mock("@/components/client-management/EMARTab", () => ({ default: () => <div>medication chart</div> }));

import Coordination from "@/pages/Coordination";

const base: CaseloadRow = {
  client_id: "c1", client_name: "Sarah Mitchell", preferred_name: null, segment: "ndis", assignment_id: "a1",
  assignment_status: "current", start_date: "2026-09-01", end_date: null, plan_id: "p1", plan_status: "active",
  plan_review_status: "active", plan_start_date: "2026-03-01", plan_end_date: "2026-10-10", days_to_plan_end: 12,
  goals_active: 0, goals_achieved: 0, active_medications: 1, open_incidents: 0, last_note_at: null,
  alerts: [{ code: "plan_ending", severity: "high", label: "Plan ends in 12 days" }],
};
const upcoming: CaseloadRow = { ...base, client_id: "c2", client_name: "Peter Plan", assignment_id: "a2", assignment_status: "upcoming", start_date: "2026-10-05", alerts: [] };

const at = (path = "/coordination") => render(
  <HelmetProvider><MemoryRouter initialEntries={[path]}><Coordination /></MemoryRouter></HelmetProvider>,
);

beforeEach(() => {
  overview = q<ClientOverview>({
    client: { id: "c1", name: "Sarah Mitchell", preferred_name: null, segment: "ndis", date_of_birth: null, primary_disability: null, identifier_mask: "430•••210", plan_management_type: "self_managed", phone: null, email: null, city: null, state: null },
    assignment: { id: "a1", start_date: "2026-09-01", end_date: null, program_type: "ndis", notes: null },
    funding: [{ id: "f1", category: "Core — Daily activities", code: null, segment: "ndis", allocated: 26200, spent: 12400, committed: 0, remaining: 13800, effective_from: "2026-03-01", effective_until: "2027-02-28", care_plan_id: "p1" }],
    allergies: [{ allergen: "Penicillin", severity: "severe", reaction: null }],
  });
});

describe("Coordination page", () => {
  it("shows a load failure as an error with retry, never as an empty caseload", () => {
    caseload = q<CaseloadRow[]>(undefined, { error: new Error("permission denied for function coordinator_caseload") });
    at();
    expect(screen.getByText("Couldn't load your caseload")).toBeTruthy();
    expect(screen.queryByText(/aren't coordinating/)).toBeNull();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("says plainly when there is nobody to coordinate", () => {
    caseload = q<CaseloadRow[]>([]);
    at();
    expect(screen.getByText(/aren't coordinating any participants/)).toBeTruthy();
  });

  it("lists the caseload with alerts; upcoming assignments cannot be opened", () => {
    caseload = q([base, upcoming]);
    at();
    expect(screen.getByText("Sarah Mitchell")).toBeTruthy();
    expect(screen.getByText("Plan ends in 12 days")).toBeTruthy();
    const peter = screen.getByText("Peter Plan").closest("button")!;
    expect(peter.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Starts/)).toBeTruthy();
  });

  it("opens a participant: allergies, editors, and read-only funding", () => {
    caseload = q([base]);
    at("/coordination?client=c1");
    expect(screen.getByText(/Penicillin \(severe\)/)).toBeTruthy();
    expect(screen.getByText("care plans editor")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Funding" }));
    fireEvent.click(screen.getByRole("tab", { name: "Funding" }));
    expect(screen.getByText(/A manager sets up funding/)).toBeTruthy();
    expect(screen.getByText("Core — Daily activities")).toBeTruthy();
    // no delete affordance anywhere on the workspace
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });

  it("refuses to open a client that is not on the current caseload", () => {
    caseload = q([base]);
    at("/coordination?client=someone-else");
    expect(screen.getByText(/isn't on your current caseload/)).toBeTruthy();
  });
});
