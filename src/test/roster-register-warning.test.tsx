// Q22: the roster says why a worker with a banning order in force is refused (the database refuses them,
// 20261224112800), and warns, without refusing, for any other record a register check found.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { findingText, findingsByWorker, registerFlags, rosterNotice, swapRegisterWarnings, workerFindings, assignmentNotice, ecTeamNotice } from "@/lib/register-findings";
import RegisterFindingNotice from "@/components/schedule/RegisterFindingNotice";

type Row = Parameters<typeof findingsByWorker>[0][number];
const row = (over: Partial<Row>): Row => ({
  id: "c1", employee_id: "e1", supersedes: null, checked_on: "2026-12-12", recorded_at: "2026-12-12T01:00:00Z",
  result: "no_record", action_types: [], register: "ndis_act", banning_order_in_force: null, ...over,
});

describe("what a worker's register checks found", () => {
  it("takes the latest uncorrected check of each register, and only when it found a record", () => {
    expect(workerFindings([row({})])).toEqual([]);
    const f = workerFindings([
      row({ id: "a", checked_on: "2026-12-01", result: "record_found", action_types: ["compliance_notice"] }),
      row({ id: "b", checked_on: "2026-12-20" }),                                  // a later clean NDIS check
      row({ id: "c", register: "aged_care_act_2024", result: "record_found", action_types: ["banning_order"], banning_order_in_force: true }),
    ]);
    expect(f).toEqual([{ register: "aged_care_act_2024", checkedOn: "2026-12-12", actions: ["banning_order"], blocks: true }]);
    // a correction replaces the check it supersedes
    expect(workerFindings([
      row({ id: "x", result: "record_found", action_types: ["banning_order"], banning_order_in_force: true }),
      row({ id: "y", supersedes: "x", recorded_at: "2026-12-12T02:00:00Z" }),
    ])).toEqual([]);
  });
  it("says what was found and when", () => {
    expect(findingText({ register: "ndis_act", checkedOn: "2026-12-12", actions: ["banning_order"], blocks: true }))
      .toBe("Banning order in force (NDIS Act 2013, checked 12 Dec 2026)");
    expect(findingText({ register: "ndis_act", checkedOn: "2026-12-12", actions: ["compliance_notice", "banning_order"], blocks: false }))
      .toBe("Compliance notice, Banning order, not in force (NDIS Act 2013, checked 12 Dec 2026)");
  });
  it("refuses with the reason for a banning order in force, and only warns for anything else", () => {
    const ban = { register: "ndis_act" as const, checkedOn: "2026-12-12", actions: ["banning_order"], blocks: true };
    const notice = { register: "ndis_act" as const, checkedOn: "2026-12-12", actions: ["compliance_notice"], blocks: false };
    expect(rosterNotice([ban])).toEqual({ kind: "block", text: "This worker can't be rostered: Banning order in force (NDIS Act 2013, checked 12 Dec 2026). Choose another worker." });
    expect(rosterNotice([notice])?.kind).toBe("warn");
    expect(rosterNotice([notice])?.text).toMatch(/You can still roster them; review it first\.$/);
    expect(rosterNotice([])).toBeNull();
  });
  it("flags shifts already rostered to a worker with a record that does not block", () => {
    const byWorker = findingsByWorker([
      row({ employee_id: "warn", result: "record_found", action_types: ["compliance_notice"] }),
      row({ id: "c2", employee_id: "ban", result: "record_found", action_types: ["banning_order"], banning_order_in_force: true }),
      row({ id: "c3", employee_id: "clean" }),
    ]);
    const flags = registerFlags([
      { id: "s1", employee_id: "warn", shift_date: "2027-01-05" },
      { id: "s2", employee_id: "ban", shift_date: "2027-01-05" },     // the database's compliance flag says why
      { id: "s3", employee_id: "clean", shift_date: "2027-01-05" },
      { id: "s4", employee_id: null, shift_date: "2027-01-05" },
    ], byWorker);
    expect(flags).toEqual([{ shift_id: "s1", employee_id: "warn", shift_date: "2027-01-05", code: "register_record", severity: "warn",
      message: "A register check found a record: Compliance notice (NDIS Act 2013, checked 12 Dec 2026)" }]);
  });
});

