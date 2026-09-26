// Plan Manager → Risk review (Desktop design): flagged invoices with the evidence manifest, reviewed
// by the plan manager before any hold. Scores are computed server-side from signals the platform
// holds (get_pm_risk_flags); nothing is held automatically.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useDecideRiskFlag, usePmRiskFlags } from "@/hooks/use-pm-design";
import { HOLD_THRESHOLD, manifestLine, riskTag, type RiskFlag } from "@/lib/pm-risk";
import { PmCard } from "./PmCard";

const aud = (n: number | null) => (n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" }));

export function PmRiskSection({ entityId, canAct }: { entityId: string | null; canAct: boolean }) {
  const flags = usePmRiskFlags(entityId);
  const decide = useDecideRiskFlag(entityId);
  const [holding, setHolding] = useState<RiskFlag | null>(null);
  const [note, setNote] = useState("");

  if (!entityId) return <p className="text-sm text-muted-foreground">Risk review is available to your firm’s owners and admins.</p>;
  if (flags.isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (flags.error) return <p className="text-sm text-destructive">Couldn’t load risk flags.</p>;
  const rows = flags.data ?? [];

  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No open invoices are flagged.</p>}
      {rows.map((f) => {
        const t = riskTag(f.score);
        return (
          <PmCard
            key={f.invoice_id}
            kicker={`Risk score ${f.score} / 100`}
            title={`${f.provider_name ?? "Provider"} — ${f.invoice_number ?? "invoice"}`}
            meta={`${f.participant_name ?? "Participant"} · ${aud(f.invoice_total)} · ${f.decision === "pending" ? "awaiting approval" : "approved, not yet claimed"}`}
            body={manifestLine(f.signals)}
            tag={t.label}
            tone={t.tone}
            actions={canAct ? (
              <>
                {f.score >= HOLD_THRESHOLD && (
                  <Button className="min-h-[42px]" disabled={decide.isPending} onClick={() => { setHolding(f); setNote(""); }}>Hold & query provider</Button>
                )}
                <Button variant="outline" className="min-h-[42px]" disabled={decide.isPending}
                  onClick={() => decide.mutate({ invoiceId: f.invoice_id, outcome: "cleared" })}>
                  {f.score >= HOLD_THRESHOLD ? "Clear flag" : "Clear"}
                </Button>
              </>
            ) : null}
          />
        );
      })}
      <p className="text-[11px] text-muted-foreground">
        Scores add up evidence from your own records: price caps, the provider’s NDIA rejections, invoice volume against its own baseline,
        new relationships, affiliation and repeat amounts. A hold queries the invoice; clearing is noted in the audit log.
      </p>

      <Dialog open={!!holding} onOpenChange={(o) => { if (!o) setHolding(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Hold {holding?.invoice_number ?? "invoice"} and query the provider</DialogTitle>
            <DialogDescription>
              The invoice moves to Exceptions as queried, with the manifest as the reason. Providers on the platform are notified; for others, send the query yourself.
            </DialogDescription>
          </DialogHeader>
          {holding && <p className="text-[13px] leading-relaxed">{manifestLine(holding.signals)}</p>}
          <div className="space-y-1">
            <Label htmlFor="risk-note">Your question for the provider (optional)</Label>
            <Textarea id="risk-note" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHolding(null)}>Cancel</Button>
            <Button disabled={decide.isPending}
              onClick={() => holding && decide.mutate({ invoiceId: holding.invoice_id, outcome: "held", note }, { onSuccess: () => setHolding(null) })}>
              Hold & query
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
