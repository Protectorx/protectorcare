// Participant / family / coordinator phone portals — data. Every call rides the Supabase login;
// the server works out who the viewer is (mportal_* RPCs), so no ids for the viewer are sent.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { rpc } from "@/hooks/use-worker-mobile";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import type { ChangeRequest, PortalNotification, PortalPlan, StatementRow } from "@/lib/portal-plan";
import type { FamilyNomination, PortalAgreement, PortalDocuments } from "@/lib/portal-docs";
import { portalError, type Funding, type PortalContext, type PortalHome, type PortalRequest, type Bucket } from "@/lib/mobile-portal";

export async function mcall<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// Every portal query is keyed by the signed-in person, so on a shared phone or tablet (a participant
// and their family on one device) nothing cached for one login is ever shown to the next.
const useUid = () => useAuth().user?.id ?? null;

export function usePortalContext() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["mp-context", user?.id],
    enabled: !!user,
    queryFn: () => mcall<PortalContext>("mportal_context"),
    staleTime: 60_000,
  });
}

export const usePortalHome = () => useQuery({ queryKey: ["mp-home", useUid()], queryFn: () => mcall<PortalHome>("mportal_home"), refetchInterval: 30_000 });

// The provider's issued Support at Home monthly statements (program manual ch. 17), newest first; each is opened
// through mportal_sah_statement_html, the HTML exactly as issued.
export interface SahPortalStatement {
  id: string; period_month: string; is_final: boolean; contribution_total: number | string; adjustments_total: number | string;
  invoice_number: string | null; invoice_total: number | string | null; invoice_type?: string | null; invoice_status: string | null; invoice_due: string | null;
}
export const usePortalSahStatements = (enabled: boolean) => useQuery({
  queryKey: ["mp-sah-statements", useUid()], queryFn: () => mcall<SahPortalStatement[]>("mportal_sah_statements"), enabled,
});

export interface CareNote { id: string; created_at: string; date: string | null; start: string | null; end: string | null; checked_in_at: string | null; checked_out_at: string | null; service: string | null; worker: string | null; text: string }
export const usePortalNotes = () => useQuery({ queryKey: ["mp-notes", useUid()], queryFn: () => mcall<CareNote[]>("mportal_notes") });

export interface PortalInvoice { id: string; number: string; total: number; status: string; issued: string; approved_at: string | null; service: string | null; date: string | null; lines: number }
export interface PortalBudget {
  funding: Funding; buckets: Bucket[]; invoices: PortalInvoice[];
  plan_managed: { plan_manager: string | null; latest: { number: string; issued: string; decision: string | null } | null } | null;
  ndia: { lines: number; submitted: string | null; statuses: string[] | null } | null;
  charges: Array<{ what: string; date: string; who: string | null; amt: number | null }>;
  activity: Array<{ what: string | null; at: string; amt: number | null; new: boolean }>;
  statement_months: string[]; month: string;
}
export const usePortalBudget = (enabled = true) => useQuery({ queryKey: ["mp-budget", useUid()], enabled, queryFn: () => mcall<PortalBudget>("mportal_budget") });

export interface ThreadMessage { id: string; mine: boolean; sender: string; body: string; at: string }
/** A conversation a subcontractor (provider delivering the participant's support) started with them. */
export interface ProviderThread { thread_id: string; with: string; unread: number; messages: ThreadMessage[] }
export const usePortalMessages = () => useQuery({
  queryKey: ["mp-messages", useUid()], refetchInterval: 5_000,
  queryFn: () => mcall<{ thread_id: string | null; coordinator: string | null; messages: ThreadMessage[]; other_threads?: ProviderThread[] }>("mportal_messages"),
});

export const usePortalPlan = () => useQuery({ queryKey: ["mp-plan", useUid()], queryFn: () => mcall<PortalPlan>("mportal_plan") });
export const useChangeRequests = (enabled = true) => useQuery({ queryKey: ["mp-changes", useUid()], enabled, queryFn: () => mcall<ChangeRequest[]>("mportal_change_requests") });

export interface PortalStatement { month: string; funding: Funding; rows: StatementRow[] }
export const usePortalStatement = (month: string | null, enabled = true) => useQuery({
  queryKey: ["mp-statement", useUid(), month], enabled: enabled && !!month,
  queryFn: () => mcall<PortalStatement>("mportal_statement", { _month: month }),
});

/** A form the provider sent to this participant or family contact (mportal_forms). */
export interface PortalFormOpen { id: string; title: string; description: string | null; fields: unknown; message: string | null; due_on: string | null; sent_at: string }
export interface PortalFormAnswered { id: string; title: string; answered_at: string; fields: unknown; answers: Record<string, unknown> }
export const usePortalForms = (enabled = true) => useQuery({
  queryKey: ["mp-forms", useUid()], enabled,
  queryFn: () => mcall<{ open: PortalFormOpen[]; answered: PortalFormAnswered[] }>("mportal_forms"),
});

export const usePortalDocuments = () => useQuery({ queryKey: ["mp-docs", useUid()], queryFn: () => mcall<PortalDocuments>("mportal_documents") });
export const usePortalAgreement = () => useQuery({ queryKey: ["mp-agreement", useUid()], queryFn: () => mcall<PortalAgreement>("mportal_agreement") });
/** The aged care Statement of Rights: who may acknowledge it in the app, and what is recorded (mportal_rights). */
export interface PortalRightsRecord {
  given_on: string; copy_given: boolean; copy_format: string | null; explained: boolean; explained_how: string | null;
  acknowledgement: string; received_by: string; received_by_name: string | null; relationship: string | null;
  source: "staff" | "portal"; statement_version: string;
}
export interface PortalRights {
  allowed: boolean; applies: boolean; version: string; client_name?: string; provider?: string;
  signer?: { role: "participant" | "nominee"; legal_name?: string; nominee_label?: string } | null;
  can_acknowledge?: boolean; acknowledged_by_me?: boolean; records?: PortalRightsRecord[];
}
export const usePortalRights = () => useQuery({ queryKey: ["mp-rights", useUid()], queryFn: () => mcall<PortalRights>("mportal_rights") });
export const useFamilyNominations = (enabled = true) => useQuery({ queryKey: ["mp-nominations", useUid()], enabled, queryFn: () => mcall<FamilyNomination[]>("mportal_family_nominations") });

