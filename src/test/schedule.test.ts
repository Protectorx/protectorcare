// Schedule (one calendar for Shift Alerts / Shifts / Rostering / Vacant Shifts, owner decision 2026-10-27).
import { describe, it, expect } from "vitest";
import {
  periodDays, periodWeeks, stepAnchor, periodLabel, buildRows, filterShifts, moveBlock, dropPatch, approvalBlock,
  legacyScheduleTab, activeFilterCount, time12, DEFAULT_FILTERS, firstClash, timeLock, dropRefusal, isPriced, isGroupSupport,
  type ScheduleShift, type StaffRowSource, type ScheduleRow,
} from "@/lib/schedule";

const shift = (o: Partial<ScheduleShift> = {}): ScheduleShift => ({
  id: "s1", client_id: "c1", employee_id: "e1", shift_date: "2026-10-28", start_time: "09:00:00", end_time: "13:00:00",
  status: "scheduled", compliance_status: "pending", segment: "ndis", ndis_support_item_number: "01_011_0107_1_1",
  service_type: null, unit_price: 70.23, title: null, notes: null, is_locked: false, shift_pay_locked: false,
  regulatory_override: false, is_sleepover: false, is_broken_shift: false, schads_level: null,
  clients: { name: "Ahmet Sanal", segment: "ndis", latitude: null, longitude: null }, employees: { full_name: "Yusra Bolat" },
  ...o,
});
const staff = (id: string, name: string): StaffRowSource => ({
  employee_id: id, full_name: name, capacity_hours: 38, rostered_hours: 0, capacity_is_default: true, leave_days: 0, blocked_reason: null, status: "ok",
});

describe("periods", () => {
  it("week and fortnight start on the Monday of the anchor; day is the anchor; list is the week", () => {
    expect(periodDays("2026-10-29", "day")).toEqual(["2026-10-29"]);
    const w = periodDays("2026-10-29", "week");
    expect(w[0]).toBe("2026-10-26");
    expect(w[6]).toBe("2026-11-01");
    expect(periodDays("2026-10-29", "list")).toEqual(w);
    const f = periodDays("2026-10-29", "fortnight");
    expect(f).toHaveLength(14);
    expect(f[13]).toBe("2026-11-08");
    expect(periodWeeks("2026-10-29", "fortnight")).toEqual(["2026-10-26", "2026-11-02"]);
    expect(periodWeeks("2026-11-01", "day")).toEqual(["2026-10-26"]); // Sunday belongs to the Monday before
  });

  it("prev / next step by the period; labels read like the design", () => {
    expect(stepAnchor("2026-10-29", "day", 1)).toBe("2026-10-30");
    expect(stepAnchor("2026-10-29", "week", -1)).toBe("2026-10-22");
    expect(stepAnchor("2026-10-29", "fortnight", 1)).toBe("2026-11-12");
    expect(periodLabel("2026-10-29", "day")).toBe("Thu 29 Oct 2026");
    expect(periodLabel("2026-10-29", "week")).toBe("26 Oct – 1 Nov 2026");
    expect(periodLabel("2026-12-30", "week")).toBe("28 Dec 2026 – 3 Jan 2027");
  });
});

describe("rows", () => {
  it("staff mode: the Vacant row is pinned first, every active worker has a row, unknown workers are kept", () => {
    const rows = buildRows(
      [shift({ id: "a", employee_id: null }), shift({ id: "b", employee_id: "e9", employees: { full_name: "Zed Former" } })],
      "staff", [staff("e2", "Kadir Ozucargil"), staff("e1", "Yusra Bolat")], DEFAULT_FILTERS,
    );
    expect(rows.map((r) => r.name)).toEqual(["Vacant Shift", "Kadir Ozucargil", "Yusra Bolat", "Zed Former"]);
    expect(rows[0].kind).toBe("vacant");
    expect(rows[0].shifts.map((s) => s.id)).toEqual(["a"]);
    expect(rows[1].shifts).toHaveLength(0);
    expect(rows[3].hours).toBe(4);
  });

  it("cancelled shifts never count towards a row's hours", () => {
    const rows = buildRows([shift(), shift({ id: "x", status: "cancelled" })], "staff", [staff("e1", "Yusra Bolat")], DEFAULT_FILTERS);
    expect(rows[1].hours).toBe(4);
  });

  it("client mode: one row per client, no Vacant row", () => {
    const rows = buildRows([shift({ client_id: "c2", clients: { name: "Elvira Thompson", segment: "ndis", latitude: null, longitude: null } }), shift()], "client", [], DEFAULT_FILTERS);
    expect(rows.map((r) => r.name)).toEqual(["Ahmet Sanal", "Elvira Thompson"]);
    expect(rows.every((r) => r.kind === "client")).toBe(true);
  });

  it("a worker filter shows only that worker; search hides empty staff rows", () => {
    const st = [staff("e1", "Yusra Bolat"), staff("e2", "Kadir Ozucargil")];
    expect(buildRows([shift()], "staff", st, { ...DEFAULT_FILTERS, employeeId: "e1" }).map((r) => r.name)).toEqual(["Yusra Bolat"]);
    expect(buildRows([shift()], "staff", st, { ...DEFAULT_FILTERS, search: "ahmet" }).map((r) => r.name)).toEqual(["Vacant Shift", "Yusra Bolat"]);
  });
});

