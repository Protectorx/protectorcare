// Live Chat → Laya's read of the family's latest messages: possibly urgent / a safety concern, and the
// team it most likely belongs to. Staff acknowledge or dismiss; Laya never replies and never changes
// the chat's status.
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LayaDecisionBox } from "@/components/laya/LayaDecisionBox";
import { useReviewLayaDecision } from "@/hooks/use-laya";
import { chatPanelView, openFlags, type LayaDecision, type LayaFlag } from "@/lib/laya";

/** All decisions for one chat session (newest first) → the flags nobody has reviewed yet. */
export function sessionOpenFlags(rows: LayaDecision[]): LayaFlag[] {
  const set = new Set<LayaFlag>();
  for (const r of rows) for (const f of openFlags(r)) set.add(f);
  return [...set];
}

export function ChatLayaPanel({ decisions, canAct }: { decisions: LayaDecision[]; canAct: boolean }) {
  const review = useReviewLayaDecision();
  const view = chatPanelView(decisions);
  if (!view) return null;
  // An earlier open flag (and its buttons) stays on screen while the newest check is pending, failed or
  // lost; that state is said on its own line instead of replacing the flag.
  const { shown, open, latest } = view;
  const reviewAll = async (outcome: "accepted" | "dismissed") => {
    for (const d of open) await review.mutateAsync({ id: d.id, outcome, final: null });
  };
  return (
    <div className="border-b px-4 py-2">
      <LayaDecisionBox decision={shown} what={latest ? "earlier messages in this chat" : "the family's latest messages"}>
        {latest?.kind === "pending" && (
          <p className="flex items-center gap-2 text-foreground/70"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Laya is still checking the newest message.</p>
        )}
        {latest && latest.kind !== "pending" && (
          <p role="status" className="flex items-center gap-2 text-warning-emphasis">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
            {latest.kind === "error"
              ? `Laya could not check the newest message: ${latest.message} The flag above is from earlier messages.`
              : "Laya did not return a result for the newest message — nothing was checked. The flag above is from earlier messages."}
          </p>
        )}
        {canAct && open.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => reviewAll("accepted")}>Seen — I'm on it</Button>
            <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => reviewAll("dismissed")}>Not urgent</Button>
          </div>
        )}
      </LayaDecisionBox>
    </div>
  );
}
