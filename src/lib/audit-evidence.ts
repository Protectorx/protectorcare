// Evidence-pack shapes and CSV rows, shared by the PRTCAS Audit Reports page and the Tier 1 Auditor
// Portal's Evidence pack tab. Pure helpers (unit-tested in src/test/audit-evidence.test.ts).

export type EvidencePack = {
  shifts: number; shifts_with_notes: number; open_incidents: number; active_workers: number; workers_current: number;
  qualifications_expiring_60d: number;
  chain: { verified_ok: boolean | null; anchored_at: string; hashed_entries: number } | null;
  from: string; to: string; tenant_name?: string;
};
export type ScreeningRow = { worker_name: string | null; qualification_type: string | null; qualification_number: string | null; expiry_date: string | null; verified: boolean; standing: string };
export type SampleRow = { shift_id: string; shift_date: string; client_name: string | null; worker_name: string | null; has_note: boolean; checked_in: boolean; in_geofence: boolean; billed: boolean };
export type AuditorIncident = {
  incident_id: string; occurred_at: string; reported_at: string | null; client_name: string | null; incident_type: string | null;
  severity: string | null; status: string; reportable_category: string | null; notification_due_at: string | null;
  notified_at: string | null; commission_reference: string | null; description: string; resolution_date: string | null;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The last complete calendar quarter before `today` (the design's "Quarterly · Apr – Jun"). */
export function lastQuarter(today = new Date()): { from: string; to: string } {
  const q = Math.floor(today.getMonth() / 3);
  const start = new Date(Date.UTC(today.getFullYear(), (q - 1) * 3, 1));
  const end = new Date(Date.UTC(today.getFullYear(), q * 3, 0));
  return { from: iso(start), to: iso(end) };
}

export const pctOf = (n: number, d: number): number | null => (d > 0 ? Math.round((1000 * n) / d) / 10 : null);

export function chainText(chain: EvidencePack["chain"]): string {
  if (chain == null) return "not yet anchored";
  if (chain.verified_ok === false) return "BREAK detected";
  if (chain.verified_ok == null) return "not verified";
  return "intact";
}

export const PACK_HEADER = ["Measure", "Value"];
export function packRows(pack: EvidencePack, tenantName: string): unknown[][] {
  const notes = pctOf(pack.shifts_with_notes, pack.shifts);
  return [
    ["Organisation", tenantName],
    ["Period", `${pack.from} to ${pack.to}`],
    ["Completed shift records", pack.shifts],
    ["Shift records with a note filed", pack.shifts_with_notes],
    ["Notes filed (%)", notes == null ? "no completed shifts" : notes],
    ["Open incidents at period end", pack.open_incidents],
    ["Active workers", pack.active_workers],
    ["Active workers with no expired qualification", pack.workers_current],
    ["Qualifications expiring within 60 days", pack.qualifications_expiring_60d],
    ["Audit chain last verified", pack.chain?.anchored_at ?? "never"],
    ["Audit chain", chainText(pack.chain)],
  ];
}

export const SCREENING_HEADER = ["Worker", "Qualification", "Number", "Expires", "Verified", "Standing"];
export const screeningRows = (rows: ScreeningRow[]): unknown[][] =>
  rows.map((r) => [r.worker_name ?? "", r.qualification_type ?? "", r.qualification_number ?? "", r.expiry_date ?? "", r.verified ? "yes" : "no", r.standing]);

export const SAMPLE_HEADER = ["Shift", "Date", "Participant", "Worker", "Note filed", "Checked in", "Within geofence", "Billed"];
const yn = (b: boolean) => (b ? "yes" : "no");
export const sampleRows = (rows: SampleRow[]): unknown[][] =>
  rows.map((r) => [r.shift_id, r.shift_date, r.client_name ?? "", r.worker_name ?? "", yn(r.has_note), yn(r.checked_in), yn(r.in_geofence), yn(r.billed)]);

/** Where an incident stands against its statutory notification window. */
export function notificationStanding(i: Pick<AuditorIncident, "notification_due_at" | "notified_at">, now = new Date()): "notified" | "overdue" | "due" | "n/a" {
  if (i.notified_at) return "notified";
  if (!i.notification_due_at) return "n/a";
  return new Date(i.notification_due_at).getTime() < now.getTime() ? "overdue" : "due";
}

export const INCIDENT_HEADER = ["Occurred", "Participant", "Type", "Severity", "Status", "Reportable", "Notice due", "Notified", "Commission ref", "Standing", "Description"];
export const incidentRows = (rows: AuditorIncident[], now = new Date()): unknown[][] =>
  rows.map((i) => [i.occurred_at, i.client_name ?? "", i.incident_type ?? "", i.severity ?? "", i.status, i.reportable_category ?? "",
    i.notification_due_at ?? "", i.notified_at ?? "", i.commission_reference ?? "", notificationStanding(i, now), i.description]);

/** Where the approval behind a PRTCAS audit export came from (subset of AuditExportRequest). */
export type ExportApproval = {
  id: string; tenant_name: string; reason: string; auto_approved: boolean; decided_by_name: string | null;
};

/**
 * Stamp lines placed at the top of every PRTCAS audit export (Audit Reports / Audit log): who exported,
 * for which organisation, when, and the approval it ran under. The server has already logged the
 * export against the same approval reference in the tenant's audit log.
 */
export function prtcasExportStamp(approval: ExportApproval, exporterName: string, exportedAt = new Date()): unknown[][] {
  return [
    ["CONFIDENTIAL — PRTCAS AUDIT EXPORT"],
    ["Exported by", exporterName],
    ["Organisation", approval.tenant_name],
    ["Exported at", exportedAt.toISOString()],
    ["Approval reference", approval.id],
    ["Approved by", approval.auto_approved ? "no second approver (dual-factor off)" : approval.decided_by_name ?? "second approver"],
    ["Reason", approval.reason],
    [],
  ];
}

/**
 * Compliance score for the auditor dashboard: completed shifts whose compliance record is complete,
 * as a share of completed shifts. Rostered, cancelled or future shifts cannot be compliant yet, so
 * they are not counted against the organisation. null when nothing has been completed.
 */
export function auditorComplianceScore(s: { completed_shifts: number; non_compliant_completed: number }): number | null {
  if (!s.completed_shifts || s.completed_shifts <= 0) return null;
  const ok = Math.max(0, s.completed_shifts - s.non_compliant_completed);
  return Math.round((100 * ok) / s.completed_shifts);
}
