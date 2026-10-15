import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dbRpc } from "@/integrations/supabase/db";
import { usePrtcasOperator } from "@/hooks/use-prtcas-operator";
import { rpcMessage } from "@/lib/admin-design";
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
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { liveOverride, type IntegrationHealth } from "@/lib/integration-health";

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
    tone: "bg-success/15 text-success border-success/15",
    description: "Fully operational",
  },
  beta: {
    label: "Beta",
    icon: Clock,
    tone: "bg-info/15 text-info border-info/15",
    description: "Working, not battle-tested",
  },
  manual: {
    label: "Manual (beta)",
    icon: Wrench,
    tone: "bg-warning/15 text-warning-emphasis border-warning/15",
    description: "Functionality exists; integration step done by humans during beta",
  },
  planned: {
    label: "Planned",
    icon: Calendar,
    tone: "bg-muted text-muted-foreground border-border",
    description: "On the roadmap, not yet built",
  },
  disabled: {
    label: "Disabled",
    icon: XCircle,
    tone: "bg-destructive/15 text-destructive border-destructive/15",
    description: "Explicitly turned off",
  },
};

export default function IntegrationStatus() {
  // PRTCAS keeps this signposting current from here (audit-logged), not by hand-written SQL.
  const isOperator = usePrtcasOperator();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<IntegrationRow | null>(null);
  const [form, setForm] = useState<{ state: IntegrationState; message: string; action: string }>({ state: "manual", message: "", action: "" });
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("prtcas_set_integration_status", {
        _key: editing!.integration_key, _state: form.state, _message: form.message, _user_action: form.action || null,
      });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => {
      toast.success("Integration status updated — every tenant sees it now. Audit-logged.");
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ["integration_status"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const openEdit = (r: IntegrationRow) => { setEditing(r); setForm({ state: r.state, message: r.status_message, action: r.user_action ?? "" }); };
  const { data: rows, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["integration_status"],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await supabase
        .from("integration_status")
        .select("*")
        .order("display_order");
      if (error) throw error;
      return (data ?? []) as unknown as IntegrationRow[];
    },
  });

  // Live credential checks (booleans only) — overrides the hand-written text when something is down.
  const health = useQuery({
    queryKey: ["integration_health"],
    meta: { errorInline: true },
    queryFn: async (): Promise<IntegrationHealth> => {
      const { data, error: fnErr } = await supabase.functions.invoke("integration-health", { method: "POST", body: {} });
      if (fnErr || (data as { error?: string } | null)?.error) {
        throw new Error(await edgeFunctionMessage(fnErr, data, "Live integration checks are unavailable"));
      }
      return data as IntegrationHealth;
    },
    staleTime: 60_000,
  });

  return (
    <div className="space-y-6">
      <Helmet>
        <title>Integrations Status — ProtectorCare</title>
      </Helmet>

      <ModuleHeader
        title="Integrations Status"
        description="Honest signposting of what's live, what's beta, and what's done manually during the beta period. Updated as integrations come online."
      />

      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>You're in beta</AlertTitle>
        <AlertDescription>
          Several integrations show "Manual" — these are functional but processed by our
          team rather than via a live API connection. We'll notify you as each goes
          fully live.
        </AlertDescription>
      </Alert>

      {health.error && (
        <QueryError compact what="live integration checks" error={health.error} onRetry={() => void health.refetch()} retrying={health.isFetching} />
      )}
      {error && <QueryError what="integration status" error={error} onRetry={() => void refetch()} retrying={isFetching} />}
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}

      <div className="grid gap-4">
        {rows?.map((r) => {
          const live = liveOverride(r.integration_key, health.data);
          const meta = live?.down ? { ...STATE_META.disabled, label: live.label, description: "Down — not working right now" } : STATE_META[r.state];
          const Icon = meta.icon;
          return (
            <Card key={r.integration_key}>
              <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                <div>
                  <CardTitle className="text-base">{r.display_name}</CardTitle>
                  <CardDescription>{meta.description}</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className={`gap-1.5 ${meta.tone}`}>
                    <Icon className="h-3.5 w-3.5" />
                    {meta.label}
                  </Badge>
                  {isOperator && <Button size="sm" variant="outline" onClick={() => openEdit(r)}>Edit</Button>}
                </div>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {live && (
                  <p className={live.down ? "font-medium text-destructive" : "text-success"}>
                    Live check: {live.detail}
                  </p>
                )}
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

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit — {editing?.display_name}</DialogTitle>
            <DialogDescription>Shown to every tenant on this page. The live credential check still overrides it when something is down.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="is-state">State</Label>
              <Select value={form.state} onValueChange={(v) => setForm({ ...form, state: v as IntegrationState })}>
                <SelectTrigger id="is-state"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(STATE_META) as IntegrationState[]).map((k) => <SelectItem key={k} value={k}>{STATE_META[k].label} — {STATE_META[k].description}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label htmlFor="is-msg">Status message</Label><Textarea id="is-msg" rows={4} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></div>
            <div><Label htmlFor="is-act">What the user should do (optional)</Label><Textarea id="is-act" rows={2} value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={save.isPending || form.message.trim().length < 10} onClick={() => save.mutate()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
