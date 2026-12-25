// The panel a shift card opens: what the shift is, what blocks it, what it costs and earns, and every
// action the old Shifts / Vacant Shifts tabs offered on a row — each only when it is valid.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Ban, Check, Megaphone, Pencil, Printer, Shield, UserX } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { dbUntyped } from "@/integrations/supabase/db";
import { FLAG_LABEL, shiftHours, type RosterFlag } from "@/lib/roster";
import { approvalBlock, moveBlock, STATUS_LABEL, time12, type ScheduleShift } from "@/lib/schedule";
import { segmentConfig, segmentOf, shiftBillingCode } from "@/lib/segment-config";
import { humanise } from "@/lib/display-format";
import type { OpenAlert } from "@/hooks/use-schedule";
import { ClientAlertsPanel } from "@/components/clients/ClientAlertsPanel";
import { cn } from "@/lib/utils";
import { sickCallLine, type OpenSickCall } from "@/hooks/use-sick-calls";

interface Estimate {
  est_hours: number | null; est_paid_hours: number | null; est_wage: number | null; est_revenue: number | null;
  est_margin: number | null; rate_verified: boolean | null; day_type: string | null; computed_at: string | null;
}
interface OfferRow { id: string; status: string; offered_at: string; employees: { full_name: string | null } | null }

const money = (n: number | null | undefined) => (n == null ? "—" : `$${Number(n).toFixed(2)}`);
const longDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

interface Props {
  shift: ScheduleShift | null;
  onOpenChange: (open: boolean) => void;
  flags: RosterFlag[];
  alerts: OpenAlert[];
  pendingOffers: number;
  canManage: boolean;
  approving: boolean;
  isPrinting: boolean;
  onEdit: () => void;
  onBroadcast: () => void;
  onApprove: () => void;
  onComplete: () => void;
  onCancel: () => void;
  onPrint: () => void;
  onShowAlerts: () => void;
  /** The shift's sick call still waiting for cover, if any. */
  sickCall?: OpenSickCall | null;
  /** The office records that the worker can't work the shift. */
  onReportAbsence?: () => void;
  /** Approve who the released shift is offered to. */
  onApproveCover?: () => void;
}

