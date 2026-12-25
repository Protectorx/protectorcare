// Worker mobile app data — every call carries the PIN session token.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { checkInMessage, getPosition, workerMobileError, type CheckInResult } from "@/lib/worker-mobile";
import type { ClientAlertItem, ContactPreference } from "@/lib/contact-preference";

// These functions post-date the generated Supabase types. Bound: supabase.rpc uses `this`, and an
// unbound copy threw on every call, so the roster, offers, alerts and check-in never loaded.
type UntypedRpc = <T>(fn: string, args: Record<string, unknown>) => Promise<{ data: T | null; error: { message: string } | null }>;
export const rpc = supabase.rpc.bind(supabase) as unknown as UntypedRpc;

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export interface UpcomingShift {
  id: string; shift_date: string; start_time: string | null; end_time: string | null; status: string | null;
  client_id: string | null; client_name: string | null; suburb: string | null; title: string | null; checked_in: boolean;
}
export interface MobileOffer {
  id: string; shift_id: string; shift_date: string; start_time: string | null; end_time: string | null;
  suburb: string | null; title: string | null; note: string | null; expires_at: string | null; offered_at: string;
}
export interface MobileAlerts {
  compliance_gap: string | null;
  documents: Array<{ name: string; expiry_date: string; days: number }>;
  cancellations: Array<{ shift_date: string; client: string | null; hours: number | null; amount_estimate: number | null; status: string }>;
}

function useToken() {
  const { session } = useWorkerSession();
  return session?.token ?? null;
}

export function useUpcomingShifts(days = 14) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-upcoming", token, days],
    enabled: !!token,
    queryFn: async () => (await call<UpcomingShift[]>("worker_mobile_get_upcoming", { _session_token: token, _days: days })) ?? [],
  });
}

export function useMobileOffers() {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-offers", token],
    enabled: !!token,
    queryFn: async () => (await call<MobileOffer[]>("worker_mobile_get_offers", { _session_token: token })) ?? [],
  });
}

export function useMobileAlerts() {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-alerts", token],
    enabled: !!token,
    queryFn: async () => call<MobileAlerts>("worker_mobile_get_alerts", { _session_token: token }),
  });
}

// Every query a shift action changes. "wm-shift" (the one-shift detail behind Check in / On shift /
// Complete) was missing, so after a successful check-in On shift read the cached pre-check-in shift
// (checked_in_at null) and sent the worker straight back to Check in (E2E bug #7).
export const SHIFT_ACTION_QUERY_KEYS = ["wm-upcoming", "wm-offers", "wm-alerts", "worker-mobile-shifts-today", "wm-shift"] as const;

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    for (const k of SHIFT_ACTION_QUERY_KEYS) qc.invalidateQueries({ queryKey: [k] });
  };
}

export function useRespondOffer() {
  const token = useToken();
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (v: { id: string; accept: boolean }) =>
      call<{ status: string }>("worker_mobile_respond_offer", { _session_token: token, _offer_id: v.id, _accept: v.accept }),
    onSuccess: (r) => { invalidate(); toast.success(r.status === "accepted" ? "Shift accepted — it's in your roster" : "Offer declined"); },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

export function useCheckIn() {
  const token = useToken();
  const qc = useQueryClient();
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (shiftId: string) => {
      const pos = await getPosition();
      return call<CheckInResult>("worker_mobile_check_in", { _session_token: token, _shift_id: shiftId, _lat: pos.lat, _lng: pos.lng });
    },
    onSuccess: async (r, shiftId) => {
      invalidate();
      const msg = checkInMessage(r);
      if (msg) toast.error(msg); else toast.success("Checked in");
      // Wait for this shift's re-read (started by invalidate(); cancelRefetch: false joins it instead
      // of restarting it) before the caller moves on to On shift, so that screen opens on the recorded
      // check-in. The mutation stays pending — "Checking in…" — meanwhile.
      await qc.refetchQueries({ queryKey: ["wm-shift", token, shiftId] }, { cancelRefetch: false });
    },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

export interface CompleteResult {
  hours: number; note_id: string; incident_id: string | null; ref: string; schads_level: number | null;
  km: number | null; km_amount: number | null; supports_done: number; supports_total: number;
  coordinator: string | null; coordinators_notified: number;
}

/** Completion from the wizard; the checkout screen shows what came back. */
export function useCompleteShift() {
  const token = useToken();
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (v: { shiftId: string; payload: Record<string, unknown> }) => {
      const pos = await getPosition().catch(() => ({ lat: null, lng: null }));
      return call<CompleteResult>("worker_mobile_complete_shift", {
        _session_token: token, _shift_id: v.shiftId, _lat: pos.lat, _lng: pos.lng, ...v.payload,
      });
    },
    onSuccess: () => invalidate(),
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

/** P03 observation charts: what the phone asks for on this shift, and the last reading of each. */
export interface ObservationChart {
  charts: import("@/lib/observations").ObservationKind[];
  last: Partial<Record<import("@/lib/observations").ObservationKind, Record<string, unknown> & { observed_at: string; this_shift: boolean }>>;
}

export function useObservationChart(shiftId: string | undefined) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-observation-chart", shiftId, token],
    enabled: !!token && !!shiftId,
    queryFn: async () => (await call<ObservationChart>("worker_mobile_observation_chart", { _session_token: token, _shift_id: shiftId })) ?? { charts: [], last: {} },
  });
}

