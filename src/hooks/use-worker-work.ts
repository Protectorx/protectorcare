// Worker design → Work hub data (worker_mobile_* RPCs, session-token auth like the rest of the app).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { rpc } from "@/hooks/use-worker-mobile";
import { enqueue, isNetworkError, type QueueKind } from "@/lib/worker-queue";
import { workerMobileError } from "@/lib/worker-mobile";
import type { PayslipDetail } from "@/lib/worker-work";
import { swapError, type SwapRow } from "@/lib/shift-swap";

function useToken() { return useWorkerSession().session?.token ?? null; }
async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}
function useRpcQuery<T>(key: unknown[], fn: string, args: Record<string, unknown> = {}, enabled = true) {
  const token = useToken();
  return useQuery({
    queryKey: [...key, token],
    enabled: !!token && enabled,
    queryFn: () => call<T>(fn, { _session_token: token, ...args }),
  });
}

export interface OfferDetail {
  id: string; shift_id: string; shift_date: string; start_time: string | null; end_time: string | null;
  client_name: string | null; service: string | null; funding_tag: string | null; rate: number | null;
  client_lat: number | null; client_lng: number | null; suburb: string | null; note: string | null; expires_at: string | null;
}
export const useOffersDetail = () => useRpcQuery<OfferDetail[]>(["wm-offers-detail"], "worker_mobile_get_offers_detail");

interface BoardCard { id: string; client: string | null; shift_date?: string; start_time?: string | null; end_time?: string | null; ref?: string; hours?: number | null; check_in?: string; paid_on?: string; shifts?: number | null; net?: number | null }
export interface WorkBoardData { offered: BoardCard[]; accepted: BoardCard[]; in_progress: BoardCard[]; submitted: BoardCard[]; paid: BoardCard[] }
export const useWorkBoardData = () => useRpcQuery<WorkBoardData>(["wm-work-board"], "worker_mobile_get_work_board");

export interface RosterRow {
  id: string; shift_date: string; start_time: string | null; end_time: string | null; client_name: string | null; service: string | null;
  funding_tag: string | null; cancelled: boolean; cancel_paid: boolean | null; cancel_notice_hours: number | null; cancelled_by: string | null;
}
export const useRosterWeek = (weekStart: string) => useRpcQuery<RosterRow[]>(["wm-roster-week", weekStart], "worker_mobile_get_roster_week", { _week_start: weekStart });

export interface TimesheetEntry {
  id: string; kind: "check_in" | "manual"; work_date: string; client: string | null; start: string | null; end: string | null;
  hours: number | null; ref: string | null; status: "pending" | "approved" | "declined"; review_note?: string | null;
}
export interface TimesheetWeek { status: string; review_note: string | null; verified: boolean; space_worker?: boolean; entries: TimesheetEntry[] }
export const useTimesheetWeek = (weekStart: string) => useRpcQuery<TimesheetWeek>(["wm-timesheet-week", weekStart], "worker_mobile_get_timesheet_week", { _week_start: weekStart });
/** Submits a week's timesheet for approval (worker_mobile_submit_timesheet). Needs a connection: the server
 *  counts the week's attendance when it is sent, so it is never queued on the phone. */
export function useSubmitTimesheetWeek() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (weekStart: string) =>
      call<{ id: string; status: string; total_hours: number; line_count: number }>("worker_mobile_submit_timesheet", { _session_token: token, _week_start: weekStart }),
    // Returned, so the button stays busy until the week shows as submitted (no second tap on stale data).
    onSuccess: () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("wm-") }),
    onError: (e) => {
      const msg = e instanceof Error ? e.message : String(e ?? "");
      toast.error(isNetworkError(msg) ? "You're offline. Connect to the internet to submit this week." : workerMobileError(e));
    },
  });
}

export interface Unavailability { id: string; is_recurring: boolean; day_of_week: number | null; start_date: string | null; end_date: string | null; start_time: string | null; end_time: string | null; reason: string | null }
export const useUnavailability = () => useRpcQuery<Unavailability[]>(["wm-unav"], "worker_mobile_get_unavailability");

export const useLeaveBasis = () => useRpcQuery<{ hire_date: string | null; employment_type: string | null; today: string }>(["wm-leave-basis"], "worker_mobile_get_leave_basis");

