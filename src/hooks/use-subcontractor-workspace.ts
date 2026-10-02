// Data for the subcontractor workspace (Desktop design → Subcontractor role).
//
// A PRTCAS-approved subcontractor runs its own tenant. Each participant engaged to it appears
// there as a MIRROR client (clients.source_participant_id → the participant in the PRTCAS tenant;
// kept in sync by tg_sync_mirror_engagement / tg_sync_mirror_allocation). Shifts are ordinary
// client_shifts in the subcontractor's tenant; completing one stages a draft line on that month's
// invoice to PRTCAS (tg_stage_subcontractor_claim). Only geofence-verified visits are billable; the
// subcontractor submits the invoice, PRTCAS reviews it, claims the payer, retains 18% and remits the
// rest. Everything here is tenant-scoped by RLS or by the SECURITY DEFINER RPCs in
// 20260928140000_subcontractor_design.sql — a subcontractor only ever reads its own clients.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";

export interface MirrorClient {
  id: string;
  name: string;
  status: string | null;
  segment: string | null;
  suburb: string | null;
  /** The participant in the PRTCAS tenant this mirror stands for (job-board listings use it). */
  source_participant_id: string;
  /** PRTCAS has pinned the service location — without it no check-in can be geofence-verified. */
  has_location: boolean;
}

export interface SubShift {
  id: string;
  client_id: string;
  employee_id: string | null;
  shift_date: string;
  start_time: string | null;
  end_time: string | null;
  status: string;
  service_type: string | null;
  ndis_support_item_number: string | null;
  segment: string | null;
  is_recurring: boolean | null;
  recurrence_pattern: string | null;
}

export interface SubWorker {
  id: string;
  full_name: string;
  position: string | null;
  /** Screening state recorded from an NDISWSD verification; only `cleared` + unexpired may be rostered. */
  screening: "current" | "expired" | "pending" | "none";
  screening_expiry: string | null;
  check_number: string | null;
  user_id: string | null;
}

export const todayIso = () => new Date().toISOString().slice(0, 10);

export function isBookable(c: MirrorClient): boolean {
  return (c.status ?? "active") === "active";
}

/** Hours between two HH:MM[:SS] times, crossing midnight when end < start. */
export function shiftHours(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
  let d = toMin(end) - toMin(start);
  if (d < 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

/** The service a client's agreement covers, read from their most recent shift that carries one. */
export function agreedService(shifts: SubShift[], clientId: string) {
  const s = shifts
    .filter((x) => x.client_id === clientId && (x.service_type || x.ndis_support_item_number))
    .sort((a, b) => b.shift_date.localeCompare(a.shift_date))[0];
  return s
    ? { service_type: s.service_type, ndis_support_item_number: s.ndis_support_item_number, hours: shiftHours(s.start_time, s.end_time) }
    : null;
}

export function useMirrorClients(enabled = true) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-mirror-clients", tenant?.id],
    enabled: enabled && !!tenant,
    queryFn: async (): Promise<MirrorClient[]> => {
      const { data, error } = await dbUntyped
        .from("clients")
        .select("id, name, status, segment, city, source_participant_id, latitude, longitude")
        .eq("tenant_id", tenant!.id)
        .not("source_participant_id", "is", null)
        .is("deleted_at", null)
        .order("name");
      if (error) throw error;
      return (data ?? []).map((c: { id: string; name: string; status: string | null; segment: string | null; city: string | null; source_participant_id: string; latitude: number | null; longitude: number | null }) => ({
        id: c.id, name: c.name, status: c.status, segment: c.segment, suburb: c.city, source_participant_id: c.source_participant_id,
        has_location: c.latitude != null && c.longitude != null,
      }));
    },
  });
}

