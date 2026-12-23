// The payroll export tab (P12): it shows what the file will hold before anything is downloaded,
// refuses to offer a file while a used pay category has no pay item, lists what the file does not
// carry, and audit-logs the export.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { PayrollExportData } from "@/lib/payroll-export-data";

const mutate = vi.fn();
const audit = vi.fn();
let loadResult: PayrollExportData | Error;

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", user: { id: "u1" } }) }));
vi.mock("@/hooks/use-tenant-settings", () => ({
  useTenantSettings: () => ({ settings: {}, updateSettings: { mutate, isPending: false } }),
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
  notApproved: [{ employeeName: "Jo Casual", weekStart: "2026-07-13", status: "submitted" }],
  excluded: [],
  notInFile: { cancellationPay: [{ employeeName: "Alex Citizen", shiftDate: "2026-07-08", hours: 2 }], leave: [], travel: [] },
  browserTimeZoneDiffers: false,
});

beforeEach(() => {
  mutate.mockReset();
  audit.mockReset();
  loadResult = data();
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
    render(<PayrollExportPanel />);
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

  it("lists weeks that are not approved and pay the file does not carry", async () => {
    render(<PayrollExportPanel />);
    fireEvent.click(loadButton());
    await screen.findByText(/Check before you import/);
    expect(screen.getByText(/Jo Casual: the week of 13\/07\/2026 is submitted, not approved/)).toBeTruthy();
    expect(screen.getByText(/2h cancelled-shift pay for 08\/07\/2026 is owed and not in the file/)).toBeTruthy();
  });

  it("shows a failed load as an error, with nothing to download", async () => {
    loadResult = new Error("Couldn't load the timesheets for the period: permission denied");
    render(<PayrollExportPanel />);
    fireEvent.click(loadButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/permission denied/);
    expect(screen.queryByRole("button", { name: /download/i })).toBeNull();
  });

  it("saves the mapping to the organisation's settings", async () => {
    render(<PayrollExportPanel />);
    fireEvent.click(loadButton());
    await screen.findByText("Alex Citizen");
    fireEvent.change(screen.getByLabelText("Pay category external ID for Saturday hours"), { target: { value: "SAT" } });
    fireEvent.click(screen.getByRole("button", { name: /save this mapping/i }));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toEqual({ payroll_export_items: { employment_hero: { saturday: { item: "SAT" } } } });
  });
});
