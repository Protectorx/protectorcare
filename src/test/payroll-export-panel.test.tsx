// The payroll export tab (P12): it shows what the file will hold before anything is downloaded,
// refuses to offer a file while a used pay category has no pay item, lists what the file does not
// carry, and audit-logs the export.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { PayrollExportData } from "@/lib/payroll-export-data";

const mutate = vi.fn();
const audit = vi.fn();
let loadResult: PayrollExportData | Error;
let settingsState: { isLoading: boolean; settingsError: Error | null };

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", user: { id: "u1" } }) }));
vi.mock("@/hooks/use-tenant-settings", () => ({
  useTenantSettings: () => ({ settings: {}, updateSettings: { mutate, isPending: false }, ...settingsState }),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: (...a: unknown[]) => audit(...a) }));
vi.mock("@/lib/payroll-export-data", () => ({
  loadPayrollExportData: async () => { if (loadResult instanceof Error) throw loadResult; return loadResult; },
}));

import PayrollExportPanel from "@/components/payroll/PayrollExportPanel";

const data = (): PayrollExportData => ({
  workers: [{
    employeeId: "e1", fullName: "Alex Citizen", payrollId: "EMP-1", email: null, isCasual: false,
    weeks: [{ timesheetId: "t1", weekStart: "2026-07-06", attendance: [
      { shiftId: null, checkIn: "2026-07-05T23:00:00Z", checkOut: "2026-07-06T07:00:00Z", workedHours: 8, isSleepover: false, isBrokenShift: false },
      { shiftId: null, checkIn: "2026-07-11T00:00:00Z", checkOut: "2026-07-11T04:00:00Z", workedHours: 4, isSleepover: false, isBrokenShift: false },
    ] }],
  }],
  ctx: { timeZone: "Australia/Sydney", holidays: [], sleepoverPeriodsByShift: new Map() },
  mismatches: [],
  splitWeeks: [{ employeeName: "Alex Citizen", weekOf: "2026-07-13", hoursElsewhere: 4 }],
  notApproved: [{ employeeName: "Jo Casual", weekStart: "2026-07-13", status: "submitted" }],
  noTimesheet: [{ employeeName: "Pat Unsubmitted", records: 1, hours: 3 }],
  heldClockTimes: [{ employeeName: "Kim Late", weekStart: "2026-07-13", records: 1 }],
  excluded: [],
  notInFile: { cancellationPay: [{ employeeName: "Alex Citizen", shiftDate: "2026-07-08", hours: 2 }], leave: [], travel: [] },
});