/** Shifts for mirror clients: the last 60 days (attendance + billing) and everything upcoming. */
export function useSubShifts(clientIds: string[], enabled = true) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-shifts", tenant?.id, clientIds],
    enabled: enabled && !!tenant && clientIds.length > 0,
    queryFn: async (): Promise<SubShift[]> => {
      const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
      const { data, error } = await dbUntyped
        .from("client_shifts")
        .select("id, client_id, employee_id, shift_date, start_time, end_time, status, service_type, ndis_support_item_number, segment, is_recurring, recurrence_pattern")
        .eq("tenant_id", tenant!.id)
        .in("client_id", clientIds)
        .gte("shift_date", since)
        .order("shift_date", { ascending: false })
        .limit(500);
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useSubWorkers(enabled = true) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-workers", tenant?.id],
    enabled: enabled && !!tenant,
    queryFn: async (): Promise<SubWorker[]> => {
      const [emp, scr] = await Promise.all([
        dbUntyped.from("employees").select("id, full_name, position, user_id")
          .eq("tenant_id", tenant!.id).eq("is_active", true).is("deleted_at", null).order("full_name"),
        dbUntyped.from("screening_records").select("employee_id, state, expiry_date, check_number").eq("tenant_id", tenant!.id),
      ]);
      if (emp.error) throw emp.error;
      if (scr.error) throw scr.error;
      const byEmp = new Map<string, { state: string; expiry_date: string | null; check_number: string | null }>(
        (scr.data ?? []).map((r: { employee_id: string; state: string; expiry_date: string | null; check_number: string | null }) => [r.employee_id, r]),
      );
      const today = todayIso();
      return (emp.data ?? []).map((e: { id: string; full_name: string; position: string | null; user_id: string | null }) => {
        const r = byEmp.get(e.id);
        const screening: SubWorker["screening"] = !r
          ? "none"
          : r.state === "cleared"
            ? (r.expiry_date && r.expiry_date < today ? "expired" : "current")
            : "pending";
        return { id: e.id, full_name: e.full_name, position: e.position, screening, screening_expiry: r?.expiry_date ?? null, check_number: r?.check_number ?? null, user_id: e.user_id };
      });
    },
  });
}

export interface MyProviderEntity {
  entity_id: string;
  entity_type: string;
  legal_name: string;
  trading_name: string | null;
  member_role: string;
}

/** The provider (subcontractor) entity the caller owns or administers. */
export function useMyProviderEntity() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sidebar_my_entities", user?.id, "provider"],
    enabled: !!user,
    queryFn: async (): Promise<MyProviderEntity | null> => {
      const { data, error } = await dbRpc<MyProviderEntity[]>("get_my_entities");
      if (error) throw error;
      return (data ?? []).find((e) => e.entity_type === "provider" && e.member_role !== "field_worker") ?? null;
    },
  });
}

export type DocHealth = { label: string; tone: "accent" | "neutral" | "outline"; daysLeft: number | null };

