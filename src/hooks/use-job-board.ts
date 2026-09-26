// Job board (cross-servicing between PRTCAS subcontractors) — client side of
// supabase/migrations/20260925100000_job_board.sql. Every read and write goes through the
// SECURITY DEFINER functions there; the tables themselves are not writable from the client.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";

export type Frequency = "one_off" | "weekly" | "fortnightly" | "monthly";

export const FREQUENCY_LABEL: Record<Frequency, string> = {
  one_off: "One-off",
  weekly: "Weekly",
  fortnightly: "Fortnightly",
  monthly: "Monthly",
};

export const SOURCE_LABEL: Record<string, string> = {
  client_request: "Client request",
  family_request: "Family request",
  provider_cannot_deliver: "Provider can’t deliver",
  coordinator: "Raised by coordinator",
  staff: "Raised by PRTCAS",
};

export interface JobOffer {
  offer_id: string;
  listing_id: string;
  offer_status: "offered" | "accepted" | "declined" | "withdrawn" | "expired";
  listing_status: string;
  service_summary: string;
  service_type: string | null;
  frequency: Frequency | null;
  hours_per_visit: number | null;
  starts_on: string | null;
  suburb: string | null;
  funding_note: string | null;
  details: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  respond_by: string | null;
  others_notified: number;
  participant_name: string | null;   // null until accepted
  offered_at: string;
}

export interface JobListing {
  id: string;
  participant_id: string;
  participant_name: string;
  source: string;
  service_summary: string;
  frequency: Frequency | null;
  hours_per_visit: number | null;
  starts_on: string | null;
  suburb: string | null;
  funding_note: string | null;
  details: string | null;
  status: "pending_approval" | "open" | "filled" | "rejected" | "withdrawn";
  raised_at: string;
  raised_by_name: string | null;
  decided_at: string | null;
  decision_notes: string | null;
  respond_by: string | null;
  offers: number;
  filled_by: string | null;
}

export interface RaiseListingInput {
  participantId: string;
  serviceSummary: string;
  frequency: Frequency | null;
  hoursPerVisit: number | null;
  startsOn: string | null;
  fundingNote?: string | null;
  details?: string | null;
}

/** "Garden maintenance · fortnightly · 2 h · Northmead" */
export function listingLine(l: { frequency: Frequency | null; hours_per_visit: number | null; suburb: string | null }) {
  return [
    l.frequency ? FREQUENCY_LABEL[l.frequency] : null,
    l.hours_per_visit != null ? `${Number(l.hours_per_visit)} h` : null,
    l.suburb,
  ].filter(Boolean).join(" · ");
}

export const fmtDay = (iso: string | null) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : "—";

// Server errors are stable codes; say what they mean.
const ERRORS: Record<string, string> = {
  not_authorised: "You can’t act on this listing.",
  not_coordinator: "Only the participant’s support coordinator can decide this listing.",
  consent_required: "Confirm the participant consented before approving.",
  reason_required: "Give a reason for declining the listing.",
  already_decided: "This listing has already been decided.",
  offer_closed: "This offer is no longer open — another subcontractor may have accepted it.",
  listing_closed: "This listing is no longer open.",
  offer_expired: "The response window for this offer has passed.",
  subcontractor_not_active: "Your subcontractor agreement isn’t active, so you can’t take on new clients.",
  read_only: "Read-only access — changes are disabled.",
  not_a_service_request: "Only service and extra-hours requests can go to the job board.",
  request_has_no_client: "This request isn’t linked to a client.",
  request_closed: "This request has already been closed.",
  already_listed: "This request is already on the job board.",
};
export const jobBoardError = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  return ERRORS[msg] ?? msg;
};