export interface RecordObservationsResult { recorded: number; breaches: Record<string, string[]> }

/** Records the shift's observations; the wizard calls it just before completing the shift. */
export function useRecordObservations() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { shiftId: string; observations: Record<string, unknown>[] }) =>
      call<RecordObservationsResult>("worker_mobile_record_observations", {
        _session_token: token, _shift_id: v.shiftId, _observations: v.observations,
      }),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ["wm-observation-chart", v.shiftId] }),
  });
}

/** Q15: the current approved risk assessments of the shift's client (hazards, controls, ratings). */
export interface ClientRiskAssessment {
  id: string; title: string; assessment_type: string; summary: string | null;
  overall_rating: "low" | "medium" | "high" | "extreme" | null; assessed_on: string; next_review_due: string | null;
  hazards: { hazard: string; category: string; at_risk: string[]; residual_rating: "low" | "medium" | "high" | "extreme";
             controls: string | null; responsible: string | null }[];
}

export function useClientRisks(shiftId: string | undefined) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-client-risks", shiftId, token],
    enabled: !!token && !!shiftId,
    // the card shows its own error; no app-wide toast
    meta: { errorInline: true },
    queryFn: async () => (await call<ClientRiskAssessment[]>("worker_mobile_get_client_risks", { _session_token: token, _shift_id: shiftId })) ?? [],
  });
}

export interface TodayShift {
  id: string; shift_date: string; start_time: string | null; end_time: string | null; notes: string | null; status: string | null;
  client_id: string | null; client_name: string | null; client_address: string | null; service: string | null; funding_tag: string | null;
  client_lat: number | null; client_lng: number | null; radius_m: number | null;
  checked_in_at: string | null; checked_out_at: string | null; worked_hours: number | null; mileage_km: number | null; ref: string;
  /** Where the support happens when it is not the participant's address (suburb and postcode, #182); the home pin is then null. */
  service_place?: string | null;
}

export function useTodayShifts() {
  const token = useToken();
  return useQuery({
    queryKey: ["worker-mobile-shifts-today", token],
    enabled: !!token,
    queryFn: async () => (await call<TodayShift[]>("worker_mobile_get_today_shifts", { _session_token: token })) ?? [],
  });
}

export interface ShiftDetail {
  id: string; shift_date: string; start_time: string | null; end_time: string | null; status: string | null;
  service: string | null; funding_tag: string | null; ref: string; checked_in_at: string | null; checked_out_at: string | null;
  /** Where the support happens when it is not the participant's address (suburb and postcode, #182); client.lat/lng are then null. */
  service_place?: string | null;
  client: { name: string | null; first: string | null; address: string | null; address_short: string | null;
    lat: number | null; lng: number | null; radius_m: number; about: string | null; about_detail: string | null;
    contact_preference?: ContactPreference | null; contact_preference_note?: string | null };
  /** Most serious first; only the alerts staff show to workers (20261223140200). */
  alerts?: ClientAlertItem[];
  tasks: string[]; medications: string[]; km_rate: number; schads_level: number | null; coordinator: string | null;
}

export function useShift(shiftId: string | undefined) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-shift", token, shiftId],
    enabled: !!token && !!shiftId,
    queryFn: () => call<ShiftDetail>("worker_mobile_get_shift", { _session_token: token, _shift_id: shiftId }),
  });
}

/** The telehealth link of one of the session worker's own shifts, or null (P11; the office sets it). */
export function useShiftTelehealth(shiftId: string | undefined) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-telehealth", token, shiftId],
    enabled: !!token && !!shiftId,
    queryFn: () => call<string | null>("worker_mobile_get_telehealth", { _session_token: token, _shift_id: shiftId }),
  });
}

export interface RecentAccept { shift_id: string; shift_date: string; start_time: string | null; end_time: string | null; client_name: string | null; service: string | null }

export function useRecentAccepts() {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-recent-accepts", token],
    enabled: !!token,
    queryFn: async () => (await call<RecentAccept[]>("worker_mobile_get_recent_accepts", { _session_token: token })) ?? [],
  });
}

export interface WorkerBrand { provider_name: string; logo_url: string | null; brand_color: string | null; first_name: string | null }

export function useWorkerBrand() {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-brand", token],
    enabled: !!token,
    staleTime: 10 * 60_000,
    queryFn: () => call<WorkerBrand>("worker_mobile_get_brand", { _session_token: token }),
  });
}

