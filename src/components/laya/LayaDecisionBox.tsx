// Shared pieces for showing a Laya decision. Every state is said out loud: still checking, no result,
// failed (with the reason), or the answer — a failed or lost check never looks like "nothing flagged".
import type { ReactNode } from "react";
import { AlertTriangle, Loader2, Sparkles } from "lucide-react";
import { Tag } from "@/components/workspace/primitives";
import { cn } from "@/lib/utils";
import { decisionState, FLAG_LABEL, pct, TEAM_LABEL, type LayaDecision, type LayaFlag, type LayaSuggestion } from "@/lib/laya";

export function LayaFlagChips({ flags, className }: { flags: LayaFlag[]; className?: string }) {
  if (!flags.length) return null;
  return (
    <span className={cn("inline-flex flex-wrap gap-1", className)}>
      {flags.map((f) => (
        <Tag key={f} tone={f === "churn" || f === "doc_type_mismatch" ? "outline" : "accent"}>
          <Sparkles className="mr-1 h-3 w-3" aria-hidden />{FLAG_LABEL[f]}
        </Tag>
      ))}
    </span>
  );
}

const SUGGESTION_LABEL: Record<LayaSuggestion["kind"], string> = {
  priority: "Priority", category: "Category", department: "Team", document_type: "Document type",
};
export const suggestionValueLabel = (s: Pick<LayaSuggestion, "kind" | "value">, docLabel?: (c: string) => string) =>
  s.kind === "document_type" ? (docLabel ? docLabel(s.value) : s.value)
    : s.kind === "priority" ? s.value[0].toUpperCase() + s.value.slice(1)
      : TEAM_LABEL[s.value] ?? s.value;

/** Header + body for a decision. `children` renders the actions for a completed decision. */
export function LayaDecisionBox({
  decision, what, docLabel, children,
}: {
  decision: LayaDecision; what: string; docLabel?: (c: string) => string; children?: ReactNode;
}) {
  const st = decisionState(decision);
  return (
    <section aria-label="Laya suggestion" className="space-y-2 border-2 border-dashed border-border bg-muted/30 p-3 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 font-bold uppercase tracking-[0.1em] text-[10px] text-primary">
          <Sparkles className="h-3 w-3" aria-hidden /> Laya suggestion
        </span>
        {st.kind === "done" && decision.model && <span className="text-foreground/50">model {decision.model}</span>}
        {decision.review_status && (
          <Tag tone="neutral" className="ml-auto">
            {decision.review_status === "accepted" ? "Accepted" : decision.review_status === "overridden" ? "Overridden" : "Dismissed"}
          </Tag>
        )}
      </div>
      {st.kind === "pending" && (
        <p className="flex items-center gap-2 text-foreground/70"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Laya is checking {what}…</p>
      )}
      {st.kind === "lost" && (
        <p role="status" className="flex items-center gap-2 text-warning-emphasis"><AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Laya did not return a result for {what}. Nothing was checked — treat it as you would without Laya.</p>
      )}
      {st.kind === "error" && (
        <p role="status" className="flex items-center gap-2 text-warning-emphasis"><AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Laya could not check {what}: {st.message}</p>
      )}
      {st.kind === "done" && (
        <>
          {decision.flags.length === 0 && decision.suggestions.length === 0 ? (
            <p className="text-foreground/70">Laya checked {what} and has nothing to suggest. That is not a clearance — read it as usual.</p>
          ) : (
            <>
              <LayaFlagChips flags={decision.flags} />
              {decision.suggestions.length > 0 && (
                <ul className="space-y-0.5">
                  {decision.suggestions.map((s) => (
                    <li key={`${s.kind}:${s.value}`}>
                      {SUGGESTION_LABEL[s.kind]}: <b>{suggestionValueLabel(s, docLabel)}</b>
                      {s.current ? <span className="text-foreground/60"> (now {suggestionValueLabel({ kind: s.kind, value: s.current }, docLabel)})</span> : null}
                      <span className="text-foreground/60"> · {pct(s.confidence)} (shows from {pct(s.threshold)})</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {decision.long_text && <p className="text-foreground/60">This text is long — Laya only read the first part of it.</p>}
          <p className="text-[11px] text-foreground/50">
            A machine suggestion from your organisation's Laya server. It can be wrong — especially with negatives like "no injury" — and it never changes anything by itself.
          </p>
          {children}
        </>
      )}
    </section>
  );
}
