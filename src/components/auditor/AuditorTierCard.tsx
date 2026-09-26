import { useAuditorSeatSummary } from "@/hooks/use-auditor-seat-summary";
import { seatsLabel } from "@/lib/auditor-watermark";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2 } from "lucide-react";

/**
 * Access & roles — "Tier 1 — Auditor" card. The seat count is the tenant's live auditor logins
 * (active or awaiting result confirmation), counted server-side.
 */
export function AuditorTierCard() {
  const { data, isLoading, error } = useAuditorSeatSummary();
  return (
    <Card className="border-2">
      <CardContent className="p-4 flex items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Tier 1 — Auditor</p>
          <p className="font-semibold">Read-only everything, exports watermarked</p>
          <p className="text-sm text-muted-foreground">
            Cannot alter records, approve payments or edit rosters.{" "}
            {isLoading ? <Loader2 className="inline h-3 w-3 animate-spin" /> : error ? "Seat count unavailable." : seatsLabel(data?.active_seats ?? 0)}
          </p>
          {data && !data.module_enabled && (
            <p className="text-sm text-destructive">
              Auditor Portal module is off (requires Compliance Docs) — auditor logins cannot be issued or used.
            </p>
          )}
        </div>
        <Badge variant="secondary">Enforced</Badge>
      </CardContent>
    </Card>
  );
}
