export type QualificationStatus = "valid" | "expiring_soon" | "expiring_critical" | "expired";

export function getQualificationStatus(expiryDate: string | Date): QualificationStatus {
  const expiry = typeof expiryDate === "string" ? new Date(expiryDate) : expiryDate;
  const now = new Date();
  const daysUntil = Math.floor((expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (daysUntil < 0) return "expired";
  if (daysUntil <= 7) return "expiring_critical";
  if (daysUntil <= 30) return "expiring_soon";
  return "valid";
}

export const QUALIFICATION_STATUS_CONFIG: Record<
  QualificationStatus,
  { label: string; className: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
  valid: {
    label: "Valid",
    className: "bg-success/10 text-success border-success/30",
    tone: "success",
  },
  expiring_soon: {
    label: "Expires soon",
    className: "bg-warning/10 text-warning-emphasis border-warning/30",
    tone: "warning",
  },
  expiring_critical: {
    label: "Expires this week",
    className: "bg-warning/20 text-warning-emphasis border-warning/40",
    tone: "warning",
  },
  expired: {
    label: "Expired",
    className: "bg-destructive/10 text-destructive border-destructive/30",
    tone: "danger",
  },
};

const RANK: Record<QualificationStatus, number> = {
  valid: 0,
  expiring_soon: 1,
  expiring_critical: 2,
  expired: 3,
};

export function worstStatus(expiries: Array<string | Date>): QualificationStatus | null {
  if (!expiries.length) return null;
  return expiries
    .map(getQualificationStatus)
    .reduce<QualificationStatus>((worst, s) => (RANK[s] > RANK[worst] ? s : worst), "valid");
}