describe("filters", () => {
  it("hides cancelled by default; segment, vacant, flagged, client and text filters", () => {
    const list = [shift({ id: "a" }), shift({ id: "b", status: "cancelled" }), shift({ id: "c", employee_id: null }),
      shift({ id: "d", segment: "aged_care", ndis_support_item_number: null, service_type: "SAH-01" })];
    const ids = (f = DEFAULT_FILTERS, flagged = new Set<string>()) => filterShifts(list, f, flagged).map((s) => s.id);
    expect(ids()).toEqual(["a", "c", "d"]);
    expect(ids({ ...DEFAULT_FILTERS, status: "cancelled" })).toEqual(["b"]);
    expect(ids({ ...DEFAULT_FILTERS, segment: "aged_care" })).toEqual(["d"]);
    expect(ids({ ...DEFAULT_FILTERS, onlyVacant: true })).toEqual(["c"]);
    expect(ids({ ...DEFAULT_FILTERS, onlyFlagged: true }, new Set(["a"]))).toEqual(["a"]);
    expect(ids({ ...DEFAULT_FILTERS, search: "sah-01" })).toEqual(["d"]);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, onlyVacant: true, search: "x" })).toBe(1);
  });
});

describe("moving a shift", () => {
  it("only a scheduled / draft shift that is not locked, pay-locked or completed moves", () => {
    expect(moveBlock(shift())).toBeNull();
    expect(moveBlock(shift({ status: "draft" }))).toBeNull();
    expect(moveBlock(shift({ status: "approved" }))).toMatch(/only a scheduled shift can be moved/);
    expect(moveBlock(shift({ status: "in_progress" }))).toMatch(/in progress/);
    expect(moveBlock(shift({ is_locked: true }))).toMatch(/pay run/);
    expect(moveBlock(shift({ shift_pay_locked: true }))).toMatch(/pay is locked/);
    expect(moveBlock(shift({ compliance_status: "completed" }))).toMatch(/completed/);
    expect(moveBlock(shift({ status: "cancelled" }))).toMatch(/Cancelled/);
  });

  it("a drop changes the worker and/or the day; the Vacant row unassigns; client mode never changes the client or worker", () => {
    const rows = buildRows([shift()], "staff", [staff("e1", "Yusra Bolat"), staff("e2", "Kadir")], DEFAULT_FILTERS);
    const [vacant, kadir, yusra] = rows;
    expect(dropPatch(shift(), { row: yusra, date: "2026-10-28" }, "staff")).toBeNull();
    expect(dropPatch(shift(), { row: kadir, date: "2026-10-28" }, "staff")).toEqual({ employee_id: "e2" });
    expect(dropPatch(shift(), { row: vacant, date: "2026-10-29" }, "staff")).toEqual({ employee_id: null, shift_date: "2026-10-29" });
    const client = buildRows([shift()], "client", [], DEFAULT_FILTERS)[0];
    expect(dropPatch(shift(), { row: client, date: "2026-10-30" }, "client")).toEqual({ shift_date: "2026-10-30" });
    expect(dropPatch(shift(), { row: client, date: "2026-10-28" }, "client")).toBeNull();
  });
});

describe("approval pre-checks (unchanged from the Shifts tab)", () => {
  it("names what is missing: worker, billing item, rate", () => {
    expect(approvalBlock(shift())).toBeNull();
    expect(approvalBlock(shift({ employee_id: null }))).toMatch(/No worker/);
    expect(approvalBlock(shift({ ndis_support_item_number: null }))).toMatch(/no support item/i);
    expect(approvalBlock(shift({ unit_price: 0 }))).toMatch(/\$0\.00/);
  });
});

describe("old tab links", () => {
  it("open the schedule in the matching state", () => {
    expect(legacyScheduleTab("shifts")).toEqual({ period: "list" });
    expect(legacyScheduleTab("shift_alerts")).toEqual({ panel: "alerts" });
    expect(legacyScheduleTab("rostering")).toEqual({ panel: "templates" });
    expect(legacyScheduleTab("shift_offers")).toEqual({ vacant: true });
    expect(legacyScheduleTab("schedule")).toEqual({});
    expect(legacyScheduleTab("clients")).toBeNull();
  });
});