export function ShiftDetailSheet({
  shift: s, onOpenChange, flags, alerts, pendingOffers, canManage, approving, isPrinting,
  onEdit, onBroadcast, onApprove, onComplete, onCancel, onPrint, onShowAlerts, sickCall, onReportAbsence, onApproveCover,
}: Props) {
  const open = !!s;
  const estimate = useQuery({
    queryKey: ["shift_cost_estimate", s?.id],
    enabled: open,
    queryFn: async (): Promise<Estimate | null> => {
      const { data, error } = await dbUntyped.from("shift_cost_estimates")
        .select("est_hours, est_paid_hours, est_wage, est_revenue, est_margin, rate_verified, day_type, computed_at")
        .eq("shift_id", s!.id).maybeSingle();
      if (error) throw error;
      return (data as Estimate | null) ?? null;
    },
  });
  const offers = useQuery({
    queryKey: ["shift-offers-monitor", "shift", s?.id],
    enabled: open && !s?.employee_id,
    queryFn: async (): Promise<OfferRow[]> => {
      const { data, error } = await dbUntyped.from("shift_offers").select("id, status, offered_at, employees:offered_to_employee_id(full_name)")
        .eq("shift_id", s!.id).order("offered_at", { ascending: false }).limit(50);
      if (error) throw error;
      return (data ?? []) as OfferRow[];
    },
  });

  if (!s) return <Sheet open={false} onOpenChange={onOpenChange}><SheetContent /></Sheet>;

  const { t } = segmentConfig(segmentOf(s.segment ?? s.clients ?? null));
  const hours = shiftHours(s.start_time, s.end_time);
  const rate = Number(s.unit_price) || 0;
  const code = shiftBillingCode(s);
  const blocked = approvalBlock(s);
  const moveReason = moveBlock(s);
  const cancelled = s.status === "cancelled";
  const completed = s.compliance_status === "completed";
  const vacant = !s.employee_id;
  const est = estimate.data;
  const marginPct = est && Number(est.est_revenue) > 0 ? Math.round((Number(est.est_margin) / Number(est.est_revenue)) * 1000) / 10 : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            {s.clients?.name ?? "Client"}
            <Badge variant={cancelled ? "destructive" : "secondary"}>{STATUS_LABEL[s.status] ?? humanise(s.status)}</Badge>
          </SheetTitle>
          <SheetDescription>
            {longDate(s.shift_date)} · {time12(s.start_time)} – {time12(s.end_time)} ({hours} h)
          </SheetDescription>
        </SheetHeader>

        <dl className="mt-4 grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Worker</dt>
          <dd>{vacant ? <span className="font-semibold text-warning-emphasis">Vacant{pendingOffers ? ` — offered to ${pendingOffers}, awaiting` : ""}</span> : s.employees?.full_name ?? "Worker"}</dd>
          <dt className="text-muted-foreground">{t.billingItem[0].toUpperCase() + t.billingItem.slice(1)}</dt>
          <dd className="font-mono text-xs">{code ?? <span className="font-sans text-warning-emphasis">Not set — it can't be approved or claimed yet</span>}</dd>
          <dt className="text-muted-foreground">Rate</dt>
          <dd className="tabular-nums">{rate > 0 ? `$${rate.toFixed(2)} × ${hours} h = $${(rate * hours).toFixed(2)}` : "—"}</dd>
          <dt className="text-muted-foreground">Compliance</dt>
          <dd>{completed ? "Completed" : s.compliance_status === "escalated" ? "Escalated" : "Pending"}</dd>
          {(s.is_sleepover || s.is_broken_shift) && (<>
            <dt className="text-muted-foreground">Allowances</dt>
            <dd>{[s.is_sleepover && "Sleepover", s.is_broken_shift && "Broken shift"].filter(Boolean).join(" · ")}</dd>
          </>)}
          {s.service_postcode && (<>
            <dt className="text-muted-foreground">Where</dt>
            <dd>{[s.service_locality, s.service_postcode].filter(Boolean).join(" ")} <span className="text-muted-foreground">— not the participant's address{s.service_location_reason ? `: ${s.service_location_reason}` : ""}</span></dd>
          </>)}
          {s.notes && (<><dt className="text-muted-foreground">Notes</dt><dd className="whitespace-pre-wrap">{s.notes}</dd></>)}
        </dl>

        {/* What the worker on this shift is shown about the client, and the staff-only alerts too. */}
        <ClientAlertsPanel clientId={s.client_id} onDate={s.shift_date} />

        {flags.length > 0 && (
          <section className="mt-5">
            <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">Award checks</h3>
            <ul className="space-y-1 text-sm">
              {flags.map((f) => (
                <li key={f.code} className="flex gap-2">
                  <span className={cn("shrink-0 text-[10px] font-bold uppercase", f.severity === "block" ? "text-destructive" : "text-warning-emphasis")}>
                    {f.severity === "block" ? "Blocks publish" : "Warning"}
                  </span>
                  <span><b>{FLAG_LABEL[f.code] ?? f.code}</b> — {f.message}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {alerts.length > 0 && (
          <section className="mt-5">
            <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">Open alerts</h3>
            <ul className="space-y-1 text-sm">
              {alerts.map((a) => (
                <li key={a.id} className="flex items-start gap-2">
                  <AlertTriangle className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", a.severity === "critical" ? "text-destructive" : "text-warning-emphasis")} />
                  <span>{a.title}</span>
                </li>
              ))}
            </ul>
            <Button variant="link" className="h-auto px-0 text-xs" onClick={onShowAlerts}>Resolve in Alerts</Button>
          </section>
        )}

        {sickCall && (
          <section className="mt-5 rounded-md border border-warning/40 p-3">
            <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              {sickCall.kind === "sick" ? "Sick call" : "Shift declined"} · {sickCall.status === "offered" ? "offered, awaiting a reply" : "cover not yet approved"}
            </h3>
            <p className="text-sm">{sickCallLine(sickCall)}</p>
            {canManage && onApproveCover && (
              <Button size="sm" className="mt-2" onClick={onApproveCover}>{sickCall.status === "offered" ? "Offer to more workers" : "Approve cover"}</Button>
            )}
          </section>
        )}

        {vacant && (
          <section className="mt-5">
            <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">Offers</h3>
            {offers.isLoading ? <p className="text-xs text-muted-foreground">Loading offers…</p>
              : offers.error ? <p role="alert" className="text-xs text-destructive">Couldn't load offers: {(offers.error as Error).message}</p>
              : (offers.data ?? []).length === 0 ? <p className="text-xs text-muted-foreground">Not offered to anyone yet.</p>
              : (
                <ul className="divide-y text-sm">
                  {(offers.data ?? []).map((o) => (
                    <li key={o.id} className="flex items-center justify-between py-1">
                      <span>{o.employees?.full_name ?? "Worker"}</span>
                      <Badge variant={o.status === "accepted" ? "default" : o.status === "declined" ? "destructive" : o.status === "expired" ? "outline" : "secondary"}>{humanise(o.status)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
          </section>
        )}

        <section className="mt-5">
          <h3 className="mb-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">Cost and margin (roster estimate)</h3>
          {estimate.isLoading ? <p className="text-xs text-muted-foreground">Loading…</p>
            : estimate.error ? <p role="alert" className="text-xs text-destructive">Couldn't load the estimate: {(estimate.error as Error).message}</p>
            : !est ? <p className="text-xs text-muted-foreground">No estimate yet — it is worked out when the shift is saved with a worker and a {t.billingItem}.</p>
            : (
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm tabular-nums">
                <dt>Revenue — what you can claim</dt><dd className="text-right">{money(est.est_revenue)}</dd>
                <dt>Cost — what this shift pays{est.est_paid_hours != null ? ` (${est.est_paid_hours} paid h)` : ""}</dt><dd className="text-right">{money(est.est_wage)}</dd>
                <dt className="font-semibold">Margin</dt>
                <dd className={cn("text-right font-semibold", marginPct != null && marginPct < 0 ? "text-destructive" : marginPct != null && marginPct < 20 ? "text-warning-emphasis" : "")}>
                  {money(est.est_margin)}{marginPct != null ? ` (${marginPct}%)` : ""}
                </dd>
                {est.rate_verified === false && <dd className="col-span-2 text-xs text-warning-emphasis">The award rate used is not verified yet.</dd>}
              </dl>
            )}
        </section>

        {/* Print is for everyone who can see the shift (auditors' prints are watermarked and logged). */}
        {completed && !canManage && (
          <section className="mt-6 flex flex-wrap gap-2 border-t pt-4">
            <PrintButton isPrinting={isPrinting} onPrint={onPrint} />
          </section>
        )}
        {canManage && !cancelled && (
          <section className="mt-6 flex flex-wrap gap-2 border-t pt-4">
            {completed && <PrintButton isPrinting={isPrinting} onPrint={onPrint} />}
            {!completed && (
              <span title={moveReason ?? "Change the worker, date, time or billing item"} className="inline-flex">
                <Button size="sm" variant="outline" disabled={!!moveReason} aria-describedby={moveReason ? "shift-edit-why" : undefined} onClick={onEdit}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
              </span>
            )}
            {!completed && moveReason && <p id="shift-edit-why" className="order-last w-full text-xs text-muted-foreground">{moveReason}</p>}
            {vacant && !completed && (
              <Button size="sm" variant="outline" onClick={onBroadcast}><Megaphone className="mr-1 h-3.5 w-3.5" />Broadcast</Button>
            )}
            {s.status === "scheduled" && (
              <span title={blocked ?? `Approve this shift for ${s.clients?.name ?? "the client"} on ${s.shift_date}`} className="inline-flex">
                {/* Still clickable when blocked: the click says what is missing (a dead button just looks broken). */}
                <Button size="sm" variant={blocked ? "outline" : "default"} disabled={approving} onClick={onApprove}><Check className="mr-1 h-3.5 w-3.5" />Approve</Button>
              </span>
            )}
            {/* scheduled, confirmed and approved are all before delivery (report_shift_absence takes all three) */}
            {["scheduled", "confirmed", "approved"].includes(s.status) && !completed && !vacant && onReportAbsence && (
              <Button size="sm" variant="outline" onClick={onReportAbsence} title="The worker called in sick or can't work it: release the shift and choose who to offer it to">
                <UserX className="mr-1 h-3.5 w-3.5" />Can't attend
              </Button>
            )}
            {/* Completion records a worker's attendance, so a vacant shift has nothing to complete. */}
            {(s.status === "approved" || s.status === "scheduled") && !completed && !vacant && (
              <Button size="sm" variant="outline" onClick={onComplete}><Shield className="mr-1 h-3.5 w-3.5" />Complete</Button>
            )}
            {/* Cancellation goes through the two-rule-set dialog — never a bare status flip (addendum §5). */}
            {(s.status === "scheduled" || s.status === "draft") && (
              <Button size="sm" variant="ghost" className="text-destructive" onClick={onCancel}><Ban className="mr-1 h-3.5 w-3.5" />Cancel shift</Button>
            )}
          </section>
        )}
      </SheetContent>
    </Sheet>
  );
}

function PrintButton({ isPrinting, onPrint }: { isPrinting: boolean; onPrint: () => void }) {
  return (
    <Button size="sm" variant="outline" disabled={isPrinting} title="Print shift report with attendance + 7-step checklist (signed copy, logs to print_jobs)" onClick={onPrint}>
      <Printer className="mr-1 h-3.5 w-3.5" />Print
    </Button>
  );
}
