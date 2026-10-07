// Plan Manager workspace sections — Desktop design → Plan Manager: Validation, Onboard client,
// Risk review and Statements.
import { useMemo, useRef, useState } from "react";
import { Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ONBOARDING_STATUS, RESULT, SUPPORT_CATEGORIES, applyExtraction, budgetsStatus, onboardingProblems, sortValidation, type BudgetDraft, type OnboardingDraft } from "@/lib/pm-workspace";
import { canExtractPlan, extractPlanDetails, type ExtractedPlan } from "@/lib/plan-extraction";
import { PlanExtractionReview } from "@/components/entities/pm/PlanExtractionReview";
import { openPlanFile, usePmOnboardingRequests, usePmValidation, useSubmitPmOnboarding, useWithdrawPmOnboarding } from "@/hooks/use-pm-workspace";

const money = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: 2 });
const day = (iso: string | null) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy") : null);

function Loading() {
  return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
}

// ── Validation ────────────────────────────────────────────────────────────────────────────────────
export function PmValidationSection({ entityId }: { entityId: string | null }) {
  const { data = [], isLoading, error } = usePmValidation(entityId);
  const rows = useMemo(() => sortValidation(data), [data]);

  if (!entityId) return <p className="text-sm text-muted-foreground">Validation is available to your firm’s owners and admins.</p>;
  if (isLoading) return <Loading />;
  if (error) return <p className="text-sm text-destructive">Couldn’t run validation: {(error as Error).message}</p>;

  return (
    <div className="space-y-2">
      {rows.length === 0 ? (
        <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">No invoice lines are under review.</p>
      ) : (
        <Table>
          <TableHeader><TableRow>
            <TableHead>Invoice</TableHead><TableHead>Support item</TableHead><TableHead>Claimed</TableHead><TableHead>Price cap</TableHead><TableHead>Result</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((l) => (
              <TableRow key={l.line_id} className="align-top">
                <TableCell className="text-[13px]">
                  {l.invoice_number ?? "—"}
                  <div className="text-[11px] text-muted-foreground">{[l.participant_name, l.provider_name].filter(Boolean).join(" · ")}{l.decision !== "pending" ? ` · ${l.decision}` : ""}</div>
                </TableCell>
                <TableCell className="text-[13px]">
                  {l.support_item_number ?? "—"}{l.description ? ` · ${l.description}` : ""}
                  {l.service_date && <div className="text-[11px] text-muted-foreground">{day(l.service_date)}</div>}
                </TableCell>
                <TableCell className="text-[13px] tabular-nums">{money(l.unit_price)}{l.quantity != null && Number(l.quantity) !== 1 ? ` × ${l.quantity}` : ""}</TableCell>
                <TableCell className="text-[13px] tabular-nums">{l.price_cap != null ? money(l.price_cap) : "—"}</TableCell>
                <TableCell>
                  <Tag tone={RESULT[l.result].tone}>{RESULT[l.result].label}</Tag>
                  {RESULT[l.result].fix && <div className="mt-1 max-w-[260px] text-[11px] text-muted-foreground">{RESULT[l.result].fix}</div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="text-[11px] text-muted-foreground">Checked against the NDIS Pricing Arrangements in force on each service date (national limits). Over-cap lines are refused when an NDIA claim is drafted.</p>
    </div>
  );
}

// ── Onboard client ────────────────────────────────────────────────────────────────────────────────
const BLANK: OnboardingDraft = { name: "", email: "", phone: "", dob: "", planStart: "", planEnd: "", notes: "", budgets: [] };

export function PmOnboardSection({ entityId }: { entityId: string | null }) {
  const requests = usePmOnboardingRequests({ entityId });
  const withdraw = useWithdrawPmOnboarding();
  const [open, setOpen] = useState(false);

  if (!entityId) return <p className="text-sm text-muted-foreground">Onboarding is available to your firm’s owners and admins.</p>;
  return (
    <div className="space-y-6">
      <WorkspaceCard
        kicker="New plan-managed client"
        title="Upload NDIS plan or enter details"
        meta="Attach the plan and stage its budgets by support category. On confirmation by the provider (who holds participant records): client record created, your staged budgets loaded for the plan period, and your firm linked for invoice routing. You’re notified when it’s done, including if the budgets could not be loaded."
        tag={open ? "Plan staged — send when ready" : "Start"}
        tone={open ? "accent" : "neutral"}
        actions={!open ? <Button onClick={() => setOpen(true)}>+ Onboard client</Button> : null}
      />
      {open && <OnboardForm entityId={entityId} onDone={() => setOpen(false)} />}

      <div>
        <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Requests</h2>
        {requests.isLoading ? <Loading /> : requests.error ? (
          <p className="text-sm text-destructive">Couldn’t load your onboarding requests: {(requests.error as Error).message}</p>
        ) : (requests.data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">No onboarding requests yet.</p>
        ) : (
          <div className="divide-y border-2 border-border">
            {(requests.data ?? []).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div>
                  <div className="font-bold">{r.participant_name}</div>
                  <div className="text-[11px] text-foreground/50">
                    Sent {day(r.created_at)}{r.plan_start ? ` · plan ${day(r.plan_start)}${r.plan_end ? ` – ${day(r.plan_end)}` : ""}` : ""}
                    {r.decision_notes ? ` · ${r.decision_notes}` : ""}
                  </div>
                  {budgetsStatus(r) && (
                    <div className={`text-[11px] ${r.budgets_note ? "text-sidebar-primary" : "text-foreground/60"}`}>{budgetsStatus(r)}</div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {r.plan_file_path && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => openPlanFile(r.plan_file_path!)}>Plan</Button>}
                  {r.status === "submitted" && (
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={withdraw.isPending} onClick={() => withdraw.mutate(r.id)}>Withdraw</Button>
                  )}
                  <Tag tone={ONBOARDING_STATUS[r.status].tone}>{ONBOARDING_STATUS[r.status].label}</Tag>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function OnboardForm({ entityId, onDone }: { entityId: string; onDone: () => void }) {
  const submit = useSubmitPmOnboarding(entityId);
  const [d, setD] = useState<OnboardingDraft>(BLANK);
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [extracting, setExtracting] = useState(false);
  const [extracted, setExtracted] = useState<ExtractedPlan | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const problems = onboardingProblems(d, file);
  const readPlan = async () => {
    if (!file) return;
    setExtracting(true); setExtractError(null); setExtracted(null);
    try { setExtracted(await extractPlanDetails(file)); }
    catch (e) { setExtractError((e as Error).message || "The plan couldn’t be read. Enter the details by hand."); }
    finally { setExtracting(false); }
  };
  const set = (k: keyof OnboardingDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setD({ ...d, [k]: e.target.value });

  return (
    <form
      className="grid max-w-2xl gap-3 border-2 border-border p-4"
      onSubmit={(e) => {
        e.preventDefault(); setTouched(true);
        if (problems.length) return;
        submit.mutate({ draft: d, file }, { onSuccess: () => { setD(BLANK); setFile(null); setExtracted(null); onDone(); } });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="pmo-plan">NDIS plan (PDF or photo)</Label>
        <Input id="pmo-plan" ref={fileRef} type="file" accept="application/pdf,image/*" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setExtracted(null); setExtractError(null); }} />
        <p className="text-[11px] text-muted-foreground">Stage the plan’s budgets below — they are loaded when the provider confirms.</p>
        {file && (canExtractPlan(file) ? (
          <div>
            <Button type="button" size="sm" variant="outline" disabled={extracting} onClick={readPlan}>
              {extracting ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1 h-3.5 w-3.5" />}
              {extracting ? "Reading the plan…" : "Read details from the plan"}
            </Button>
          </div>
        ) : <p className="text-[11px] text-muted-foreground">A photo can’t be read automatically — enter the details below.</p>)}
        {extractError && <p role="alert" className="text-xs text-destructive">{extractError}</p>}
      </div>
      {extracted && (
        <PlanExtractionReview
          plan={extracted}
          onApply={(use) => { setD(applyExtraction(d, extracted, use)); setExtracted(null); }}
          onDiscard={() => setExtracted(null)}
        />
      )}
      <div className="grid gap-1.5"><Label htmlFor="pmo-name">Participant’s name</Label><Input id="pmo-name" value={d.name} onChange={set("name")} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5"><Label htmlFor="pmo-email">Email (for their portal invite)</Label><Input id="pmo-email" type="email" value={d.email} onChange={set("email")} /></div>
        <div className="grid gap-1.5"><Label htmlFor="pmo-phone">Phone</Label><Input id="pmo-phone" value={d.phone} onChange={set("phone")} maxLength={30} /></div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5"><Label htmlFor="pmo-dob">Date of birth</Label><Input id="pmo-dob" type="date" value={d.dob} onChange={set("dob")} /></div>
        <div className="grid gap-1.5"><Label htmlFor="pmo-start">Plan start</Label><Input id="pmo-start" type="date" value={d.planStart} onChange={set("planStart")} /></div>
        <div className="grid gap-1.5"><Label htmlFor="pmo-end">Plan end</Label><Input id="pmo-end" type="date" value={d.planEnd} onChange={set("planEnd")} /></div>
      </div>
      <BudgetsEditor budgets={d.budgets ?? []} onChange={(budgets) => setD({ ...d, budgets })} />
      <div className="grid gap-1.5"><Label htmlFor="pmo-notes">Notes for the provider</Label><Textarea id="pmo-notes" value={d.notes} onChange={set("notes")} maxLength={4000} /></div>
      {touched && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="flex gap-2">
        <Button type="submit" disabled={submit.isPending}>{submit.isPending ? "Sending…" : "Send to provider"}</Button>
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

/** The plan's budgets by support category, as read off the NDIS plan. */
function BudgetsEditor({ budgets, onChange }: { budgets: BudgetDraft[]; onChange: (b: BudgetDraft[]) => void }) {
  const set = (i: number, patch: Partial<BudgetDraft>) => onChange(budgets.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const total = budgets.reduce((s, b) => s + (Number(b.amount) > 0 ? Number(b.amount) : 0), 0);
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-medium">Plan budgets by support category</legend>
      {budgets.length === 0 && <p className="text-[11px] text-muted-foreground">None staged — the provider will then load them from the plan themselves.</p>}
      {budgets.map((b, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_10rem_auto]">
          <Select value={b.category} onValueChange={(v) => set(i, { category: v })}>
            <SelectTrigger aria-label={`Budget ${i + 1} support category`}><SelectValue placeholder="Support category" /></SelectTrigger>
            <SelectContent>
              {SUPPORT_CATEGORIES.map((c) => (
                <SelectItem key={c.value} value={c.value} disabled={budgets.some((x, j) => j !== i && x.category === c.value)}>{c.group} — {c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input aria-label={`Budget ${i + 1} amount`} type="number" min="0" step="0.01" inputMode="decimal" placeholder="Amount $" value={b.amount} onChange={(e) => set(i, { amount: e.target.value })} />
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove budget ${i + 1}`} onClick={() => onChange(budgets.filter((_, j) => j !== i))}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" disabled={budgets.length >= SUPPORT_CATEGORIES.length}
          onClick={() => onChange([...budgets, { category: "", amount: "" }])}>
          <Plus className="mr-1 h-3.5 w-3.5" /> Add budget
        </Button>
        {budgets.length > 0 && <span className="text-xs tabular-nums text-muted-foreground">Total {money(total)}</span>}
      </div>
    </fieldset>
  );
}
