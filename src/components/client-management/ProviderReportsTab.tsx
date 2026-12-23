// NDIA reports for providers and allied health (R02): compile a progress or plan reassessment report
// from the participant's records, edit it into the provider's own words, finalise it, print it, and
// claim the time spent writing it (non-face-to-face, or an NDIA requested report).
import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { orThrow } from "@/lib/db-result";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Plus, Printer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  REPORT_SECTIONS, REPORT_TYPES, RECOMMENDATION_FIELDS, auDate, cleanRecommendation, compileProviderReport,
  defaultPeriod, finaliseProblems, serverErrorText, todayIn, writingClaimPreview,
  type BillKind, type Recommendation, type ReportType, type SectionKey,
} from "@/lib/provider-report";
import {
  billProviderReport, deleteProviderReport, finaliseProviderReport, listProviderReports, loadReportEvidence,
  saveProviderReport, type ProviderReportRow,
} from "@/lib/provider-report-data";


interface Draft {
  /** Identifies this draft on screen: an answer that arrives after the user moved on is not applied to another. */
  nonce: string;
  clientId: string;
  id: string | null;
  carePlanId: string | null;
  reportType: ReportType;
  title: string;
  from: string;
  to: string;
  sections: Partial<Record<SectionKey, string>>;
  recommendations: Recommendation[];
  ndiaRequested: boolean;
  ndiaRequestRef: string;
}

const newNonce = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const fromRow = (r: ProviderReportRow): Draft => ({
  nonce: newNonce(), clientId: r.client_id, id: r.id, carePlanId: r.care_plan_id, reportType: r.report_type, title: r.title, from: r.period_from, to: r.period_to,
  sections: r.sections ?? {}, recommendations: (r.recommendations ?? []).map(cleanRecommendation),
  ndiaRequested: r.ndia_requested, ndiaRequestRef: r.ndia_request_ref ?? "",
});

