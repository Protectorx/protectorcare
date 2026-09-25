// Plan Manager workspace sections — Desktop design → Plan Manager: Validation and Onboard client.
import { useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import {
  ONBOARDING_STATUS, RESULT, isProblem, onboardingProblems, sortValidation, validationSummary, type OnboardingDraft,
} from "@/lib/pm-workspace";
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
  const [problemsOnly, setProblemsOnly] = useState(false);
  const rows = useMemo(() => sortValidation(data).filter((l) => !problemsOnly || isProblem(l.result)), [data, problemsOnly]);
  const s = validationSummary(data);

  if (!entityId) return <p className="text-sm text-muted-foreground">Validation is available to your firm’s owners and admins.</p>;
  if (isLoading) return <Loading />;
  if (error) return <p className="text-sm text-destructive">Couldn’t run validation: {(error as Error).message}</p>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 border-2 border-border lg:grid-cols-4 [&>*]:border-border [&>*:nth-child(odd)]:border-r-2 lg:[&>*:not(:last-child)]:border-r-2 [&>*:nth-child(-n+2)]:border-b-2 lg:[&>*]:border-b-0">
        {[
          { k: "Lines under review", v: String(s.lines), sub: `${s.invoices} invoice${s.invoices === 1 ? "" : "s"}` },
          { k: "Passed", v: String(s.passed), sub: "within the NDIS price limits" },
          { k: "Invoices to fix", v: String(s.blockedInvoices), sub: "can’t be claimed as they are" },
          { k: "Over the limits by", v: money(s.overBy), sub: "across pending invoices" },
        ].map((c) => (
          <div key={c.k} className="bg-card px-4 py-3">
            <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{c.k}</div>
            <div className="mt-1 text-[24px] font-bold leading-none tabular-nums">{c.v}</div>
            <div className="mt-1 text-[11px] text-foreground/50">{c.sub}</div>
          </div>
        ))}
      </div>

      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} /> Show problems only
      </label>

      {rows.length === 0 ? (
        <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {data.length === 0 ? "No invoice lines are under review." : "No problems — every pending line is within the price limits."}
        </p>
      ) : (
        <div className="overflow-x-auto border-2 border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-foreground/50">
                <th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Support item</th><th className="px-3 py-2">Claimed</th>
                <th className="px-3 py-2">Price limit</th><th className="px-3 py-2">Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.line_id} className="border-b border-border align-top last:border-0">
                  <td className="px-3 py-2">
                    <div className="font-bold">{l.invoice_number ?? "—"}</div>
                    <div className="text-[11px] text-foreground/50">{[l.provider_name, l.participant_name].filter(Boolean).join(" · ")}{l.decision !== "pending" ? ` · ${l.decision}` : ""}</div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-mono text-[12px]">{l.support_item_number ?? "—"}</div>
                    <div className="text-[11px] text-foreground/60">{l.description}{l.service_date ? ` · ${day(l.service_date)}` : ""}</div>
                  </td>
                  <td className="px-3 py-2 tabular-nums">{money(l.unit_price)}{l.quantity != null && Number(l.quantity) !== 1 ? ` × ${l.quantity}` : ""}</td>
                  <td className="px-3 py-2 tabular-nums">{l.price_cap != null ? money(l.price_cap) : "—"}</td>
                  <td className="px-3 py-2">
                    <Tag tone={RESULT[l.result].tone}>{RESULT[l.result].label}</Tag>
                    {RESULT[l.result].fix && <div className="mt-1 max-w-[260px] text-[11px] text-foreground/60">{RESULT[l.result].fix}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">Checked against the NDIS Pricing Arrangements in force on each service date (national limits). Over-limit lines are also refused when an NDIA claim is drafted.</p>
    </div>
  );
}

// ── Onboard client ────────────────────────────────────────────────────────────────────────────────
const BLANK: OnboardingDraft = { name: "", email: "", phone: "", dob: "", planStart: "", planEnd: "", notes: "" };

export function PmOnboardSection({ entityId }: { entityId: string | null }) {
  const requests = usePmOnboardingRequests({ entityId });
  const withdraw = useWithdrawPmOnboarding();
  const [open, setOpen] = useState(false);

  if (!entityId) return <p className="text-sm text-muted-foreground">Onboarding is available to your firm’s owners and admins.</p>;
  return (
    <div className="space-y-6">
      <WorkspaceCard
        kicker="New plan-managed client"
        title="Send the NDIS plan to the provider"
        meta="Participant records are held by the provider. They confirm the details, create the client, load the plan budgets and link your firm for invoice routing — you’re notified when it’s done."
        tag={open ? "In progress" : "Start"}
        tone={open ? "accent" : "neutral"}
        actions={!open ? <Button onClick={() => setOpen(true)}>+ Onboard client</Button> : null}
      />
      {open && <OnboardForm entityId={entityId} onDone={() => setOpen(false)} />}

      <div>
        <h2 className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">Requests</h2>
        {requests.isLoading ? <Loading /> : (requests.data ?? []).length === 0 ? (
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
  const problems = onboardingProblems(d, file);
  const set = (k: keyof OnboardingDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setD({ ...d, [k]: e.target.value });

  return (
    <form
      className="grid max-w-2xl gap-3 border-2 border-border p-4"
      onSubmit={(e) => {
        e.preventDefault(); setTouched(true);
        if (problems.length) return;
        submit.mutate({ draft: d, file }, { onSuccess: () => { setD(BLANK); setFile(null); onDone(); } });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="pmo-plan">NDIS plan (PDF or photo)</Label>
        <Input id="pmo-plan" ref={fileRef} type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <p className="text-[11px] text-muted-foreground">The provider loads the funding categories from the plan when they confirm.</p>
      </div>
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
      <div className="grid gap-1.5"><Label htmlFor="pmo-notes">Notes for the provider</Label><Textarea id="pmo-notes" value={d.notes} onChange={set("notes")} maxLength={4000} /></div>
      {touched && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="flex gap-2">
        <Button type="submit" disabled={submit.isPending}>{submit.isPending ? "Sending…" : "Send to provider"}</Button>
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