export interface PayContext { employer: string; account_mask: string | null; super_fund: string | null; frequency: string }
export const usePayContext = () => useRpcQuery<PayContext>(["wm-pay-context"], "worker_mobile_get_pay_context");
export interface PayslipListRow { id: string; period_start: string; period_end: string; gross_salary: number; deductions: number; net_salary: number; status: string; paid_at: string | null; kind: "entry" | "manual" }
export const usePayslips = () => useRpcQuery<PayslipListRow[]>(["wm-payslips"], "worker_mobile_get_payslips");
export const usePayslipDetail = (id: string | null) =>
  useRpcQuery<PayslipDetail & { period_start: string; period_end: string; paid_on: string }>(["wm-payslip", id], "worker_mobile_get_payslip_detail", { _entry_id: id }, !!id);

export interface ExpenseRow { id: string; category: string; amount: number; expense_date: string; description: string; status: string; has_receipt: boolean }
export const useExpenses = () => useRpcQuery<ExpenseRow[]>(["wm-expenses"], "worker_mobile_get_expenses");

/** Sends a Work-hub form now, or keeps it on the phone to send when back online (the design's
 *  "Saved — will sync when online"). Resolves "sent" or "queued". */
export function useSubmitOrQueue() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { kind: QueueKind; fn: string; args: Record<string, unknown>; display: { title: string; sub: string } }) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) { enqueue(v); return "queued" as const; }
      const { error } = await rpc(v.fn, { _session_token: token, ...v.args });
      if (error && isNetworkError(error.message)) { enqueue(v); return "queued" as const; }
      if (error) throw new Error(error.message);
      return "sent" as const;
    },
    onSuccess: () => { qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("wm-") }); },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

// ── shift swaps (G21) ────────────────────────────────────────────────────────────────────────────
export const useSwaps = () => useRpcQuery<SwapRow[]>(["wm-swaps"], "worker_mobile_get_swaps");
export const useSwapColleagues = (shiftId: string | null) =>
  useRpcQuery<Array<{ employee_id: string; full_name: string }>>(["wm-swap-colleagues", shiftId], "worker_mobile_swap_colleagues", { _shift_id: shiftId }, !!shiftId);
export const useSwapReturnOptions = (shiftId: string | null, colleague: string | null) =>
  useRpcQuery<Array<{ shift_id: string; label: string }>>(["wm-swap-returns", shiftId, colleague], "worker_mobile_swap_return_options", { _shift_id: shiftId, _colleague: colleague }, !!shiftId && !!colleague);
/** The worker can't work a rostered shift (sick, or declining it): the office is told and offers it to others. */
export function useReportAbsence() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { shiftId: string; kind: "sick" | "declined"; reason: string }) =>
      call<{ sick_call_id: string }>("worker_mobile_report_absence", { _session_token: token, _shift_id: v.shiftId, _kind: v.kind, _reason: v.reason.trim() || null }),
    onSuccess: () => {
      for (const k of ["wm-roster-week", "wm-upcoming", "worker-mobile-shifts-today", "wm-shift"]) qc.invalidateQueries({ queryKey: [k] });
      toast("Sent to the office. The shift is off your roster and will be offered to someone else.");
    },
  });
}

export function useRequestSwap() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { shiftId: string; target: string; returnShift: string | null; note: string }) =>
      call<string>("worker_mobile_request_swap", { _session_token: token, _shift_id: v.shiftId, _target_employee_id: v.target, _return_shift_id: v.returnShift, _note: v.note || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-swaps"] }); toast("Swap request sent — your colleague accepts first, then your manager decides."); },
  });
}
/** The named colleague accepts (it goes to the manager) or declines (it ends; the requester keeps the shift). */
export function useAnswerSwap() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; accept: boolean; reason?: string }) =>
      call<{ id: string; status: string }>("worker_mobile_answer_swap", { _session_token: token, _request_id: v.id, _accept: v.accept, _reason: v.reason?.trim() || null }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["wm-swaps"] });
      toast(r?.status === "pending_manager" ? "Accepted — your manager decides next. Nothing changes until then." : "Declined — they keep the shift.");
    },
  });
}
export function useCancelSwap() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call<void>("worker_mobile_cancel_swap", { _session_token: token, _request_id: id }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-swaps"] }); toast("Swap request cancelled"); },
    onError: (e) => toast.error(swapError((e as Error).message)),
  });
}