/** Compliance-document state for the PRTCAS agreement; reminders fire at 90 / 30 / 7 days. */
export function docHealth(doc: { status: string; expires_at: string | null; file_path: string | null } | undefined, today = todayIso()): DocHealth {
  if (!doc || !doc.file_path) return { label: "Missing", tone: "accent", daysLeft: null };
  const daysLeft = doc.expires_at
    ? Math.round((Date.parse(`${doc.expires_at}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)
    : null;
  if (daysLeft != null && daysLeft < 0) return { label: "Expired — cannot deliver", tone: "accent", daysLeft };
  if (doc.status === "rejected") return { label: "Rejected — re-upload", tone: "accent", daysLeft };
  if (doc.status !== "verified") return { label: "Awaiting PRTCAS verification", tone: "outline", daysLeft };
  if (daysLeft != null && daysLeft <= 90) return { label: `${daysLeft} days — renew soon`, tone: "accent", daysLeft };
  return { label: "Current", tone: "neutral", daysLeft };
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** Server errors → the sentence a subcontractor sees. */
export function subError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e ?? "");
  if (m.includes("no_verified_visits")) return "Nothing to submit — none of these visits has a geofence-verified check-in yet.";
  if (m.includes("already_submitted")) return "This invoice was already submitted to PRTCAS.";
  if (m.includes("not_authorised")) return "Only your organisation’s owners and managers can do this.";
  if (m.includes("subcontractor_not_active")) return "Your subcontractor agreement isn’t active — contact PRTCAS.";
  if (m.includes("invalid_file_path")) return "The document couldn’t be attached — please try again.";
  if (m.includes("empty_message")) return "Write a message first.";
  if (m.includes("message_too_long")) return "That message is too long (4,000 characters at most).";
  if (m.includes("not_a_participant")) return "You’re not part of that conversation.";
  if (m.includes("read_only")) return "Read-only access — changes aren’t allowed.";
  if (m.includes("client_has_no_login")) return "That client doesn’t have a portal login yet, so they can’t receive messages.";
  if (m.includes("client_portal_suspended")) return "That client’s portal access is suspended, so they can’t receive messages.";
  if (m.includes("worker_has_no_login")) return "That worker hasn’t signed in to the worker app yet, so they can’t receive messages.";
  return "Something went wrong — please try again.";
}

// ── Invoices to PRTCAS ───────────────────────────────────────────────────────────────────────────
export interface SubInvoice {
  id: string;
  invoice_number: string;
  period_month: string;          // first of the service month
  status: "draft" | "submitted";
  lines: number;
  billable_lines: number;        // draft: geofence-verified; submitted: not rejected
  unverified_lines: number;
  in_review: number;
  authorised: number;
  rejected: number;
  paid_lines: number;
  value: number | null;
  retained: number | null;
  receive: number | null;
  value_is_estimate: boolean;
  unpriced_lines: number;
  submitted_at: string | null;
  paid_at: string | null;
  paid_amount: number | null;
}

export type TagToneName = "accent" | "neutral" | "outline";

// Fixed abbreviations: en-AU "short" months vary by engine ("Jul" vs "July").
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Invoice state in the design's words ("Draft — auto-built", "Submitted to PRTCAS", "Paid 31 Jul"). */
export function invoiceState(i: SubInvoice): { label: string; tone: TagToneName; canSubmit: boolean } {
  if (i.status === "draft") {
    if (i.billable_lines > 0) return { label: "Draft — auto-built", tone: "outline", canSubmit: true };
    return { label: i.lines > 0 ? "Held — no verified check-in" : "Draft — no visits yet", tone: "outline", canSubmit: false };
  }
  if (i.billable_lines === 0) return { label: "Rejected by PRTCAS", tone: "accent", canSubmit: false };
  if (i.paid_at) {
    const d = new Date(i.paid_at);
    return { label: `Paid ${d.getDate()} ${MON[d.getMonth()]}`, tone: "neutral", canSubmit: false };
  }
  if (i.in_review > 0) return { label: "Submitted to PRTCAS", tone: "outline", canSubmit: false };
  return { label: "Approved — remittance pending", tone: "outline", canSubmit: false };
}

/** "INV-SC-118 · Aug (draft from shifts)" */
export function invoiceTitle(i: SubInvoice): string {
  const m = Number(i.period_month.split("-")[1]);
  return `${i.invoice_number} · ${MON[m - 1]}${i.status === "draft" ? " (draft from shifts)" : ""}`;
}

export function useSubInvoices(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sub-invoices", user?.id],
    enabled: enabled && !!user,
    queryFn: async () => (await rpc<SubInvoice[]>("get_my_subcontractor_invoices")) ?? [],
  });
}

export function useSubmitSubInvoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => rpc<{ invoice_number: string; lines: number; held: number; receive: number | null }>("submit_subcontractor_invoice", { _invoice_id: id }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["sub-invoices"] });
      qc.invalidateQueries({ queryKey: ["sub-visits"] });
      const amount = r.receive != null ? new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(r.receive) : "the balance";
      toast.success(`Submitted — PRTCAS reviews, claims the payer, and remits ${amount} to your bank${r.held ? ` · ${r.held} unverified visit${r.held === 1 ? "" : "s"} held back` : ""}`);
    },
    onError: (e) => toast.error(subError(e)),
  });
}

// ── Visits: attendance, geofence and invoice line per shift ─────────────────────────────────────
export interface SubVisit {
  shift_id: string;
  checked_in_at: string | null;
  checked_out_at: string | null;
  geofence: "verified" | "outside" | "no_location" | "no_check_in" | null;
  claim_status: string | null;
  invoice_number: string | null;
  invoice_status: "draft" | "submitted" | null;
  amount: number | null;
  amount_is_estimate: boolean | null;
}

export function useSubVisits() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sub-visits", user?.id],
    enabled: !!user,
    queryFn: async () => (await rpc<SubVisit[]>("get_my_subcontractor_visits")) ?? [],
  });
}

export const GEOFENCE_LABEL: Record<NonNullable<SubVisit["geofence"]>, { label: string; tone: TagToneName }> = {
  verified: { label: "Verified", tone: "neutral" },
  outside: { label: "Outside geofence", tone: "accent" },
  no_location: { label: "Not verifiable", tone: "outline" },
  no_check_in: { label: "No check-in", tone: "accent" },
};

/** The "Invoice line" cell: "$162.00 → INV-SC-118", "(paid)", "Will bill on completion"… */
export function invoiceLine(shiftStatus: string, v: SubVisit | undefined, paid: boolean, fmt: (n: number | null) => string): string {
  if (shiftStatus === "cancelled") return "—";
  if (shiftStatus !== "completed") return shiftStatus === "scheduled" ? "Will bill on completion" : "Pending visit";
  if (!v || !v.claim_status) return "Not billed through PRTCAS";
  if (v.claim_status === "rejected") return `Rejected by PRTCAS${v.invoice_number ? ` · ${v.invoice_number}` : ""}`;
  if (v.claim_status === "draft" && v.geofence !== "verified") return "Not billable — no geofence-verified check-in";
  const amount = v.amount != null ? fmt(v.amount) : "Unpriced";
  return `${amount} → ${v.invoice_number ?? "invoice"}${paid ? " (paid)" : ""}`;
}

export interface SubPayee { entity_name: string | null; account_name: string | null; bsb: string | null; account_last4: string | null }

export function useSubPayee() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sub-payee", user?.id],
    enabled: !!user,
    queryFn: async () => ((await rpc<SubPayee[]>("get_my_subcontractor_payee")) ?? [])[0] ?? null,
  });
}

// ── Onboard client ───────────────────────────────────────────────────────────────────────────────
export type Funding = "ndis" | "hcp" | "sah" | "chsp" | "other";
export const FUNDING_LABEL: Record<Funding, string> = {
  ndis: "NDIS", hcp: "Home Care Package", sah: "Support at Home", chsp: "CHSP", other: "Other",
};

export interface SubOnboardingRequest {
  id: string;
  entity_id: string;
  client_name: string;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  address: string | null;
  funding: Funding;
  funding_detail: string | null;
  service: string;
  schedule: string | null;
  document_path: string | null;
  notes: string | null;
  status: "submitted" | "activated" | "declined" | "withdrawn";
  client_id: string | null;
  decision_notes: string | null;
  created_at: string;
}

const REQ_COLS = "id, entity_id, client_name, email, phone, date_of_birth, address, funding, funding_detail, service, schedule, document_path, notes, status, client_id, decision_notes, created_at";

/** RLS scopes this: the subcontractor sees its own requests; PRTCAS managers see those sent to them. */
export function useSubOnboardingRequests(scope: "mine" | "prtcas") {
  const { user, tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-onboarding", scope, user?.id],
    enabled: !!user,
    queryFn: async (): Promise<SubOnboardingRequest[]> => {
      let q = dbUntyped.from("sub_client_onboarding_requests").select(REQ_COLS).order("created_at", { ascending: false }).limit(200);
      if (scope === "prtcas") q = q.eq("tenant_id", tenant?.id ?? "").eq("status", "submitted");
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return (data ?? []) as SubOnboardingRequest[];
    },
  });
}

export interface OnboardDraft {
  name: string; funding: Funding | ""; fundingDetail: string; service: string; schedule: string;
  email: string; phone: string; dob: string; address: string; notes: string;
}

export function onboardProblems(d: OnboardDraft): string[] {
  const p: string[] = [];
  if (d.name.trim().length < 2) p.push("Enter the client’s name.");
  if (!d.funding) p.push("Choose how the service is funded.");
  if (d.service.trim().length < 2) p.push("Describe the service you’ll deliver.");
  if (d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email.trim())) p.push("The email address doesn’t look right.");
  return p;
}

export function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-100) || "document";
}

export function useSubmitSubOnboarding(entityId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ draft, file }: { draft: OnboardDraft; file: File | null }) => {
      if (!entityId) throw new Error("not_authorised");
      // The request id keys the storage folder ({entity}/{request}/file), so the file goes up first.
      const requestId = crypto.randomUUID();
      let path: string | null = null;
      if (file) {
        path = `${entityId}/${requestId}/${safeName(file.name)}`;
        const { error } = await supabase.storage.from("sub-onboarding").upload(path, file, { upsert: false, contentType: file.type || undefined });
        if (error) throw new Error(error.message);
      }
      return rpc<string>("submit_sub_client_onboarding", {
        _client_name: draft.name.trim(), _funding: draft.funding, _service: draft.service.trim(),
        _schedule: draft.schedule || null, _funding_detail: draft.fundingDetail || null,
        _email: draft.email || null, _phone: draft.phone || null, _date_of_birth: draft.dob || null,
        _address: draft.address || null, _document_path: path, _notes: draft.notes || null, _request_id: requestId,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sub-onboarding"] });
      toast.success("Sent to PRTCAS — they verify funding and activate; the client then appears in My clients");
    },
    onError: (e) => toast.error(subError(e)),
  });
}

export function useWithdrawSubOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => rpc<void>("withdraw_sub_client_onboarding", { _request_id: id }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sub-onboarding"] }); toast.success("Request withdrawn"); },
    onError: (e) => toast.error(subError(e)),
  });
}

export async function openOnboardingDocument(path: string) {
  const { data, error } = await supabase.storage.from("sub-onboarding").createSignedUrl(path, 300);
  if (error || !data?.signedUrl) { toast.error("Couldn’t open the document"); return; }
  window.open(data.signedUrl, "_blank", "noopener");
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────
export interface SubThread {
  id: string;
  from_name: string;
  from_kind: "prtcas" | "client" | "worker" | "team";
  last_message: string | null;
  last_at: string;
  unread: number;
  awaiting_reply: boolean;
}

export interface SubMessage { id: string; mine: boolean; sender_name: string; body: string | null; created_at: string }

/** "PRTCAS operations", "Margaret Hale (client)", "Sam Whitaker (worker)". */
export function threadFrom(t: Pick<SubThread, "from_name" | "from_kind">): string {
  if (t.from_kind === "client" || t.from_kind === "worker") return `${t.from_name} (${t.from_kind})`;
  return t.from_name;
}

/** "Today 09:12", "Yesterday", "Fri", "3 Aug". */
export function messageWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff <= 0) return `Today ${d.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString("en-AU", { weekday: "short" });
  return `${d.getDate()} ${MON[d.getMonth()]}`;
}

export function useSubThreads(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sub-threads", user?.id],
    enabled: enabled && !!user,
    refetchInterval: 60_000,
    queryFn: async () => (await rpc<SubThread[]>("get_my_subcontractor_threads")) ?? [],
  });
}

export function useSubThreadMessages(threadId: string | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["sub-thread", threadId],
    enabled: !!threadId,
    queryFn: async () => {
      const rows = (await rpc<SubMessage[]>("get_my_subcontractor_thread_messages", { _thread_id: threadId })) ?? [];
      // Opening a thread marks it read.
      qc.invalidateQueries({ queryKey: ["sub-threads"] });
      return rows;
    },
  });
}