it("card times read like the design", () => {
  expect(time12("13:00:00")).toBe("1pm");
  expect(time12("12:30")).toBe("12:30pm");
  expect(time12("00:15")).toBe("12:15am");
  expect(time12(null)).toBe("—");
});

describe("worker double-booking check", () => {
  const at = (shift_date: string, start_time: string, end_time: string) => ({ shift_date, start_time, end_time });
  it("finds overlapping hours on the same day, not back-to-back ones", () => {
    expect(firstClash(at("2026-10-28", "09:00", "13:00"), [at("2026-10-28", "12:00", "15:00")])).not.toBeNull();
    expect(firstClash(at("2026-10-28", "09:00", "13:00"), [at("2026-10-28", "13:00", "15:00")])).toBeNull();
    expect(firstClash(at("2026-10-28", "09:00", "13:00"), [at("2026-10-29", "09:00", "13:00")])).toBeNull();
  });
  it("sees an overnight shift from the day before running into the morning", () => {
    expect(firstClash(at("2026-10-28", "06:00", "10:00"), [at("2026-10-27", "22:00", "07:00")])).not.toBeNull();
    expect(firstClash(at("2026-10-28", "07:00", "10:00"), [at("2026-10-27", "22:00", "07:00")])).toBeNull();
  });
  it("sees a candidate overnight shift running into the next day's shift", () => {
    expect(firstClash(at("2026-10-28", "22:00", "08:00"), [at("2026-10-29", "07:00", "11:00")])).not.toBeNull();
  });
  it("treats a shift ending at its start as empty, like the database's shift_span", () => {
    expect(firstClash(at("2026-10-28", "09:00", "09:00"), [at("2026-10-28", "08:00", "17:00")])).toBeNull();
  });
  it("skips shifts without times", () => {
    expect(firstClash(at("2026-10-28", "09:00", "13:00"), [{ shift_date: "2026-10-28", start_time: null, end_time: null }])).toBeNull();
  });
});

describe("priced shifts keep their day and hours", () => {
  it("locks a priced shift and leaves an unpriced one movable", () => {
    expect(isPriced(shift())).toBe(true);
    expect(timeLock(shift())).toMatch(/priced \(01_011_0107_1_1\)/);
    expect(timeLock(shift({ unit_price: null }))).toBeNull();
    expect(timeLock(shift({ ndis_support_item_number: null, unit_price: 0 }))).toBeNull();
  });
  it("refuses a priced shift dropped on another day but not on another worker the same day", () => {
    const row = (kind: ScheduleRow["kind"], id: string | null): ScheduleRow => ({ key: `${kind}:${id}`, kind, id, name: "x", hours: 0, capacity: null, shifts: [] });
    expect(dropRefusal(shift(), { row: row("staff", "e2"), date: "2026-10-29" }, "staff")).toMatch(/priced/);
    expect(dropRefusal(shift(), { row: row("staff", "e2"), date: "2026-10-28" }, "staff")).toBeNull();
    expect(dropRefusal(shift({ unit_price: null }), { row: row("staff", "e2"), date: "2026-10-29" }, "staff")).toBeNull();
  });
  it("keeps a shift in its own client row", () => {
    const other: ScheduleRow = { key: "c:c2", kind: "client", id: "c2", name: "Other", hours: 0, capacity: null, shifts: [] };
    const own: ScheduleRow = { ...other, key: "c:c1", id: "c1" };
    expect(dropRefusal(shift({ unit_price: null }), { row: other, date: "2026-10-29" }, "client")).toMatch(/stays with its client/);
    expect(dropRefusal(shift({ unit_price: null }), { row: own, date: "2026-10-29" }, "client")).toBeNull();
  });
});

describe("group activities (the one case a worker's shifts may overlap)", () => {
  it("matches the NDIS group-activity items and an explicit group service, like the database", () => {
    for (const item of ["04_102_0136_6_1", "04_106_0136_6_1", "04_600_0104_6_1", "04_604_0104_6_1"]) expect(isGroupSupport(item, null)).toBe(true);
    expect(isGroupSupport(null, "group")).toBe(true);
    expect(isGroupSupport(null, "Group")).toBe(true);
  });
  it("does not treat registration group 0136 alone, or a 1:1 item, as group", () => {
    expect(isGroupSupport("04_450_0136_1_1", null)).toBe(false);
    expect(isGroupSupport("04_049_0136_1_1", null)).toBe(false);
    expect(isGroupSupport("01_011_0107_1_1", null)).toBe(false);
    expect(isGroupSupport(null, null)).toBe(false);
  });
});