describe("shift swaps", () => {
  const byWorker = findingsByWorker([
    row({ employee_id: "t", result: "record_found", action_types: ["enforceable_undertaking"] }),
    row({ id: "c2", employee_id: "r", result: "record_found", action_types: ["compliance_notice"] }),
    row({ id: "c3", employee_id: "ban", result: "record_found", action_types: ["banning_order"], banning_order_in_force: true }),
  ]);
  it("warns for whoever would take a shift, and leaves a banning order in force to the swap's own blocker", () => {
    const ids = { requester_employee_id: "r", target_employee_id: "t" };
    // one-way: only the colleague takes a shift
    expect(swapRegisterWarnings({ requester: "Rae", target: "Tom", return_shift_id: null }, ids, byWorker))
      .toEqual(["Tom: a register check found a record: Enforceable undertaking (NDIS Act 2013, checked 12 Dec 2026)"]);
    // a two-way swap: the requester takes the return shift
    expect(swapRegisterWarnings({ requester: "Rae", target: "Tom", return_shift_id: "s2" }, ids, byWorker)).toHaveLength(2);
    expect(swapRegisterWarnings({ requester: "Rae", target: "Bo", return_shift_id: null },
      { requester_employee_id: "r", target_employee_id: "ban" }, byWorker)).toEqual([]);
    expect(swapRegisterWarnings({ requester: "Rae", target: "Tom", return_shift_id: null }, undefined, byWorker)).toEqual([]);
  });
});

describe("the add-shift dialog", () => {
  it("shows the reason or the warning for the chosen worker", () => {
    render(<RegisterFindingNotice findings={[{ register: "acqsc_act_2018", checkedOn: "2026-12-12", actions: ["banning_order"], blocks: true }]} />);
    expect(screen.getByRole("alert").textContent).toBe("This worker can't be rostered: Banning order in force (ACQSC Act 2018, checked 12 Dec 2026). Choose another worker.");
  });
  it("saves for a warning, and not for a worker the database refuses", () => {
    const dialog = readFileSync(join(process.cwd(), "src/components/schedule/ShiftFormDialog.tsx"), "utf8");
    expect(dialog).toContain("{workerId && <RegisterFindingNotice findings={registerFindings.get(workerId) ?? []} />}");
    expect(dialog).toContain("const registerBlocks = !!workerId && (registerFindings.get(workerId) ?? []).some((f) => f.blocks);");
    expect(dialog).toContain("|| !!screeningBlock || registerBlocks || clashBlocks ||");
  });
});

describe("Q41: the Assign Workers dialog and the early childhood team picker", () => {
  const ban = { register: "ndis_act" as const, checkedOn: "2026-12-12", actions: ["banning_order"], blocks: true };
  it("says why in each picker's words", () => {
    expect(assignmentNotice([ban])).toEqual({ kind: "block", text: "This worker can't be assigned: Banning order in force (NDIS Act 2013, checked 12 Dec 2026). Choose another worker." });
    expect(ecTeamNotice([ban])?.text).toMatch(/^This worker can't be added to this child's early childhood team: Banning order in force/);
    // a record that is not a banning order in force still only warns, in each picker's words
    const notice = { register: "ndis_act" as const, checkedOn: "2026-12-12", actions: ["compliance_notice"], blocks: false };
    expect(assignmentNotice([notice])?.text).toMatch(/You can still assign them; review it first\.$/);
    expect(ecTeamNotice([notice])?.text).toMatch(/You can still add them; review it first\.$/);
    expect(assignmentNotice([])).toBeNull();
  });
  it("shows the picker's wording through the shared notice", () => {
    render(<RegisterFindingNotice findings={[ban]} past="assigned" base="assign" />);
    expect(screen.getByRole("alert").textContent).toBe("This worker can't be assigned: Banning order in force (NDIS Act 2013, checked 12 Dec 2026). Choose another worker.");
  });
  it("the pickers read the same findings hook and refuse with the reason", () => {
    const assign = readFileSync(join(process.cwd(), "src/components/client-management/AssignWorkerDialog.tsx"), "utf8");
    expect(assign).toContain('past="assigned" base="assign"');
    expect(assign).toContain('useRegisterFindings()');
    const team = readFileSync(join(process.cwd(), "src/components/early-childhood/EcTeamSection.tsx"), "utf8");
    expect(team).toContain(`past="added to this child's early childhood team" base="add"`);
    expect(team).toContain('useRegisterFindings()');
  });
});
