// Live Chat → Laya's read of the family's latest messages: possibly urgent / a safety concern, and the
// team it most likely belongs to. Staff acknowledge or dismiss; Laya never replies and never changes
// the chat's status.
import { Button } from "@/components/ui/button";
import { LayaDecisionBox } from "@/components/laya/LayaDecisionBox";
import { useReviewLayaDecision } from "@/hooks/use-laya";
import { openFlags, type LayaDecision, type LayaFlag } from "@/lib/laya";

/** All decisions for one chat session (newest first) → the flags nobody has reviewed yet. */
export function sessionOpenFlags(rows: LayaDecision[]): LayaFlag[] {
  const set = new Set<LayaFlag>();
  for (const r of rows) for (const f of openFlags(r)) set.add(f);
  return [...set];
}

export function ChatLayaPanel({ decisions, canAct }: { decisions: LayaDecision[]; canAct: boolean }) {
  const review = useReviewLayaDecision();
  if (decisions.length === 0) return null;
  const latest = decisions[0];
  const open = decisions.filter((d) => openFlags(d).length > 0);
  const flags = sessionOpenFlags(decisions);
  // Show the latest check, but carry any still-open flag from an earlier message in this chat.
  const shown: LayaDecision = latest.status === "done" ? { ...latest, flags: [...new Set([...latest.flags, ...flags])] } : latest;
  const reviewAll = async (outcome: "accepted" | "dismissed") => {
    for (const d of open) await review.mutateAsync({ id: d.id, outcome, final: null });
  };
  return (
    <div className="border-b px-4 py-2">
      <LayaDecisionBox decision={shown} what="the family's latest messages">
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
