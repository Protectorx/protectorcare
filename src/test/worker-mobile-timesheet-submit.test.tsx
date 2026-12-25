// Q08: a phone-app (PIN) worker submits their weekly timesheet from Work > Timesheets
// (worker_mobile_submit_timesheet). Before, the screen had no submit action at all.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { weekSubmitState } from "@/lib/worker-work";
import { workerMobileError } from "@/lib/worker-mobile";

type Week = { status: string; review_note: string | null; verified: boolean; entries: Array<Record<string, unknown>> };
const st = vi.hoisted(() => ({
  week: null as unknown as Week,
  weeksAsked: [] as string[],
  queued: [] as unknown[],
  submitted: [] as string[],
  pending: false,
  pendingWeek: "",
}));

vi.mock("@/hooks/use-worker-work", () => ({
  useTimesheetWeek: (w: string) => { st.weeksAsked.push(w); return { data: st.week, isLoading: false, isError: false, refetch: vi.fn(), isFetching: false }; },
  useSubmitOrQueue: () => ({ mutate: vi.fn(), isPending: false }),
  useSubmitTimesheetWeek: () => ({ mutate: (w: string) => st.submitted.push(w), isPending: st.pending, variables: st.pendingWeek }),
}));
vi.mock("@/lib/worker-queue", () => ({ useQueue: () => st.queued }));

const checkIn = { id: "a1", kind: "check_in", work_date: "2026-07-06", client: "Emma", start: "09:00:00", end: "11:00:00", hours: 2, ref: null, status: "pending" };
const manual = { id: "m1", kind: "manual", work_date: "2026-07-07", client: null, start: "12:00:00", end: "13:00:00", hours: 1, ref: null, status: "pending" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-09T12:00:00")); // a Thursday: this week is Mon 6 July
  st.week = { status: "open", review_note: null, verified: true, entries: [checkIn] };
  st.weeksAsked = []; st.queued = []; st.submitted = []; st.pending = false; st.pendingWeek = "";
});

describe("weekSubmitState", () => {
  const base = { status: "open", review_note: null, entries: [checkIn] };
  const W = "2026-06-29", AFTER = "2026-07-06", DURING = "2026-07-02";
  it("offers Submit week for a week that is over", () => {
    expect(weekSubmitState(base, 0, W, AFTER).kind).toBe("submit");
  });
  it("waits until the week is over", () => {
    const s = weekSubmitState(base, 0, W, DURING);
    expect(s.kind).toBe("blocked");
    expect(s.text).toContain("Mon 6 Jul");
  });
  it("says submitted or approved, with no button", () => {
    expect(weekSubmitState({ ...base, status: "submitted" }, 0, W, AFTER).kind).toBe("submitted");
    expect(weekSubmitState({ ...base, status: "approved" }, 0, W, AFTER).kind).toBe("approved");
  });
  it("offers Submit again for a returned week, with the manager's note", () => {
    const s = weekSubmitState({ ...base, status: "rejected", review_note: "Tuesday is missing" }, 0, W, AFTER);
    expect(s.kind).toBe("resubmit");
    expect(s.text).toContain("Tuesday is missing");
  });
  it("waits while entries are still on the phone or a manual entry waits for a manager", () => {
    expect(weekSubmitState(base, 1, W, AFTER).kind).toBe("blocked");
    expect(weekSubmitState({ ...base, entries: [checkIn, manual] }, 0, W, AFTER).kind).toBe("blocked");
    expect(weekSubmitState({ ...base, entries: [checkIn, { ...manual, status: "approved" }] }, 0, W, AFTER).kind).toBe("submit");
  });
  it("has nothing to submit for an empty week, or one with only declined entries", () => {
    expect(weekSubmitState({ ...base, entries: [] }, 0, W, AFTER).kind).toBe("blocked");
    expect(weekSubmitState({ ...base, entries: [{ ...manual, status: "declined" }] }, 0, W, AFTER).kind).toBe("blocked");
    expect(weekSubmitState({ ...base, entries: [{ ...manual, status: "approved" }] }, 0, W, AFTER).kind).toBe("submit");
  });
  it("never offers a subcontractor's worker a submit", () => {
    expect(weekSubmitState({ ...base, space_worker: true }, 0, W, AFTER).kind).toBe("blocked");
  });
  it("an approved or submitted week stays so even with entries queued", () => {
    expect(weekSubmitState({ ...base, status: "approved" }, 2, W, AFTER).kind).toBe("approved");
  });
});