/**
 * Call a portal edge function and return its JSON. A non-2xx answer throws with the function's own
 * error code (so portalError can word it) — never a silent empty result.
 */
export async function portalFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let code = "";
    try { code = String((await (error as { context?: Response }).context?.clone().json())?.error ?? ""); } catch { /* no JSON body */ }
    throw new Error(code || error.message || "Something went wrong — try again.");
  }
  return data as T;
}

/** The signed-in person's own notifications (RLS: user_id = auth.uid()). */
export function usePortalNotifications() {
  const uid = useUid();
  return useQuery({
    queryKey: ["mp-inbox", uid], enabled: !!uid, refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("notifications")
        .select("id, title, message, type, is_read, created_at")
        .eq("user_id", uid!).order("created_at", { ascending: false }).limit(50);
      if (error) throw new Error(error.message);
      return (data ?? []) as PortalNotification[];
    },
  });
}

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  const uid = useUid();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      if (ids.length === 0) return;
      const { error } = await supabase.from("notifications").update({ is_read: true }).in("id", ids).eq("user_id", uid!);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mp-inbox"] }),
    onError: (e) => toast.error(portalError(e)),
  });
}

/** A mutation that toasts the friendly error and refreshes the portal's queries. */
export function usePortalAction<A extends Record<string, unknown>, R = unknown>(fn: string, opts?: { onDone?: (r: R, a: A) => void; keys?: string[] }) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: A) => mcall<R>(fn, args),
    onSuccess: (r, a) => {
      (opts?.keys ?? ["mp-home", "mp-budget", "mp-context", "mp-plan", "mp-changes", "mp-docs", "mp-agreement", "mp-nominations", "mc-home", "mc-approvals", "mc-caseload", "mc-case", "mp-messages", "mc-threads", "mc-thread"])
        .forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      opts?.onDone?.(r, a);
    },
    onError: (e) => toast.error(portalError(e)),
  });
}

// ── coordinator ──
export interface CoordHome {
  today: string; window_hours: number;
  stats: { participants: number; shifts_today: number; open_items: number };
  requests: PortalRequest[];
  attention: Array<{ kind: string; title: string; sub: string; tag: string; accent: boolean; client_id?: string }>;
  today_rows: Array<{ id: string; client: string; worker: string | null; service: string; start: string | null; end: string | null; status: string; checked_in: boolean; notice_hours: number }>;
}
export const useCoordHome = () => useQuery({ queryKey: ["mc-home", useUid()], queryFn: () => mcall<CoordHome>("mportal_coord_home"), refetchInterval: 30_000 });

export interface CaseRow { id: string; name: string; segment: string | null; funding: string; next_date: string | null; next_start: string | null; next_worker: string | null; plan_end: string | null; onboarding: boolean; has_update: boolean }
export const useCaseload = () => useQuery({ queryKey: ["mc-caseload", useUid()], queryFn: () => mcall<CaseRow[]>("mportal_coord_caseload") });

export interface CaseDetail {
  id: string; name: string; segment: string | null; funding: string; age: number | null; disability: string | null; number: string | null; city: string | null;
  update: { note_id: string; date: string | null; service: string; worker: string | null; text: string } | null;
  notes: Array<{ id: string; text: string; at: string; type: string; mine: boolean }>;
  documents: Array<{ id: string; name: string; path: string; at: string; by: string | null; type: string | null }>;
}
export const useCase = (id: string | undefined) => useQuery({ queryKey: ["mc-case", useUid(), id], enabled: !!id, queryFn: () => mcall<CaseDetail>("mportal_coord_case", { _client_id: id }) });

export interface ReviewItem { shift_id: string; note_id: string; client: string; client_id: string; service: string; date: string; start: string | null; end: string | null; worker: string | null; worked_hours: number | null; km: number | null; route: string | null; invoice: string | null; claim: boolean }
export interface CoordApprovals {
  reviews: ReviewItem[];
  requests: PortalRequest[];
  invoices: Array<{ id: string; number: string; client: string; total: number; notes: string | null }>;
  leave: Array<{ id: string; worker: string; type: string; start: string; end: string; reason: string | null }>;
  done: Array<{ kind: string; title: string; sub: string; tag: string; at: string }>;
}
export const useCoordApprovals = () => useQuery({ queryKey: ["mc-approvals", useUid()], queryFn: () => mcall<CoordApprovals>("mportal_coord_approvals"), refetchInterval: 60_000 });

export interface CoordThread { id: string; title: string | null; name: string; role: string; last: string | null; at: string; unread: number }
export const useCoordThreads = () => useQuery({ queryKey: ["mc-threads", useUid()], queryFn: () => mcall<CoordThread[]>("mportal_coord_threads"), refetchInterval: 15_000 });
export const useCoordThread = (id: string | null) => useQuery({
  queryKey: ["mc-thread", useUid(), id], enabled: !!id, refetchInterval: 5_000,
  queryFn: () => mcall<{ thread_id: string; messages: ThreadMessage[] }>("mportal_coord_thread", { _thread_id: id }),
});
