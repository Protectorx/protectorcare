// Support Coordinator workspace sections — Desktop design → Support Coordinator: RFS inbox, goals,
// report builder, agreements & consents, onboarding board. Reads and writes go only through the
// engagement-scoped RPCs in use-sc-workspace.
import { useMemo, useState } from "react";
import { Loader2, Printer } from "lucide-react";
import { format } from "date-fns";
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
  REPORT_SECTIONS, REPORT_TYPES, SOURCE_LABEL, boardColumns, compileReport, goalTag, goalTimeline, goalsByCategory,
  inboxRows, instrumentTone, nextStage, prevStage, reportPeriod, sortInstruments, stageEvidence, stageWarning,
  type ReportSection, type ReportType, type ScRequest,
} from "@/lib/sc-workspace";
import {
  useDecideScRequest, useEntityInstruments, useLogGoalNote, useLogScRequest, useMoveScOnboarding,
  useParticipantDelivery, useParticipantGoals, useScRequests, type LogRequestInput,
} from "@/hooks/use-sc-workspace";
import { toFundingBucket, useEntityParticipantBudget, useEntityParticipantDetail } from "@/hooks/use-entity-participant";
import { ParticipantPicker, type PickerParticipant } from "./ParticipantPicker";

const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);
const when = (iso: string) => format(new Date(iso), "d MMM yyyy, h:mm a");
const today = () => new Date().toISOString().slice(0, 10);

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
  const { open, decided } = inboxRows(data);

  if (isLoading) return <Loading />;
  if (error) return <p className="text-sm text-destructive">Couldn’t load requests: {(error as Error).message}</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[13px] text-muted-foreground">
          Provider referrals arrive here automatically. NDIA requests for service and My Aged Care referrals reach you outside the platform — log them so they sit in one inbox and onboarding board.
        </p>
        {entityId && <Button variant="outline" className="min-h-[42px]" onClick={() => setLogging(true)}>+ Log a request</Button>}
      </div>

      {open.length === 0 ? <Empty>No new requests.</Empty> : (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
          {open.map((r) => (
            <WorkspaceCard
              key={r.id}
              kicker={`${SOURCE_LABEL[r.source]} · ${when(r.created_at)}`}
              title={`${r.participant_name}${r.reference ? ` — ${r.reference}` : ""}`}
              tag="New"
              tone="accent"
              meta={
                <>
                  {[r.plan_start ? `Plan ${day(r.plan_start)}${r.plan_end ? ` – ${day(r.plan_end)}` : ""}` : null, r.region, r.referred_by ? `from ${r.referred_by}` : null].filter(Boolean).join(" · ")}
                  {r.details && <span className="mt-1.5 block whitespace-pre-line text-[12px] text-foreground/70">{r.details}</span>}
                </>
              }
              actions={
                <>
                  <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, accept: true })}>Accept — start onboarding</Button>
                  <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => { setDeclining(r); setReason(""); }}>Decline</Button>
                </>
              }
            />
          ))}
        </div>
      )}

      {decided.length > 0 && (
        <div>
          <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Decided</h2>
          <div className="divide-y border-2 border-border">
            {decided.map((r) => (
              <div key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-sm">
                <span className="font-semibold">{r.participant_name}</span>
                <span className="text-xs text-muted-foreground">{SOURCE_LABEL[r.source]}{r.decision_notes ? ` · ${r.decision_notes}` : ""}</span>
                <Tag tone={r.status === "accepted" ? "neutral" : "outline"}>{r.status === "accepted" ? "Accepted" : r.status === "declined" ? "Declined" : "Withdrawn"}</Tag>
              </div>
            ))}
          </div>
        </div>
      )}

      <Dialog open={!!declining} onOpenChange={(o) => { if (!o) setDeclining(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Decline {declining?.participant_name}</DialogTitle></DialogHeader>
          <Label htmlFor="decline-reason">Reason (recorded with the request{declining?.source === "tenant_referral" ? " and visible to the referring provider" : ""})</Label>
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
  const blank: Omit<LogRequestInput, "entityId"> = { source: "ndia_rfs", name: "", reference: "", planStart: "", planEnd: "", region: "", details: "" };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const datesBad = !!f.planStart && !!f.planEnd && f.planEnd < f.planStart;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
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
          <div className="grid gap-1.5"><Label htmlFor="rfs-name">Person’s name</Label><Input id="rfs-name" value={f.name} onChange={set("name")} /></div>
          <div className="grid gap-1.5"><Label htmlFor="rfs-ref">Reference (RFS or referral code)</Label><Input id="rfs-ref" value={f.reference} onChange={set("reference")} maxLength={60} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="rfs-start">Plan start</Label><Input id="rfs-start" type="date" value={f.planStart} onChange={set("planStart")} /></div>
            <div className="grid gap-1.5"><Label htmlFor="rfs-end">Plan end</Label><Input id="rfs-end" type="date" value={f.planEnd} onChange={set("planEnd")} /></div>
          </div>
          {datesBad && <p className="text-xs text-destructive">The plan end is before its start.</p>}
          <div className="grid gap-1.5"><Label htmlFor="rfs-region">Region</Label><Input id="rfs-region" value={f.region} onChange={set("region")} /></div>
          <div className="grid gap-1.5"><Label htmlFor="rfs-details">What was requested</Label><Textarea id="rfs-details" value={f.details} onChange={set("details")} maxLength={4000} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={f.name.trim().length < 2 || datesBad || log.isPending}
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

  if (isLoading) return <Loading />;
  if (cols.every((c) => c.items.length === 0)) return <Empty>Nothing is onboarding. Accept a request in the RFS inbox to start.</Empty>;

  return (
    <div className="grid gap-0 border-2 border-border md:grid-cols-5 [&>*:not(:last-child)]:border-b-2 md:[&>*:not(:last-child)]:border-b-0 md:[&>*:not(:last-child)]:border-r-2 [&>*]:border-border">
      {cols.map((c) => (
        <div key={c.key} className="min-h-[160px]">
          <div className="flex items-baseline justify-between border-b-2 border-border bg-sidebar-active px-3 py-2">
            <span className="text-[11px] font-bold uppercase tracking-[0.08em]">{c.label}</span>
            <span className="text-[11px] tabular-nums text-foreground/50">{c.items.length}</span>
          </div>
          <div className="space-y-2 p-2">
            {c.items.map((r) => {
              const next = nextStage(r.stage);
              const prev = prevStage(r.stage);
              const warn = next ? stageWarning(r, next) : null;
              return (
                <div key={r.id} className="border-2 border-border bg-card p-2.5 text-xs">
                  <div className="text-[10px] uppercase tracking-[0.08em] text-primary">{SOURCE_LABEL[r.source]}</div>
                  <div className="mt-0.5 text-[13px] font-bold">{r.participant_name}</div>
                  {stageEvidence(r).length > 0 && <div className="mt-1 text-[11px] text-foreground/60">{stageEvidence(r).join(" · ")}</div>}
                  {warn && <div className="mt-1 text-[11px] font-semibold text-sidebar-primary">{warn}</div>}
                  <div className="mt-2 flex gap-1.5">
                    {prev && <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" disabled={move.isPending} onClick={() => move.mutate({ id: r.id, stage: prev })}>←</Button>}
                    {next && (
                      <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" disabled={move.isPending} onClick={() => move.mutate({ id: r.id, stage: next })}>
                        Move to {next === "booking" ? "booking" : next} →
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Goals ─────────────────────────────────────────────────────────────────────────────────────────
export function ScGoalsSection({ participants, selected, onSelect }: PickerProps) {
  const goals = useParticipantGoals(selected);
  const logNote = useLogGoalNote(selected);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const rows = useMemo(() => goals.data ?? [], [goals.data]);
  const groups = useMemo(() => goalsByCategory(rows), [rows]);
  const timeline = useMemo(() => goalTimeline(rows), [rows]);

  if (participants.length === 0) return <Empty>No participants have chosen your service yet.</Empty>;
  return (
    <div>
      <ParticipantPicker participants={participants} value={selected} onChange={onSelect} />
      {goals.isLoading ? <Loading /> : rows.length === 0 ? <Empty>No plan goals are recorded for this participant yet.</Empty> : (
        <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
          <div>
            {groups.map((g) => (
              <div key={g.category}>
                <div className="border-b border-border py-3 text-[15px] font-bold">{g.category}</div>
                {g.goals.map((goal) => {
                  const tag = goalTag(goal.status);
                  return (
                    <div key={goal.goal_id} className="border-b border-border py-3 pl-6">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[13px] font-medium">{goal.goal_text}</span>
                        <Tag tone={tag.tone}>{tag.label}</Tag>
                      </div>
                      <div className="mt-1 text-[11px] text-foreground/50">
                        {[goal.target_date ? `Target ${day(goal.target_date)}` : null, `${goal.notes.length} linked note${goal.notes.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                      </div>
                      {noteFor === goal.goal_id ? (
                        <div className="mt-2 space-y-2">
                          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What progress did you see or hear about?" />
                          <div className="flex gap-2">
                            <Button size="sm" disabled={draft.trim().length < 3 || logNote.isPending}
                              onClick={() => logNote.mutate({ goalId: goal.goal_id, content: draft }, { onSuccess: () => { setDraft(""); setNoteFor(null); } })}>Save note</Button>
                            <Button size="sm" variant="ghost" onClick={() => setNoteFor(null)}>Cancel</Button>
                          </div>
                        </div>
                      ) : (
                        <Button size="sm" variant="ghost" className="mt-1 h-7 px-2 text-[11px]" onClick={() => { setNoteFor(goal.goal_id); setDraft(""); }}>+ Progress note</Button>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div>
            <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Timeline</h2>
            {timeline.length === 0 ? <p className="text-xs text-muted-foreground">No notes are linked to these goals yet.</p> : (
              <ol className="space-y-3 border-l-2 border-border pl-3">
                {timeline.map((n) => (
                  <li key={n.id} className="text-xs">
                    <div className="font-bold">{day(n.created_at)}</div>
                    <div className="text-foreground/70">{n.content}</div>
                    <div className="text-[10px] text-foreground/40">{n.goal}</div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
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

export function ScReportsSection({ participants, selected, onSelect }: PickerProps) {
  const [type, setType] = useState<ReportType>("8-week progress");
  const [sections, setSections] = useState<ReportSection[]>([...REPORT_SECTIONS]);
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
  };
  const reset = () => setCompiled(null);

  if (participants.length === 0) return <Empty>No participants have chosen your service yet.</Empty>;
  return (
    <div className="space-y-5">
      <div className="print:hidden space-y-4">
        <ParticipantPicker participants={participants} value={selected} onChange={(id) => { onSelect(id); reset(); }} />
        <div className="space-y-2">
          <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Report type</div>
          <Chips label="Report type" options={REPORT_TYPES} isOn={(o) => o === type} onToggle={(o) => { setType(o); reset(); }} />
        </div>
        <div className="space-y-2">
          <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Sections</div>
          <Chips label="Sections" options={REPORT_SECTIONS} isOn={(o) => sections.includes(o)}
            onToggle={(o) => { setSections((s) => (s.includes(o) ? s.filter((x) => x !== o) : REPORT_SECTIONS.filter((x) => x === o || s.includes(x)))); reset(); }} />
        </div>
        <Button className="min-h-[42px]" disabled={loading || sections.length === 0} onClick={build}>{loading ? "Loading records…" : "Compile report"}</Button>
      </div>

      {compiled && <CompiledReport key={`${selected}-${type}`} title={`${type} — ${name}`} period={period} blocks={compiled} />}
    </div>
  );
}

function CompiledReport({ title, period, blocks }: { title: string; period: { from: string; to: string }; blocks: Array<{ h: ReportSection; body: string }> }) {
  // The draft is editable: the builder assembles facts, the coordinator writes the judgement.
  const [text, setText] = useState(() => Object.fromEntries(blocks.map((b) => [b.h, b.body])) as Record<string, string>);
  return (
    <article className="border-2 border-border bg-card p-5 print:border-0 print:p-0">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-xl font-bold">{title}</h2>
        <Button size="sm" variant="outline" className="print:hidden" onClick={() => window.print()}><Printer className="mr-1.5 h-4 w-4" />Print / save PDF</Button>
      </div>
      <p className="mt-1 text-[11px] text-foreground/50">Period {day(period.from)} – {day(period.to)} · compiled {format(new Date(), "d MMM yyyy")} · draft for review before submission</p>
      {blocks.map((b) => (
        <section key={b.h} className="mt-5">
          <h3 className="text-[10px] font-bold uppercase tracking-[0.12em] text-primary">{b.h}</h3>
          <Textarea
            aria-label={b.h}
            className="mt-1.5 min-h-[88px] print:hidden"
            value={text[b.h]}
            placeholder={b.h === "Recommendations" ? "Your recommendations — the builder doesn’t write these." : undefined}
            onChange={(e) => setText({ ...text, [b.h]: e.target.value })}
          />
          <p className="mt-1.5 hidden whitespace-pre-line text-[13px] print:block">{text[b.h]}</p>
        </section>
      ))}
    </article>
  );
}

// ── Agreements & consents ─────────────────────────────────────────────────────────────────────────
export function ScAgreementsSection({ onOpenParticipant }: { onOpenParticipant: (id: string) => void }) {
  const { data = [], isLoading, error } = useEntityInstruments();
  const rows = useMemo(() => sortInstruments(data), [data]);

  if (isLoading) return <Loading />;
  if (error) return <p className="text-sm text-destructive">Couldn’t load instruments: {(error as Error).message}</p>;
  if (rows.length === 0) return <Empty>No participants on your caseload yet.</Empty>;

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto border-2 border-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-foreground/50">
              <th className="px-3 py-2">Participant</th><th className="px-3 py-2">Instrument</th><th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Expiry / review</th><th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.participant_id}-${r.kind}-${i}`} className="border-b border-border last:border-0">
                <td className="px-3 py-2 font-bold">{r.participant_name}</td>
                <td className="px-3 py-2 text-foreground/70">{r.instrument}</td>
                <td className="px-3 py-2"><Tag tone={instrumentTone(r.status)}>{r.status}</Tag></td>
                <td className="px-3 py-2 text-[12px] text-foreground/60">
                  {r.expires_at ? day(r.expires_at) : r.status === "Not yet given" ? "Onboarding" : r.kind === "consent" ? "Review annually" : "—"}
                </td>
                <td className="px-3 py-2 text-right">
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onOpenParticipant(r.participant_id)}>Open</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">Consents are recorded by the participant or their provider. A gap here means nothing is on record yet — raise it with the participant.</p>
    </div>
  );
}
