// Support Coordinator workspace sections — Desktop design → Support Coordinator: RFS inbox, goals,
// report builder, agreements & consents, onboarding board. Reads and writes go only through the
// engagement-scoped RPCs in use-sc-workspace.
import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { cn } from "@/lib/utils";
import { burnRows } from "@/lib/sc-burn-rate";
import { summariseParticipantUtilisation } from "@/lib/sc-utilisation";
import {
  GOAL_STATUSES, REPORT_SECTIONS, REPORT_TYPES, SOURCE_LABEL, STAGES, boardColumns, boardTag, compileReport, goalHierarchy,
  goalTimeline, inboxRows, instrumentAction, instrumentTone, rfsBody, rfsKicker, rfsMeta, rfsTitle, reportPeriod,
  sortInstruments, stageWarning, type ReportSection, type ReportType, type ScGoal, type ScRequest, type ScStage,
} from "@/lib/sc-workspace";
import {
  useDecideScRequest, useEntityInstruments, useLogGoalNote, useLogScRequest, useMoveScOnboarding, useParticipantDelivery,
  useParticipantGoals, useRequestInstrument, useScRequests, useSetGoalProgress, type LogRequestInput,
} from "@/hooks/use-sc-workspace";
import { toFundingBucket, useEntityParticipantBudget, useEntityParticipantDetail } from "@/hooks/use-entity-participant";
import { ParticipantPicker, type PickerParticipant } from "./ParticipantPicker";

const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const today = () => orgToday();
const SECTION_LABEL = "mb-2 text-[11px] uppercase tracking-[0.12em] text-muted-foreground";

function Loading() {
  return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">{children}</p>;
}

interface PickerProps { participants: PickerParticipant[]; selected: string | null; onSelect: (id: string) => void }

// ── RFS inbox ─────────────────────────────────────────────────────────────────────────────────────
export function ScRfsSection({ entityId }: { entityId: string | null }) {
  const { data = [], isLoading, error } = useScRequests();
  const decide = useDecideScRequest();
  const [declining, setDeclining] = useState<ScRequest | null>(null);
  const [reason, setReason] = useState("");
  const [logging, setLogging] = useState(false);
  const { open, accepted, decided } = inboxRows(data);

  if (isLoading) return <Loading />;
  if (error) return <p className="text-sm text-destructive">Couldn’t load requests: {(error as Error).message}</p>;

  const cards = [...open, ...accepted.slice(0, 10)];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[13px] text-muted-foreground">
          Provider referrals arrive here automatically. PACE requests for service and My Aged Care referrals are sent to you outside the platform — log each one so it sits in this inbox and on the onboarding board.
        </p>
        {entityId && <Button variant="outline" className="min-h-[42px]" onClick={() => setLogging(true)}>+ Log a request</Button>}
      </div>

      {cards.length === 0 ? <Empty>No new requests.</Empty> : (
        <div className="flex flex-col gap-3">
          {cards.map((r) => {
            const isNew = r.status === "new";
            const body = rfsBody(r);
            return (
              <WorkspaceCard
                key={r.id}
                kicker={rfsKicker(r)}
                title={rfsTitle(r)}
                tag={isNew ? "New" : "Accepted"}
                tone={isNew ? "accent" : "neutral"}
                meta={rfsMeta(r) || undefined}
                body={body ? <span className="whitespace-pre-line">{body}</span> : undefined}
                actions={isNew ? (
                  <>
                    <Button className="min-h-[42px]" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, accept: true })}>Accept — start onboarding</Button>
                    <Button variant="outline" className="min-h-[42px]" disabled={decide.isPending} onClick={() => { setDeclining(r); setReason(""); }}>Decline</Button>
                  </>
                ) : undefined}
              />
            );
          })}
        </div>
      )}

      {decided.length > 0 && (
        <div>
          <h2 className={SECTION_LABEL}>Declined</h2>
          <div className="divide-y border-2 border-border">
            {decided.map((r) => (
              <div key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-sm">
                <span className="font-semibold">{r.participant_name}</span>
                <span className="text-xs text-muted-foreground">{SOURCE_LABEL[r.source]}{r.decision_notes ? ` · ${r.decision_notes}` : ""}</span>
                <Tag tone="outline">{r.status === "declined" ? "Declined" : "Withdrawn"}</Tag>
              </div>
            ))}
          </div>
        </div>
      )}

      <Dialog open={!!declining} onOpenChange={(o) => { if (!o) setDeclining(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Decline {declining?.participant_name}</DialogTitle></DialogHeader>
          <Label htmlFor="decline-reason">
            Reason — {declining?.source === "tenant_referral" ? "sent to the referring provider" : "recorded with the request (tell the NDIA or My Aged Care through their own channel)"}
          </Label>
          <Textarea id="decline-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Caseload full until November; region not serviced" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeclining(null)}>Cancel</Button>
            <Button
              disabled={!reason.trim() || decide.isPending}
              onClick={() => declining && decide.mutate({ id: declining.id, accept: false, notes: reason }, { onSuccess: () => setDeclining(null) })}
            >Decline</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {entityId && <LogRequestDialog entityId={entityId} open={logging} onOpenChange={setLogging} />}
    </div>
  );
}

