// Support Coordinator sections of the partner workspace (Desktop design → Support Coordinator).
// Data comes only from the engagement-scoped RPCs in use-entity-participant / use-sc-workspace;
// nothing here reads a table directly.
import { orgToday } from "@/lib/org-date";
import { useEffect, useMemo, useRef, useState } from "react";
import { PlanExtractPanel } from "@/components/plan-extraction/PlanExtractPanel";
import { managementTypeOf, supportsSummary } from "@/lib/plan-extraction";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import { cn } from "@/lib/utils";
import { burnRows } from "@/lib/sc-burn-rate";
import { summariseParticipantUtilisation, type FundingBucketInput } from "@/lib/sc-utilisation";
import { FUNDING_LABEL, hoursLabel, importRows, monthSplitLine, profileRows, toCsv } from "@/lib/sc-workspace";
import {
  toFundingBucket, useEntityParticipantBudget, useEntityParticipantDetail, type EntityParticipantRow,
} from "@/hooks/use-entity-participant";
import {
  useAddCaseNote, useImportScRequests, useOnboardClient, useParticipantGoals, useProviderDirectory, useScCaseNotes,
  useScDocuments, useScNoteMonth, useScProfile, useSendProviderReferral,
} from "@/hooks/use-sc-workspace";
import CaseloadUtilisationPanel from "@/components/entities/CaseloadUtilisationPanel";
import ParticipantReports from "@/components/entities/ParticipantReports";
import ScRecommendationHistory from "@/components/entities/ScRecommendationHistory";
import { ParticipantPicker, type PickerParticipant } from "./ParticipantPicker";

const KIND_LABEL: Record<string, string> = { pm: "Plan management", sc: "Support coordination" };
const PLAN_LABEL: Record<string, string> = { plan_managed: "Plan-managed", ndia_managed: "NDIA-managed", self_managed: "Self-managed" };
const money = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const shortDay = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yy") : null);
const today = () => orgToday();
const SECTION_LABEL = "mb-2 text-[11px] uppercase tracking-[0.12em] text-muted-foreground";

interface PickerProps {
  participants: PickerParticipant[];
  selected: string | null;
  onSelect: (id: string) => void;
}

function Loading() {
  return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
}

function NoParticipants() {
  return <p className="text-sm text-muted-foreground">No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged.</p>;
}

