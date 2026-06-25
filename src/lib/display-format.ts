// Centralised display formatters — keep raw enums and ISO timestamps out of the UI.

export const SEGMENT_LABELS: Record<string, string> = {
  ndis: "NDIS",
  aged_care: "Aged Care",
  hcp: "HCP",
  childcare: "Early Learning",
  early_learning: "Early Learning",
};

export function formatSegment(value: string | null | undefined): string {
  if (!value) return "—";
  const key = String(value).toLowerCase();
  return SEGMENT_LABELS[key] ?? value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const COMPLIANCE_STATUS_LABELS: Record<string, string> = {
  completed: "Compliant",
  pending: "Pending",
  failed: "Non-compliant",
  scheduled: "Scheduled",
};

export function formatComplianceStatus(value: string | null | undefined): string {
  if (!value) return "—";
  return COMPLIANCE_STATUS_LABELS[value] ?? value;
}

export function formatLineItemCode(code: string | null | undefined): string {
  if (!code) return "—";
  // TODO: lookup against ndis_price_book table
  return code;
}

export function formatTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  return `${formatDate(d)}, ${formatTime(d)}`;
}

export function formatTimeRange(start: string | Date, end: string | Date): string {
  return `${formatTime(start)} – ${formatTime(end)}`;
}
