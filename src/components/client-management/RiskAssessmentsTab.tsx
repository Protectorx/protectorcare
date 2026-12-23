import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, History, Loader2, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { reportSaveError } from "@/lib/form-feedback";
import {
  ASSESSMENT_TYPES, AT_RISK, ALL_REVIEW_REASONS, CONSEQUENCES, HAZARD_CATEGORIES, LIKELIHOODS, MAX_HAZARDS,
  RATING_CLASS, RATING_LABEL, REVIEW_REASONS, STATUS_LABEL, defaultReviewDue, emptyHazard, hazardProblems,
  hazardToDraft, hazardsPayload, labelOf, overallRating, reviewState, riskRating,
  type HazardDraft, type RiskAssessment, type RiskHazard, type RiskRating,
} from "@/lib/risk-assessment";

/**
 * Client risk assessments (parity A07).
 *
 * Every rule lives in the database (20261223120000_client_risk_assessments.sql): who may read, who may write,
 * that only staff approve, that approved versions never change, and the review alerts. This screen only offers
 * what the caller may do and shows ratings before saving; a refused action comes back as the database's sentence.
 */

const localToday = () => new Date().toLocaleDateString("en-CA");
const fmtDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "-";
/** A timestamp shown as the viewer's own calendar day (an approval at 8am in Sydney is still that day). */
const fmtStamp = (ts: string | null | undefined) =>
  ts ? new Date(ts).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "-";

function RatingBadge({ rating }: { rating: RiskRating | null | undefined }) {
  if (!rating) return <span className="text-xs text-muted-foreground">Not rated</span>;
  return <Badge variant="outline" className={cn("font-medium", RATING_CLASS[rating])}>{RATING_LABEL[rating]}</Badge>;
}

function ReviewBadge({ due, today }: { due: string | null; today: string }) {
  const s = reviewState(due, today);
  if (s === "none") return null;
  if (s === "overdue") return <Badge variant="destructive">Review overdue since {fmtDate(due)}</Badge>;
  if (s === "due_soon") return <Badge className="bg-amber-100 text-amber-900 border-amber-300" variant="outline">Review due {fmtDate(due)}</Badge>;
  return <span className="text-xs text-muted-foreground">Next review {fmtDate(due)}</span>;
}

interface DraftForm {
  id: string | null;
  version: number;
  title: string;
  assessment_type: string;
  summary: string;
  review_interval_months: number;
  assessed_on: string;
  review_note: string;
  hazards: HazardDraft[];
}

const blankForm = (): DraftForm => ({
  id: null, version: 1, title: "", assessment_type: "general", summary: "", review_interval_months: 12,
  assessed_on: localToday(), review_note: "", hazards: [emptyHazard()],
});

interface Series {
  seriesId: string;
  current: RiskAssessment | null;
  draft: RiskAssessment | null;
  versions: RiskAssessment[];
}

interface Props {
  /** Fixed client (the coordination workspace): no client picker and no organisation-wide due list. */
  clientId?: string;
}

