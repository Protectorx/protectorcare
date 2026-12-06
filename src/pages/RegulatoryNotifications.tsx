import { useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { AlertTriangle, CheckCircle2, Clock, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { format, formatDistanceToNow } from "date-fns";
import { ModuleHeader } from "@/components/ModuleHeader";

type RegNotif = {
  id: string;
  incident_id: string;
  client_id: string | null;
  regulator: "acecqa" | "ndis_commission" | "sirs" | "acqsc";
  /** Stored programme; older rows may hold values for programmes no longer offered. */
  program: string;
  priority: 1 | 2;
  status: "pending" | "submitted" | "acknowledged" | "overdue" | "withdrawn";
  kind?: "notify" | "final" | null;
  due_at: string;
  submitted_at: string | null;
  reference_number: string | null;
  notes: string | null;
  payload: Record<string, unknown>;
  created_at: string;
};

const REGULATOR_LABEL: Record<RegNotif["regulator"], string> = {
  acecqa: "ACECQA", // kept so rows already stored for this regulator still show a label
  ndis_commission: "NDIS Commission",
  sirs: "SIRS (Aged Care)",
  acqsc: "ACQSC (Aged Care)",
};

// NDIS Rules s20(3): the seven content fields a notification must carry.
// Drafts save freely; only the SUBMIT transition is gated (also DB-enforced).
const S20_FIELDS: Array<{ key: string; label: string }> = [
  { key: "provider_details", label: "Provider details" },
  { key: "description", label: "Description of the incident" },
  { key: "impact_harm", label: "Impact / harm to the person affected" },
  { key: "immediate_actions", label: "Immediate actions taken" },
  { key: "notifier_contact", label: "Notifier name and contact" },
  { key: "when_where", label: "Time, date and place" },
  { key: "persons_involved", label: "Persons involved" },
];

function statusVariant(status: RegNotif["status"]): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "pending": return "secondary";
    case "submitted": return "default";
    case "acknowledged": return "default";
    case "overdue": return "destructive";
    case "withdrawn": return "outline";
  }
}