export function useSendSubMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { threadId: string | null; body: string }) => rpc<string>("send_subcontractor_message", { _thread_id: v.threadId, _body: v.body }),
    onSuccess: (threadId) => {
      qc.invalidateQueries({ queryKey: ["sub-threads"] });
      qc.invalidateQueries({ queryKey: ["sub-thread", threadId] });
      toast.success("Reply sent");
    },
    onError: (e) => toast.error(subError(e)),
  });
}

// ── Sidebar badges (the design's counts beside each section) ─────────────────────────────────────
export interface SubNavInputs {
  shifts?: SubShift[];
  offers?: Array<{ offer_status: string }>;
  docs?: DocHealth[];
  invoices?: SubInvoice[];
  workers?: SubWorker[];
  threads?: SubThread[];
  today?: string;
}

/** Only things that need the subcontractor's action are counted. */
export function subNavBadges(i: SubNavInputs): Record<string, number> {
  const today = i.today ?? todayIso();
  return {
    "sub-shifts": (i.shifts ?? []).filter((s) => s.status === "scheduled" && s.shift_date >= today && !s.employee_id).length,
    "sub-jobs": (i.offers ?? []).filter((o) => o.offer_status === "offered").length,
    "sub-compliance": (i.docs ?? []).filter((d) => d.tone === "accent").length,
    "sub-invoices": (i.invoices ?? []).filter((x) => invoiceState(x).canSubmit).length,
    "sub-workers": (i.workers ?? []).filter((w) => w.screening !== "current").length,
    "sub-messages": (i.threads ?? []).filter((t) => t.unread > 0).length,
  };
}

