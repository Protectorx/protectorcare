import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { helpdeskError, raisedMessage, type HelpdeskQueue, type HelpdeskTicket, type MyTickets, type RaiseResult } from "@/lib/helpdesk";

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

const KEYS = ["helpdesk_queue", "helpdesk_ticket", "helpdesk_mine"];

function useInvalidate() {
  const qc = useQueryClient();
  return () => KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

// ── requester side ────────────────────────────────────────────────────────────────────────────
export function useMyTickets() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["helpdesk_mine", user?.id],
    enabled: !!user,
    queryFn: () => call<MyTickets>("helpdesk_my_tickets"),
    refetchInterval: 30_000,
  });
}

export function useRaiseTicket(onDone?: (r: RaiseResult) => void) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: { subject: string; description: string; category: string; priority?: string }) =>
      call<RaiseResult>("helpdesk_raise", {
        _subject: a.subject, _description: a.description || null, _category: a.category, _priority: a.priority ?? "medium",
      }),
    onSuccess: (r) => { invalidate(); toast.success(raisedMessage(r)); onDone?.(r); },
    onError: (e: Error) => toast.error(helpdeskError(e.message)),
  });
}

export function useReplyTicket() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: { ticketId: string; body: string }) =>
      call<{ ok: boolean; reopened: boolean }>("helpdesk_reply", { _ticket_id: a.ticketId, _body: a.body }),
    onSuccess: (r) => { invalidate(); toast.success(r.reopened ? "Reply sent — the request is open again." : "Reply sent."); },
    onError: (e: Error) => toast.error(helpdeskError(e.message)),
  });
}

// ── staff side ────────────────────────────────────────────────────────────────────────────────
export function useHelpdeskQueue(status: string, mine: boolean) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["helpdesk_queue", tenantId, status, mine],
    enabled: !!tenantId,
    meta: { errorInline: true },
    queryFn: () => call<HelpdeskQueue>("helpdesk_queue", { _status: status, _mine: mine }),
    refetchInterval: 30_000,
  });
}

export function useHelpdeskTicket(id: string | null) {
  return useQuery({
    queryKey: ["helpdesk_ticket", id],
    enabled: !!id,
    meta: { errorInline: true },
    queryFn: () => call<HelpdeskTicket>("helpdesk_ticket", { _ticket_id: id }),
  });
}

export function useHelpdeskAgents(enabled: boolean) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["helpdesk_agents", tenantId],
    enabled: enabled && !!tenantId,
    queryFn: () => call<Array<{ user_id: string; name: string }>>("helpdesk_agents"),
    staleTime: 60_000,
  });
}

export function useUpdateTicket() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: { ticketId: string; status?: string; priority?: string; assignedTo?: string | null; unassign?: boolean; category?: string }) =>
      call<HelpdeskTicket>("helpdesk_update", {
        _ticket_id: a.ticketId, _status: a.status ?? null, _priority: a.priority ?? null,
        _assigned_to: a.assignedTo ?? null, _unassign: a.unassign ?? false, _category: a.category ?? null,
      }),
    onSuccess: () => { invalidate(); toast.success("Request updated."); },
    onError: (e: Error) => toast.error(helpdeskError(e.message)),
  });
}

export function usePostTicket() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: { ticketId: string; body: string; internal: boolean }) =>
      call<{ ok: boolean; requester_notified: boolean; requester_can_see: boolean }>("helpdesk_post", {
        _ticket_id: a.ticketId, _body: a.body, _internal: a.internal,
      }),
    onSuccess: (r, a) => {
      invalidate();
      if (a.internal) toast.success("Internal note added — the requester can't see it.");
      else if (r.requester_notified) toast.success("Reply sent — the requester has been notified.");
      else toast.warning("Reply saved, but the requester has no login to see it. Contact them directly.");
    },
    onError: (e: Error) => toast.error(helpdeskError(e.message)),
  });
}

export function useLogTicket(onDone?: () => void) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (a: {
      subject: string; description: string; category: string; priority: string; kind: string;
      employeeId?: string | null; clientId?: string | null; familyUserId?: string | null; channel: string;
    }) => call<{ id: string; ref: string; requester_can_see: boolean }>("helpdesk_log", {
      _subject: a.subject, _description: a.description || null, _category: a.category, _priority: a.priority,
      _requester_kind: a.kind, _employee_id: a.employeeId ?? null, _client_id: a.clientId ?? null,
      _family_user_id: a.familyUserId ?? null, _channel: a.channel,
    }),
    onSuccess: (r) => {
      invalidate();
      toast.success(r.requester_can_see ? `Logged ${r.ref} — they can follow it in their portal.` : `Logged ${r.ref} — they have no login, so keep them updated directly.`);
      onDone?.();
    },
    onError: (e: Error) => toast.error(helpdeskError(e.message)),
  });
}

export function useHelpdeskRequesters(kind: string, q: string, enabled: boolean) {
  return useQuery({
    queryKey: ["helpdesk_requesters", kind, q],
    enabled: enabled && kind !== "staff",
    queryFn: () => call<Array<{ id: string; name: string; client_name?: string | null; has_login: boolean }>>("helpdesk_requesters", { _kind: kind, _q: q || null }),
  });
}

// ── worker support without the Helpdesk module (admins / managers) ───────────────────────────
export interface SupportRequestsData {
  helpdesk_enabled: boolean;
  counts: { active: number; resolved: number };
  requests: Array<HelpdeskTicket & { routed_to: "helpdesk" | "managers" }>;
}

export function useSupportRequests(status: "active" | "resolved" | "all") {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["support_requests", tenantId, status],
    enabled: !!tenantId,
    meta: { errorInline: true },
    queryFn: () => call<SupportRequestsData>("support_requests", { _status: status }),
    refetchInterval: 30_000,
  });
}

export function useRespondSupportRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { ticketId: string; body?: string; resolve?: boolean }) =>
      call<{ ok: boolean; resolved: boolean; worker_notified: boolean }>("support_request_respond", {
        _ticket_id: a.ticketId, _body: a.body?.trim() || null, _resolve: a.resolve ?? false,
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["support_requests"] });
      const done = r.resolved ? "Marked resolved" : "Reply sent";
      if (r.worker_notified) toast.success(`${done} — the worker has been notified.`);
      else toast.warning(`${done}, but the worker no longer has access to see it. Contact them directly.`);
    },
    onError: (e: Error) => toast.error(helpdeskError(e.message)),
  });
}
