// Worker mobile app data — every call carries the PIN session token.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { checkInMessage, getPosition, workerMobileError, type CheckInResult } from "@/lib/worker-mobile";

// These functions post-date the generated Supabase types.
const rpc = supabase.rpc as unknown as <T>(fn: string, args: Record<string, unknown>) => Promise<{ data: T | null; error: { message: string } | null }>;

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

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["wm-upcoming", "wm-offers", "wm-alerts", "worker-mobile-shifts-today"]) qc.invalidateQueries({ queryKey: [k] });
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
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (shiftId: string) => {
      const pos = await getPosition();
      return call<CheckInResult>("worker_mobile_check_in", { _session_token: token, _shift_id: shiftId, _lat: pos.lat, _lng: pos.lng });
    },
    onSuccess: (r) => {
      invalidate();
      const msg = checkInMessage(r);
      if (msg) toast.error(msg); else toast.success("Checked in");
    },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}

export function useCompleteShift() {
  const token = useToken();
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (v: { shiftId: string; payload: Record<string, unknown> }) => {
      const pos = await getPosition();
      return call<{ hours: number; incident_id: string | null }>("worker_mobile_complete_shift", {
        _session_token: token, _shift_id: v.shiftId, _lat: pos.lat, _lng: pos.lng, ...v.payload,
      });
    },
    onSuccess: (r) => {
      invalidate();
      toast.success(`Shift complete — ${r.hours} h recorded${r.incident_id ? ". Your incident report was sent to your coordinator" : ""}`);
    },
    onError: (e) => toast.error(workerMobileError(e)),
  });
}
