// What the auditor portal shows for a worker's document (list_employee_documents_for_auditor,
// 20261002040500). Read-only: there is never a tick-off or upload action for an auditor.

export interface AuditorDocument {
  id: string;
  document_type: string;
  document_name: string;
  issued_date: string | null;
  expiry_date: string | null;
  status: string | null;
  source: string | null;
  verified: boolean;
  has_file: boolean;
  file_bucket: string | null;
  scan_status: string | null;
  created_at: string;
}

export interface AuditorDocumentState {
  badge: { label: string; variant: "destructive" | "secondary" | "outline" } | null;
  /** A file that failed its virus scan is never opened. */
  canView: boolean;
  /** Always false: auditors are Tier 1, read-only. */
  canTickOff: false;
}

export function auditorDocumentState(d: Pick<AuditorDocument, "expiry_date" | "verified" | "status" | "has_file" | "scan_status">, today: string): AuditorDocumentState {
  const infected = d.scan_status === "infected";
  let badge: AuditorDocumentState["badge"] = null;
  if (infected) badge = { label: "Failed virus scan", variant: "destructive" };
  else if (d.expiry_date && d.expiry_date < today) badge = { label: "Expired", variant: "destructive" };
  else if (d.verified) badge = { label: "Checked", variant: "secondary" };
  else if (d.status === "pending_review") badge = { label: "Awaiting check", variant: "outline" };
  return { badge, canView: d.has_file && !infected, canTickOff: false };
}