/** PRTCAS: activate (creating or linking the participant and allocating them) or decline with a reason. */
export function useDecideSubOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string; activate: boolean; clientId?: string | null; notes?: string; location?: { lat: number; lng: number; radius: number | null } | null; invite?: boolean }) => {
      const clientId = await rpc<string | null>("decide_sub_client_onboarding", {
        _request_id: v.id, _activate: v.activate, _client_id: v.clientId ?? null, _notes: v.notes ?? null,
        _latitude: v.location?.lat ?? null, _longitude: v.location?.lng ?? null, _radius: v.location?.radius ?? null,
      });
      // On activation the client's portal invite goes out (the same invite PRTCAS sends any client).
      let invited: boolean | null = null;
      if (v.activate && v.invite && clientId) {
        const { data, error } = await supabase.functions.invoke("portal-invite", { body: { kind: "client", record_id: clientId } });
        invited = !error && !(data as { error?: string } | null)?.error;
      }
      return { invited };
    },
    onSuccess: ({ invited }, v) => {
      qc.invalidateQueries({ queryKey: ["sub-onboarding"] });
      qc.invalidateQueries({ queryKey: ["sub-missing-locations"] });
      qc.invalidateQueries({ queryKey: ["portal-users"] });
      if (!v.activate) { toast.success("Declined — the subcontractor has been told why"); return; }
      toast.success(`Activated — the client is allocated to the subcontractor and appears in their My clients${invited ? "; portal invite sent" : ""}`);
      if (invited === false) toast.error("The client’s portal invite couldn’t be sent — send it from the Client portal tab.");
    },
    onError: (e) => {
      const m = e instanceof Error ? e.message : "";
      toast.error(m.includes("reason_required") ? "Give a reason for declining."
        : m.includes("already_decided") ? "Already decided."
        : m.includes("invalid_location") ? "Those coordinates aren’t valid."
        : subError(e));
    },
  });
}

