// G15: shifts import — mapping and normalisation in the browser; the dry run and commit go through
// migration_import_shifts; a failed check is an error (never a silent "0 imported").
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  autoMapShiftColumns, missingRequired, parseShiftDate, parseShiftTime, shiftErrorsCsv, shiftImportError, toShiftImportRows,
  type ShiftImportResult,
} from "@/lib/shift-import";
import { parseCsv } from "@/pages/DataMigration";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (fn: string, args?: unknown) => rpc(fn, args) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { ShiftsImport } from "@/components/data-migration/ShiftsImport";

describe("shift import helpers", () => {
  it("maps columns by exact alias only", () => {
    expect(autoMapShiftColumns(["Participant Name", "Worker Email", "Date", "Start", "Finish", "Notes"])).toEqual({
      client: "Participant Name", worker: "Worker Email", shift_date: "Date", start_time: "Start", end_time: "Finish", notes: "Notes",
    });
    expect(missingRequired({ client: "a", worker: "b" })).toEqual(["shift_date", "start_time", "end_time"]);
  });
  it("reads Australian dates and rejects impossible ones", () => {
    expect(parseShiftDate("5/11/2026")).toBe("2026-11-05");
    expect(parseShiftDate("2026-11-05")).toBe("2026-11-05");
    expect(parseShiftDate("31/02/2026")).toBeNull();
    expect(parseShiftDate("11/5/26")).toBeNull();
  });
  it("reads times in 24-hour and am/pm forms", () => {
    expect(parseShiftTime("9:00")).toBe("09:00");
    expect(parseShiftTime("0930")).toBe("09:30");
    expect(parseShiftTime("5:30 pm")).toBe("17:30");
    expect(parseShiftTime("12am")).toBe("00:00");
    expect(parseShiftTime("17:30:00")).toBe("17:30");
    expect(parseShiftTime("9")).toBeNull();
    expect(parseShiftTime("25:00")).toBeNull();
    expect(parseShiftTime("13pm")).toBeNull();
  });
  it("passes unreadable values through so the server reports them on the right row", () => {
    const rows = toShiftImportRows(
      [{ c: "Jane", w: "alex@x.test", d: "15/11/2026", s: "9am", e: "noon" }],
      { client: "c", worker: "w", shift_date: "d", start_time: "s", end_time: "e" },
    );
    expect(rows[0]).toMatchObject({ row: 2, client: "Jane", shift_date: "2026-11-15", start_time: "09:00", end_time: "noon", status: "" });
  });
  it("builds an error report and maps server errors", () => {
    const csv = shiftErrorsCsv(
      [{ row: 2, client_id: null, client_name: null, employee_id: null, worker_name: null, shift_date: null, start_time: null, end_time: null, status: "scheduled", segment: "ndis", errors: ['Client "X" not found'] }],
      [{ row: 2, client: "X", worker: "W", shift_date: "2026-11-15", start_time: "09:00", end_time: "10:00", status: "", segment: "", notes: "" }],
    );
    expect(csv.split("\n")[1]).toBe('2,"X","W","2026-11-15","Client ""X"" not found"');
    expect(shiftImportError("not_authorised: x")).toMatch(/admins and managers/);
    expect(shiftImportError("too_many_rows: 3000")).toMatch(/2,000/);
  });
  it("the importer no longer refuses shifts", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(__dirname, "../pages/DataMigration.tsx"), "utf8");
    expect(src).not.toMatch(/Shifts import is not yet available/);
    expect(src).not.toMatch(/Coming Q3 2026/);
  });
});

const CSV = "client,worker,shift_date,start_time,end_time\nJane Smith,alex@x.test,15/11/2026,09:00,12:00\nNobody,alex@x.test,16/11/2026,09:00,12:00\n";

function upload() {
  render(<ShiftsImport parseCsv={parseCsv} />);
  const input = screen.getByLabelText("Shifts CSV file") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File([CSV], "shifts.csv", { type: "text/csv" })] } });
}

const dry: ShiftImportResult = {
  committed: false, total: 2, valid: 1, invalid: 1, created: 0,
  rows: [
    { row: 2, client_id: "c1", client_name: "Jane Smith", employee_id: "e1", worker_name: "Alex", shift_date: "2026-11-15", start_time: "09:00", end_time: "12:00", status: "scheduled", segment: "ndis", errors: [] },
    { row: 3, client_id: null, client_name: null, employee_id: "e1", worker_name: "Alex", shift_date: "2026-11-16", start_time: "09:00", end_time: "12:00", status: "scheduled", segment: "ndis", errors: ['Client "Nobody" not found'] },
  ],
};

describe("ShiftsImport", () => {
  beforeEach(() => rpc.mockReset());

  it("dry-runs every row, shows per-row errors, then commits only the ready rows", async () => {
    rpc.mockImplementation(async (_fn: string, args: { _commit: boolean; _rows: unknown[] }) => (
      args?._commit
        ? { data: { committed: true, total: 1, valid: 1, invalid: 0, created: 1, rows: [dry.rows[0]] }, error: null }
        : { data: dry, error: null }));
    upload();
    fireEvent.click(await screen.findByRole("button", { name: /check every row/i }));
    await screen.findByText(/Dry run — nothing has been imported yet/);
    expect(rpc).toHaveBeenCalledWith("migration_import_shifts", expect.objectContaining({ _commit: false }));
    expect((rpc.mock.calls[0][1] as { _rows: unknown[] })._rows).toHaveLength(2);
    expect(screen.getByText('Client "Nobody" not found')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /import the 1 ready rows, skip 1/i }));
    await screen.findByText(/1 shifts added to the roster/);
    const commitArgs = rpc.mock.calls[1][1] as { _commit: boolean; _rows: Array<{ row: number }> };
    expect(commitArgs._commit).toBe(true);
    expect(commitArgs._rows.map((r) => r.row)).toEqual([2]);
  });

  it("shows a server failure as an error, not as an empty result", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "not_authorised: only admins" } });
    upload();
    fireEvent.click(await screen.findByRole("button", { name: /check every row/i }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Only your organisation's admins and managers/));
    expect(screen.queryByText(/Dry run/)).toBeNull();
  });

  it("a commit the server refuses writes nothing and says so", async () => {
    rpc.mockImplementation(async (_fn: string, args: { _commit: boolean }) =>
      args?._commit ? { data: { ...dry, valid: 0, invalid: 1, rows: [{ ...dry.rows[0], errors: ["This client already has a shift at that time."] }] }, error: null } : { data: { ...dry, valid: 2, invalid: 0, rows: [dry.rows[0], { ...dry.rows[1], errors: [] }] }, error: null });
    upload();
    fireEvent.click(await screen.findByRole("button", { name: /check every row/i }));
    fireEvent.click(await screen.findByRole("button", { name: /import 2 shifts/i }));
    await screen.findByText("This client already has a shift at that time.");
    expect(screen.queryByText(/shifts added to the roster/)).toBeNull();
  });
});
