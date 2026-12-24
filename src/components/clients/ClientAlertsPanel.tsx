// A client's alerts and contact preference, from client_alert_summary (20261223140200): staff and coordinators get
// every alert, a worker rostered to the client the ones staff show to workers. Used by the roster's shift panel and
// the worker portal's shift view.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { dbRpc } from "@/integrations/supabase/db";
import { cn } from "@/lib/utils";
import type { ClientAlertItem, ClientAlertSummary } from "@/lib/contact-preference";

const LEVEL_TEXT: Record<ClientAlertItem["level"], string> = { critical: "Critical", warning: "Warning", info: "Information" };

export function useClientAlerts(clientId: string | null | undefined, onDate?: string | null) {
  return useQuery({
    queryKey: ["client-alert-summary", clientId, onDate ?? null],
    enabled: !!clientId,
    staleTime: 60_000,
    queryFn: async (): Promise<ClientAlertSummary> => {
      const { data, error } = await dbRpc<ClientAlertSummary>("client_alert_summary", { _client_id: clientId, _on: onDate ?? null });
      if (error) throw new Error(error.message);
      return data ?? { alerts: [], contact_preference: null, contact_preference_note: null };
    },
  });
}

export function ClientAlertList({ alerts, className }: { alerts: ClientAlertItem[]; className?: string }) {
  return (
    <ul className={cn("space-y-1.5 text-sm", className)} data-testid="client-alert-list">
      {alerts.map((a, i) => (
        <li key={`${a.kind}-${a.title}-${i}`} className="flex gap-2" data-level={a.level}>
          <Badge
            variant={a.level === "critical" ? "destructive" : a.level === "warning" ? "outline" : "secondary"}
            className={cn("h-5 shrink-0 px-1.5 text-[10px] uppercase", a.level === "warning" && "border-warning text-warning-emphasis")}
          >
            <span className="sr-only">{LEVEL_TEXT[a.level]}: </span>{a.label}
          </Badge>
          <span>
            <b className={a.level === "info" ? "font-medium" : undefined}>{a.title}</b>
            {a.office_only && <span className="ml-1.5 text-xs text-muted-foreground">(office only: not shown to workers)</span>}
            {a.detail && <span className="text-muted-foreground"> — {a.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The whole section, with its own loading and empty states. Renders nothing when there is nothing to show. */
export function ClientAlertsPanel({ clientId, onDate, title = "Client alerts" }: { clientId: string | null | undefined; onDate?: string | null; title?: string }) {
  const { data, isLoading, isError } = useClientAlerts(clientId, onDate);
  if (!clientId || isLoading) return null;
  if (isError) {
    return <p className="mt-5 text-xs text-muted-foreground">Client alerts could not be loaded.</p>;
  }
  const alerts = data?.alerts ?? [];
  if (!alerts.length) return null;
  const critical = alerts.filter((a) => a.level === "critical").length;
  return (
    <section className="mt-5" aria-label={title}>
      <h3 className="mb-1 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">
        {critical > 0 && <AlertTriangle className="h-3.5 w-3.5 text-destructive" aria-hidden />}
        {title}{critical > 0 ? ` · ${critical} critical` : ""}
      </h3>
      <ClientAlertList alerts={alerts} />
    </section>
  );
}