// ── Participants: profile hub ─────────────────────────────────────────────────────────────────────
export function ScParticipantsSection({
  participants, selected, onSelect, rows, onStatement, onRecommend, canRecommend,
}: PickerProps & {
  rows: EntityParticipantRow[];
  onStatement: (id: string, name: string | null) => void;
  onRecommend: (id: string, name: string) => void;
  canRecommend: boolean;
}) {
  const detail = useEntityParticipantDetail(selected);
  const profile = useScProfile(selected);
  const docs = useScDocuments(selected);
  if (participants.length === 0) return <NoParticipants />;
  const d = detail.data;
  const p = profile.data;
  const engagements = rows.filter((r) => r.participant_id === selected);
  // Plan-management-only participants have no SC profile; they keep the plan summary.
  const fields: Array<[string, string]> = p ? profileRows(p) : d ? [
    ["Service", engagements.map((e) => `${KIND_LABEL[e.service_kind] ?? e.service_kind}${e.engaged_since ? ` · since ${day(e.engaged_since)}` : ""}`).join(" · ") || "—"],
    ["Plan", [d.plan_type ? PLAN_LABEL[d.plan_type] ?? d.plan_type : null, d.plan_status].filter(Boolean).join(" · ") || "—"],
    ["Plan period", d.plan_start ? `${day(d.plan_start)}${d.plan_end ? ` – ${day(d.plan_end)}` : ""}` : "—"],
    ["Total budget", money(d.total_budget)],
  ] : [];

  return (
    <div>
      <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
      {detail.isLoading || profile.isLoading ? <Loading /> : fields.length === 0 ? (
        <p className="text-sm text-muted-foreground">No detail available for this participant.</p>
      ) : (
        <div className="space-y-5">
          <Table>
            <thead>
              <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                <th className="px-4 py-2">Field</th><th className="px-4 py-2">Value</th>
              </tr>
            </thead>
            <TableBody>
              {fields.map(([k, v]) => (
                <TableRow key={k}>
                  <TableCell className="w-48 text-[13px]">{k}</TableCell>
                  <TableCell className="text-[13px]">{v}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {d && (
            <div className="flex flex-wrap gap-2.5">
              <Button variant="outline" className="min-h-[42px]" onClick={() => onStatement(d.participant_id, d.participant_name)}>Plan statement</Button>
              {canRecommend && (
                <Button variant="outline" className="min-h-[42px]" onClick={() => onRecommend(d.participant_id, d.participant_name ?? "Participant")}>Recommend providers</Button>
              )}
            </div>
          )}
          {p && (
            <div className="border-t-2 border-border pt-3">
              <div className={SECTION_LABEL}>Documents</div>
              {docs.isLoading ? <Loading /> : (docs.data ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No documents on this participant’s record yet. The provider files the plan, agreements and reports.</p>
              ) : (docs.data ?? []).map((doc) => (
                <div key={doc.document_id} className="flex items-center justify-between gap-2.5 border-b border-border py-2.5">
                  <span className="text-[13px] font-semibold">{doc.file_name || "Document"}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {[doc.document_type?.replace(/_/g, " "), doc.status, shortDay(doc.created_at)].filter(Boolean).join(" · ")}
                  </span>
                </div>
              ))}
            </div>
          )}
          {d && <ParticipantReports participantId={d.participant_id} />}
        </div>
      )}
    </div>
  );
}

// "+ Onboard client" (header action) — the person goes straight onto the Onboarding board.
export function ScOnboardClientDialog({ entityId, open, onOpenChange }: { entityId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const onboard = useOnboardClient();
  const blank = { name: "", number: "", funding: "", planStart: "", planEnd: "", details: "" };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const datesBad = !!f.planStart && !!f.planEnd && f.planEnd < f.planStart;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Onboard client</DialogTitle>
          <DialogDescription>Upload the NDIS plan or referral — details are extracted and staged for your confirmation — or enter them by hand. They land on your Onboarding board at Referral; you move them on as consent, agreement and bookings are done.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <PlanExtractPanel
            id="ob-plan" segmentHint="ndis" label="NDIS plan or referral (PDF or DOCX)"
            onExtracted={({ data }) => setF((cur) => ({
              ...cur,
              name: data.client_name || cur.name,
              number: data.ndis_number || cur.number,
              funding: data.detected_segment === "aged_care" ? "aged_care" : managementTypeOf(data) ?? cur.funding,
              planStart: data.plan_start_date || cur.planStart,
              planEnd: data.plan_end_date || cur.planEnd,
              details: [supportsSummary(data), data.notes].filter(Boolean).join("\n").slice(0, 4000) || cur.details,
            }))}
          />
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="ob-name">Participant name</Label><Input id="ob-name" value={f.name} onChange={set("name")} placeholder="Full name" /></div>
            <div className="grid gap-1.5"><Label htmlFor="ob-num">NDIS number / Aged care ID</Label><Input id="ob-num" value={f.number} onChange={set("number")} maxLength={40} /></div>
          </div>
          <div className="grid gap-1.5">
            <Label>Funding</Label>
            <div role="radiogroup" aria-label="Funding" className="flex flex-wrap gap-1.5">
              {(["plan_managed", "ndia_managed", "self_managed", "aged_care"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={f.funding === k} onClick={() => setF({ ...f, funding: k })}
                  className={cn("min-h-10 border-2 px-3.5 py-2 text-[13px] font-semibold", f.funding === k ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-accent")}>
                  {FUNDING_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="ob-start">Plan start</Label><Input id="ob-start" type="date" value={f.planStart} onChange={set("planStart")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="ob-end">Plan end</Label><Input id="ob-end" type="date" value={f.planEnd} onChange={set("planEnd")} /></div>
          </div>
          {datesBad && <p className="text-xs text-destructive">The plan end is before its start.</p>}
          <div className="grid gap-1.5"><Label htmlFor="ob-details">Supports & notes</Label><Textarea id="ob-details" value={f.details} onChange={set("details")} maxLength={4000} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={f.name.trim().length < 2 || datesBad || onboard.isPending}
            onClick={() => onboard.mutate({ entityId, ...f }, { onSuccess: () => { setF(blank); onOpenChange(false); } })}>
            Onboard participant
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Import from another system (CSV → RFS inbox) and export the caseload (CSV) — README "import/export".
type CaseloadRow = { participant_id: string; participant_name: string | null; service_kind: string; engaged_since: string | null; plan_start_date: string | null; plan_end_date: string | null; management_type: string | null; plan_total_budget: number | null; buckets: FundingBucketInput[] | null };

export function ScCaseloadTransfer({ entityId }: { entityId: string | null }) {
  const qc = useQueryClient();
  const importer = useImportScRequests();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const exportCsv = async () => {
    setBusy(true);
    try {
      const rows = await qc.fetchQuery({
        queryKey: ["entity_caseload_utilisation"],
        queryFn: async () => {
          const { data, error } = await dbRpc<CaseloadRow[]>("get_entity_caseload_utilisation");
          if (error) throw new Error(error.message);
          return data ?? [];
        },
      });
      const csv = toCsv(
        ["Participant", "Service", "Engaged since", "Plan start", "Plan end", "Funding", "Plan total", "Spent", "Committed"],
        rows.map((r) => {
          const b = Array.isArray(r.buckets) ? r.buckets : [];
          const sum = (k: "spent_amount" | "committed_amount") => b.reduce((a, x) => a + (Number(x[k]) || 0), 0);
          return [r.participant_name, KIND_LABEL[r.service_kind] ?? r.service_kind, r.engaged_since?.slice(0, 10), r.plan_start_date, r.plan_end_date,
            r.management_type ? PLAN_LABEL[r.management_type] ?? r.management_type : "", r.plan_total_budget, sum("spent_amount").toFixed(2), sum("committed_amount").toFixed(2)];
        }),
      );
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url; a.download = `caseload-${today()}.csv`; a.click();
      URL.revokeObjectURL(url);
      toast.success(`Caseload export ready — ${rows.length} row${rows.length === 1 ? "" : "s"} (CSV)`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn’t export the caseload.");
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f || !entityId) return;
    const { rows, errors } = importRows(await f.text());
    if (errors.length) toast.error(errors.slice(0, 3).join(" "));
    if (rows.length === 0) return;
    importer.mutate(rows.map((r) => ({
      entityId, source: r.source, name: r.name, number: r.number ?? "", planStart: r.planStart ?? "", planEnd: r.planEnd ?? "",
      region: r.region ?? "", details: r.details ? `${r.details} (imported)` : "Imported from another system",
    })));
  };

  return (
    <>
      <input ref={file} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
      {entityId && (
        <Button variant="outline" className="min-h-[42px]" disabled={importer.isPending} title="CSV with a Name column; optional Source, NDIS number, Plan start, Plan end, Region, Details" onClick={() => file.current?.click()}>
          Import records
        </Button>
      )}
      <Button variant="outline" className="min-h-[42px]" disabled={busy} onClick={() => { void exportCsv(); }}>Export caseload</Button>
    </>
  );
}

// ── Plan & budgets: burn rate per category ────────────────────────────────────────────────────────
export function ScBudgetsSection({ participants, selected, onSelect, onSub }: PickerProps & { onSub?: (text: string | null) => void }) {
  const detail = useEntityParticipantDetail(selected);
  const budget = useEntityParticipantBudget(selected);
  const asOf = today();
  const buckets = useMemo(() => (budget.data ?? []).map(toFundingBucket), [budget.data]);
  const opts = { planStartDate: detail.data?.plan_start ?? null, planEndDate: detail.data?.plan_end ?? null, asOf };
  const overall = summariseParticipantUtilisation(buckets, opts);
  const rows = burnRows(buckets, opts);
  const alerts = rows.filter((r) => r.alert).length;
  const elapsed = overall.elapsedRatio != null ? Math.round(overall.elapsedRatio * 100) : null;
  const usedPct = overall.ratio != null ? Math.round(overall.ratio * 100) : null;

  useEffect(() => {
    onSub?.(`Utilisation by support category with burn-rate alerts.${elapsed != null ? ` Plan elapsed: ${elapsed}%.` : ""}`);
  }, [elapsed, onSub]);

  return (
    <div className="space-y-8">
      {participants.length === 0 ? <NoParticipants /> : (
        <div>
          <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
          {detail.isLoading || budget.isLoading ? <Loading /> : buckets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No funding categories are loaded for this participant yet.</p>
          ) : (
            <>
              <div className="mb-5 grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                {[
                  { k: "Plan total", v: money(overall.allocated), sub: detail.data?.plan_start ? `${shortDay(detail.data.plan_start)} – ${shortDay(detail.data.plan_end) ?? "—"}` : "Plan dates not recorded" },
                  { k: "Spent to date", v: money(overall.spent), sub: [usedPct != null ? `${usedPct}% used` : null, elapsed != null ? `${elapsed}% elapsed` : null].filter(Boolean).join(" · ") },
                  { k: "Committed", v: money(overall.committed), sub: "agreements & bookings" },
                  { k: "Alerts", v: String(alerts), sub: alerts ? rows.filter((r) => r.alert).map((r) => r.label.toLowerCase()).join(", ") : "none" },
                ].map((s) => (
                  <div key={s.k} className="bg-card p-3.5">
                    <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{s.k}</div>
                    <div className="mt-1 text-[26px] font-bold leading-tight tabular-nums">{s.v}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">{s.sub}</div>
                  </div>
                ))}
              </div>
              <div className="mb-5">
                {rows.map((r) => (
                  <div key={r.label} className="border-b py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-sm font-semibold">{r.label}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {money(r.used)} of {money(r.allocated)}{r.usedPct != null ? ` · ${r.usedPct}%` : ""}
                      </span>
                    </div>
                    <div className="relative mt-2 h-2.5 bg-muted" role="img" aria-label={`${r.usedPct ?? 0}% used${r.elapsedPct != null ? `, ${r.elapsedPct}% of plan elapsed` : ""}`}>
                      <div className={r.hot ? "absolute inset-y-0 left-0 bg-primary" : "absolute inset-y-0 left-0 bg-foreground"} style={{ width: `${r.usedPct ?? 0}%` }} />
                      {r.elapsedPct != null && <div className="absolute -inset-y-[3px] w-0.5 bg-muted-foreground" style={{ left: `${r.elapsedPct}%` }} />}
                    </div>
                    {r.alert && <div className="mt-1.5 text-xs font-semibold text-sidebar-primary">{r.alert}</div>}
                  </div>
                ))}
                <p className="mt-2 text-[11px] text-muted-foreground">The marker shows how much of the plan has elapsed. Projections are straight-line estimates from spend to date.</p>
              </div>
            </>
          )}
        </div>
      )}
      <div>
        <h2 className={SECTION_LABEL}>Whole caseload</h2>
        <CaseloadUtilisationPanel onOpenParticipant={onSelect} />
      </div>
    </div>
  );
}

// ── Case notes: goal-linked, billable / non-billable ──────────────────────────────────────────────
export function ScNotesSection({ participants, selected, onSelect, onSub }: PickerProps & { onSub?: (text: string | null) => void }) {
  const notes = useScCaseNotes(selected);
  const goals = useParticipantGoals(selected);
  const month = useScNoteMonth();
  const add = useAddCaseNote(selected);
  const [draft, setDraft] = useState("");
  const [billable, setBillable] = useState(true);
  const [hours, setHours] = useState("0.3");
  const [goalId, setGoalId] = useState<string>("none");
  const minutes = Math.round(Number(hours) * 60);
  const hoursBad = !(minutes > 0 && minutes <= 600);

  const b = month.data?.billable_minutes ?? 0;
  const nb = month.data?.non_billable_minutes ?? 0;
  useEffect(() => {
    onSub?.(`Goal-linked notes with billable / non-billable split. ${monthSplitLine(Number(b), Number(nb))}`);
  }, [b, nb, onSub]);

  if (participants.length === 0) return <NoParticipants />;
  const submit = () => {
    if (draft.trim().length < 3 || hoursBad) return;
    add.mutate({ content: draft.trim(), minutes, billable, goalId: goalId === "none" ? null : goalId }, { onSuccess: () => setDraft("") });
  };

  return (
    <div>
      <ParticipantPicker participants={participants} value={selected} onChange={(id) => { onSelect(id); setGoalId("none"); }} />
      {notes.isLoading ? <Loading /> : (
        <div className="mb-5 flex flex-col gap-3">
          {(notes.data ?? []).length === 0 && <p className="text-sm text-muted-foreground">No case notes for this participant yet.</p>}
          {(notes.data ?? []).map((n) => (
            <WorkspaceCard
              key={n.note_id}
              className="p-3.5"
              kicker={n.goal_text ? `Linked: ${n.goal_text}` : "Not linked to a goal"}
              title={<span className="whitespace-pre-line">{n.content}</span>}
              meta={[n.minutes != null ? hoursLabel(n.minutes) : null, n.author_name, format(new Date(n.created_at), "d MMM yyyy")].filter(Boolean).join(" · ")}
              tag={n.billable ? "Billable" : "Non-billable"}
              tone={n.billable ? "accent" : "neutral"}
            />
          ))}
        </div>
      )}
      <div className="mb-5 flex max-w-[760px] flex-wrap items-center gap-2">
        <Input className="min-w-[220px] flex-1" placeholder="Add a case note…" value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }} aria-label="Case note" />
        <Select value={goalId} onValueChange={setGoalId}>
          <SelectTrigger className="h-11 w-[200px]" aria-label="Linked goal"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No goal</SelectItem>
            {(goals.data ?? []).map((g) => <SelectItem key={g.goal_id} value={g.goal_id}>{g.goal_text}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1">
          <Input className="h-11 w-[72px]" inputMode="decimal" aria-label="Hours" value={hours} onChange={(e) => setHours(e.target.value)} />
          <span className="text-xs text-muted-foreground">h</span>
        </div>
        <button type="button" aria-pressed={billable} onClick={() => setBillable((v) => !v)}
          className={cn("min-h-11 border-2 px-3.5 py-2.5 text-[13px] font-semibold", billable ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground")}>
          {billable ? "Billable" : "Non-billable"}
        </button>
        <Button variant="outline" className="min-h-11" disabled={draft.trim().length < 3 || hoursBad || add.isPending} onClick={submit}>Add</Button>
      </div>
      {hoursBad && <p className="-mt-3 mb-4 text-xs text-destructive">Enter the time in hours, up to 10.</p>}
      <p className="text-[11px] text-muted-foreground">Billable time becomes a draft Coordination of Supports (07_002) entry for the participant’s provider to approve — see My billing.</p>
    </div>
  );
}

// ── Provider directory ────────────────────────────────────────────────────────────────────────────
export function ScProvidersSection({ participants, onRecommend }: { participants: PickerParticipant[]; onRecommend: (id: string, name: string) => void }) {
  const [picked, setForId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [referring, setReferring] = useState<{ id: string; name: string } | null>(null);
  const [summary, setSummary] = useState("");
  const forId = picked ?? participants[0]?.id ?? null;
  const directory = useProviderDirectory();
  const send = useSendProviderReferral();
  const target = participants.find((p) => p.id === forId) ?? null;
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const all = directory.data ?? [];
    return (t ? all.filter((p) => [p.entity_name, p.address, p.email].some((x) => x?.toLowerCase().includes(t))) : all).slice(0, 60);
  }, [directory.data, q]);

  return (
    <div className="space-y-6">
      <div>
        <ParticipantPicker participants={participants} value={forId} onChange={setForId} />
        <div className="flex flex-wrap gap-2.5">
          <Input className="max-w-xs" placeholder="Search providers" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search providers" />
          <Button variant="outline" className="min-h-[42px]" disabled={!target} onClick={() => target && onRecommend(target.id, target.name)}>
            Recommend options{target ? ` to ${target.name}` : ""}
          </Button>
        </div>
      </div>

      {directory.isLoading ? <Loading /> : directory.error ? (
        <p className="text-sm text-destructive">Couldn’t load the provider directory.</p>
      ) : list.length === 0 ? <p className="text-sm text-muted-foreground">No providers match.</p> : (
        <div className="flex flex-col gap-3">
          {list.map((p) => {
            const sent = !!forId && p.referred_participants.includes(forId);
            return (
              <WorkspaceCard
                key={p.provider_id}
                kicker={[p.registration_status ? `NDIS ${p.registration_status.replace(/_/g, " ")}` : "NDIS provider", p.address].filter(Boolean).join(" · ")}
                title={p.entity_name}
                meta={[p.email, p.phone, p.on_platform ? "on the platform" : "not on the platform — referrals are recorded; contact them directly"].filter(Boolean).join(" · ")}
                tag={p.affiliated ? "Affiliated — disclose" : p.on_platform ? "On the platform" : "Independent"}
                tone={p.affiliated ? "outline" : p.on_platform ? "accent" : "neutral"}
                actions={
                  <Button variant="outline" className="min-h-[42px]" disabled={!target || sent}
                    onClick={() => { if (!target) return; setReferring({ id: p.provider_id, name: p.entity_name }); setSummary(""); }}>
                    {sent ? "Referral sent ✓" : "Send referral"}
                  </Button>
                }
              />
            );
          })}
        </div>
      )}

      <div>
        <h2 className={SECTION_LABEL}>Recommendations sent</h2>
        <ScRecommendationHistory />
      </div>

      <Dialog open={!!referring} onOpenChange={(o) => { if (!o) setReferring(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send referral — {referring?.name}</DialogTitle>
            <DialogDescription>
              For {target?.name}. Needs the participant’s consent to share their information with providers on record (a family-only consent doesn’t cover it). Affiliated providers must be disclosed to the participant, who chooses.
            </DialogDescription>
          </DialogHeader>
          <Label htmlFor="ref-summary">Participant summary (what the provider needs to know)</Label>
          <Textarea id="ref-summary" rows={4} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={2000}
            placeholder="e.g. OT assessment for home modifications; available weekday mornings; prefers female therapist." />
          <DialogFooter>
            <Button variant="outline" onClick={() => setReferring(null)}>Cancel</Button>
            <Button disabled={!target || !referring || summary.trim().length < 5 || send.isPending}
              onClick={() => target && referring && send.mutate({ participantId: target.id, providerId: referring.id, summary }, { onSuccess: () => setReferring(null) })}>
              Send referral
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