export default function ProviderReportsTab() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [clientId, setClientId] = useState<string>("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [viewing, setViewing] = useState<ProviderReportRow | null>(null);
  const [compiling, setCompiling] = useState(false);
  // The draft as currently shown, for checks made after an await (a state updater may run later).
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  // The server checks dates in the organisation's timezone, so the defaults are its today too.
  const tz = useQuery({
    queryKey: ["provider_report_tz", tenantId],
    enabled: !!tenantId,
    queryFn: async () => (orThrow(await dbUntyped.from("tenants").select("timezone").eq("id", tenantId!).maybeSingle(),
      "the organisation's timezone") as { timezone?: string } | null)?.timezone ?? null,
  });
  const today = () => todayIn(tz.data);

  const clients = useQuery({
    queryKey: ["provider_report_clients", tenantId],
    enabled: !!tenantId,
    queryFn: async () => (orThrow(await dbUntyped.from("clients").select("id, name, segment")
      .eq("segment", "ndis").order("name").limit(1000), "the participants") ?? []) as Array<{ id: string; name: string }>,
  });
  const plans = useQuery({
    queryKey: ["provider_report_plans", clientId],
    enabled: !!clientId,
    queryFn: async () => (orThrow(await dbUntyped.from("care_plans").select("id, plan_start_date, plan_end_date, status")
      .eq("client_id", clientId).order("plan_start_date", { ascending: false }), "the participant's plans") ?? []) as
      Array<{ id: string; plan_start_date: string | null; plan_end_date: string | null; status: string | null }>,
  });
  const reports = useQuery({
    queryKey: ["provider_reports", clientId],
    enabled: !!clientId,
    queryFn: () => listProviderReports(clientId),
  });
  const clientName = clients.data?.find((c) => c.id === clientId)?.name ?? "";

  const invalidate = (forClient: string = clientId) => qc.invalidateQueries({ queryKey: ["provider_reports", forClient] });
  /** Apply a change only to the draft it was started from. */
  const onDraft = (nonce: string, change: (d: Draft) => Draft | null) =>
    setDraft((cur) => (cur && cur.nonce === nonce ? change(cur) : cur));
  const input = (d: Draft) => ({
    id: d.id, clientId: d.clientId, carePlanId: d.carePlanId, reportType: d.reportType, title: d.title, from: d.from, to: d.to,
    sections: d.sections, recommendations: d.recommendations.map(cleanRecommendation),
    ndiaRequested: d.ndiaRequested, ndiaRequestRef: d.ndiaRequestRef.trim() || null,
  });

  const startNew = () => {
    const plan = plans.data?.[0] ?? null;
    const p = defaultPeriod("progress", today(), plan?.plan_start_date ?? null);
    setViewing(null);
    setDraft({ nonce: newNonce(), clientId, id: null, carePlanId: plan?.id ?? null, reportType: "progress", title: `Progress report: ${clientName}`,
      from: p.from, to: p.to, sections: {}, recommendations: [], ndiaRequested: false, ndiaRequestRef: "" });
  };

  const compile = async () => {
    if (!draft || !tenantId) return;
    const d0 = draft;
    const filled = Object.values(d0.sections).some((v) => (v ?? "").trim());
    if (filled && !window.confirm("Replace the drafted sections with text compiled from the records? Sections you wrote yourself (functional capacity) are kept.")) return;
    setCompiling(true);
    try {
      const ev = await loadReportEvidence({ tenantId, clientId: d0.clientId, carePlanId: d0.carePlanId, from: d0.from, to: d0.to });
      const compiled = compileProviderReport(ev);
      // Compiled for one draft, plan and period: if any changed meanwhile, the text no longer fits.
      const same = (cur: Draft | null) => !!cur && cur.nonce === d0.nonce && cur.carePlanId === d0.carePlanId
        && cur.from === d0.from && cur.to === d0.to;
      if (!same(draftRef.current)) {
        toast.error("The report changed while its records were loading. Compile again.");
        return;
      }
      setDraft((cur) => {
        if (!cur || !same(cur)) return cur;
        const next = { ...cur.sections };
        for (const s of REPORT_SECTIONS) if (s.drafted) next[s.key] = compiled[s.key];
        return { ...cur, sections: next };
      });
      toast.success("Compiled from the records. Review each section and add your own assessment.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setCompiling(false);
    }
  };

  const save = useMutation({
    mutationFn: async (d: Draft) => saveProviderReport(input(d)),
    onSuccess: (id, d) => { onDraft(d.nonce, (cur) => ({ ...cur, id })); invalidate(d.clientId); toast.success("Draft saved."); },
    onError: (e) => toast.error(serverErrorText((e as Error).message)),
  });

  const finalise = useMutation({
    mutationFn: async (d: Draft) => {
      const id = await saveProviderReport(input(d));
      // Keep the saved id on the draft before finalising: if finalising fails, a retry updates this report
      // instead of creating a second one.
      onDraft(d.nonce, (cur) => ({ ...cur, id }));
      await finaliseProviderReport(id);
      return id;
    },
    onSuccess: async (_id, d) => {
      onDraft(d.nonce, () => null);
      await invalidate(d.clientId);
      toast.success("Report finalised. Print it, and claim the time spent writing it if it is billable.");
    },
    onError: (e, d) => { invalidate(d.clientId); toast.error(serverErrorText((e as Error).message)); },
  });

  const remove = useMutation({
    mutationFn: (d: Draft) => deleteProviderReport(d.id!),
    onSuccess: (_r, d) => { onDraft(d.nonce, () => null); invalidate(d.clientId); toast.success("Draft deleted."); },
    onError: (e) => toast.error(serverErrorText((e as Error).message)),
  });

  const busy = save.isPending || finalise.isPending || remove.isPending;
  const problems = draft ? finaliseProblems({ sections: draft.sections, recommendations: draft.recommendations,
    ndiaRequested: draft.ndiaRequested, ndiaRequestRef: draft.ndiaRequestRef }) : [];

  return (
    <div className="space-y-4">
      <Card className="print:hidden">
        <CardHeader>
          <CardTitle>NDIA reports</CardTitle>
          <CardDescription>
            Progress and plan reassessment reports with the sections the NDIA asks providers for. The builder drafts them
            from the participant's records; you add your assessment and recommendations, each with its justification.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="min-w-64">
            <Label>Participant</Label>
            <Select value={clientId} onValueChange={(v) => { setClientId(v); setDraft(null); setViewing(null); }}>
              <SelectTrigger aria-label="Participant"><SelectValue placeholder={clients.isLoading ? "Loading..." : "Choose a participant"} /></SelectTrigger>
              <SelectContent>{(clients.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {clientId && <Button onClick={startNew} disabled={plans.isLoading || !!plans.error}><Plus className="h-4 w-4 mr-1" /> New report</Button>}
          {clients.error && <p className="text-sm text-destructive" role="alert">{(clients.error as Error).message}</p>}
          {plans.error && <p className="text-sm text-destructive" role="alert">{(plans.error as Error).message}</p>}
        </CardContent>
      </Card>

      {clientId && !draft && !viewing && (
        <Card className="print:hidden">
          <CardHeader><CardTitle className="text-base">Reports for {clientName}</CardTitle></CardHeader>
          <CardContent>
            {reports.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : reports.error
              ? <p className="text-sm text-destructive" role="alert">{(reports.error as Error).message}</p>
              : (reports.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No reports yet.</p>
              : (
                <ul className="divide-y">
                  {(reports.data ?? []).map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                      <div>
                        <div className="font-medium">{r.title}</div>
                        <div className="text-xs text-muted-foreground">{auDate(r.period_from)} to {auDate(r.period_to)}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={r.status === "final" ? "default" : "outline"}>{r.status === "final" ? "Final" : "Draft"}</Badge>
                        {r.claim_id && <Badge variant="secondary">Writing time claimed</Badge>}
                        <Button size="sm" variant="outline" onClick={() => (r.status === "draft" ? setDraft(fromRow(r)) : setViewing(r))}>
                          {r.status === "draft" ? "Edit" : "Open"}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </CardContent>
        </Card>
      )}

      {draft && (
        <Card className="print:hidden">
          <CardHeader><CardTitle className="text-base">{draft.id ? "Edit draft" : "New report"}</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <Label>Report type</Label>
                <Select value={draft.reportType} onValueChange={(v) => {
                  const type = v as ReportType;
                  const plan = plans.data?.find((p) => p.id === draft.carePlanId) ?? null;
                  const p = defaultPeriod(type, today(), plan?.plan_start_date ?? null);
                  setDraft({ ...draft, reportType: type, from: p.from, to: p.to,
                    title: draft.title.replace(/^(Progress report|Plan reassessment report)/, REPORT_TYPES.find((t) => t.value === type)!.label) });
                }}>
                  <SelectTrigger aria-label="Report type"><SelectValue /></SelectTrigger>
                  <SelectContent>{REPORT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Plan</Label>
                <Select value={draft.carePlanId ?? "none"} onValueChange={(v) => setDraft({ ...draft, carePlanId: v === "none" ? null : v })}>
                  <SelectTrigger aria-label="Plan"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No plan</SelectItem>
                    {(plans.data ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{auDate(p.plan_start_date)} to {auDate(p.plan_end_date)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="pr-from">From</Label>
                <Input id="pr-from" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="pr-to">To</Label>
                <Input id="pr-to" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div className="md:col-span-2">
                <Label htmlFor="pr-title">Title</Label>
                <Input id="pr-title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </div>
              <Button variant="outline" onClick={compile} disabled={compiling}>
                {compiling && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Compile from records
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.ndiaRequested} onCheckedChange={(v) => setDraft({ ...draft, ndiaRequested: v === true })} />
                The NDIA requested this report
              </label>
              {draft.ndiaRequested && (
                <Input aria-label="NDIA request reference" className="max-w-xs" placeholder="NDIA request reference"
                  value={draft.ndiaRequestRef} onChange={(e) => setDraft({ ...draft, ndiaRequestRef: e.target.value })} />
              )}
            </div>

            {REPORT_SECTIONS.map((s) => (
              <section key={s.key}>
                <Label htmlFor={`pr-${s.key}`} className="font-semibold">{s.title}</Label>
                <Textarea id={`pr-${s.key}`} className="mt-1 min-h-[96px]" placeholder={s.prompt}
                  value={draft.sections[s.key] ?? ""} onChange={(e) => setDraft({ ...draft, sections: { ...draft.sections, [s.key]: e.target.value } })} />
              </section>
            ))}

            <section>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-sm">Recommendations for the next period</h3>
                <Button size="sm" variant="outline" onClick={() => setDraft({ ...draft,
                  recommendations: [...draft.recommendations, { recommendation: "", justification: "", expected_outcome: "" }] })}>
                  <Plus className="h-4 w-4 mr-1" /> Add recommendation
                </Button>
              </div>
              {draft.recommendations.length === 0 && <p className="text-sm text-muted-foreground">No recommendations. The builder never writes these for you.</p>}
              {draft.recommendations.map((rec, i) => (
                <div key={i} className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2 border p-3">
                  {RECOMMENDATION_FIELDS.map((f) => (
                    <div key={f.key} className={f.key === "justification" ? "md:col-span-2" : ""}>
                      <Label className="text-xs">{f.label}{f.required ? " *" : ""}</Label>
                      <Textarea aria-label={`Recommendation ${i + 1}: ${f.label}`} className="min-h-[40px]" value={String(rec[f.key] ?? "")}
                        onChange={(e) => {
                          const next = [...draft.recommendations];
                          next[i] = { ...next[i], [f.key]: e.target.value };
                          setDraft({ ...draft, recommendations: next });
                        }} />
                    </div>
                  ))}
                  <div className="md:col-span-2 text-right">
                    <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, recommendations: draft.recommendations.filter((_, j) => j !== i) })}>
                      <Trash2 className="h-4 w-4 mr-1" /> Remove
                    </Button>
                  </div>
                </div>
              ))}
            </section>

            {problems.length > 0 && (
              <ul className="list-disc pl-5 text-sm text-muted-foreground" aria-label="Before you can finalise">
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => save.mutate(draft)} disabled={busy}>Save draft</Button>
              <Button onClick={() => {
                if (window.confirm("Finalise this report? A final report can't be edited or deleted.")) finalise.mutate(draft);
              }} disabled={busy || problems.length > 0}>Finalise</Button>
              {draft.id && <Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm("Delete this draft?")) remove.mutate(draft); }}>Delete draft</Button>}
              <Button variant="ghost" onClick={() => setDraft(null)}>Close</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {viewing && <FinalReport report={viewing} clientName={clientName} timeZone={tz.data ?? null} onClose={() => setViewing(null)} onBilled={() => invalidate(viewing.client_id)} />}
    </div>
  );
}

export function FinalReport({ report, clientName, timeZone, onClose, onBilled }: {
  report: ProviderReportRow; clientName: string; timeZone?: string | null; onClose: () => void; onBilled: () => void;
}) {
  const [minutes, setMinutes] = useState("");
  const [kind, setKind] = useState<BillKind>(report.ndia_requested ? "ndia_requested" : "non_face_to_face");
  const [item, setItem] = useState("");
  // Writing happened while the report was drafted: default to the day it was finalised.
  const [date, setDate] = useState(todayIn(timeZone, report.finalised_at ? new Date(report.finalised_at) : new Date()));
  const [price, setPrice] = useState("");
  const [claimId, setClaimId] = useState<string | null>(report.claim_id);
  const mins = Number(minutes);
  const unit = price.trim() ? Number(price) : null;
  const preview = useMemo(() => (mins > 0 ? writingClaimPreview(mins, unit) : null), [mins, unit]);

  const bill = useMutation({
    mutationFn: () => billProviderReport({ id: report.id, supportItem: item, minutes: Math.round(mins), kind, date, unitPrice: unit }),
    onSuccess: (id) => { setClaimId(id); onBilled(); toast.success("Draft claim created. Review and submit it from NDIS Claims."); },
    onError: (e) => toast.error(serverErrorText((e as Error).message)),
  });

  return (
    <>
      <article className="bg-card px-8 py-7 shadow-sm print:p-0 print:shadow-none">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">NDIA report</div>
        <h2 className="mt-1 text-2xl font-bold">{report.title}</h2>
        <p className="text-sm text-muted-foreground">
          {clientName} · period {auDate(report.period_from)} to {auDate(report.period_to)}
          {report.ndia_requested && report.ndia_request_ref ? ` · NDIA request ${report.ndia_request_ref}` : ""}
          {report.finalised_at ? ` · finalised ${auDate(report.finalised_at)}` : ""}
        </p>
        {REPORT_SECTIONS.filter((s) => (report.sections?.[s.key] ?? "").trim()).map((s) => (
          <section key={s.key} className="mt-4">
            <h3 className="border-b pb-1 font-semibold">{s.title}</h3>
            <p className="mt-1 whitespace-pre-line text-sm">{report.sections[s.key]}</p>
          </section>
        ))}
        <section className="mt-4">
          <h3 className="border-b pb-1 font-semibold">Recommendations for the next period</h3>
          {(report.recommendations ?? []).length === 0 ? <p className="mt-1 text-sm">None.</p> : (
            <ol className="mt-1 list-decimal pl-5 text-sm space-y-2">
              {report.recommendations.map((r, i) => (
                <li key={i}>
                  <div className="font-medium">{r.recommendation}{r.support ? ` (${r.support})` : ""}</div>
                  <div>Justification: {r.justification}</div>
                  <div>Expected outcome: {r.expected_outcome}</div>
                  {r.risk_if_not_funded && <div>Risk if not funded: {r.risk_if_not_funded}</div>}
                </li>
              ))}
            </ol>
          )}
        </section>
      </article>

      <Card className="print:hidden">
        <CardHeader>
          <CardTitle className="text-base">Time spent writing</CardTitle>
          <CardDescription>
            Writing a report can be claimed as a non-face-to-face support where your service agreement allows it, or as an
            NDIA requested report when the NDIA asked for it. The claim is created as a draft in NDIS Claims, priced where
            your organisation is.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {claimId ? (
            <p className="text-sm">The writing time for this report has been claimed (draft claim {claimId.slice(0, 8)}).</p>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
                <div>
                  <Label htmlFor="pr-min">Minutes</Label>
                  <Input id="pr-min" type="number" min={1} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
                </div>
                <div>
                  <Label>Claimed as</Label>
                  <Select value={kind} onValueChange={(v) => setKind(v as BillKind)}>
                    <SelectTrigger aria-label="Claimed as"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="non_face_to_face">Non-face-to-face (NF2F)</SelectItem>
                      {report.ndia_requested && <SelectItem value="ndia_requested">NDIA requested report (REPW)</SelectItem>}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="pr-item">Support item number</Label>
                  <Input id="pr-item" placeholder={kind === "ndia_requested" ? "e.g. 15_055_0128_1_3_RR" : "e.g. 01_011_0107_1_1"}
                    value={item} onChange={(e) => setItem(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="pr-date">Date written</Label>
                  <Input id="pr-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="pr-price">Unit price (blank = price limit)</Label>
                  <Input id="pr-price" type="number" step="0.01" min={0} value={price} onChange={(e) => setPrice(e.target.value)} />
                </div>
              </div>
              {preview && (
                <p className="text-sm text-muted-foreground">
                  Claims {preview.quantity} h{preview.total !== null ? `, $${preview.total.toFixed(2)}` : " at the item's price limit"}.
                </p>
              )}
              <Button onClick={() => bill.mutate()} disabled={bill.isPending || !(mins >= 1 && mins <= 1440) || !item.trim()}>
                Create draft claim
              </Button>
            </>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4 mr-1" /> Print / save as PDF</Button>
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