function LogRequestDialog({ entityId, open, onOpenChange }: { entityId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const log = useLogScRequest();
  const blank: Omit<LogRequestInput, "entityId"> = {
    source: "ndia_rfs", name: "", reference: "", planStart: "", planEnd: "", region: "", details: "",
    number: "", core: "", cb: "", funding: "", consent: "",
  };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const datesBad = !!f.planStart && !!f.planEnd && f.planEnd < f.planStart;
  const amountBad = [f.core, f.cb].some((v) => !!v && !(Number(v) >= 0));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Log a request for service</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label>Received from</Label>
            <Select value={f.source} onValueChange={(v) => setF({ ...f, source: v as LogRequestInput["source"] })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ndia_rfs">NDIA RFS (PACE)</SelectItem>
                <SelectItem value="mac_referral">My Aged Care referral</SelectItem>
                <SelectItem value="self_referral">Self / family referral</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="rfs-name">Person’s name</Label><Input id="rfs-name" value={f.name} onChange={set("name")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="rfs-num">{f.source === "mac_referral" ? "Aged care ID" : "NDIS number"}</Label><Input id="rfs-num" value={f.number} onChange={set("number")} maxLength={40} placeholder={f.source === "mac_referral" ? "AC 41 200 118 3" : "NDIS 430 887 210"} /></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="rfs-ref">Reference (RFS or referral code)</Label><Input id="rfs-ref" value={f.reference} onChange={set("reference")} maxLength={60} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="rfs-start">Plan start</Label><Input id="rfs-start" type="date" value={f.planStart} onChange={set("planStart")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="rfs-end">Plan end</Label><Input id="rfs-end" type="date" value={f.planEnd} onChange={set("planEnd")} /></div>
          </div>
          {datesBad && <p className="text-xs text-destructive">The plan end is before its start.</p>}
          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="rfs-core">Core $</Label><Input id="rfs-core" inputMode="decimal" value={f.core} onChange={set("core")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="rfs-cb">Capacity Building $</Label><Input id="rfs-cb" inputMode="decimal" value={f.cb} onChange={set("cb")} /></div>
            <div className="grid gap-1.5">
              <Label>Funding</Label>
              <Select value={f.funding || "none"} onValueChange={(v) => setF({ ...f, funding: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not stated</SelectItem>
                  <SelectItem value="plan_managed">Plan-managed</SelectItem>
                  <SelectItem value="ndia_managed">NDIA-managed</SelectItem>
                  <SelectItem value="self_managed">Self-managed</SelectItem>
                  <SelectItem value="aged_care">Aged care</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {amountBad && <p className="text-xs text-destructive">Amounts must be numbers.</p>}
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="rfs-region">Region</Label><Input id="rfs-region" value={f.region} onChange={set("region")} /></div>
            <div className="grid gap-1.5">
              <Label>Consent to share</Label>
              <Select value={f.consent || "none"} onValueChange={(v) => setF({ ...f, consent: v === "none" ? "" : (v as "yes" | "no") })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not stated</SelectItem>
                  <SelectItem value="yes">Yes</SelectItem>
                  <SelectItem value="no">No</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="rfs-details">What was requested</Label><Textarea id="rfs-details" value={f.details} onChange={set("details")} maxLength={4000} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={f.name.trim().length < 2 || datesBad || amountBad || log.isPending}
            onClick={() => log.mutate({ entityId, ...f }, { onSuccess: () => { setF(blank); onOpenChange(false); } })}
          >Add to inbox</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Onboarding board ──────────────────────────────────────────────────────────────────────────────
export function ScOnboardingSection() {
  const { data = [], isLoading } = useScRequests();
  const move = useMoveScOnboarding();
  const cols = useMemo(() => boardColumns(data), [data]);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<ScStage | null>(null);

  const moveTo = (r: ScRequest, stage: ScStage) => {
    if (r.stage === stage) return;
    const label = STAGES.find((s) => s.key === stage)?.label ?? stage;
    move.mutate({ id: r.id, stage }, { onSuccess: () => toast.success(`Moved to ${label}`) });
  };

  if (isLoading) return <Loading />;
  if (cols.every((c) => c.items.length === 0)) return <Empty>Nothing is onboarding. Accept a request in the RFS inbox, or onboard a client from Participants.</Empty>;

  return (
    <div>
      <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-start">
        {cols.map((c) => (
          <div
            key={c.key}
            className={cn("min-w-0 flex-1", over === c.key && "bg-accent/60")}
            onDragOver={(e) => { e.preventDefault(); setOver(c.key); }}
            onDragLeave={() => setOver((o) => (o === c.key ? null : o))}
            onDrop={(e) => {
              e.preventDefault(); setOver(null);
              const r = data.find((x) => x.id === (drag ?? e.dataTransfer.getData("text/plain")));
              if (r) moveTo(r, c.key);
              setDrag(null);
            }}
          >
            <div className="flex items-baseline justify-between border-b-2 border-border pb-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.1em]">{c.label}</span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{c.items.length}</span>
            </div>
            <div className="flex min-h-[60px] flex-col gap-2 pt-2.5">
              {c.items.map((r) => {
                const tag = boardTag(r);
                const i = STAGES.findIndex((s) => s.key === r.stage);
                const warn = i < STAGES.length - 1 ? stageWarning(r, STAGES[i + 1].key) : null;
                return (
                  <div
                    key={r.id}
                    draggable
                    tabIndex={0}
                    role="button"
                    aria-label={`${r.participant_name}, ${c.label}. Use the left and right arrow keys to move.`}
                    onDragStart={(e) => { setDrag(r.id); e.dataTransfer.setData("text/plain", r.id); e.dataTransfer.effectAllowed = "move"; }}
                    onDragEnd={() => setDrag(null)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight" && i < STAGES.length - 1) { e.preventDefault(); moveTo(r, STAGES[i + 1].key); }
                      if (e.key === "ArrowLeft" && i > 0) { e.preventDefault(); moveTo(r, STAGES[i - 1].key); }
                    }}
                    className={cn("cursor-grab bg-card px-3 py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2", drag === r.id && "opacity-50")}
                  >
                    <div className="text-[13px] font-bold">{r.participant_name}</div>
                    <div className="mt-[3px] text-[11px] leading-[1.45] text-muted-foreground">
                      {[SOURCE_LABEL[r.source], r.participant_number, r.referred_by ? `from ${r.referred_by}` : null].filter(Boolean).join(" · ")}
                    </div>
                    {warn && <div className="mt-1 text-[11px] font-semibold text-sidebar-primary">{warn}</div>}
                    {tag && <div className="mt-1.5"><Tag tone={tag.tone}>{tag.label}</Tag></div>}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p className="-mt-2.5 mb-5 text-xs text-muted-foreground">Drag cards between columns.</p>
    </div>
  );
}

// ── Goals ─────────────────────────────────────────────────────────────────────────────────────────
function GoalEditor({ goal, participantId, onDone }: { goal: ScGoal; participantId: string | null; onDone: () => void }) {
  const save = useSetGoalProgress(participantId);
  const logNote = useLogGoalNote(participantId);
  const [status, setStatus] = useState(goal.status && GOAL_STATUSES.some((s) => s.value === goal.status) ? goal.status : "in_progress");
  const [pct, setPct] = useState(goal.progress_pct != null ? String(goal.progress_pct) : "");
  const [note, setNote] = useState("");
  const pctBad = pct !== "" && !(Number(pct) >= 0 && Number(pct) <= 100);
  const busy = save.isPending || logNote.isPending;

  const submit = async () => {
    await save.mutateAsync({ goalId: goal.goal_id, status, pct: pct === "" ? null : Math.round(Number(pct)) });
    if (note.trim().length >= 3) await logNote.mutateAsync({ goalId: goal.goal_id, content: note });
    onDone();
  };

  return (
    <div className="mt-2 grid gap-2 border-2 border-border bg-card p-3 sm:grid-cols-[180px_120px_1fr]">
      <Select value={status} onValueChange={setStatus}>
        <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
        <SelectContent>{GOAL_STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
      </Select>
      <Input aria-label="Progress %" inputMode="numeric" placeholder="Progress %" value={pct} onChange={(e) => setPct(e.target.value)} />
      <Input aria-label="Progress note" placeholder="What progress did you see or hear about? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      {pctBad && <p className="text-xs text-destructive sm:col-span-3">Progress is a percentage from 0 to 100.</p>}
      <div className="flex gap-2 sm:col-span-3">
        <Button size="sm" disabled={pctBad || busy} onClick={() => { void submit().catch(() => undefined); }}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

export function ScGoalsSection({ participants, selected, onSelect }: PickerProps) {
  const goals = useParticipantGoals(selected);
  const [editing, setEditing] = useState<string | null>(null);
  const rows = useMemo(() => goals.data ?? [], [goals.data]);
  const tree = useMemo(() => goalHierarchy(rows), [rows]);
  const timeline = useMemo(() => goalTimeline(rows), [rows]);

  if (participants.length === 0) return <Empty>No participants have chosen your service yet.</Empty>;
  return (
    <div>
      <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
      {goals.isLoading ? <Loading /> : rows.length === 0 ? <Empty>No plan goals are recorded for this participant yet.</Empty> : (
        <>
          <div className="mb-5">
            {tree.map((g) => (
              <div key={g.key} className="border-b border-border py-[11px]" style={{ paddingLeft: g.depth * 26 }}>
                <div className="flex items-baseline justify-between gap-2.5">
                  <span className={g.depth === 0 ? "text-[15px] font-bold" : "text-[13px] font-medium"}>{g.label}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    {g.goal && editing !== g.goal.goal_id && (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => setEditing(g.goal!.goal_id)}>Update</Button>
                    )}
                    {g.tag && <Tag tone={g.tag.tone}>{g.tag.label}</Tag>}
                  </span>
                </div>
                {g.pct != null && (
                  <div className="mt-2 h-1.5 bg-muted" role="img" aria-label={`${g.pct}% progress`}>
                    <div className="h-full bg-foreground" style={{ width: `${g.pct}%` }} />
                  </div>
                )}
                {g.goal && editing === g.goal.goal_id && <GoalEditor goal={g.goal} participantId={selected} onDone={() => setEditing(null)} />}
              </div>
            ))}
          </div>
          <div className="mb-5 border-t-2 border-border pt-3">
            <div className={SECTION_LABEL}>Progress timeline</div>
            {timeline.length === 0 ? <p className="text-xs text-muted-foreground">No case notes or shift records are linked to these goals yet.</p> : timeline.map((n) => (
              <div key={n.id} className="flex gap-3.5 border-b border-border py-[9px]">
                <span className="w-[88px] shrink-0 text-xs tabular-nums text-muted-foreground">{format(new Date(n.created_at), "d MMM yy")}</span>
                <span className="text-[13px] leading-normal">{n.content}{n.from_shift ? " (shift record)" : ""}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ── Report builder ────────────────────────────────────────────────────────────────────────────────
function Chips<T extends string>({ options, isOn, onToggle, label }: { options: readonly T[]; isOn: (o: T) => boolean; onToggle: (o: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={isOn(o)} onClick={() => onToggle(o)}
          className={cn("min-h-10 border-2 px-3.5 py-2 text-[13px] font-semibold", isOn(o) ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-accent")}>
          {o}
        </button>
      ))}
    </div>
  );
}

// Design default: everything but "Risks & incidents" is ticked.
const DEFAULT_SECTIONS = REPORT_SECTIONS.filter((s) => s !== "Risks & incidents");

export function ScReportsSection({ participants, selected, onSelect, brandName, authorName }: PickerProps & { brandName: string; authorName: string }) {
  const [type, setType] = useState<ReportType>("8-week progress");
  const [sections, setSections] = useState<ReportSection[]>([...DEFAULT_SECTIONS]);
  const [compiled, setCompiled] = useState<Array<{ h: ReportSection; body: string }> | null>(null);
  const detail = useEntityParticipantDetail(selected);
  const budget = useEntityParticipantBudget(selected);
  const goals = useParticipantGoals(selected);
  const period = reportPeriod(type, today(), detail.data?.plan_start ?? null);
  const delivery = useParticipantDelivery(selected, period.from, period.to);
  const name = participants.find((p) => p.id === selected)?.name ?? "Participant";
  const loading = detail.isLoading || budget.isLoading || goals.isLoading || delivery.isLoading;

  const build = () => {
    const opts = { planStartDate: detail.data?.plan_start ?? null, planEndDate: detail.data?.plan_end ?? null, asOf: today() };
    const buckets = (budget.data ?? []).map(toFundingBucket);
    const overall = summariseParticipantUtilisation(buckets, opts);
    setCompiled(compileReport(sections, {
      goals: goals.data ?? [],
      delivery: delivery.data ?? null,
      budget: burnRows(buckets, opts),
      elapsedPct: overall.elapsedRatio != null ? Math.round(overall.elapsedRatio * 100) : null,
    }));
    toast.success("Report compiled from records — review below");
  };
  const reset = () => setCompiled(null);

  if (participants.length === 0) return <Empty>No participants have chosen your service yet.</Empty>;
  return (
    <div>
      <div className="print:hidden">
        <ParticipantPicker participants={participants} value={selected} onChange={(id) => { onSelect(id); reset(); }} />
        <div className="mb-3.5"><Chips label="Report type" options={REPORT_TYPES} isOn={(o) => o === type} onToggle={(o) => { setType(o); reset(); }} /></div>
        <div className="mb-1.5 text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Sections to include</div>
        <div className="mb-4">
          <Chips label="Sections to include" options={REPORT_SECTIONS} isOn={(o) => sections.includes(o)}
            onToggle={(o) => { setSections((s) => (s.includes(o) ? s.filter((x) => x !== o) : REPORT_SECTIONS.filter((x) => x === o || s.includes(x)))); reset(); }} />
        </div>
        <Button className="min-h-11" disabled={loading || sections.length === 0} onClick={build}>{loading ? "Loading records…" : "Compile report"}</Button>
      </div>

      {compiled && (
        <CompiledReport key={`${selected}-${type}`} kicker={`${brandName} · NDIA report`} title={`${type} — ${name}`}
          meta={`Compiled ${format(new Date(), "d MMM yyyy")} · ${authorName} · period ${day(period.from)} – ${day(period.to)} · draft for review before submission`}
          blocks={compiled} />
      )}
    </div>
  );
}

function CompiledReport({ kicker, title, meta, blocks }: { kicker: string; title: string; meta: string; blocks: Array<{ h: ReportSection; body: string }> }) {
  // The draft is editable: the builder assembles facts, the coordinator writes the judgement.
  const [text, setText] = useState(() => Object.fromEntries(blocks.map((b) => [b.h, b.body])) as Record<string, string>);
  return (
    <article className="mt-[18px] max-w-[760px] bg-card px-8 py-7 shadow-sm print:mt-0 print:max-w-none print:p-0 print:shadow-none">
      <div className="border-t-2 border-border pt-3">
        <div className="text-[11px] uppercase tracking-[0.14em] text-sidebar-primary">{kicker}</div>
        <h2 className="mt-1.5 text-2xl font-bold">{title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{meta}</p>
      </div>
      {blocks.map((b) => (
        <section key={b.h} className="mt-4">
          <h3 className="border-b border-border pb-1 text-[15px] font-bold">{b.h}</h3>
          <Textarea
            aria-label={b.h}
            className="mt-1.5 min-h-[88px] text-[13px] leading-relaxed print:hidden"
            value={text[b.h]}
            placeholder={b.h === "Recommendations" ? "Your recommendations — the builder doesn’t write these." : undefined}
            onChange={(e) => setText({ ...text, [b.h]: e.target.value })}
          />
          <p className="mt-1.5 hidden whitespace-pre-line text-[13px] leading-relaxed print:block">{text[b.h]}</p>
        </section>
      ))}
      <Button variant="outline" className="mt-5 min-h-[42px] print:hidden" onClick={() => window.print()}>Print / save as PDF</Button>
    </article>
  );
}

// ── Agreements & consents ─────────────────────────────────────────────────────────────────────────
export function ScAgreementsSection({ onOpenParticipant }: { onOpenParticipant: (id: string) => void }) {
  const { data = [], isLoading, error } = useEntityInstruments();
  const request = useRequestInstrument();
  const rows = useMemo(() => sortInstruments(data), [data]);

  if (isLoading) return <Loading />;
  if (error) return <p className="text-sm text-destructive">Couldn’t load instruments: {(error as Error).message}</p>;
  if (rows.length === 0) return <Empty>No participants on your caseload yet.</Empty>;

  const recent = (iso?: string | null) => !!iso && Date.now() - new Date(iso).getTime() < 86400000;
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="mb-5 w-full text-sm">
          <thead>
            <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
              <th className="px-3 py-2">Participant</th><th className="px-3 py-2">Instrument</th><th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Expiry / review</th><th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const action = instrumentAction(r);
              const sent = action !== "View" && recent(r.last_requested_at);
              return (
                <tr key={`${r.participant_id}-${r.kind}-${i}`} className="border-b border-border hover:bg-foreground/[0.04]">
                  <td className="px-3 py-2 text-[13px]">{r.participant_name}</td>
                  <td className="px-3 py-2 text-[13px]">{r.instrument}</td>
                  <td className="px-3 py-2"><Tag tone={instrumentTone(r.status)}>{r.status}</Tag></td>
                  <td className="px-3 py-2 text-[13px]">
                    {r.expires_at ? day(r.expires_at) : r.status === "Not yet given" ? "Onboarding" : r.status === "Signature awaited" ? "Signature awaited" : r.kind === "consent" ? "Review annually" : "—"}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      size="sm" variant="outline" className="h-[34px] px-2.5 text-xs"
                      disabled={sent || request.isPending}
                      onClick={() => (action === "View" ? onOpenParticipant(r.participant_id) : request.mutate({ participantId: r.participant_id, kind: r.kind }))}
                    >
                      {sent ? `${action === "Chase" ? "Chased" : "Requested"} ✓` : action}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">Consents are recorded by the participant or their provider. Chase and Request notify the participant’s provider; a gap here means nothing is on record yet.</p>
    </div>
  );
}
