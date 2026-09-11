import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, AlertTriangle, Scale, ShieldCheck, CheckCircle2 } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

/**
 * Conflict-of-interest fairness oversight.
 *
 * compute_fairness_metrics() runs monthly and can raise alerts, but until now nothing displayed
 * them — the numbers existed only in SQL, which makes them useless as governance. This is the
 * screen an auditor is shown.
 *
 * Two metrics, and they read differently:
 *   affiliated_selection_rate — the share of coordinated choices that landed on a related provider,
 *     against the baseline implied by the option mix. The DELTA is the signal, not the raw rate:
 *     100% affiliated selection is unremarkable if every option offered was affiliated, and damning
 *     if only one in three was.
 *   disclosure_compliance — anything under 100% is a reportable gap, so it has no tolerance band.
 */

type Row = {
  metric_id: string;
  alert_id: string | null;
  tenant_id: string;
  metric_name: string;
  period_start: string;
  period_end: string;
  affiliated_value: number | string | null;
  non_affiliated_value: number | string | null;
  market_baseline_value: number | string | null;
  delta_pct: number | string | null;
  alert_threshold: number | string | null;
  breached: boolean | null;
  sample_size_affiliated: number | null;
  sample_size_non_affiliated: number | null;
  computed_at: string;
  alert_severity: string | null;
  alert_message: string | null;
  acknowledged_at: string | null;
  resolution: string | null;
};

const num = (v: number | string | null | undefined) => {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

const pct = (v: number | string | null | undefined) => {
  const n = num(v);
  return n == null ? "—" : `${n.toFixed(1)}%`;
};

const METRIC_LABEL: Record<string, string> = {
  affiliated_selection_rate: "Related-provider selection rate",
  disclosure_compliance: "Disclosure compliance",
};

const SEVERITY_STYLE: Record<string, string> = {
  critical: "bg-destructive/15 text-destructive border-destructive/15",
  high: "bg-destructive/15 text-destructive border-destructive/15",
  medium: "bg-info/15 text-info border-info/15",
};

export default function FairnessOverviewPanel() {
  const qc = useQueryClient();
  const [actioning, setActioning] = useState<Row | null>(null);
  const [resolution, setResolution] = useState("");
  const [notified, setNotified] = useState(false);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["fairness_overview"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("get_fairness_overview");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const action = useMutation({
    mutationFn: async () => {
      if (!actioning?.alert_id) throw new Error("This metric has no alert to action");
      const { error } = await dbRpc("acknowledge_fairness_alert", {
        _alert_id: actioning.alert_id,
        _resolution: resolution.trim() || null,
        _ndis_notified: notified,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["fairness_overview"] });
      setActioning(null);
      setResolution("");
      setNotified(false);
      toast.success("Alert actioned.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load fairness metrics: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  const openBreaches = rows.filter((r) => r.breached && !r.acknowledged_at);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Scale className="h-4 w-4" /> Conflict-of-interest fairness
            {openBreaches.length > 0 && (
              <Badge variant="destructive">{openBreaches.length} open</Badge>
            )}
          </CardTitle>
          <CardDescription>
            Whether participants coordinated by us end up with our own related providers more often
            than the options offered would explain. Computed monthly from recorded participant choices.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <ShieldCheck className="h-5 w-5 mx-auto mb-2 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                No fairness metrics computed yet. They are produced monthly from support-coordination
                recommendations where the participant's choice has been recorded — so they appear once
                coordinators have offered options and those choices are captured.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Period</TableHead>
                    <TableHead>Metric</TableHead>
                    <TableHead className="text-right">Actual</TableHead>
                    <TableHead className="text-right">Expected</TableHead>
                    <TableHead className="text-right">Delta</TableHead>
                    <TableHead className="text-right">Sample</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => {
                    const sample =
                      (r.sample_size_affiliated ?? 0) + (r.sample_size_non_affiliated ?? 0);
                    const delta = num(r.delta_pct);
                    return (
                      <TableRow key={r.metric_id}>
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {format(parseISO(r.period_start), "dd MMM")} –{" "}
                          {format(parseISO(r.period_end), "dd MMM yy")}
                        </TableCell>
                        <TableCell className="text-sm">
                          {METRIC_LABEL[r.metric_name] ?? r.metric_name}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-sm">
                          {pct(r.affiliated_value)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                          {pct(r.market_baseline_value)}
                        </TableCell>
                        <TableCell
                          className={`text-right tabular-nums text-sm ${
                            r.breached ? "text-destructive font-medium" : ""
                          }`}
                        >
                          {delta == null ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}pp`}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                          {sample}
                        </TableCell>
                        <TableCell>
                          {r.breached ? (
                            <Badge
                              variant="outline"
                              className={`text-[10px] capitalize ${
                                SEVERITY_STYLE[r.alert_severity ?? ""] ?? ""
                              }`}
                            >
                              {r.alert_severity ?? "breach"}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] border-success/15 bg-success/15 text-success">
                              within range
                            </Badge>
                          )}
                          {r.acknowledged_at && (
                            <span className="block text-[11px] text-muted-foreground mt-0.5">
                              {r.resolution ? "resolved" : "acknowledged"}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {r.breached && r.alert_id && !r.resolution && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => {
                                setActioning(r);
                                setResolution("");
                                setNotified(false);
                              }}
                            >
                              Action
                            </Button>
                          )}
                          {r.resolution && (
                            <CheckCircle2 className="h-4 w-4 text-success inline" />
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {rows.some((r) => r.breached && r.alert_message) && (
        <div className="space-y-2">
          {rows
            .filter((r) => r.breached && r.alert_message)
            .map((r) => (
              <Card key={`msg-${r.metric_id}`} className="border-destructive/15">
                <CardContent className="py-3 text-sm flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                  <div>
                    <p>{r.alert_message}</p>
                    {r.resolution && (
                      <p className="text-xs text-muted-foreground mt-1">
                        Resolution: {r.resolution}
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        The delta is what matters, not the raw rate: a high related-provider share is unremarkable if
        most options offered were related, and a problem if they weren't. Selection-rate breaches need
        at least five recorded choices, so a small sample never raises one. Disclosure compliance has
        no tolerance — any miss is reportable.
      </p>

      <Dialog open={!!actioning} onOpenChange={(o) => { if (!o) setActioning(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Action this fairness alert</DialogTitle>
            <DialogDescription>
              Acknowledging records who reviewed it. Adding a resolution closes it — say what was
              found and what changed, because this is the record an auditor reads.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Resolution (optional — leave blank to acknowledge only)</Label>
              <Textarea
                rows={4}
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
                placeholder="What was reviewed, what explained the pattern, and what changed as a result."
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="ndis-notified"
                checked={notified}
                onCheckedChange={(v) => setNotified(v === true)}
              />
              <Label htmlFor="ndis-notified" className="text-xs font-normal">
                The NDIS Commission has been notified about this
              </Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setActioning(null)}>Cancel</Button>
            <Button disabled={action.isPending} onClick={() => action.mutate()}>
              {action.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
              {resolution.trim() ? "Resolve" : "Acknowledge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