describe("the server's refusals read plainly", () => {
  it("maps each new error", () => {
    expect(workerMobileError(new Error("manual_entries_pending"))).toMatch(/waiting for your manager/);
    expect(workerMobileError(new Error("already_approved"))).toMatch(/already been approved/);
    expect(workerMobileError(new Error("week_not_finished"))).toMatch(/once it is over/);
    expect(workerMobileError(new Error("attendance_open"))).toMatch(/still checked in/);
    expect(workerMobileError(new Error("nothing_to_submit"))).toMatch(/nothing to submit/);
    expect(workerMobileError(new Error("week_already_submitted"))).toMatch(/already been submitted/);
    expect(workerMobileError(new Error("invalid_week"))).toMatch(/Monday/);
    expect(workerMobileError(new Error("not_available_in_subcontractor_space"))).toMatch(/subcontractor/);
    expect(workerMobileError(new Error("manual_entry_window"))).toMatch(/28 days/);
    expect(workerMobileError(new Error("overlapping_entry"))).toMatch(/overlaps/);
    expect(workerMobileError(new Error("invalid_times"))).toMatch(/start and end/);
  });
});

describe("Work > Timesheets", () => {
  it("offers no submit for the week in progress, and says when it can be", async () => {
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    expect(screen.getByText(/once it is over, from Mon 13 Jul/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
  });

  it("goes back a week, and submits that one", async () => {
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    expect(screen.getByRole("button", { name: "Next week" })).toBeDisabled(); // never a future week
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(st.weeksAsked).toContain("2026-06-29");
    fireEvent.click(screen.getByRole("button", { name: "Submit week" }));
    expect(st.submitted).toEqual(["2026-06-29"]);
  });

  it("shows a submitted week with no submit button and no new entries", async () => {
    st.week = { ...st.week, status: "submitted" };
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    expect(screen.getByText(/Waiting for your manager to approve it/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ New entry" })).toBeNull();
  });

  it("holds the button back while a manual entry waits for a manager", async () => {
    st.week = { ...st.week, entries: [checkIn, manual] };
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.getByText(/A manual entry is waiting for your manager/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
  });

  it("offers Submit again for a returned week", async () => {
    st.week = { ...st.week, status: "rejected", review_note: "Tuesday is missing" };
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.getByText(/Tuesday is missing/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Submit again" }));
    expect(st.submitted).toEqual(["2026-06-29"]);
  });

  it("shows Submitting only on the week being sent", async () => {
    st.pending = true; st.pendingWeek = "2026-06-29";
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.getByRole("button", { name: "Submitting…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.getByRole("button", { name: "Submit week" })).toBeDisabled();
  });

  it("offers no new entry on an approved week, for a subcontractor's worker, or past the 28-day window", async () => {
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    st.week = { ...st.week, status: "approved" };
    const a = render(<Timesheets />);
    expect(screen.queryByRole("button", { name: "+ New entry" })).toBeNull();
    a.unmount();
    st.week = { ...st.week, status: "open", space_worker: true } as typeof st.week;
    const b = render(<Timesheets />);
    expect(screen.queryByRole("button", { name: "+ New entry" })).toBeNull();
    b.unmount();
    st.week = { ...st.week, space_worker: false } as typeof st.week;
    render(<Timesheets />);
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.getByRole("button", { name: "+ New entry" })).toBeInTheDocument(); // week of 8 Jun ends 14 Jun, within 28 days of 9 Jul
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(screen.queryByRole("button", { name: "+ New entry" })).toBeNull(); // week of 1 Jun ends 7 Jun: older
  });

  it("keeps a new entry's day inside the week shown", async () => {
    const { Timesheets } = await import("@/pages/mobile/work/Timesheets");
    render(<Timesheets />);
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    fireEvent.click(screen.getByRole("button", { name: "+ New entry" }));
    const dayInput = screen.getByLabelText("Day") as HTMLInputElement;
    expect([dayInput.value, dayInput.min, dayInput.max]).toEqual(["2026-07-05", "2026-06-29", "2026-07-05"]);
  });
});
