import { Badge } from "@/components/ui/badge";
import {
  getQualificationStatus,
  QUALIFICATION_STATUS_CONFIG,
  type QualificationStatus,
} from "@/lib/qualification-status";

export function QualificationStatusBadge({
  expiryDate,
  className,
}: {
  expiryDate: string | Date;
  className?: string;
}) {
  const status: QualificationStatus = getQualificationStatus(expiryDate);
  const config = QUALIFICATION_STATUS_CONFIG[status];
  return (
    <Badge variant="outline" className={`${config.className} ${className ?? ""}`.trim()}>
      {config.label}
    </Badge>
  );
}
