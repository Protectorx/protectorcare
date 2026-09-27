import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Clock, Mail, XCircle } from "lucide-react";
import { dbRpc } from "@/integrations/supabase/db";
import { Badge } from "@/components/ui/badge";
import { describeEmailDelivery, type EmailDeliveryRow, type EmailRefType, type EmailTone } from "@/lib/email-delivery";

const IN_FLIGHT = new Set(["pending", "failed", "rate_limited"]);

/** Latest delivery status per record (payroll entry / family portal user), for the caller's tenant. */
export function useEmailDeliveryStatus(refType: EmailRefType, ids: string[]) {
  const sorted = [...ids].sort();
  return useQuery({
    queryKey: ["email-delivery-status", refType, sorted],
    enabled: sorted.length > 0,
    queryFn: async () => {
      const { data, error } = await dbRpc<EmailDeliveryRow[]>("email_delivery_status", { p_ref_type: refType, p_ref_ids: sorted });
      if (error) throw new Error(error.message);
      const byRef = new Map<string, EmailDeliveryRow>();
      for (const r of data ?? []) byRef.set(r.ref_id, r);
      return byRef;
    },
    // Keep polling while anything is still on its way, so "Queued" turns into "Sent" / "Failed".
    refetchInterval: (q) => {
      const m = q.state.data as Map<string, EmailDeliveryRow> | undefined;
      return m && Array.from(m.values()).some((r) => r.status && IN_FLIGHT.has(r.status)) ? 15_000 : false;
    },
  });
}

const TONE_CLASS: Record<EmailTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  pending: "bg-warning/15 text-warning-emphasis",
  success: "bg-success/15 text-success",
  danger: "bg-destructive/15 text-destructive",
};

const TONE_ICON: Record<EmailTone, typeof Mail> = {
  neutral: Mail,
  pending: Clock,
  success: CheckCircle2,
  danger: XCircle,
};

export function EmailDeliveryBadge({
  row, loading, error, deliveryConfigured,
}: { row: EmailDeliveryRow | null | undefined; loading?: boolean; error?: unknown; deliveryConfigured?: boolean }) {
  if (error) {
    return (
      <Badge variant="outline" className="gap-1 text-destructive" title={(error as Error)?.message ?? "Could not load the email status"}>
        <AlertTriangle className="h-3 w-3" />Status unavailable
      </Badge>
    );
  }
  if (loading) return <span className="text-xs text-muted-foreground">Checking…</span>;
  const view = describeEmailDelivery(row, deliveryConfigured);
  const Icon = TONE_ICON[view.tone];
  return (
    <Badge variant="outline" className={`gap-1 border-transparent ${TONE_CLASS[view.tone]}`} title={view.detail} data-testid="email-delivery-badge">
      <Icon className="h-3 w-3" />{view.label}
    </Badge>
  );
}
