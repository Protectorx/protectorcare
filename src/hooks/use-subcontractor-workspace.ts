// Data for the subcontractor workspace (Desktop design → Subcontractor role).
//
// A PRTCAS-approved subcontractor runs its own tenant. Each participant engaged to it appears
// there as a MIRROR client (clients.source_participant_id → the participant in the PRTCAS tenant;
// kept in sync by tg_sync_mirror_engagement / tg_sync_mirror_allocation). Shifts are ordinary
// client_shifts in the subcontractor's tenant; completing one stages a subcontractor_shift_claims
// row for PRTCAS (tg_stage_subcontractor_claim), which reviews it, claims the payer and remits the
// balance after the flat umbrella fee. Everything here is tenant-scoped by RLS — a subcontractor
// only ever reads its own mirror clients.
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";

export interface MirrorClient {
  id: string;
  name: string;
  status: string | null;
  segment: string | null;
  suburb: string | null;
  /** The participant in the PRTCAS tenant this mirror stands for (job-board listings use it). */
  source_participant_id: string;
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
}

export interface SubClaim {
  id: string;
  participant_name: string;
  shift_date: string | null;
  hours: number | null;
  service_type: string | null;
  status: string;
  gross_amount: number | null;
  remittance_amount: number | null;
  remittance_status: string | null;
  created_at: string;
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

export function useMirrorClients() {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-mirror-clients", tenant?.id],
    enabled: !!tenant,
    queryFn: async (): Promise<MirrorClient[]> => {
      const { data, error } = await dbUntyped
        .from("clients")
        .select("id, name, status, segment, city, source_participant_id")
        .eq("tenant_id", tenant!.id)
        .not("source_participant_id", "is", null)
        .is("deleted_at", null)
        .order("name");
      if (error) throw error;
      return (data ?? []).map((c: { id: string; name: string; status: string | null; segment: string | null; city: string | null; source_participant_id: string }) => ({
        id: c.id, name: c.name, status: c.status, segment: c.segment, suburb: c.city, source_participant_id: c.source_participant_id,
      }));
    },
  });
}

/** Shifts for mirror clients: the last 60 days (attendance + billing) and everything upcoming. */
export function useSubShifts(clientIds: string[]) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-shifts", tenant?.id, clientIds],
    enabled: !!tenant && clientIds.length > 0,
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

export function useSubWorkers() {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["sub-workers", tenant?.id],
    enabled: !!tenant,
    queryFn: async (): Promise<SubWorker[]> => {
      const [emp, scr] = await Promise.all([
        dbUntyped.from("employees").select("id, full_name, position")
          .eq("tenant_id", tenant!.id).eq("is_active", true).is("deleted_at", null).order("full_name"),
        dbUntyped.from("screening_records").select("employee_id, state, expiry_date, check_number").eq("tenant_id", tenant!.id),
      ]);
      if (emp.error) throw emp.error;
      if (scr.error) throw scr.error;
      const byEmp = new Map<string, { state: string; expiry_date: string | null; check_number: string | null }>(
        (scr.data ?? []).map((r: { employee_id: string; state: string; expiry_date: string | null; check_number: string | null }) => [r.employee_id, r]),
      );
      const today = todayIso();
      return (emp.data ?? []).map((e: { id: string; full_name: string; position: string | null }) => {
        const r = byEmp.get(e.id);
        const screening: SubWorker["screening"] = !r
          ? "none"
          : r.state === "cleared"
            ? (r.expiry_date && r.expiry_date < today ? "expired" : "current")
            : "pending";
        return { id: e.id, full_name: e.full_name, position: e.position, screening, screening_expiry: r?.expiry_date ?? null, check_number: r?.check_number ?? null };
      });
    },
  });
}

export function useSubClaims() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["my_subcontractor_claims", user?.id],
    enabled: !!user,
    queryFn: async (): Promise<SubClaim[]> => {
      const { data, error } = await dbRpc<SubClaim[]>("get_my_subcontractor_claims");
      if (error) throw error;
      return data ?? [];
    },
  });
}

export interface ClaimMonth {
  key: string;             // "2026-08"
  label: string;           // "Aug 2026"
  lines: number;
  staged: number;          // awaiting PRTCAS review
  rejected: number;
  value: number | null;    // billed by PRTCAS (known once remitted)
  received: number | null; // remitted to the subcontractor
  paid: boolean;
}

/** The design's "Invoices to PRTCAS": delivered visits rolled up by service month. */
export function groupClaimsByMonth(claims: SubClaim[]): ClaimMonth[] {
  const months = new Map<string, SubClaim[]>();
  for (const c of claims) {
    const key = (c.shift_date ?? c.created_at).slice(0, 7);
    months.set(key, [...(months.get(key) ?? []), c]);
  }
  return [...months.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([key, rows]) => {
      const priced = rows.filter((r) => r.gross_amount != null);
      const sum = (f: (r: SubClaim) => number | null) => priced.reduce((t, r) => t + Number(f(r) ?? 0), 0);
      const [y, m] = key.split("-").map(Number);
      return {
        key,
        label: new Date(y, m - 1, 1).toLocaleDateString("en-AU", { month: "short", year: "numeric" }),
        lines: rows.length,
        staged: rows.filter((r) => r.status === "pending_review").length,
        rejected: rows.filter((r) => r.status === "rejected").length,
        value: priced.length ? sum((r) => r.gross_amount) : null,
        received: priced.length ? sum((r) => r.remittance_amount) : null,
        paid: rows.length > 0 && rows.every((r) => r.status === "rejected" || r.remittance_status === "paid"),
      };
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