// ── Accounting integrations ──────────────────────────────────────────────────────────────────────
export const ACCOUNTING_PROVIDERS = [
  { id: "xero", kicker: "Xero", title: "Xero" },
  { id: "quickbooks", kicker: "QuickBooks", title: "QuickBooks Online" },
  { id: "myob", kicker: "MYOB", title: "MYOB Business" },
] as const;

export interface AccountingStatus { provider: string; connected: boolean; org_name: string | null; last_sync_at: string | null; last_error: string | null }

export function useAccountingStatus() {
  return useQuery({
    queryKey: ["accounting_status"],
    queryFn: async () => {
      const { data, error } = await dbRpc<AccountingStatus[]>("accounting_connection_status");
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as AccountingStatus[];
    },
  });
}


// ── Accounting sync per item (G6): invoices to PRTCAS and paid remittances, per provider ─────────
export type AccountingItemStatus =
  | "synced" | "other_provider" | "waiting_pricing" | "pending" | "failed"      // invoices
  | "posted" | "needs_mapping" | "needs_manual" | "waiting_invoice";            // remittances (+ pending / failed)
export interface AccountingSyncItem {
  kind: "invoice" | "remittance";
  item_id: string;
  reference: string;
  item_date: string | null;
  amount: number | null;
  retention: number | null;
  status: AccountingItemStatus;
  detail: string | null;
  external_id: string | null;
}
export interface AccountMapping { bank_account: string | null; retention_account: string | null; updated_at: string | null }

