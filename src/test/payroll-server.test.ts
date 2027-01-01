// The pay run through the server (SEC7 part d): the browser asks the server's functions and shows their answers; it
// never writes the run. These pin what it sends and how it reads the answers.
import { describe, it, expect, vi, beforeEach } from "vitest";

const st = vi.hoisted(() => ({
  rpc: vi.fn(async () => ({ data: null, error: null }) as { data: unknown; error: unknown }),
  invoke: vi.fn(async () => ({ data: { ok: true }, error: null })),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...a: unknown[]) => st.rpc(...(a as [])),
    from: () => { throw new Error("the browser must not read or write a table here"); },
    functions: { invoke: st.invoke },
    auth: { onAuthStateChange: vi.fn(), getUser: vi.fn(async () => ({ data: { user: null } })), getSession: vi.fn(async () => ({ data: { session: null } })) },
  },
}));

beforeEach(() => { st.rpc.mockReset(); st.invoke.mockClear(); });

describe("the pay run through the server", () => {
  it("previews: sends the period and payment date, and reads entries, flags and overlapping runs", async () => {
    const { previewPayrollRun } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: {
      entries: [{ employee_id: "e1", employee_name: "Ann", total_hours: 40, normal_hours: 38, overtime_hours: 2, shifts: 10, gross_pay: 1485.02,
        tax_amount: 294, super_amount: 178.2, net_pay: 1191.02, leave_hours: 0, breakdown_json: { taxMethod: "ATO_SCHEDULES_2026-27" },
        pay_needs_review: [{ date: "2026-07-08", hours: "4.00", reason: "leave_overlapping", shift_id: null }] }],
      pay_date: "2026-07-12T02:00:00+00:00", pay_date_is_period_end: true, periods_per_year: 52,
      leave_not_paid: [{ employee_id: "e2", employee_name: "Bo", date: "2026-07-09", type: "annual", leave_request_id: "l1", reason: "casual" }],
      overlapping_runs: [{ id: "r1", run_number: "PAY-0003", status: "draft", period_start: "2026-07-06", period_end: "2026-07-12" }],
      period_ended: false,
      preview_digest: { e1: "4e47b77a1a3e6e55d" },
    }, error: null });
    const p = await previewPayrollRun("2026-07-06", "2026-07-12", "2026-07-15");
    expect(st.rpc).toHaveBeenCalledWith("preview_payroll_run", { _period_start: "2026-07-06", _period_end: "2026-07-12", _payment_date: "2026-07-15" });
    expect(p.entries[0]).toMatchObject({ employeeId: "e1", employeeName: "Ann", totalHours: 40, overtimeHours: 2, grossPay: 1485.02, netPay: 1191.02 });
    expect(p.entries[0].payNeedsReview[0].hours).toBe(4);
    expect(p.payDateIsPeriodEnd).toBe(true);
    expect(p.overlappingRuns[0].run_number).toBe("PAY-0003");
    expect(p.leaveNotPaid[0].reason).toBe("casual");
    expect(p.periodEnded).toBe(false);
    // the server sends the digest as jsonb: the object is kept as-is, not stringified (Q67 review fix)
    expect(p.previewDigest).toEqual({ e1: "4e47b77a1a3e6e55d" });
  });

  it("previews: reads each worker's travel, which the server has already put in the net (Q52)", async () => {
    const { previewPayrollRun } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: {
      entries: [
        { employee_id: "e1", employee_name: "Ann", gross_pay: 100, tax_amount: 10, super_amount: 12, net_pay: 115.4, km_travel: "25.40", km_claim_ids: ["k1"] },
        { employee_id: "e2", employee_name: "Bo", gross_pay: 100, tax_amount: 10, super_amount: 12, net_pay: 90 },
      ],
      pay_date: "2026-07-12T02:00:00+00:00", periods_per_year: 52, overlapping_runs: [],
    }, error: null });
    const p = await previewPayrollRun("2026-07-06", "2026-07-12");
    expect(p.entries[0]).toMatchObject({ employeeId: "e1", kmTravel: 25.4, netPay: 115.4 });
    expect(p.entries[1]).toMatchObject({ employeeId: "e2", kmTravel: 0, netPay: 90 });
  });

  it("generates: a draft of the same period is replaced only when its id is sent", async () => {
    const { generatePayrollRunOnServer } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: { run_id: "r2", run_number: "PAY-0004", entries: 3, needs_review: 1, pay_date_is_period_end: false,
      adjustments: { applied: 2, reclaimed: 0, negative_entries: [{}] }, leave_not_paid: [] }, error: null });
    const r = await generatePayrollRunOnServer("2026-07-06", "2026-07-12", { paymentDate: "2026-07-15", replaceDraftId: "r1" });
    expect(st.rpc).toHaveBeenCalledWith("generate_payroll_run", { _period_start: "2026-07-06", _period_end: "2026-07-12", _payment_date: "2026-07-15", _replace_draft_id: "r1", _expected_preview: null });
    expect(r).toMatchObject({ runId: "r2", runNumber: "PAY-0004", entries: 3, needsReview: 1, adjustments: { applied: 2, negativeEntries: 1 } });
    st.rpc.mockResolvedValueOnce({ data: { run_id: "r3", run_number: "PAY-0005", entries: 1, adjustments: {} }, error: null });
    await generatePayrollRunOnServer("2026-07-13", "2026-07-19");
    expect(st.rpc).toHaveBeenLastCalledWith("generate_payroll_run", { _period_start: "2026-07-13", _period_end: "2026-07-19", _payment_date: null, _replace_draft_id: null, _expected_preview: null });
  });

  it("generates: sends the preview's digest as the jsonb object it is, so the server refuses a run that differs (Q67)", async () => {
    const { generatePayrollRunOnServer } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: { run_id: "r4", run_number: "PAY-0006", entries: 2, adjustments: {} }, error: null });
    await generatePayrollRunOnServer("2026-07-06", "2026-07-12", { expectedPreview: { e1: "4e47b77a1a3e6e55d" } });
    expect(st.rpc).toHaveBeenCalledWith("generate_payroll_run", { _period_start: "2026-07-06", _period_end: "2026-07-12", _payment_date: null, _replace_draft_id: null, _expected_preview: { e1: "4e47b77a1a3e6e55d" } });
    st.rpc.mockResolvedValueOnce({ data: null, error: { message: "payroll_run_changed: pay changed since it was previewed (Ann): preview it again, then create the run" } });
    await expect(generatePayrollRunOnServer("2026-07-06", "2026-07-12", { expectedPreview: { e1: "old" } }))
      .rejects.toThrow(/^Pay changed since it was previewed \(Ann\)/);
  });

  it("approves with the net total the approver reviewed, and says whether it was a self-approval", async () => {
    const { approvePayrollRunOnServer } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: { run_number: "PAY-0002", bills: [{ id: "b1", invoice_number: "WAGE-0001" }], self_approved: true }, error: null });
    const r = await approvePayrollRunOnServer("r2", 1191.02);
    expect(st.rpc).toHaveBeenCalledWith("approve_payroll_run", { _run_id: "r2", _expected_total_net: 1191.02 });
    expect(r).toEqual({ runNumber: "PAY-0002", bills: [{ id: "b1", invoice_number: "WAGE-0001" }], selfApproved: true });
  });

  it("reads and sets who approves pay runs", async () => {
    const { getPayrollApprovalPolicy, setPayrollSecondApprover } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: { requires_second_approver: true, setting: null, staff_admins: 3, can_change: false }, error: null });
    expect(await getPayrollApprovalPolicy()).toEqual({ requiresSecondApprover: true, setting: null, staffAdmins: 3, canChange: false });
    st.rpc.mockResolvedValueOnce({ data: { requires_second_approver: false, setting: false, staff_admins: 1, can_change: true }, error: null });
    expect(await setPayrollSecondApprover(false)).toMatchObject({ requiresSecondApprover: false, setting: false });
    expect(st.rpc).toHaveBeenLastCalledWith("set_payroll_second_approver", { _required: false });
  });

  it("shows the server's refusal without its code", async () => {
    const { approvePayrollRunOnServer, payrollErrorText } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: null, error: { message: "payroll_run_stale: run PAY-0002 no longer matches its attendance (Ann): generate it again before approving" } });
    await expect(approvePayrollRunOnServer("r2")).rejects.toThrow(/^Run PAY-0002 no longer matches its attendance \(Ann\)/);
    expect(payrollErrorText("PAYROLL_NEEDS_REVIEW: run PAY-0003 needs review")).toBe("Run PAY-0003 needs review");
    expect(payrollErrorText("something without a code")).toBe("something without a code");
  });

  it("marks paid on the payment date, then emails payslips; a refusal emails nothing", async () => {
    const { markPayrollRunPaid } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: null, error: { message: "payroll_payment_date_other_year: run PAY-0002 was worked out for a payment on 2026-06-30" } });
    await expect(markPayrollRunPaid("r2", "2026-07-02")).rejects.toThrow(/Run PAY-0002 was worked out/);
    expect(st.invoke).not.toHaveBeenCalled();
    st.rpc.mockResolvedValueOnce({ data: { payment_date: "2026-07-22", super_due: "2026-07-31" }, error: null });
    const r = await markPayrollRunPaid("r2", "2026-07-22");
    expect(r).toEqual({ paymentDate: "2026-07-22", superDue: "2026-07-31", payslipDeliveryError: null });
    expect(st.invoke).toHaveBeenCalledWith("deliver-payslips", { body: { run_id: "r2" } });
  });

  it("names every review reason the server gives", async () => {
    const { reviewReasonLabel } = await import("@/lib/payroll-server");
    for (const r of ["no_award_rate", "no_schads_level", "clock_times_undecided", "leave_no_schads_level", "leave_no_award_rate",
                     "leave_no_ordinary_hours", "leave_held_by_other_draft", "leave_overlapping", "leave_dates_invalid", "no_check_out", "manual_entry_pending",
                     "no_worked_hours", "sleepover_period_open"]) {
      expect(reviewReasonLabel(r)).not.toBe(r);
    }
  });

  it("fixes another worker's attendance and a sleepover period's end through the server, with the reason (Q65)", async () => {
    const { fixAttendanceRecord, recordSleepoverPeriodEnd } = await import("@/lib/payroll-server");
    st.rpc.mockResolvedValueOnce({ data: { id: "a1", action: "check_out", worked_hours: "8.00" }, error: null });
    const r = await fixAttendanceRecord("care", "a1", "check_out", "Forgot to check out", "2026-12-27T06:00:00.000Z", null);
    expect(st.rpc).toHaveBeenCalledWith("fix_attendance_record", {
      _source: "care", _id: "a1", _action: "check_out", _reason: "Forgot to check out", _check_out: "2026-12-27T06:00:00.000Z", _worked_hours: null,
    });
    expect(r.workedHours).toBe(8);
    st.rpc.mockResolvedValueOnce({ data: null, error: { message: "attendance_own_record: another manager fixes your own attendance" } });
    await expect(fixAttendanceRecord("hr", "a2", "void", "Checked in by mistake")).rejects.toThrow("Another manager fixes your own attendance");
    st.rpc.mockResolvedValueOnce({ data: { id: "p1" }, error: null });
    await recordSleepoverPeriodEnd("p1", "2026-12-27T15:45:00.000Z", "Forgot to end it");
    expect(st.rpc).toHaveBeenCalledWith("record_sleepover_period_end", { _period_id: "p1", _end_ts: "2026-12-27T15:45:00.000Z", _reason: "Forgot to end it" });
  });

  it("reads the typed check-out as the organisation's time, whatever the browser's zone (Q65)", async () => {
    const { localInputToIso } = await import("@/components/payroll/AttendanceFixDialog");
    expect(localInputToIso("2026-12-27T17:30", "Australia/Sydney")).toBe("2026-12-27T06:30:00.000Z"); // AEDT, +11
    expect(localInputToIso("2026-07-01T09:00", "Australia/Sydney")).toBe("2026-06-30T23:00:00.000Z"); // AEST, +10
    expect(localInputToIso("2026-12-27T17:30", "Australia/Perth")).toBe("2026-12-27T09:30:00.000Z");  // AWST, +8
    expect(localInputToIso("", "Australia/Sydney")).toBeNull();
  });
});
