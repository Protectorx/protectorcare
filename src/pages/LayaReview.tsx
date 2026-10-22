// Laya review queue — shift/progress notes and feedback that Laya thinks may describe an incident, and
// uploaded documents it thinks are filed under the wrong type. Managers decide; Laya lodges nothing,
// verifies nothing and closes nothing. Server: laya_review_queue / laya_review_decision
// (20261019150000_laya_decisions.sql). Notifications link here as /laya-review?decision=<id>.
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { formatDistanceToNow } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { Tag } from "@/components/workspace/primitives";
import { LayaFlagChips, suggestionValueLabel } from "@/components/laya/LayaDecisionBox";
import { useLayaCheckFailures, useLayaReviewQueue, useLayaSettings, useReviewLayaDecision, type LayaQueueItem } from "@/hooks/use-laya";
import { useAuth } from "@/contexts/AuthContext";
import { docLabel } from "@/lib/compliance-docs";
import { checkFailureNotice, pct, type LayaFlag } from "@/lib/laya";
import { cn } from "@/lib/utils";

const FEATURE_LABEL: Record<string, string> = { care_note: "Shift note", feedback: "Feedback", document: "Document" };

const ACTIONS: Record<string, { open: string; yes: string; no: string }> = {
  care_note: { open: "Open incidents", yes: "Lodging an incident", no: "No incident" },
  feedback: { open: "Open submissions", yes: "Treat as an incident", no: "Not an incident" },
  document: { open: "Open documents", yes: "Type is wrong — fixing it", no: "Type is right" },
};

export default function LayaReview() {
  const { isReadOnly } = useAuth();
  const [params] = useSearchParams();
  const focus = params.get("decision");
  const [showReviewed, setShowReviewed] = useState(false);
  const settings = useLayaSettings();
  const queue = useLayaReviewQueue(showReviewed);
  // Checks that failed or never answered: an empty queue must not read as "Laya found nothing" while
  // they are failing (review fix, PR #58).
  const failures = useLayaCheckFailures();
  const failureNotice = checkFailureNotice(failures.data);

  useEffect(() => {
    if (focus && queue.data) document.getElementById(`laya-${focus}`)?.scrollIntoView({ block: "center" });
  }, [focus, queue.data]);

  const s = settings.data;
  const items = queue.data ?? [];
  return (
    <div className="space-y-5">
      <Helmet><title>Laya review queue — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Laya review queue"
        description="Notes and feedback Laya thinks may describe an incident, and documents it thinks are filed under the wrong type. These are machine suggestions: you decide, and Laya changes nothing."
      />

      {settings.error ? (
        <QueryError what="Laya's settings" error={settings.error} onRetry={() => settings.refetch()} retrying={settings.isFetching} />
      ) : s && !s.enabled ? (
        <p className="border-2 border-dashed border-border p-4 text-sm text-muted-foreground">
          Laya is switched off for your organisation, so nothing new comes here. A company admin can connect and switch it on in Settings → Company → Laya decisions.
        </p>
      ) : s && s.mode === "shadow" ? (
        <p className="border-2 border-dashed border-border p-4 text-sm text-muted-foreground">
          Laya is in <b>Shadow</b> mode: it records what it would have flagged (Settings → Company → Laya decisions shows the log) but nothing comes to this queue and nobody is notified.
        </p>
      ) : null}

      {failures.error ? (
        <QueryError compact what="whether Laya's checks are running" error={failures.error} onRetry={() => failures.refetch()} retrying={failures.isFetching} />
      ) : failureNotice ? (
        <p role="alert" className="border-2 border-destructive p-4 text-sm text-destructive">
          {failureNotice}{failures.data?.last_done_at ? ` Last check that ran: ${formatDistanceToNow(new Date(failures.data.last_done_at), { addSuffix: true })}.` : " No check behind this queue has run yet."}
        </p>
      ) : null}

      <label className="flex items-center gap-2 text-[12px]">
        <Switch checked={showReviewed} onCheckedChange={setShowReviewed} aria-label="Show reviewed" /> Show reviewed
      </label>

      {queue.error ? (
        <QueryError what="the Laya review queue" error={queue.error} onRetry={() => queue.refetch()} retrying={queue.isFetching} />
      ) : queue.isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : items.length === 0 ? (
        <p className="p-6 text-center text-sm text-muted-foreground">
          {failureNotice || failures.error
            ? "Nothing waiting from the checks that ran — see above for the ones that could not run."
            : showReviewed ? "No Laya items yet." : "Nothing waiting for review."}
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((it) => <QueueItem key={it.id} item={it} focused={it.id === focus} canAct={!isReadOnly} />)}
        </ul>
      )}
    </div>
  );
}