export function useAccountingSyncItems(provider: string, enabled: boolean) {
  return useQuery({
    queryKey: ["accounting_sync_items", provider],
    enabled,
    queryFn: async () => (await rpc<AccountingSyncItem[]>("get_my_accounting_sync_items", { _provider: provider })) ?? [],
  });
}

export function useAccountMapping(provider: string, enabled: boolean) {
  return useQuery({
    queryKey: ["accounting_mapping", provider],
    enabled,
    queryFn: async () => ((await rpc<AccountMapping[]>("get_my_accounting_account_mapping", { _provider: provider })) ?? [])[0] ?? null,
  });
}

export function useSaveAccountMapping() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { provider: string; bank: string; retention: string }) =>
      rpc<null>("set_accounting_account_mapping", { _provider: a.provider, _bank_account: a.bank, _retention_account: a.retention }),
    onSuccess: (_d, a) => {
      qc.invalidateQueries({ queryKey: ["accounting_mapping", a.provider] });
      qc.invalidateQueries({ queryKey: ["accounting_sync_items", a.provider] });
      toast.success("Accounts saved — remittances post on the next sync");
    },
    onError: (e) => toast.error(subError(e)),
  });
}

/** What the page says about an item's sync state. */
export function accountingItemLabel(s: AccountingItemStatus): { label: string; tone: "ok" | "wait" | "bad" } {
  switch (s) {
    case "synced": return { label: "In your books", tone: "ok" };
    case "posted": return { label: "Payment and retention posted", tone: "ok" };
    case "other_provider": return { label: "In another system", tone: "wait" };
    case "waiting_pricing": return { label: "Waiting for PRTCAS pricing", tone: "wait" };
    case "waiting_invoice": return { label: "Waiting for its invoice", tone: "wait" };
    case "pending": return { label: "Posts on next sync", tone: "wait" };
    case "needs_mapping": return { label: "Choose accounts", tone: "bad" };
    case "needs_manual": return { label: "Record by hand", tone: "bad" };
    case "failed": return { label: "Didn’t post", tone: "bad" };
  }
}

// ── Service scope (what the subcontractor was engaged to deliver) ─────────────────────────────────
export interface SubClientScope {
  client_id: string;             // the mirror client
  service: string;
  funding: string | null;
  schedule: string | null;
  hours: number | null;
  source: "onboarding" | "job_board";
}

export function useSubClientScopes(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sub-client-scopes", user?.id],
    enabled: enabled && !!user,
    queryFn: async () => (await rpc<SubClientScope[]>("get_my_subcontractor_client_scopes")) ?? [],
  });
}

/** "Garden maintenance (HCP L2)" */
export function scopeLabel(s: Pick<SubClientScope, "service" | "funding">): string {
  return s.funding ? `${s.service} (${s.funding})` : s.service;
}

