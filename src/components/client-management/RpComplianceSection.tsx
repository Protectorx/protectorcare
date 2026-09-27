// Restrictive-practice compliance clocks: the USE log (append-only — feeds the
// monthly report), the monthly reports to the Commissioner (nil months
// included), and behaviour support plans with their interim-1-month /
// comprehensive-6-month statutory clocks. Rows are created by the daily
// run_rp_monthly_cycle() job; this surface records what humans did about them.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CalendarClock, ClipboardList, FileCheck2 } from "lucide-react";
import { toast } from "sonner";
import { QueryError } from "@/components/QueryError";
import { format } from "date-fns";

const localNow = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function RpComplianceSection({ practiceTypes }: { practiceTypes: string[] }) {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [useOpen, setUseOpen] = useState(false);
  const [useForm, setUseForm] = useState({ client_id: "", practice_type: practiceTypes[0] ?? "physical", used_at: localNow(), duration_minutes: "", details: "" });
  const [bspOpen, setBspOpen] = useState(false);
  const [bspForm, setBspForm] = useState({ client_id: "", practitioner_name: "", engaged_on: new Date().toISOString().slice(0, 10) });
  const [submitReport, setSubmitReport] = useState<{ id: string; month: string } | null>(null);
  const [reportRef, setReportRef] = useState("");

  const { data: clients = [] } = useQuery({
    queryKey: ["rp_clients", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("clients").select("id, name").eq("tenant_id", tenant!.id).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
    enabled: !!tenant,
  });
  const clientName = (id: string | null) => clients.find((c) => c.id === id)?.name ?? "—";

  const { data: uses = [], error: usesError, refetch: refetch_uses, isFetching: usesFetching } = useQuery({
    queryKey: ["rp_uses", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("restrictive_practice_uses")
        .select("id, client_id, practice_type, used_at, duration_minutes")
        .eq("tenant_id", tenant!.id).order("used_at", { ascending: false }).limit(20);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; client_id: string | null; practice_type: string; used_at: string; duration_minutes: number | null }>;
    },
    enabled: !!tenant,
  });

  const { data: reports = [], error: reportsError, refetch: refetch_reports, isFetching: reportsFetching } = useQuery({
    queryKey: ["rp_monthly_reports", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("rp_monthly_reports")
        .select("id, period_month, due_at, status, use_count, nil_use, reference_number")
        .eq("tenant_id", tenant!.id).order("period_month", { ascending: false }).limit(12);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; period_month: string; due_at: string; status: string; use_count: number; nil_use: boolean; reference_number: string | null }>;
    },
    enabled: !!tenant,
  });

  const { data: bsps = [], error: bspsError, refetch: refetch_bsps, isFetching: bspsFetching } = useQuery({
    queryKey: ["bsps", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("behaviour_support_plans")
        .select("id, client_id, practitioner_name, engaged_on, interim_due, comprehensive_due, interim_lodged_at, comprehensive_lodged_at")
        .eq("tenant_id", tenant!.id).order("engaged_on", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; client_id: string; practitioner_name: string | null; engaged_on: string; interim_due: string | null; comprehensive_due: string | null; interim_lodged_at: string | null; comprehensive_lodged_at: string | null }>;
    },
    enabled: !!tenant,
  });

  const logUse = useMutation({
    mutationFn: async () => {
      if (!useForm.details.trim()) throw new Error("Describe what happened");
      const { error } = await dbUntyped.from("restrictive_practice_uses").insert({
        tenant_id: tenant!.id,
        client_id: useForm.client_id || null,
        practice_type: useForm.practice_type,
        used_at: new Date(useForm.used_at).toISOString(),
        duration_minutes: useForm.duration_minutes ? Number(useForm.duration_minutes) : null,
        details: useForm.details.trim(),
        logged_by: user?.id ?? null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["rp_uses"] });
      setUseOpen(false);
      setUseForm({ client_id: "", practice_type: practiceTypes[0] ?? "physical", used_at: localNow(), duration_minutes: "", details: "" });
      toast.success("Use logged — it will appear in the monthly report");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createBsp = useMutation({
    mutationFn: async () => {
      if (!bspForm.client_id) throw new Error("Choose the participant");
      const { error } = await dbUntyped.from("behaviour_support_plans").insert({
        tenant_id: tenant!.id, client_id: bspForm.client_id,
        practitioner_name: bspForm.practitioner_name || null,
        engaged_on: bspForm.engaged_on, created_by: user?.id ?? null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bsps"] });
      setBspOpen(false);
      toast.success("BSP engagement recorded — interim due in 1 month, comprehensive in 6");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const lodge = useMutation({
    mutationFn: async ({ id, which }: { id: string; which: "interim" | "comprehensive" }) => {
      const { error } = await dbUntyped.from("behaviour_support_plans")
        .update(which === "interim" ? { interim_lodged_at: new Date().toISOString() } : { comprehensive_lodged_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["bsps"] }); toast.success("Recorded"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const markReportSubmitted = useMutation({
    mutationFn: async () => {
      if (!submitReport) return;
      if (!reportRef.trim()) throw new Error("Reference number is required");
      const { error } = await dbUntyped.from("rp_monthly_reports")
        .update({ status: "submitted", submitted_at: new Date().toISOString(), submitted_by: user?.id ?? null, reference_number: reportRef.trim() })
        .eq("id", submitReport.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["rp_monthly_reports"] });
      setSubmitReport(null); setReportRef("");
      toast.success("Monthly report recorded as submitted");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const dueBadge = (due: string | null, lodged: string | null) => {
    if (lodged) return <Badge variant="outline">lodged {format(new Date(lodged), "dd MMM")}</Badge>;
    if (!due) return null;
    const overdue = due < new Date().toISOString().slice(0, 10);
    return <Badge variant={overdue ? "destructive" : "secondary"}>due {format(new Date(due), "dd MMM yyyy")}</Badge>;
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center justify-between">
            <span className="flex items-center gap-2"><ClipboardList className="h-4 w-4" /> Use log</span>
            <Button size="sm" onClick={() => setUseOpen(true)}>Log a use</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {usesError && <QueryError compact what="restrictive practice uses" error={usesError} onRetry={() => void refetch_uses()} retrying={usesFetching} />}
          {!usesError && uses.length === 0 && <p className="text-muted-foreground text-xs">No uses logged. Every use must be logged when it happens — it drives the monthly report.</p>}
          {uses.map((u) => (
            <div key={u.id} className="flex items-center justify-between border-b last:border-0 py-1">
              <span>{clientName(u.client_id)} · {u.practice_type}{u.duration_minutes ? ` · ${u.duration_minutes}m` : ""}</span>
              <span className="text-xs text-muted-foreground font-mono">{format(new Date(u.used_at), "dd/MM HH:mm")}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><FileCheck2 className="h-4 w-4" /> Monthly reports to the Commissioner</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {reportsError && <QueryError compact what="monthly reports" error={reportsError} onRetry={() => void refetch_reports()} retrying={reportsFetching} />}
          {!reportsError && reports.length === 0 && <p className="text-muted-foreground text-xs">Report rows appear automatically each month (nil-use months included).</p>}
          {reports.map((r) => (
            <div key={r.id} className="flex items-center justify-between border-b last:border-0 py-1 gap-2">
              <span>{format(new Date(r.period_month), "MMMM yyyy")} · {r.nil_use ? "nil use" : `${r.use_count} use${r.use_count === 1 ? "" : "s"}`}</span>
              <span className="flex items-center gap-2">
                <Badge variant={r.status === "overdue" ? "destructive" : r.status === "submitted" ? "default" : "secondary"}>{r.status}</Badge>
                {r.status !== "submitted" ? (
                  <Button size="sm" variant="outline" onClick={() => setSubmitReport({ id: r.id, month: r.period_month })}>Mark submitted</Button>
                ) : (
                  <span className="text-xs text-muted-foreground">{r.reference_number ?? ""}</span>
                )}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center justify-between">
            <span className="flex items-center gap-2"><CalendarClock className="h-4 w-4" /> Behaviour support plans</span>
            <Button size="sm" onClick={() => setBspOpen(true)}>Record practitioner engagement</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {bspsError && <QueryError compact what="behaviour support plans" error={bspsError} onRetry={() => void refetch_bsps()} retrying={bspsFetching} />}
          {!bspsError && bsps.length === 0 && <p className="text-muted-foreground text-xs">Interim BSP is due 1 month after the practitioner is engaged; comprehensive within 6 months.</p>}
          {bsps.map((b) => (
            <div key={b.id} className="flex flex-wrap items-center justify-between border-b last:border-0 py-1 gap-2">
              <span>{clientName(b.client_id)}{b.practitioner_name ? ` · ${b.practitioner_name}` : ""} · engaged {format(new Date(b.engaged_on), "dd MMM yyyy")}</span>
              <span className="flex items-center gap-2">
                <span className="text-xs">interim {dueBadge(b.interim_due, b.interim_lodged_at)}</span>
                {!b.interim_lodged_at && (
                  <Button size="sm" variant="outline" onClick={() => lodge.mutate({ id: b.id, which: "interim" })}>Interim lodged</Button>
                )}
                <span className="text-xs">comprehensive {dueBadge(b.comprehensive_due, b.comprehensive_lodged_at)}</span>
                {!b.comprehensive_lodged_at && (
                  <Button size="sm" variant="outline" onClick={() => lodge.mutate({ id: b.id, which: "comprehensive" })}>Comprehensive lodged</Button>
                )}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={useOpen} onOpenChange={setUseOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Log a restrictive-practice use</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Participant</Label>
              <Select value={useForm.client_id} onValueChange={(v) => setUseForm((p) => ({ ...p, client_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose participant" /></SelectTrigger>
                <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Practice type</Label>
              <Select value={useForm.practice_type} onValueChange={(v) => setUseForm((p) => ({ ...p, practice_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{practiceTypes.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>When it was used</Label>
                <Input type="datetime-local" value={useForm.used_at} onChange={(e) => setUseForm((p) => ({ ...p, used_at: e.target.value }))} />
              </div>
              <div>
                <Label>Duration (minutes)</Label>
                <Input type="number" min={0} value={useForm.duration_minutes} onChange={(e) => setUseForm((p) => ({ ...p, duration_minutes: e.target.value }))} />
              </div>
            </div>
            <div>
              <Label>What happened *</Label>
              <Textarea rows={3} value={useForm.details} onChange={(e) => setUseForm((p) => ({ ...p, details: e.target.value }))} />
            </div>
            <p className="text-xs text-muted-foreground">Use records are append-only — a mistake is corrected with a new record, never an edit.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUseOpen(false)}>Cancel</Button>
            <Button onClick={() => logUse.mutate()} disabled={logUse.isPending}>Log use</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bspOpen} onOpenChange={setBspOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record BSP practitioner engagement</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Participant *</Label>
              <Select value={bspForm.client_id} onValueChange={(v) => setBspForm((p) => ({ ...p, client_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose participant" /></SelectTrigger>
                <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Practitioner</Label>
              <Input value={bspForm.practitioner_name} onChange={(e) => setBspForm((p) => ({ ...p, practitioner_name: e.target.value }))} />
            </div>
            <div>
              <Label>Engaged on *</Label>
              <Input type="date" value={bspForm.engaged_on} onChange={(e) => setBspForm((p) => ({ ...p, engaged_on: e.target.value }))} />
              <p className="text-xs text-muted-foreground mt-1">
                The clocks run from this date: interim BSP due 1 month later, comprehensive within 6 months.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBspOpen(false)}>Cancel</Button>
            <Button onClick={() => createBsp.mutate()} disabled={createBsp.isPending}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!submitReport} onOpenChange={(o) => !o && setSubmitReport(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Record submission — {submitReport ? format(new Date(submitReport.month), "MMMM yyyy") : ""}
            </DialogTitle>
          </DialogHeader>
          <div>
            <Label>Commissioner portal reference *</Label>
            <Input value={reportRef} onChange={(e) => setReportRef(e.target.value)} placeholder="e.g. RP-2026-0042" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSubmitReport(null)}>Cancel</Button>
            <Button onClick={() => markReportSubmitted.mutate()} disabled={markReportSubmitted.isPending}>Submit</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