export default function RiskAssessmentsTab({ clientId: fixedClientId }: Props = {}) {
  const { tenantId, user, hasRole } = useAuth();
  const qc = useQueryClient();
  const location = useLocation();
  // an auditor writes nothing, whatever other role it holds (the database refuses it)
  const isStaff = (hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin")) && !hasRole("auditor");
  const today = localToday();

  const [pickedClientId, setClientId] = useState(() => new URLSearchParams(location.search).get("client") ?? "");
  // follow ?client= on every navigation (an alert's link while this tab is already open does not remount it)
  useEffect(() => {
    const c = new URLSearchParams(location.search).get("client");
    if (c && !fixedClientId) setClientId(c);
  }, [location.key, location.search, fixedClientId]);
  const clientId = fixedClientId ?? pickedClientId;
  const [discarding, setDiscarding] = useState<RiskAssessment | null>(null);
  const [editor, setEditor] = useState<DraftForm | null>(null);
  const [viewing, setViewing] = useState<RiskAssessment | null>(null);
  const [historyOf, setHistoryOf] = useState<Series | null>(null);
  const [approving, setApproving] = useState<{ a: RiskAssessment; due: string } | null>(null);
  const [reviewing, setReviewing] = useState<{ a: RiskAssessment; reason: string; note: string } | null>(null);
  const [archiving, setArchiving] = useState<{ a: RiskAssessment; reason: string } | null>(null);

  const { data: clients = [] } = useQuery({
    queryKey: ["risk-clients", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients")
        .select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });
  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? "Client";

  // Reviews due across the organisation (staff and office readers see every client's; a worker's list is empty
  // unless they are rostered, and then only the current versions RLS shows them).
  const { data: dueList = [] } = useQuery({
    queryKey: ["risk-due", tenantId],
    enabled: !!tenantId && !fixedClientId,
    queryFn: async () => {
      const horizon = new Date(); horizon.setDate(horizon.getDate() + 30);
      // joined to the client so a soft-deleted client's assessments drop out here, whatever the size of the client list
      const { data, error } = await dbUntyped.from("client_risk_assessments")
        .select("id, client_id, title, next_review_due, overall_rating, clients!inner(name, deleted_at)")
        .eq("status", "approved").is("clients.deleted_at", null)
        .lte("next_review_due", horizon.toLocaleDateString("en-CA"))
        .order("next_review_due").limit(50);
      if (error) throw error;
      return (data ?? []) as (Pick<RiskAssessment, "id" | "client_id" | "title" | "next_review_due" | "overall_rating">
        & { clients: { name: string } | null })[];
    },
  });

  const { data: isCoordinator = false } = useQuery({
    queryKey: ["risk-coordinator", clientId, user?.id],
    enabled: !!clientId && !!user?.id && !isStaff && !hasRole("auditor"),
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("coordinator_assignments").select("id")
        .eq("client_id", clientId).eq("user_id", user!.id).eq("is_active", true).limit(1);
      if (error) throw error;
      return (data ?? []).length > 0;
    },
  });
  // a soft-deleted client (reached by a stale link) is not in the list: its assessments are history, nothing more is
  // done with them, so no action is offered
  const clientActive = !!fixedClientId || clients.some((c) => c.id === clientId);
  const canWrite = clientActive && (isStaff || (isCoordinator && !hasRole("auditor")));
  const canApprove = clientActive && isStaff;
  const dueShown = dueList;

  const { data, isLoading } = useQuery({
    queryKey: ["risk-assessments", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data: rows, error } = await dbUntyped.from("client_risk_assessments").select("*")
        .eq("client_id", clientId).order("version", { ascending: false });
      if (error) throw error;
      const list = (rows ?? []) as RiskAssessment[];
      const ids = list.map((r) => r.id);
      let hazards: RiskHazard[] = [];
      if (ids.length) {
        const { data: hz, error: he } = await dbUntyped.from("client_risk_hazards").select("*")
          .in("assessment_id", ids).order("position");
        if (he) throw he;
        hazards = (hz ?? []) as RiskHazard[];
      }
      return { list, hazards };
    },
  });

  const series: Series[] = useMemo(() => {
    const by = new Map<string, Series>();
    for (const a of data?.list ?? []) {
      const s = by.get(a.series_id) ?? { seriesId: a.series_id, current: null, draft: null, versions: [] };
      s.versions.push(a);
      if (a.status === "draft") s.draft = a;
      if (a.status === "approved" || (a.status === "archived" && !s.current)) s.current = a;
      by.set(a.series_id, s);
    }
    const rank = (s: Series) => (s.current?.status === "archived" ? 1 : 0);
    return [...by.values()].sort((x, y) => rank(x) - rank(y)
      || (x.current?.next_review_due ?? "9999").localeCompare(y.current?.next_review_due ?? "9999"));
  }, [data]);
  const hazardsOf = (id: string) => (data?.hazards ?? []).filter((h) => h.assessment_id === id);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["risk-assessments", clientId] });
    qc.invalidateQueries({ queryKey: ["risk-due", tenantId] });
  };

  const save = useMutation({
    mutationFn: async (f: DraftForm) => {
      const problems = f.hazards.flatMap((h, i) => hazardProblems(h).map((p) => `Hazard ${i + 1}: ${p}`));
      if (!f.title.trim()) problems.unshift("Give the assessment a title.");
      if (problems.length) throw new Error(problems[0]);
      const { error } = await dbRpc<string>("risk_assessment_save_draft", {
        _assessment_id: f.id, _client_id: f.id ? null : clientId, _title: f.title.trim(),
        _assessment_type: f.assessment_type, _summary: f.summary.trim() || null,
        _review_interval_months: f.review_interval_months, _assessed_on: f.assessed_on || null,
        _review_note: f.review_note.trim() || null, _hazards: hazardsPayload(f.hazards),
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Draft saved"); setEditor(null); refresh(); },
    onError: (e) => reportSaveError(e, { entity: "risk assessment", verb: "save" }),
  });

  const approve = useMutation({
    mutationFn: async ({ a, due }: { a: RiskAssessment; due: string }) => {
      const { error } = await dbRpc("risk_assessment_approve", { _assessment_id: a.id, _next_review_due: due || null });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Risk assessment approved"); setApproving(null); refresh(); },
    onError: (e) => reportSaveError(e, { entity: "risk assessment", verb: "approve" }),
  });

  const startReview = useMutation({
    mutationFn: async ({ a, reason, note }: { a: RiskAssessment; reason: string; note: string }) => {
      const { data: id, error } = await dbRpc<string>("risk_assessment_start_review", {
        _assessment_id: a.id, _reason: reason, _note: note.trim() || null,
      });
      if (error) throw error;
      return id;
    },
    onSuccess: () => { toast.success("Review started: edit the draft, then approve it"); setReviewing(null); refresh(); },
    onError: (e) => reportSaveError(e, { entity: "review", verb: "start" }),
  });

  const discard = useMutation({
    mutationFn: async (a: RiskAssessment) => {
      const { error } = await dbRpc("risk_assessment_discard_draft", { _assessment_id: a.id });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Draft discarded"); setDiscarding(null); refresh(); },
    onError: (e) => reportSaveError(e, { entity: "draft", verb: "discard" }),
  });

  const archive = useMutation({
    mutationFn: async ({ a, reason }: { a: RiskAssessment; reason: string }) => {
      if (!reason.trim()) throw new Error("Say why the assessment is archived.");
      const { error } = await dbRpc("risk_assessment_archive", { _assessment_id: a.id, _reason: reason.trim() });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Risk assessment archived"); setArchiving(null); refresh(); },
    onError: (e) => reportSaveError(e, { entity: "risk assessment", verb: "archive" }),
  });

  const openDraft = (a: RiskAssessment) => setEditor({
    id: a.id, version: a.version, title: a.title, assessment_type: a.assessment_type, summary: a.summary ?? "",
    review_interval_months: a.review_interval_months, assessed_on: a.assessed_on, review_note: a.review_note ?? "",
    hazards: hazardsOf(a.id).map(hazardToDraft),
  });

  const setHazard = (i: number, patch: Partial<HazardDraft>) =>
    setEditor((f) => f && ({ ...f, hazards: f.hazards.map((h, j) => (j === i ? { ...h, ...patch } : h)) }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        {!fixedClientId && (
          <div className="space-y-1">
            <Label htmlFor="ra-client">Client</Label>
            <Select value={clientId} onValueChange={setClientId}>
              <SelectTrigger id="ra-client" className="w-72"><SelectValue placeholder="Choose a client" /></SelectTrigger>
              <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        {clientId && canWrite && (
          <Button onClick={() => setEditor(blankForm())}><Plus className="mr-2 h-4 w-4" />New risk assessment</Button>
        )}
      </div>

      {dueShown.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><CalendarClock className="h-4 w-4" />Reviews due in the next 30 days</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow><TableHead>Client</TableHead><TableHead>Assessment</TableHead><TableHead>Rating</TableHead><TableHead>Review</TableHead></TableRow></TableHeader>
              <TableBody>
                {dueShown.map((d) => (
                  <TableRow key={d.id} className="cursor-pointer" onClick={() => setClientId(d.client_id)}>
                    <TableCell>{d.clients?.name ?? clientName(d.client_id)}</TableCell>
                    <TableCell>{d.title}</TableCell>
                    <TableCell><RatingBadge rating={d.overall_rating} /></TableCell>
                    <TableCell><ReviewBadge due={d.next_review_due} today={today} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!clientId ? (
        <p className="text-sm text-muted-foreground">Choose a client to see their risk assessments.</p>
      ) : isLoading ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      ) : series.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">
          <ShieldAlert className="mx-auto mb-2 h-6 w-6" />No risk assessments for {clientName(clientId)} yet.
        </CardContent></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {series.map((s) => {
            const shown = s.current ?? s.draft!;
            return (
              <Card key={s.seriesId} className={cn(shown.status === "archived" && "opacity-70")}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <CardTitle className="text-base">{shown.title}</CardTitle>
                      <p className="text-xs text-muted-foreground">
                        {labelOf(ASSESSMENT_TYPES, shown.assessment_type)} · version {shown.version} · {STATUS_LABEL[shown.status]}
                      </p>
                    </div>
                    <RatingBadge rating={s.current?.overall_rating ?? overallRating(hazardsOf(shown.id))} />
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {s.current?.status === "approved" && <ReviewBadge due={s.current.next_review_due} today={today} />}
                  {s.current?.status === "archived" && <p className="text-xs text-muted-foreground">Archived: {s.current.archive_reason}</p>}
                  {s.draft && (
                    <p className="flex items-center gap-1 text-xs text-amber-800"><AlertTriangle className="h-3.5 w-3.5" />
                      Draft version {s.draft.version} ({labelOf(ALL_REVIEW_REASONS, s.draft.review_reason)}) is waiting for approval.
                    </p>
                  )}
                  <p className="text-sm">{hazardsOf(shown.id).length} hazard{hazardsOf(shown.id).length === 1 ? "" : "s"}{shown.summary ? ` · ${shown.summary}` : ""}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => setViewing(shown)}>View</Button>
                    {s.draft && <Button size="sm" variant="outline" onClick={() => setViewing(s.draft)}>View draft</Button>}
                    {s.draft && canWrite && <Button size="sm" variant="outline" onClick={() => openDraft(s.draft!)}>Edit draft</Button>}
                    {s.draft && canApprove && (
                      <Button size="sm" onClick={() => setApproving({ a: s.draft!, due: defaultReviewDue(s.draft!.assessed_on, s.draft!.review_interval_months) })}>Approve</Button>
                    )}
                    {s.draft && canWrite && (
                      <Button size="sm" variant="ghost" onClick={() => setDiscarding(s.draft)} disabled={discard.isPending}>
                        <Trash2 className="mr-1 h-3.5 w-3.5" />Discard draft
                      </Button>
                    )}
                    {!s.draft && s.current?.status === "approved" && canWrite && (
                      <Button size="sm" variant="outline" onClick={() => setReviewing({ a: s.current!, reason: "scheduled", note: "" })}>Start review</Button>
                    )}
                    {s.current?.status === "approved" && canApprove && (
                      <Button size="sm" variant="ghost" onClick={() => setArchiving({ a: s.current!, reason: "" })}>Archive</Button>
                    )}
                    {s.versions.length > 1 && (
                      <Button size="sm" variant="ghost" onClick={() => setHistoryOf(s)}><History className="mr-1 h-3.5 w-3.5" />History</Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* the editor */}
      <Dialog open={!!editor} onOpenChange={(o) => !o && setEditor(null)}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editor?.id ? "Edit draft" : "New risk assessment"}</DialogTitle>
            <DialogDescription>
              Rate each hazard before and after its controls. Likelihood x consequence gives the rating; the assessment
              is rated by its worst hazard after controls. A manager approves the draft.
            </DialogDescription>
          </DialogHeader>
          {editor && (
            <div className="space-y-4">
              <div className="grid gap-3 md:grid-cols-4">
                <div className="space-y-1 md:col-span-2">
                  <Label htmlFor="ra-title">Title</Label>
                  <Input id="ra-title" value={editor.title} maxLength={200} onChange={(e) => setEditor({ ...editor, title: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ra-type">Type</Label>
                  <Select value={editor.assessment_type} onValueChange={(v) => setEditor({ ...editor, assessment_type: v })}>
                    <SelectTrigger id="ra-type"><SelectValue /></SelectTrigger>
                    <SelectContent>{ASSESSMENT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ra-on">Assessed on</Label>
                  <Input id="ra-on" type="date" max={today} value={editor.assessed_on} onChange={(e) => setEditor({ ...editor, assessed_on: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ra-int">Review every (months)</Label>
                  <Input id="ra-int" type="number" min={1} max={24} value={editor.review_interval_months}
                    onChange={(e) => setEditor({ ...editor, review_interval_months: Math.min(24, Math.max(1, Number(e.target.value) || 12)) })} />
                </div>
                <div className="space-y-1 md:col-span-3">
                  <Label htmlFor="ra-summary">Summary</Label>
                  <Input id="ra-summary" value={editor.summary} maxLength={4000} onChange={(e) => setEditor({ ...editor, summary: e.target.value })} />
                </div>
                {editor.version > 1 && (
                  <div className="space-y-1 md:col-span-4">
                    <Label htmlFor="ra-note">What changed in this review</Label>
                    <Textarea id="ra-note" rows={2} value={editor.review_note} maxLength={2000} onChange={(e) => setEditor({ ...editor, review_note: e.target.value })} />
                  </div>
                )}
              </div>

              <div className="space-y-3">
                {editor.hazards.map((h, i) => {
                  const before = riskRating(h.likelihood * h.consequence);
                  const after = riskRating(h.residual_likelihood * h.residual_consequence);
                  const problems = h.hazard.trim() ? hazardProblems(h) : [];
                  return (
                    <div key={i} className="rounded-md border p-3 space-y-3">
                      <div className="flex items-start gap-2">
                        <div className="flex-1 space-y-1">
                          <Label htmlFor={`ra-h${i}`}>Hazard {i + 1}</Label>
                          <Input id={`ra-h${i}`} value={h.hazard} maxLength={500} placeholder="e.g. Falls getting out of the shower"
                            onChange={(e) => setHazard(i, { hazard: e.target.value })} />
                        </div>
                        <div className="w-48 space-y-1">
                          <Label>Category</Label>
                          <Select value={h.category} onValueChange={(v) => setHazard(i, { category: v })}>
                            <SelectTrigger aria-label={`Hazard ${i + 1} category`}><SelectValue /></SelectTrigger>
                            <SelectContent>{HAZARD_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                        <Button variant="ghost" size="icon" className="mt-6" aria-label={`Remove hazard ${i + 1}`}
                          onClick={() => setEditor({ ...editor, hazards: editor.hazards.filter((_, j) => j !== i) })}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="flex flex-wrap items-center gap-4 text-sm">
                        <span className="text-muted-foreground">At risk:</span>
                        {AT_RISK.map((r) => (
                          <label key={r.value} className="flex items-center gap-1.5">
                            <Checkbox checked={h.at_risk.includes(r.value)} onCheckedChange={(c) => setHazard(i, {
                              at_risk: c ? [...h.at_risk, r.value] : h.at_risk.filter((x) => x !== r.value),
                            })} />{r.label}
                          </label>
                        ))}
                      </div>
                      <div className="grid gap-3 md:grid-cols-2">
                        <ScorePair label="Before controls" l={h.likelihood} c={h.consequence} rating={before} idx={i}
                          onL={(v) => setHazard(i, { likelihood: v })} onC={(v) => setHazard(i, { consequence: v })} />
                        <ScorePair label="After controls" l={h.residual_likelihood} c={h.residual_consequence} rating={after} idx={i}
                          onL={(v) => setHazard(i, { residual_likelihood: v })} onC={(v) => setHazard(i, { residual_consequence: v })} />
                      </div>
                      <div className="grid gap-3 md:grid-cols-3">
                        <div className="space-y-1 md:col-span-2">
                          <Label htmlFor={`ra-c${i}`}>Controls</Label>
                          <Textarea id={`ra-c${i}`} rows={2} value={h.controls} maxLength={4000} onChange={(e) => setHazard(i, { controls: e.target.value })} />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor={`ra-r${i}`}>Responsible</Label>
                          <Input id={`ra-r${i}`} value={h.responsible} maxLength={200} placeholder="e.g. Support worker" onChange={(e) => setHazard(i, { responsible: e.target.value })} />
                        </div>
                      </div>
                      {problems.length > 0 && <p role="alert" className="text-xs text-destructive">{problems.join(" ")}</p>}
                    </div>
                  );
                })}
                <Button variant="outline" size="sm" disabled={editor.hazards.length >= MAX_HAZARDS}
                  onClick={() => setEditor({ ...editor, hazards: [...editor.hazards, emptyHazard()] })}>
                  <Plus className="mr-1 h-4 w-4" />Add hazard
                </Button>
              </div>
              <p className="text-sm">Overall rating after controls: <RatingBadge rating={overallRating(editor.hazards)} /></p>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditor(null)}>Cancel</Button>
            <Button onClick={() => editor && save.mutate(editor)} disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* one version, read-only */}
      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          {viewing && (
            <>
              <DialogHeader>
                <DialogTitle>{viewing.title} (version {viewing.version}, {STATUS_LABEL[viewing.status].toLowerCase()})</DialogTitle>
                <DialogDescription>
                  {labelOf(ASSESSMENT_TYPES, viewing.assessment_type)} · assessed {fmtDate(viewing.assessed_on)} ·
                  {" "}{labelOf(ALL_REVIEW_REASONS, viewing.review_reason)}
                  {viewing.approved_at ? ` · approved ${fmtStamp(viewing.approved_at)}` : ""}
                  {viewing.next_review_due ? ` · next review ${fmtDate(viewing.next_review_due)}` : ""}
                </DialogDescription>
              </DialogHeader>
              {viewing.summary && <p className="text-sm">{viewing.summary}</p>}
              {viewing.review_note && <p className="text-sm text-muted-foreground">Review note: {viewing.review_note}</p>}
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Hazard</TableHead><TableHead>At risk</TableHead><TableHead>Before</TableHead>
                  <TableHead>Controls</TableHead><TableHead>After</TableHead><TableHead>Responsible</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {hazardsOf(viewing.id).map((h) => (
                    <TableRow key={h.id}>
                      <TableCell><div className="font-medium">{h.hazard}</div><div className="text-xs text-muted-foreground">{labelOf(HAZARD_CATEGORIES, h.category)}</div></TableCell>
                      <TableCell className="text-xs">{h.at_risk.map((r) => labelOf(AT_RISK, r)).join(", ")}</TableCell>
                      <TableCell><RatingBadge rating={riskRating(h.inherent_score)} /><div className="text-xs text-muted-foreground">{h.likelihood} x {h.consequence}</div></TableCell>
                      <TableCell className="max-w-xs whitespace-pre-wrap text-xs">{h.controls ?? "-"}</TableCell>
                      <TableCell><RatingBadge rating={h.residual_rating} /><div className="text-xs text-muted-foreground">{h.residual_likelihood} x {h.residual_consequence}</div></TableCell>
                      <TableCell className="text-xs">{h.responsible ?? "-"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* history */}
      <Dialog open={!!historyOf} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>History</DialogTitle></DialogHeader>
          <Table>
            <TableHeader><TableRow><TableHead>Version</TableHead><TableHead>Status</TableHead><TableHead>Reason</TableHead><TableHead>Assessed</TableHead><TableHead>Rating</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {historyOf?.versions.map((v) => (
                <TableRow key={v.id}>
                  <TableCell>{v.version}</TableCell>
                  <TableCell>{STATUS_LABEL[v.status]}</TableCell>
                  <TableCell className="text-xs">{labelOf(ALL_REVIEW_REASONS, v.review_reason)}</TableCell>
                  <TableCell className="text-xs">{fmtDate(v.assessed_on)}</TableCell>
                  <TableCell><RatingBadge rating={v.overall_rating} /></TableCell>
                  <TableCell><Button size="sm" variant="ghost" onClick={() => { setHistoryOf(null); setViewing(v); }}>View</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DialogContent>
      </Dialog>

      {/* approve */}
      <Dialog open={!!approving} onOpenChange={(o) => !o && setApproving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve version {approving?.a.version}</DialogTitle>
            <DialogDescription>It becomes the current assessment that rostered workers see; the previous version is kept as history and can no longer change.</DialogDescription>
          </DialogHeader>
          {approving && (
            <div className="space-y-1">
              <Label htmlFor="ra-due">Next review by</Label>
              <Input id="ra-due" type="date" value={approving.due}
                max={defaultReviewDue(approving.a.assessed_on, approving.a.review_interval_months)}
                onChange={(e) => setApproving({ ...approving, due: e.target.value })} />
              <p className="text-xs text-muted-foreground">At most {approving.a.review_interval_months} months after the assessment. Managers and the coordinator are alerted 14 days before.</p>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setApproving(null)}>Cancel</Button>
            <Button onClick={() => approving && approve.mutate(approving)} disabled={approve.isPending}>Approve</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* start review */}
      <Dialog open={!!reviewing} onOpenChange={(o) => !o && setReviewing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start a review</DialogTitle>
            <DialogDescription>Copies the current version into a new draft. The current version stays in force until the draft is approved.</DialogDescription>
          </DialogHeader>
          {reviewing && (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="ra-reason">Why</Label>
                <Select value={reviewing.reason} onValueChange={(v) => setReviewing({ ...reviewing, reason: v })}>
                  <SelectTrigger id="ra-reason"><SelectValue /></SelectTrigger>
                  <SelectContent>{REVIEW_REASONS.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ra-rnote">Note</Label>
                <Textarea id="ra-rnote" rows={2} maxLength={2000} value={reviewing.note} onChange={(e) => setReviewing({ ...reviewing, note: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReviewing(null)}>Cancel</Button>
            <Button onClick={() => reviewing && startReview.mutate(reviewing)} disabled={startReview.isPending}>Start review</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* discard a draft */}
      <Dialog open={!!discarding} onOpenChange={(o) => !o && setDiscarding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard draft version {discarding?.version}?</DialogTitle>
            <DialogDescription>The draft and its hazards are deleted. The current approved version, if any, is unchanged.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDiscarding(null)}>Keep it</Button>
            <Button variant="destructive" onClick={() => discarding && discard.mutate(discarding)} disabled={discard.isPending}>Discard</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* archive */}
      <Dialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive this assessment</DialogTitle>
            <DialogDescription>Workers stop seeing it and no further review falls due. Every approved version is kept; an open draft is discarded.</DialogDescription>
          </DialogHeader>
          {archiving && (
            <div className="space-y-1">
              <Label htmlFor="ra-arch">Reason</Label>
              <Textarea id="ra-arch" rows={2} maxLength={2000} value={archiving.reason} onChange={(e) => setArchiving({ ...archiving, reason: e.target.value })} />
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setArchiving(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => archiving && archive.mutate(archiving)} disabled={archive.isPending}>Archive</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ScorePair({ label, l, c, rating, idx, onL, onC }: {
  label: string; l: number; c: number; rating: RiskRating | null; idx: number;
  onL: (v: number) => void; onC: (v: number) => void;
}) {
  return (
    <fieldset className="rounded-md bg-muted/40 p-2">
      <legend className="px-1 text-xs font-medium">{label}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={String(l)} onValueChange={(v) => onL(Number(v))}>
          <SelectTrigger className="w-40" aria-label={`Hazard ${idx + 1} likelihood ${label.toLowerCase()}`}><SelectValue /></SelectTrigger>
          <SelectContent>{LIKELIHOODS.map((x) => <SelectItem key={x.value} value={String(x.value)}>{x.value} {x.label}</SelectItem>)}</SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">x</span>
        <Select value={String(c)} onValueChange={(v) => onC(Number(v))}>
          <SelectTrigger className="w-40" aria-label={`Hazard ${idx + 1} consequence ${label.toLowerCase()}`}><SelectValue /></SelectTrigger>
          <SelectContent>{CONSEQUENCES.map((x) => <SelectItem key={x.value} value={String(x.value)}>{x.value} {x.label}</SelectItem>)}</SelectContent>
        </Select>
        <span className="text-xs">= {l * c}</span>
        {rating && <Badge variant="outline" className={RATING_CLASS[rating]}>{RATING_LABEL[rating]}</Badge>}
      </div>
    </fieldset>
  );
}