/** A booking's service: the agreed scope first, then what the client's last visit carried. */
export function bookingService(scope: SubClientScope | undefined, shifts: SubShift[], clientId: string) {
  const last = agreedService(shifts, clientId);
  if (scope) {
    return {
      service_type: scope.service,
      ndis_support_item_number: last?.ndis_support_item_number ?? null,
      hours: last?.hours ?? scope.hours ?? null,
    };
  }
  return last;
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const addMonths = (iso: string, n: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
};

/** The date a new booking defaults to: the next date on the client's repeating pattern (from their
 *  latest visit), otherwise today. Never in the past. */
export function nextVisitDate(shifts: SubShift[], clientId: string, today = todayIso()): string {
  const last = shifts
    .filter((s) => s.client_id === clientId && s.status !== "cancelled")
    .sort((a, b) => b.shift_date.localeCompare(a.shift_date))[0];
  const step = last?.is_recurring ? last.recurrence_pattern : null;
  if (!last || !step) return today;
  let d = last.shift_date;
  for (let i = 0; i < 60 && d <= today; i++) {
    d = step === "weekly" ? addDays(d, 7) : step === "fortnightly" ? addDays(d, 14) : step === "monthly" ? addMonths(d, 1) : today;
    if (step !== "weekly" && step !== "fortnightly" && step !== "monthly") break;
  }
  return d > today ? d : today;
}

// ── My portals ───────────────────────────────────────────────────────────────────────────────────
export interface SubPortalUser {
  kind: "client" | "family";
  ref_id: string;
  client_id: string;
  client_name: string;
  user_name: string;
  relationship: string | null;
  status: "none" | "invited" | "active" | "pending" | "suspended";
}

export function useSubPortalUsers() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["sub-portals", "people", user?.id],
    enabled: !!user,
    queryFn: async () => (await rpc<SubPortalUser[]>("get_my_subcontractor_portal_users")) ?? [],
  });
}

export function useSetFamilyAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; active: boolean }) => rpc<void>("set_subcontractor_family_access", { _family_id: v.id, _active: v.active }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["sub-portals"] });
      toast.success(v.active ? "Reactivated" : "Suspended — family portal access stopped");
    },
    onError: (e) => toast.error(subError(e)),
  });
}

// ── Messages: start a conversation with a worker ─────────────────────────────────────────────────
export function useStartWorkerThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { employeeId: string; body: string }) => rpc<string>("start_subcontractor_worker_thread", { _employee_id: v.employeeId, _body: v.body }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sub-threads"] }); toast.success("Message sent"); },
    onError: (e) => toast.error(subError(e)),
  });
}

// ── Messages: start a conversation with one of your clients (their portal login) — G13 ─────────────
export function useStartClientThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { mirrorClientId: string; body: string }) => rpc<string>("start_subcontractor_client_thread", { _mirror_client_id: v.mirrorClientId, _body: v.body }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sub-threads"] }); toast.success("Message sent — your client reads it in their portal"); },
    onError: (e) => toast.error(subError(e)),
  });
}

// ── PRTCAS: service locations for subcontracted participants ─────────────────────────────────────
export interface MissingLocation { client_id: string; client_name: string; address: string | null; subcontractors: string }

export function useMissingServiceLocations() {
  const { user, tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-missing-locations", user?.id, tenant?.id],
    enabled: !!user && !!tenant,
    queryFn: async () => (await rpc<MissingLocation[]>("get_subcontracted_clients_missing_location")) ?? [],
  });
}

/** "-33.7901, 150.9901" (as copied from a map) → coordinates, or null when it isn't a valid pair. */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const m = text.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]); const lng = Number(m[2]);
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function useSetServiceLocation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { clientId: string; lat: number; lng: number; radius: number | null }) =>
      rpc<void>("set_participant_service_location", { _client_id: v.clientId, _latitude: v.lat, _longitude: v.lng, _radius: v.radius }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sub-missing-locations"] });
      toast.success("Location set — the subcontractor’s check-ins there can now be geofence-verified");
    },
    onError: (e) => toast.error(e instanceof Error && e.message.includes("invalid_location") ? "Those coordinates aren’t valid." : subError(e)),
  });
}
