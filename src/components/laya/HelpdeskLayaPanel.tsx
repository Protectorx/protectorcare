// Helpdesk ticket → Laya's suggested category and (raise-only) priority, with Apply / Not right.
// Applying goes through helpdesk_update — the same audited path as the dropdowns — and then records the
// verdict on the decision (laya_review_decision), which is the label future calibration learns from.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryError } from "@/components/QueryError";
import { LayaDecisionBox } from "@/components/laya/LayaDecisionBox";
import { useLayaDecisions, useReviewLayaDecision } from "@/hooks/use-laya";
import { latestBySource, type LayaSuggestion } from "@/lib/laya";

export function HelpdeskLayaPanel({
  ticket, canAct, apply,
}: {
  ticket: { id: string; priority: string; category: string };
  canAct: boolean;
  apply: (patch: { ticketId: string; priority?: string; category?: string }) => Promise<unknown>;
}) {
  const q = useLayaDecisions("helpdesk_tickets", [ticket.id]);
  const review = useReviewLayaDecision();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  if (q.error) return <QueryError compact what="Laya's suggestion for this request" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const d = q.data ? latestBySource(q.data).get(ticket.id) : undefined;
  if (!d) return null; // Laya is off for Helpdesk (or in Shadow mode) — nothing to show, by design.

  // A suggestion that has since been applied by hand (or overtaken) is not offered again.
  const live = d.suggestions.filter((s) =>
    (s.kind === "priority" && s.value !== ticket.priority) || (s.kind === "category" && s.value !== ticket.category));

  const applyOne = async (s: LayaSuggestion) => {
    setBusy(true);
    try {
      await apply(s.kind === "priority" ? { ticketId: ticket.id, priority: s.value } : { ticketId: ticket.id, category: s.value });
      await review.mutateAsync({ id: d.id, outcome: "accepted", final: { [s.kind]: s.value }, note: note || null });
    } finally { setBusy(false); }
  };
  const applyAll = async () => {
    setBusy(true);
    try {
      const patch: { ticketId: string; priority?: string; category?: string } = { ticketId: ticket.id };
      for (const s of live) if (s.kind === "priority") patch.priority = s.value; else if (s.kind === "category") patch.category = s.value;
      await apply(patch);
      await review.mutateAsync({ id: d.id, outcome: "accepted", final: { priority: patch.priority ?? ticket.priority, category: patch.category ?? ticket.category }, note: note || null });
    } finally { setBusy(false); }
  };

  return (
    <LayaDecisionBox decision={d} what="this request">
      {canAct && !d.review_status && (d.flags.length > 0 || d.suggestions.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {live.map((s) => (
            <Button key={s.kind} size="sm" variant="outline" disabled={busy} onClick={() => applyOne(s)}>
              Apply {s.kind}
            </Button>
          ))}
          {live.length > 1 && <Button size="sm" disabled={busy} onClick={applyAll}>Apply both</Button>}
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