export default function RegulatoryNotifications() {
  const [rows, setRows] = useState<RegNotif[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<RegNotif | null>(null);
  const [refNum, setRefNum] = useState("");
  const [notes, setNotes] = useState("");
  const [s20, setS20] = useState<Record<string, string>>({});

  const needsS20 = (r: RegNotif | null) =>
    !!r && r.regulator === "ndis_commission" && (r.kind ?? "notify") === "notify";

  function openDialog(r: RegNotif) {
    setActive(r);
    const draft = (r.payload as { s20?: Record<string, string> } | null)?.s20 ?? {};
    setS20({ ...draft });
  }

  async function load() {
    setLoading(true);
    const { data, error } = await supabase
      .from("regulatory_notifications")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) {
      toast.error("Failed to load regulatory notifications", { description: error.message });
    } else {
      setRows((data ?? []) as RegNotif[]);
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  const counts = useMemo(() => ({
    pending: rows.filter(r => r.status === "pending").length,
    overdue: rows.filter(r => r.status === "overdue").length,
    submitted: rows.filter(r => r.status === "submitted" || r.status === "acknowledged").length,
  }), [rows]);

  async function saveS20Draft() {
    if (!active) return;
    const { error } = await supabase
      .from("regulatory_notifications")
      .update({ payload: { ...((active.payload as object) ?? {}), s20 } })
      .eq("id", active.id);
    if (error) toast.error("Couldn't save the draft", { description: error.message });
    else { toast.success("s20 draft saved — you can finish it later"); load(); }
  }

  async function markSubmitted() {
    if (!active) return;
    if (!refNum.trim()) {
      toast.error("Reference number is required");
      return;
    }
    if (needsS20(active)) {
      const missing = S20_FIELDS.filter((f) => !(s20[f.key] ?? "").trim());
      if (missing.length > 0) {
        toast.error("The s20 notification is incomplete", {
          description: `Still needed: ${missing.map((m) => m.label).join(", ")}. Save a draft and finish later, or complete it now.`,
        });
        return;
      }
    }
    const { error } = await supabase
      .from("regulatory_notifications")
      .update({
        status: "submitted",
        submitted_at: new Date().toISOString(),
        reference_number: refNum.trim(),
        notes: notes.trim() || null,
        ...(needsS20(active) ? { payload: { ...((active.payload as object) ?? {}), s20 } } : {}),
      })
      .eq("id", active.id);
    if (error) {
      toast.error("Failed to update", { description: error.message });
      return;
    }
    toast.success("Marked as submitted");
    setActive(null);
    setRefNum("");
    setNotes("");
    load();
  }

  async function requireFinalReport(r: RegNotif) {
    const { error } = await supabase.rpc("require_final_report" as never, { _notification_id: r.id } as never);
    if (error) toast.error("Couldn't record the final-report requirement", { description: error.message });
    else { toast.success("Final report clock started — due in 60 business days"); load(); }
  }

  return (
    <div className="space-y-6">
      <Helmet>
        <title>Regulatory Notifications | ProtectorCare</title>
        <meta
          name="description"
          content="Track reportable incidents that must be submitted to the NDIS Commission or Aged Care SIRS."
        />
      </Helmet>

      <ModuleHeader
        icon={ShieldAlert}
        iconClassName="text-destructive"
        title="Regulatory Notifications"
        description="Reportable incidents auto-routed to the correct regulator (NDIS Commission or SIRS)."
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" /> Pending
            </CardTitle>
          </CardHeader>
          <CardContent><p className="text-2xl font-bold">{counts.pending}</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive" /> Overdue
            </CardTitle>
          </CardHeader>
          <CardContent><p className="text-2xl font-bold text-destructive">{counts.overdue}</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-primary" /> Submitted
            </CardTitle>
          </CardHeader>
          <CardContent><p className="text-2xl font-bold">{counts.submitted}</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>All notifications</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No regulatory notifications yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Regulator</TableHead>
                  <TableHead>Priority</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(r => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      {REGULATOR_LABEL[r.regulator]}
                      {(r.kind ?? "notify") === "final" && (
                        <Badge variant="outline" className="ml-2">final report</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={r.priority === 1 ? "destructive" : "secondary"}>
                        P{r.priority}
                      </Badge>
                    </TableCell>
                    <TableCell><Badge variant={statusVariant(r.status)}>{r.status}</Badge></TableCell>
                    <TableCell className="text-sm">
                      {format(new Date(r.due_at), "dd/MM/yyyy HH:mm")}
                      <span className="text-muted-foreground ml-1 text-xs">
                        ({formatDistanceToNow(new Date(r.due_at), { addSuffix: true })})
                      </span>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {format(new Date(r.created_at), "dd/MM/yyyy")}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.status === "pending" || r.status === "overdue" ? (
                        <Dialog open={active?.id === r.id} onOpenChange={(o) => !o && setActive(null)}>
                          <DialogTrigger asChild>
                            <Button size="sm" onClick={() => openDialog(r)}>
                              {needsS20(r) ? "s20 notification" : "Mark submitted"}
                            </Button>
                          </DialogTrigger>
                          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
                            <DialogHeader>
                              <DialogTitle>Record submission to {REGULATOR_LABEL[r.regulator]}</DialogTitle>
                            </DialogHeader>
                            <div className="space-y-3">
                              {needsS20(r) && (
                                <>
                                  <p className="text-xs text-muted-foreground">
                                    The s20 notification requires all seven fields before it can be
                                    marked submitted. Partial drafts save freely — finish any time
                                    before the deadline.
                                  </p>
                                  {S20_FIELDS.map((f) => (
                                    <div key={f.key}>
                                      <Label htmlFor={`s20-${f.key}`}>{f.label} *</Label>
                                      <Textarea
                                        id={`s20-${f.key}`}
                                        rows={2}
                                        value={s20[f.key] ?? ""}
                                        onChange={(e) => setS20((p) => ({ ...p, [f.key]: e.target.value }))}
                                      />
                                    </div>
                                  ))}
                                </>
                              )}
                              <div>
                                <Label htmlFor="ref">Reference number *</Label>
                                <Input
                                  id="ref"
                                  value={refNum}
                                  onChange={(e) => setRefNum(e.target.value)}
                                  placeholder="e.g. NDIS-2026-0042"
                                />
                              </div>
                              <div>
                                <Label htmlFor="notes">Notes (optional)</Label>
                                <Textarea
                                  id="notes"
                                  value={notes}
                                  onChange={(e) => setNotes(e.target.value)}
                                  placeholder="Anything worth recording about the submission"
                                />
                              </div>
                            </div>
                            <DialogFooter>
                              <Button variant="outline" onClick={() => setActive(null)}>Cancel</Button>
                              {needsS20(r) && (
                                <Button variant="secondary" onClick={saveS20Draft}>Save draft</Button>
                              )}
                              <Button onClick={markSubmitted}>Submit</Button>
                            </DialogFooter>
                          </DialogContent>
                        </Dialog>
                      ) : (
                        <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                          {r.reference_number ?? "—"}
                          {r.status === "submitted" && r.regulator === "ndis_commission"
                            && (r.kind ?? "notify") === "notify"
                            && !rows.some((x) => x.incident_id === r.incident_id && (x.kind ?? "notify") === "final") && (
                            <Button size="sm" variant="outline" onClick={() => requireFinalReport(r)}>
                              Final report required
                            </Button>
                          )}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
