import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  CheckCircle2,
  Clock,
  Wrench,
  Calendar,
  XCircle,
  ExternalLink,
  Info,
} from "lucide-react";

type IntegrationState = "live" | "beta" | "manual" | "planned" | "disabled";

interface IntegrationRow {
  integration_key: string;
  display_name: string;
  state: IntegrationState;
  status_message: string;
  user_action: string | null;
  docs_url: string | null;
  display_order: number;
  updated_at: string;
}

const STATE_META: Record<
  IntegrationState,
  { label: string; icon: typeof CheckCircle2; tone: string; description: string }
> = {
  live: {
    label: "Live",
    icon: CheckCircle2,
    tone: "bg-success/15 text-success border-success/15 dark:bg-success dark:text-success",
    description: "Fully operational",
  },
  beta: {
    label: "Beta",
    icon: Clock,
    tone: "bg-info/15 text-info border-info/15 dark:bg-info dark:text-info",
    description: "Working, not battle-tested",
  },
  manual: {
    label: "Manual (beta)",
    icon: Wrench,
    tone: "bg-destructive/15 text-destructive border-destructive/15 dark:bg-destructive dark:text-destructive",
    description: "Functionality exists; integration step done by humans during beta",
  },
  planned: {
    label: "Planned",
    icon: Calendar,
    tone: "bg-muted text-muted-foreground border-border dark:bg-secondary dark:text-muted-foreground",
    description: "On the roadmap, not yet built",
  },
  disabled: {
    label: "Disabled",
    icon: XCircle,
    tone: "bg-destructive/15 text-destructive border-destructive/15 dark:bg-destructive dark:text-destructive",
    description: "Explicitly turned off",
  },
};

export default function IntegrationStatus() {
  const { data: rows, isLoading } = useQuery({
    queryKey: ["integration_status"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("integration_status")
        .select("*")
        .order("display_order");
      if (error) throw error;
      return (data ?? []) as unknown as IntegrationRow[];
    },
  });

  return (
    <div className="space-y-6">
      <Helmet>
        <title>Integrations Status — ProtectorCare</title>
      </Helmet>

      <div>
        <h1 className="text-2xl font-bold">Integrations Status</h1>
        <p className="text-muted-foreground mt-1">
          Honest signposting of what's live, what's beta, and what's done manually
          during the beta period. Updated as integrations come online.
        </p>
      </div>

      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>You're in beta</AlertTitle>
        <AlertDescription>
          Several integrations show "Manual" — these are functional but processed by our
          team rather than via a live API connection. We'll notify you as each goes
          fully live.
        </AlertDescription>
      </Alert>

      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      <div className="grid gap-4">
        {rows?.map((r) => {
          const meta = STATE_META[r.state];
          const Icon = meta.icon;
          return (
            <Card key={r.integration_key}>
              <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                <div>
                  <CardTitle className="text-base">{r.display_name}</CardTitle>
                  <CardDescription>{meta.description}</CardDescription>
                </div>
                <Badge variant="outline" className={`gap-1.5 ${meta.tone}`}>
                  <Icon className="h-3.5 w-3.5" />
                  {meta.label}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>{r.status_message}</p>
                {r.user_action && (
                  <div className="rounded-md border bg-muted/40 px-3 py-2">
                    <span className="font-medium">What you should do: </span>
                    {r.user_action}
                  </div>
                )}
                {r.docs_url && (
                  <a
                    href={r.docs_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    Documentation <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                <p className="text-xs text-muted-foreground pt-1">
                  Last updated {new Date(r.updated_at).toLocaleDateString("en-AU")}
                </p>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
