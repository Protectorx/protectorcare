import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { CalendarClock, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ClaimDeadlineBadge } from "@/components/finance/ClaimDeadlineBadge";
import { AGEING_ROW_LIMIT, useClaimAgeing } from "@/hooks/use-claim-ageing";
import { visitDateText } from "@/lib/billing-week";
import {
  LEVEL_LABEL, STAGE_LABEL, STAGE_NEXT_STEP, summariseAgeing,
  type AgeingRow, type ClaimDeadlineLevel,
} from "@/lib/claim-deadline";

const money = (n: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n);

/** The tiles, in the order to work through them. "ok" is last but one: it needs no action yet. */
const TILES: Array<{ level: ClaimDeadlineLevel; title: string }> = [
  { level: "final", title: "5 days or fewer left" },
  { level: "past_90_days", title: "Over 90 days old" },
  { level: "urgent", title: "15 days or fewer left" },
  { level: "due_soon", title: "30 days or fewer left" },
  { level: "ok", title: "More than 30 days left" },
  { level: "expired", title: "Deadline passed" },
];

/** Where to act on a row: the claims list for a claim, the shift itself for a shift. */
export function ageingRowLink(r: Pick<AgeingRow, "source_kind" | "source_id" | "delivered_on">): string {
  return r.source_kind === "claim"
    ? "/client-management?tab=ndis_claims"
    : `/client-management?tab=shifts&shift=${encodeURIComponent(r.source_id)}&date=${encodeURIComponent(r.delivered_on)}`;
}

/**
 * Billing Ops: NDIS supports delivered but not yet claimed, with the days left before the 90-day claiming
 * timeframe runs out. Reads public.ndis_claim_ageing (read-only, row level security of the caller).
 */
