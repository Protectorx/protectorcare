// Team reports. The key worker (or staff) opens one for a period; each team member adds their discipline's progress
// per goal; the key worker writes the summary and finalises it, which fixes what it says.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Printer } from "lucide-react";
import { toast } from "sonner";
import { EcReportView } from "./EcReportView";
import {
  disciplineLabel, ecApi, fmtDay, missingDisciplines, type EcContribution, type EcReport, type EcWorkspace,
} from "@/lib/early-childhood";

function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d));
  return t.toISOString().slice(0, 10);
}

export function EcReportsSection({ ws, today }: { ws: EcWorkspace; today: string }) {
  const [viewing, setViewing] = useState<EcReport | null>(null);
  const drafts = ws.reports.filter((r) => r.status === "draft");
  const finals = ws.reports.filter((r) => r.status === "final");

  return (
    <section className="space-y-3" aria-label="Team reports">
      <div>
        <h3 className="font-medium">Team reports</h3>
        <p className="text-sm text-muted-foreground">
          One report from the whole team, written by the key worker, naming each practitioner and their qualification.
        </p>
      </div>
      {ws.can_lead && <OpenReport ws={ws} today={today} />}
      {drafts.map((r) => <DraftReport key={r.id} ws={ws} report={r} onView={() => setViewing(r)} />)}
      {finals.length > 0 && (
        <ul className="space-y-1 text-sm">
          {finals.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2">
              <Badge>Final</Badge>
              <span className="font-medium">{r.title}</span>
              <span className="text-muted-foreground">{fmtDay(r.period_start)} to {fmtDay(r.period_end)}</span>
              <Button size="sm" variant="outline" onClick={() => setViewing(r)}>View</Button>
            </li>
          ))}
        </ul>
      )}
      {ws.reports.length === 0 && !ws.can_lead && (
        <p className="text-sm text-muted-foreground">No team reports yet. The key worker opens one when it is due.</p>
      )}
      <Dialog open={!!viewing} onOpenChange={(o) => { if (!o) setViewing(null); }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Team report</DialogTitle></DialogHeader>
          {viewing && <EcReportView report={viewing} childName={ws.child_name} liveGoals={ws.goals} liveTeam={ws.team} />}
          <DialogFooter className="print:hidden">
            <Button variant="outline" onClick={() => window.print()}><Printer className="mr-1 h-4 w-4" />Print</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function OpenReport({ ws, today }: { ws: EcWorkspace; today: string }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("Team progress report");
  const [start, setStart] = useState(addMonthsIso(today, -6));
  const [end, setEnd] = useState(today);
  const open = useMutation({
    mutationFn: () => ecApi.openReport({ clientId: ws.client_id, periodStart: start, periodEnd: end, title: title.trim() }),
    onSuccess: () => {
      toast.success("Report opened. The team has been asked for their updates.");
      qc.invalidateQueries({ queryKey: ["ec_workspace", ws.client_id] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const blocked = !title.trim() ? "Give the report a title." : !start || !end || end < start ? "Choose the period first." : null;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label className="text-xs" htmlFor="ec-report-title">Title</Label>
        <Input id="ec-report-title" className="w-64" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor="ec-report-start">From</Label>
        <Input id="ec-report-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs" htmlFor="ec-report-end">To</Label>
        <Input id="ec-report-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
      </div>
      <Button size="sm" disabled={!!blocked || open.isPending} onClick={() => open.mutate()}>Open a team report</Button>
      {blocked && <p className="w-full text-xs text-muted-foreground">{blocked}</p>}
    </div>
  );
}

function DraftReport({ ws, report, onView }: { ws: EcWorkspace; report: EcReport; onView: () => void }) {
  const qc = useQueryClient();
  const missing = missingDisciplines(report, ws.team);
  const del = useMutation({
    mutationFn: () => ecApi.deleteReport(report.id),
    onSuccess: () => { toast.success("Draft deleted"); qc.invalidateQueries({ queryKey: ["ec_workspace", ws.client_id] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">Draft</Badge>
        <span className="font-medium">{report.title}</span>
        <span className="text-sm text-muted-foreground">{fmtDay(report.period_start)} to {fmtDay(report.period_end)}</span>
        <Button size="sm" variant="outline" onClick={onView}>Preview</Button>
        {ws.can_lead && (
          <Button size="sm" variant="ghost" disabled={del.isPending}
                  onClick={() => { if (window.confirm("Delete this draft report and everyone's input to it?")) del.mutate(); }}>
            Delete draft
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {missing.length === 0 ? "Every team member has written something." : `Still to write: ${missing.join(", ")}.`}
      </p>
      {ws.my_discipline && <MyInput ws={ws} report={report} />}
      {ws.can_lead && <Finalise ws={ws} report={report} />}
    </div>
  );
}

function MyInput({ ws, report }: { ws: EcWorkspace; report: EcReport }) {
  const mine = report.contributions.filter((c) => c.employee_id === ws.my_employee_id);
  const targets: Array<{ goalId: string | null; label: string }> = [
    ...ws.goals.map((g) => ({ goalId: g.id as string | null, label: g.goal_text })),
    { goalId: null, label: "Other observations (not tied to one goal)" },
  ];
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Your input as {disciplineLabel(ws.my_discipline)}</p>
      {targets.map((t) => (
        <ContributionForm key={t.goalId ?? "general"} ws={ws} report={report} goalId={t.goalId} label={t.label}
                          existing={mine.find((c) => c.goal_id === t.goalId) ?? null} />
      ))}
    </div>
  );
}

function ContributionForm({ ws, report, goalId, label, existing }: {
  ws: EcWorkspace; report: EcReport; goalId: string | null; label: string; existing: EcContribution | null;
}) {
  const qc = useQueryClient();
  const [progress, setProgress] = useState(existing?.progress ?? "");
  const [baseline, setBaseline] = useState(existing?.baseline ?? "");
  const [outcome, setOutcome] = useState(existing?.outcome_measure ?? "");
  const [recs, setRecs] = useState(existing?.recommendations ?? "");
  const save = useMutation({
    mutationFn: () => ecApi.saveContribution({
      reportId: report.id, goalId, progress: progress.trim(), baseline: baseline.trim() || null,
      outcomeMeasure: outcome.trim() || null, recommendations: recs.trim() || null,
    }),
    onSuccess: () => { toast.success("Your input is saved"); qc.invalidateQueries({ queryKey: ["ec_workspace", ws.client_id] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="space-y-1 rounded-md bg-muted/40 p-2">
      <p className="text-sm">{label}</p>
      <Textarea aria-label={`Progress: ${label}`} maxLength={4000} rows={2} value={progress}
                onChange={(e) => setProgress(e.target.value)} placeholder="Progress in this period" />
      <div className="flex flex-wrap gap-2">
        <Input aria-label={`Baseline: ${label}`} className="w-56" maxLength={1000} value={baseline}
               onChange={(e) => setBaseline(e.target.value)} placeholder="Baseline measure (optional)" />
        <Input aria-label={`Outcome measure: ${label}`} className="w-56" maxLength={1000} value={outcome}
               onChange={(e) => setOutcome(e.target.value)} placeholder="Measure now (optional)" />
        <Input aria-label={`Recommendations: ${label}`} className="w-72" maxLength={2000} value={recs}
               onChange={(e) => setRecs(e.target.value)} placeholder="Recommendations (optional)" />
      </div>
      <span title={progress.trim() ? "Save your input" : "Write the progress first."} className="inline-flex">
        <Button size="sm" variant="outline" disabled={!progress.trim() || save.isPending} onClick={() => save.mutate()}>
          {existing ? "Update" : "Save"}
        </Button>
      </span>
    </div>
  );
}

function Finalise({ ws, report }: { ws: EcWorkspace; report: EcReport }) {
  const qc = useQueryClient();
  const [summary, setSummary] = useState(report.summary ?? "");
  const [next, setNext] = useState(report.next_steps ?? "");
  const [people, setPeople] = useState(report.people_involved ?? "");
  const [started, setStarted] = useState(report.services_started ?? "");
  const fin = useMutation({
    mutationFn: () => ecApi.finaliseReport({
      reportId: report.id, summary: summary.trim(), nextSteps: next.trim() || null, peopleInvolved: people.trim() || null,
      servicesStarted: started || null,
    }),
    onSuccess: () => { toast.success("Report finalised"); qc.invalidateQueries({ queryKey: ["ec_workspace", ws.client_id] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const blocked = report.contributions.length === 0
    ? "Wait for at least one team member's input."
    : !summary.trim() ? "Write the key worker summary first."
      : started && started > report.period_end ? "Services cannot start after the report period ends." : null;
  return (
    <div className="space-y-2 border-t pt-2">
      <p className="text-sm font-medium">Key worker summary and sign-off</p>
      <Textarea aria-label="Key worker summary" maxLength={8000} rows={3} value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Outcomes in this period and how the supports helped toward the child's goals" />
      <Textarea aria-label="Next steps and recommendations" maxLength={4000} rows={2} value={next}
                onChange={(e) => setNext(e.target.value)} placeholder="Future goals and recommended supports (optional)" />
      <Input aria-label="People involved" maxLength={1000} value={people} onChange={(e) => setPeople(e.target.value)}
             placeholder="People in the child's life involved in the supports, e.g. parents, kindy educator (optional)" />
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label className="text-xs" htmlFor={`ec-started-${report.id}`}>Services started (the NDIA asks for it)</Label>
          <Input id={`ec-started-${report.id}`} type="date" value={started} onChange={(e) => setStarted(e.target.value)} />
        </div>
        <Button size="sm" disabled={!!blocked || fin.isPending} onClick={() => fin.mutate()}>Finalise report</Button>
      </div>
      <p className="text-xs text-muted-foreground">{blocked ?? "Once finalised, the report can no longer change."}</p>
    </div>
  );
}
