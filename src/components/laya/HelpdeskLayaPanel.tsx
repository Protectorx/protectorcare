// Helpdesk ticket → Laya's suggested category and (raise-only) priority, with Apply / Not right.
// Applying goes through laya_apply_helpdesk_suggestion, which re-checks raise-only against the ticket as it
// is NOW, changes it through helpdesk_update (the same audited path as the dropdowns) and records the
// verdict on the decision — the label future calibration learns from — in one step.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryError } from "@/components/QueryError";
import { LayaDecisionBox } from "@/components/laya/LayaDecisionBox";
import { useApplyLayaHelpdeskSuggestion, useLayaDecisions, useReviewLayaDecision } from "@/hooks/use-laya";
import { latestBySource, liveHelpdeskSuggestions, type LayaSuggestion } from "@/lib/laya";

export function HelpdeskLayaPanel({
  ticket, canAct,
}: {
  ticket: { id: string; priority: string; category: string };
  canAct: boolean;
}) {
  const q = useLayaDecisions("helpdesk_tickets", [ticket.id]);
  const review = useReviewLayaDecision();
  const applySuggestion = useApplyLayaHelpdeskSuggestion();
  const [note, setNote] = useState("");

  if (q.error) return <QueryError compact what="Laya's suggestion for this request" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const d = q.data ? latestBySource(q.data).get(ticket.id) : undefined;
  if (!d) return null; // Laya is off for Helpdesk (or in Shadow mode) — nothing to show, by design.

  // Only what still applies to the ticket as it is now: a priority suggestion only while it is still
  // HIGHER than the live priority (a stale "high" on an "urgent" ticket is not offered — applying it
  // would lower the ticket), and "now …" from the live ticket, not from when Laya looked.
  const live = liveHelpdeskSuggestions(d.suggestions, ticket);
  const nowOf = (s: LayaSuggestion) => (s.kind === "priority" ? ticket.priority : s.kind === "category" ? ticket.category : s.current);
  const shown = d.review_status ? d : { ...d, suggestions: d.suggestions.map((s) => ({ ...s, current: nowOf(s) })) };
  const busy = applySuggestion.isPending || review.isPending;
  const apply = (kinds: Array<LayaSuggestion["kind"]>) =>
    applySuggestion.mutate({
      id: d.id, note: note || null,
      kinds: kinds.filter((k): k is "priority" | "category" => k === "priority" || k === "category"),
    });

  return (
    <LayaDecisionBox decision={shown} what="this request">
      {!d.review_status && live.length < d.suggestions.length && (
        <p className="text-foreground/60">
          {live.length === 0
            ? "The request already matches, or is above, what Laya suggested."
            : "Part of what Laya suggested already applies to the request."}
        </p>
      )}
      {canAct && !d.review_status && (d.flags.length > 0 || d.suggestions.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {live.map((s) => (
            <Button key={s.kind} size="sm" variant="outline" disabled={busy} onClick={() => apply([s.kind])}>
              Apply {s.kind}
            </Button>
          ))}
          {live.length > 1 && <Button size="sm" disabled={busy} onClick={() => apply(live.map((s) => s.kind))}>Apply both</Button>}
          {live.length === 0 && (
            <Button
              size="sm" variant="outline" disabled={busy}
              onClick={() => review.mutate({ id: d.id, outcome: "accepted", final: { priority: ticket.priority, category: ticket.category }, note: note || null })}
            >Agree</Button>
          )}
          <Input
            value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
            placeholder="Why (optional)" aria-label="Note on Laya's suggestion" className="h-8 w-44 text-[12px]"
          />
          <Button
            size="sm" variant="ghost" disabled={busy}
            onClick={() => review.mutate({ id: d.id, outcome: live.length ? "overridden" : "dismissed", final: { priority: ticket.priority, category: ticket.category }, note: note || null })}
          >Not right</Button>
        </div>
      )}
    </LayaDecisionBox>
  );
}