export default function ClaimDeadlinesPanel() {
  const ageing = useClaimAgeing();
  const { hash } = useLocation();
  const ref = useRef<HTMLElement>(null);
  // The dashboard card and the daily notification link to #claim-deadlines; the router does not scroll to it.
  useEffect(() => {
    if (hash === "#claim-deadlines" && !ageing.isLoading) ref.current?.scrollIntoView?.({ block: "start" });
  }, [hash, ageing.isLoading]);
  const [filter, setFilter] = useState<ClaimDeadlineLevel | "action">("action");
  const rows = useMemo(() => ageing.data ?? [], [ageing.data]);
  const summary = useMemo(() => summariseAgeing(rows), [rows]);
  const shown = useMemo(
    () => rows.filter((r) => (filter === "action" ? r.level !== "ok" : r.level === filter)),
    [rows, filter],
  );

  return (
    <section ref={ref} id="claim-deadlines" aria-label="Claim deadlines" className="scroll-mt-20">
      <ModuleHeader
        as="h2"
        icon={CalendarClock}
        title="Claim deadlines"
        description="NDIS supports delivered but not yet claimed. Since 1 Dec 2026 the NDIA pays a claim only if it is made within 90 days of the day the support was delivered."
        actions={
          <Button variant="outline" size="sm" onClick={() => ageing.refetch()} disabled={ageing.isFetching}>
            <RefreshCw className={`h-4 w-4 ${ageing.isFetching ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />
      {ageing.isLoading ? (
        <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" aria-label="Loading claim deadlines" /></div>
      ) : ageing.isError ? (
        <p role="alert" className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center text-sm text-destructive">
          Couldn&apos;t load claim deadlines: {(ageing.error as Error)?.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="mt-6 rounded-lg border border-border bg-secondary/30 p-8 text-center text-sm text-muted-foreground">
          Nothing is waiting to be claimed: every delivered NDIS support is claimed or with its payer.
        </p>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" role="group" aria-label="Filter by time left">
            {TILES.filter((t) => t.level !== "past_90_days" || summary.counts.past_90_days > 0).map((t) => (
              <button
                key={t.level}
                type="button"
                aria-pressed={filter === t.level}
                onClick={() => setFilter(filter === t.level ? "action" : t.level)}
                className={`rounded-lg border p-3 text-left transition-colors ${filter === t.level ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-secondary/40"}`}
              >
                <p className="text-xs text-muted-foreground">{t.title}</p>
                <p className="text-xl font-bold tabular-nums">{summary.counts[t.level]}</p>
                <p className="text-xs text-muted-foreground tabular-nums">{money(summary.amounts[t.level])}</p>
              </button>
            ))}
          </div>
          {summary.unpriced > 0 && (
            <p className="text-xs text-muted-foreground">
              {summary.unpriced} support{summary.unpriced === 1 ? " is" : "s are"} not billed yet, so {summary.unpriced === 1 ? "its" : "their"} value is not in the totals.
            </p>
          )}
          {summary.counts.past_90_days > 0 && (
            <p className="rounded-md border border-warning/30 bg-warning/10 p-3 text-sm">
              Supports delivered before 1 Dec 2026 can still be saved as claims here for two years, but the NDIA checks
              claims older than 90 days more closely and may ask for evidence before paying. Claim them now.
            </p>
          )}
          {summary.counts.expired > 0 && (
            <p className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
              A claim made more than 90 days after the support was delivered is paid only in exceptional circumstances,
              through a Claim and Payment Enquiry to the NDIA with evidence of why it was late. Never change a service
              date to bring a claim inside the window.
            </p>
          )}
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {filter === "action"
                ? `Showing the ${shown.length} support${shown.length === 1 ? "" : "s"} with 30 days or fewer left, or past a deadline.`
                : `Showing ${LEVEL_LABEL[filter].toLowerCase()}: ${shown.length}.`}
            </span>
            {filter !== "action" && (
              <Button variant="ghost" size="sm" onClick={() => setFilter("action")}>Show what needs action</Button>
            )}
          </div>
          {rows.length >= AGEING_ROW_LIMIT && (
            <p className="text-xs text-warning-emphasis">Only the first {AGEING_ROW_LIMIT} supports are shown, those with the least time left.</p>
          )}
          {shown.length === 0 ? (
            <p className="rounded-lg border border-border bg-secondary/30 p-6 text-center text-sm text-muted-foreground">
              {filter === "action" ? "Nothing needs claiming in the next 30 days." : "None at this level."}
            </p>
          ) : (
            <ul className="space-y-2">
              {shown.map((r) => (
                <li key={`${r.source_kind}:${r.source_id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-card p-3">
                  <span className="min-w-[10rem] font-medium">{r.client_name ?? "Participant"}</span>
                  <span className="text-sm text-muted-foreground">delivered {visitDateText(r.delivered_on)}</span>
                  <span className="rounded bg-secondary px-2 py-0.5 text-xs" title={STAGE_NEXT_STEP[r.stage]}>{STAGE_LABEL[r.stage]}</span>
                  {r.support_item_number && <span className="font-mono text-xs text-muted-foreground">{r.support_item_number}</span>}
                  <span className="text-xs tabular-nums">{r.amount == null ? "not priced" : money(Number(r.amount))}</span>
                  {r.claim_route === "plan_manager_invoice" && <span className="text-xs text-muted-foreground">plan manager claims</span>}
                  {r.claim_route === "participant_invoice" && <span className="text-xs text-muted-foreground">participant claims</span>}
                  {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
                  <span className="ml-auto flex items-center gap-3">
                    <ClaimDeadlineBadge d={{ level: r.level, daysLeft: r.days_left, deadline: r.deadline }} />
                    <Link className="text-xs font-medium text-primary hover:underline" to={ageingRowLink(r)}>
                      {r.source_kind === "claim" ? "Open claims" : "Open shift"}
                    </Link>
                  </span>
                  <span className="basis-full text-xs text-muted-foreground">{STAGE_NEXT_STEP[r.stage]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