export function useMyJobOffers(enabled = true) {
  return useQuery({
    queryKey: ["job-offers"],
    enabled,
    queryFn: async (): Promise<JobOffer[]> => {
      const { data, error } = await dbRpc<JobOffer[]>("get_my_job_offers");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
}

export function useJobApprovals(enabled = true) {
  return useQuery({
    queryKey: ["job-approvals"],
    enabled,
    queryFn: async (): Promise<JobListing[]> => {
      const { data, error } = await dbRpc<JobListing[]>("get_job_board_approvals");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
}

export function useRespondOffer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ offerId, accept }: { offerId: string; accept: boolean }) => {
      const { error } = await dbRpc("respond_job_offer", { _offer_id: offerId, _accept: accept });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_, v) => {
      qc.invalidateQueries({ queryKey: ["job-offers"] });
      qc.invalidateQueries({ queryKey: ["sub-mirror-clients"] });
      qc.invalidateQueries({ queryKey: ["sub-client-scopes"] });
      toast.success(v.accept
        ? "Accepted — client added to My clients; visits will convert to invoice lines"
        : "Declined — the offer stays open to the other available subcontractors");
    },
    onError: (e) => toast.error(jobBoardError(e)),
  });
}

export function useDecideListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { listingId: string; approve: boolean; consentConfirmed: boolean; notes: string | null }) => {
      const { data, error } = await dbRpc<{ status: string; offers: number }>("decide_job_listing", {
        _listing_id: v.listingId, _approve: v.approve, _consent_confirmed: v.consentConfirmed, _notes: v.notes,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: (res, v) => {
      qc.invalidateQueries({ queryKey: ["job-approvals"] });
      toast.success(v.approve
        ? `Approved — listed on the job board; ${res?.offers ?? 0} eligible subcontractor${res?.offers === 1 ? "" : "s"} notified`
        : "Declined — reason recorded on the listing");
    },
    onError: (e) => toast.error(jobBoardError(e)),
  });
}

export function useRaiseListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: RaiseListingInput) => {
      const { error } = await dbRpc<string>("raise_job_listing", {
        _participant_id: v.participantId,
        _service_summary: v.serviceSummary,
        _frequency: v.frequency,
        _hours_per_visit: v.hoursPerVisit,
        _starts_on: v.startsOn,
        _funding_note: v.fundingNote ?? null,
        _details: v.details ?? null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job-approvals"] });
      toast.success("Listing raised — it reaches the job board once the support coordinator approves it");
    },
    onError: (e) => toast.error(jobBoardError(e)),
  });
}

/** Prefill for turning a client/family portal request into a listing. */
export function listingDraftFromRequest(r: { request_type: string; payload: Record<string, unknown> | null; message: string | null }) {
  const p = r.payload ?? {};
  const hours = Number(p.hours);
  if (r.request_type === "additional_hours") {
    return { serviceSummary: Number.isFinite(hours) && hours > 0 ? `Extra ${hours} h/week of support` : "Extra hours of support", hoursPerVisit: null as number | null, frequency: "weekly" as Frequency };
  }
  const service = typeof p.service === "string" ? p.service.trim() : "";
  return { serviceSummary: (service || r.message?.trim() || "Service request").slice(0, 200), hoursPerVisit: Number.isFinite(hours) && hours > 0 && hours <= 24 ? hours : null, frequency: null as Frequency | null };
}

export function useConvertRequestToListing() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { requestId: string; serviceSummary: string; frequency: Frequency | null; hoursPerVisit: number | null; startsOn: string | null; details: string | null }) => {
      const { error } = await dbRpc<string>("convert_portal_request_to_listing", {
        _request_id: v.requestId, _service_summary: v.serviceSummary, _frequency: v.frequency,
        _hours_per_visit: v.hoursPerVisit, _starts_on: v.startsOn, _details: v.details,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portal_requests"] });
      qc.invalidateQueries({ queryKey: ["job-approvals"] });
      toast.success("Sent to the job board — the support coordinator approves it before any subcontractor sees it");
    },
    onError: (e) => toast.error(jobBoardError(e)),
  });
}