beforeEach(() => {
  mutate.mockReset();
  audit.mockReset();
  loadResult = data();
  settingsState = { isLoading: false, settingsError: null };
  // jsdom has no object URLs; the download only needs them to exist.
  (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:x";
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
  clicked.length = 0;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
});
const clicked: string[] = [];

const loadButton = () => screen.getByRole("button", { name: /load approved timesheets/i });
const downloadButton = () => screen.getByRole("button", { name: /download import file/i });

describe("PayrollExportPanel", () => {
  it("previews the SCHADS split and holds the file back until every used category has a pay item", async () => {
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    await screen.findByText("Alex Citizen");
    // Monday 8h: 7.6 ordinary + 0.4 overtime; Saturday 4h.
    expect(screen.getByText("7.6")).toBeTruthy();
    expect(screen.getByText("0.4")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    // Employment Hero has no default IDs, so there is no file yet.
    expect(screen.getByText(/No file yet/)).toBeTruthy();
    expect((downloadButton() as HTMLButtonElement).disabled).toBe(true);

    for (const label of ["Ordinary hours (Mon-Fri)", "Saturday hours", "Overtime, first 2 hours"]) {
      fireEvent.change(screen.getByLabelText(`Pay category external ID for ${label}`), { target: { value: `ID-${label.length}` } });
    }
    await waitFor(() => expect((downloadButton() as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText(/3 lines for 1 worker/)).toBeTruthy();

    fireEvent.click(downloadButton());
    expect(clicked).toEqual([expect.stringMatching(/^payroll-employment-hero-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/)]);
    expect(audit).toHaveBeenCalledTimes(1);
    const [tenant, user, action, entity, , , detail] = audit.mock.calls[0];
    expect([tenant, user, action, entity]).toEqual(["t1", "u1", "exported", "payroll_export"]);
    expect(detail).toMatchObject({ format: "employment_hero", workers: 1, lines: 3,
      totals: { ordinary: 7.6, saturday: 4, overtime_first_2h: 0.4 } });
  });

  it("links a worker with no payroll ID to their profile, where it is set (P13)", async () => {
    const d = data();
    d.workers[0] = { ...d.workers[0], payrollId: null };
    loadResult = d;
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    const link = await screen.findByRole("link", { name: "missing: set it (payroll ID of Alex Citizen)" });
    expect(link.getAttribute("href")).toBe("/hr/employees/e1");
    // A new tab, so the loaded export is still here when they come back.
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("an ID that is only spaces counts as missing; a real one links to the profile to change it", async () => {
    const d = data();
    d.workers[0] = { ...d.workers[0], payrollId: "   " };
    loadResult = d;
    const { unmount } = render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    expect(await screen.findByRole("link", { name: /^missing: set it/ })).toBeTruthy();
    unmount();
    loadResult = data();
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    const link = await screen.findByRole("link", { name: "EMP-1: change the payroll ID of Alex Citizen" });
    expect(link.getAttribute("href")).toBe("/hr/employees/e1");
  });

  it("lists weeks that are not approved and pay the file does not carry", async () => {
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    await screen.findByText(/Check before you import/);
    expect(screen.getByText(/Jo Casual: the week of 13\/07\/2026 is submitted, not approved/)).toBeTruthy();
    expect(screen.getByText(/2h cancelled-shift pay for 08\/07\/2026 is owed and not in the file/)).toBeTruthy();
    expect(screen.getByText(/Pat Unsubmitted: 1 attendance record\(s\), 3h, in this period are on no timesheet/)).toBeTruthy();
    // SEC7A2: a week with pay held for its clock times is left out, and says why
    expect(screen.getByText(/Kim Late: the week of .* is NOT in the file\. 1 of its attendance record\(s\) reached the server more than 10 minutes from the device's time/)).toBeTruthy();
  });

  const mapAll = () => {
    for (const label of ["Ordinary hours (Mon-Fri)", "Saturday hours", "Overtime, first 2 hours"]) {
      fireEvent.change(screen.getByLabelText(`Pay category external ID for ${label}`), { target: { value: `ID-${label.length}` } });
    }
  };

  it("will not download a file for a period other than the one shown", async () => {
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    await screen.findByText("Alex Citizen");
    mapAll();
    await waitFor(() => expect((downloadButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("to"), { target: { value: "2030-01-01" } });
    expect((downloadButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/The period has changed since the timesheets were loaded/)).toBeTruthy();
  });

  it("will not write a file while the saved pay items have not loaded", async () => {
    settingsState = { isLoading: false, settingsError: new Error("permission denied for table tenant_settings") };
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    await screen.findByText("Alex Citizen");
    mapAll();
    expect(screen.getByText(/Your saved pay items could not be loaded \(permission denied/)).toBeTruthy();
    expect((downloadButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("says plainly which approved week is not in the file, and still offers the rest", async () => {
    loadResult = { ...data(), mismatches: [{ employeeName: "Jo Casual", weekStart: "2026-07-06",
      approvedHours: 12, approvedRecords: 2, foundHours: 14, foundRecords: 3 }] };
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    await screen.findByText(/Jo Casual: the week of 06\/07\/2026 is NOT in the file\. It was approved with 12h in 2 record\(s\), but its attendance now holds 14h in 3/);
    expect(screen.getByText(/the week of Monday 13\/07\/2026 also has 4h on another timesheet/)).toBeTruthy();
    mapAll();
    await waitFor(() => expect((downloadButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it("shows a failed load as an error, with nothing to download", async () => {
    loadResult = new Error("Couldn't load the timesheets for the period: permission denied");
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/permission denied/);
    expect(screen.queryByRole("button", { name: /download/i })).toBeNull();
  });

  it("saves the mapping to the organisation's settings", async () => {
    render(<MemoryRouter><PayrollExportPanel /></MemoryRouter>);
    fireEvent.click(loadButton());
    await screen.findByText("Alex Citizen");
    fireEvent.change(screen.getByLabelText("Pay category external ID for Saturday hours"), { target: { value: "SAT" } });
    fireEvent.click(screen.getByRole("button", { name: /save this mapping/i }));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({ payroll_export_items: { employment_hero: { saturday: { item: "SAT" } } } });
  });
});