// ── part 2: pay settings, change requests, leave, board, messages, translation ──────────────────
export interface PaySettings {
  voluntary_super_pct: number; voluntary_super_changed_at: string | null; has_bank: boolean; bank_mask: string | null;
  super_fund_name: string | null; hire_date: string | null; employment_type: string | null; pending_changes: string[];
}
export interface MobileLeave { id: string; type: string; status: string; start_date: string; end_date: string; reason: string | null; created_at: string }
export interface MobileThread { id: string; title: string; last_message: string | null; last_at: string; unread: number }
export interface MobileMessage { id: string; mine: boolean; sender_name: string; body: string | null; created_at: string }

export function usePaySettings() {
  const token = useToken();
  return useQuery({ queryKey: ["wm-pay", token], enabled: !!token, queryFn: () => call<PaySettings>("worker_mobile_get_pay_settings", { _session_token: token }) });
}

export function useSetVoluntarySuper() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pct: number) => call<{ pct: number }>("worker_mobile_set_voluntary_super", { _session_token: token, _pct: pct }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["wm-pay"] }); toast.success(r.pct ? `Extra super set to ${r.pct}% from your next pay` : "Extra super turned off from your next pay"); },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

export function useRequestProfileChange() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { section: "bank" | "super"; changes: Record<string, string> }) =>
      call<string>("worker_mobile_request_profile_change", { _session_token: token, _section: v.section, _changes: v.changes }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-pay"] }); toast.success("Sent — your manager approves the change before it’s used for pay"); },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

export function useMobileLeave() {
  const token = useToken();
  return useQuery({ queryKey: ["wm-leave", token], enabled: !!token, queryFn: async () => (await call<MobileLeave[]>("worker_mobile_get_leave", { _session_token: token })) ?? [] });
}

export function useRequestLeave() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { type: string; start: string; end: string; reason: string }) =>
      call<string>("worker_mobile_request_leave", { _session_token: token, _type: v.type, _start: v.start, _end: v.end, _reason: v.reason || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-leave"] }); toast.success("Leave requested — you’ll be told when it’s approved"); },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

export function useThreads() {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-threads", token], enabled: !!token, refetchInterval: 30_000, retry: false, meta: { errorInline: true },
    queryFn: async () => (await call<MobileThread[]>("worker_mobile_get_threads", { _session_token: token })) ?? [],
  });
}

export function useThreadMessages(threadId: string | null) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-messages", token, threadId], enabled: !!token && !!threadId, refetchInterval: 15_000, meta: { errorInline: true },
    queryFn: async () => ((await call<MobileMessage[]>("worker_mobile_get_messages", { _session_token: token, _thread_id: threadId })) ?? []).slice().reverse(),
  });
}

export function useSendMessage() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { threadId: string | null; body: string }) =>
      call<string>("worker_mobile_send_message", { _session_token: token, _thread_id: v.threadId, _body: v.body }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-threads"] }); qc.invalidateQueries({ queryKey: ["wm-messages"] }); },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

/** Translate a note to English (source language auto-detected unless given). */
export function useTranslateNote() {
  const token = useToken();
  return useMutation({
    mutationFn: async (v: { text: string; sourceLanguage?: string }) => {
      const { data, error } = await supabase.functions.invoke("speech-translate", {
        body: { text: v.text, source_language: v.sourceLanguage && v.sourceLanguage !== "en" ? v.sourceLanguage : undefined, worker_session_token: token },
      });
      if (error) throw new Error("Translation isn’t available right now.");
      return data as { translated_text: string; original_language: string; was_translated: boolean };
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Translation isn’t available right now."),
  });
}

// ── forms on a shift (worker_mobile_get_forms / worker_mobile_submit_form) ──
export interface ShiftFormDef { id: string; title: string; description: string | null; kind: string; fields: unknown }
export interface ShiftFormDone { id: string; survey_id: string; title: string; submitted_at: string }
export interface ShiftForms { forms: ShiftFormDef[]; done: ShiftFormDone[] }

/** The organisation's published forms the worker can fill in on this shift, and what they filled on it. */
export function useShiftForms(shiftId: string | undefined) {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-shift-forms", token, shiftId],
    enabled: !!token && !!shiftId,
    queryFn: () => call<ShiftForms>("worker_mobile_get_forms", { _session_token: token, _shift_id: shiftId }),
  });
}

/** File a filled-in form against the shift (and so its client). Errors are left to the caller to word. */
export function useSubmitShiftForm(shiftId: string | undefined) {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { surveyId: string; answers: Record<string, unknown> }) =>
      call<{ id: string }>("worker_mobile_submit_form", { _session_token: token, _shift_id: shiftId, _survey_id: v.surveyId, _answers: v.answers }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wm-shift-forms"] }),
  });
}