function QueueItem({ item, focused, canAct }: { item: LayaQueueItem; focused: boolean; canAct: boolean }) {
  const review = useReviewLayaDecision();
  const [note, setNote] = useState("");
  const a = ACTIONS[item.feature] ?? ACTIONS.care_note;
  const incident = item.answers?.incident_detected?.p_true;
  const docSuggestion = item.suggestions.find((x) => x.kind === "document_type");
  const decide = (outcome: "accepted" | "dismissed") =>
    review.mutate({
      id: item.id, outcome, note: note || null,
      final: item.feature === "document" && docSuggestion
        ? { document_type: outcome === "accepted" ? docSuggestion.value : docSuggestion.current }
        : { incident: outcome === "accepted" },
    });
  return (
    <li id={`laya-${item.id}`} className={cn("border-2 border-border bg-card p-4", focused && "border-primary")}>
      <div className="flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-[0.1em] text-primary">
        <span>{FEATURE_LABEL[item.feature] ?? item.feature}</span>
        <span className="text-foreground/50">· {formatDistanceToNow(new Date(item.created_at), { addSuffix: true })}</span>
        {item.model && <span className="text-foreground/50">· model {item.model}</span>}
        {item.review_status && <Tag tone="neutral" className="ml-auto">{item.review_status === "accepted" ? "Acted on" : "Dismissed"}</Tag>}
      </div>
      <div className="mt-1 text-[15px] font-bold">{item.subject ?? "—"}</div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px]">
        <LayaFlagChips flags={item.flags as LayaFlag[]} />
        {typeof incident === "number" && <span className="text-foreground/60">P(incident) {pct(incident)}</span>}
        {docSuggestion && (
          <span>Filed as <b>{docLabel(docSuggestion.current ?? "")}</b>; looks like <b>{suggestionValueLabel(docSuggestion, docLabel)}</b> ({pct(docSuggestion.confidence)})</span>
        )}
      </div>
      {item.excerpt && item.feature !== "document" && (
        <blockquote className="mt-2 whitespace-pre-wrap border-l-[3px] border-border pl-3 text-[13px] text-foreground/80">{item.excerpt}</blockquote>
      )}
      {item.long_text && <p className="mt-1 text-[11px] text-foreground/50">Long text — Laya only read the first part.</p>}
      {item.review_note && <p className="mt-1 text-[12px] text-foreground/60">Note: {item.review_note}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {item.link && <Button asChild size="sm" variant="outline"><Link to={item.link}>{a.open}</Link></Button>}
        {canAct && !item.review_status && (
          <>
            <Button size="sm" disabled={review.isPending} onClick={() => decide("accepted")}>{a.yes}</Button>
            <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => decide("dismissed")}>{a.no}</Button>
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Note (optional)" aria-label="Note" className="h-8 w-56 text-[12px]" />
          </>
        )}
      </div>
      <p className="mt-2 text-[11px] text-foreground/50">
        Recording your decision here does not lodge, change or close anything — use “{a.open}” to act on the record itself.
      </p>
    </li>
  );
}
