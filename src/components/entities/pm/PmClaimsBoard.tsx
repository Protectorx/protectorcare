import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import { buildPmBoard, type BoardCard, type BoardInvoice, type IntakeItem } from "@/lib/pm-claims-board";
import type { EntitySectionId } from "@/lib/entity-sections";
import { usePmClaimsBoard } from "@/hooks/use-pm-design";
import type { PmReview } from "@/hooks/use-pm-ndia";
import { DraftClaimDialog } from "./PmNdiaSections";
import { useCoordinatorRelease, useInvoiceFunds } from "@/hooks/use-pm-gaps";
import { fundsTag, releaseTag } from "@/lib/pm-intake-lines";

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return (data ?? []) as T;
}

interface Props {
  /** Plan-management entity the caller belongs to. */
  entityId: string | null;
  onDecide: (card: BoardCard, decision: "approved" | "queried" | "rejected", reasoning?: string) => void;
  deciding: boolean;
  /** Only the firm's owners/admins may decide, claim or pay. */
  canDecide: boolean;
  onGo: (section: EntitySectionId) => void;
}

const asReview = (i: BoardInvoice): PmReview => ({
  review_id: i.review_id, invoice_id: i.invoice_id, invoice_number: i.invoice_number, invoice_total: i.invoice_total,
  participant_name: i.participant_name, provider_name: i.provider_name, provider_affiliated: i.provider_affiliated,
  decision: i.decision, created_at: i.created_at,
});

/**
 * Claims board (Desktop design → Plan Manager): To Review → Awaiting Approval → Ready for Claim →
 * Pending Payment → Exceptions. Lanes are derived from each invoice's real state, so a card moves by
 * the decision, claim or payment that moves it — each card carries the button for its next step.
 */
export function PmClaimsBoard({ entityId, onDecide, deciding, canDecide, onGo }: Props) {
  const invoices = usePmClaimsBoard(entityId);
  const intake = useQuery({ queryKey: ["pm_board_intake", entityId], enabled: !!entityId && canDecide, queryFn: () => rpc<IntakeItem[]>("get_pm_intake_queue", { _entity_id: entityId }) });
  // A PRTCAS subcontractor must bill through PRTCAS; its direct invoice can only be sent back.
  const payees = useQuery({ queryKey: ["pm_payees", entityId], enabled: !!entityId, queryFn: () => rpc<Array<{ invoice_id: string; must_bill_via_prtcas: boolean }>>("get_pm_invoice_payees", { _entity_id: entityId }) });
  const funds = useInvoiceFunds(entityId);
  const release = useCoordinatorRelease(entityId);
  const redirect = new Set((payees.data ?? []).filter((p) => p.must_bill_via_prtcas).map((p) => p.invoice_id));
  const [drafting, setDrafting] = useState<PmReview | null>(null);
  // Query / Reject need a reason — it is what the provider (or the file) is told.
  const [asking, setAsking] = useState<{ card: BoardCard; decision: "queried" | "rejected" } | null>(null);
  const [why, setWhy] = useState("");

  if (!entityId) return <p className="text-sm text-muted-foreground">No plan-management business is linked to your account.</p>;
  if (invoices.isLoading || intake.isLoading || payees.isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (invoices.error || intake.error || payees.error) {
    const e = (invoices.error ?? intake.error ?? payees.error) as Error;
    return <p className="py-8 text-center text-sm text-destructive">Couldn’t load the claims board: {e.message}</p>;
  }
  const fundsBy = new Map((funds.data ?? []).map((f) => [f.invoice_id, f]));
  const releaseBy = new Map((release.data ?? []).map((r) => [r.invoice_id, r]));

  const byId = new Map((invoices.data ?? []).map((i) => [i.invoice_id, i]));
  const lanes = buildPmBoard({ intake: intake.data ?? [], invoices: invoices.data ?? [] });

  const actions = (c: BoardCard, laneId: string) => {
    if (!canDecide) return null;
    const btn = "h-8 px-2.5 text-xs";
    if (c.invoiceId && redirect.has(c.invoiceId) && c.reviewId) {
      return (
        <Button variant="outline" className={btn} disabled={deciding}
          onClick={() => onDecide(c, "rejected", "Provider is a PRTCAS subcontractor — it must invoice PRTCAS, and PRTCAS invoices the plan manager.")}>
          Send back — bill via PRTCAS
        </Button>
      );
    }
    switch (c.action) {
      case "enter": return <Button className={btn} onClick={() => onGo("invoices")}>Check & enter</Button>;
      case "decide": return (
        <>
          <Button className={btn} disabled={deciding} onClick={() => onDecide(c, "approved")}>Approve</Button>
          {laneId === "awaiting_approval" && <Button variant="outline" className={btn} disabled={deciding} onClick={() => { setAsking({ card: c, decision: "queried" }); setWhy(""); }}>Query</Button>}
          <Button variant="outline" className={btn} disabled={deciding} onClick={() => { setAsking({ card: c, decision: "rejected" }); setWhy(""); }}>Reject</Button>
        </>
      );
      case "draft_claim": {
        const inv = c.invoiceId ? byId.get(c.invoiceId) : undefined;
        return inv ? <Button className={btn} onClick={() => setDrafting(asReview(inv))}>Draft claim</Button> : null;
      }
      case "export": return <Button variant="outline" className={btn} onClick={() => onGo("submissions")}>Export in queue</Button>;
      case "pay_provider": return <Button className={btn} onClick={() => onGo("remittance")}>Pay provider</Button>;
      case "fix_rejection": return <Button variant="outline" className={btn} onClick={() => onGo("rejections")}>Fix & re-claim</Button>;
      case "view_rejection": return <Button variant="outline" className={btn} onClick={() => onGo("rejections")}>Open rejection</Button>;
      default: return null;
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-3 overflow-x-auto pb-2">
        {lanes.map((lane) => (
          <section key={lane.id} aria-label={lane.name} className="flex min-w-[200px] flex-1 flex-col">
            <header className="flex items-baseline justify-between border-b-2 border-foreground pb-1.5">
              <h2 className="text-[11px] font-bold uppercase tracking-[0.1em]">{lane.name}</h2>
              <span className="text-[11px] tabular-nums text-muted-foreground">{lane.cards.length}</span>
            </header>
            <div className="flex min-h-[60px] flex-col gap-2 pt-2.5">
              {lane.cards.map((c) => {
                const a = actions(c, lane.id);
                return (
                  <article key={c.key} className="bg-card px-3 py-2.5">
                    <div className="text-[13px] font-bold leading-snug">{c.title}</div>
                    <div className="mt-[3px] text-[11px] leading-[1.45] text-muted-foreground">{c.sub}</div>
                    {c.tag && <div className="mt-1.5"><Tag tone={c.tone}>{c.tag}</Tag></div>}
                    {c.reviewId && c.invoiceId && (() => {
                      // Plan funds before approving (design: "plan funds available ✓").
                      if (funds.error) return <div className="mt-1.5 text-[11px] text-destructive">Plan funds couldn’t be checked</div>;
                      const f = fundsTag(fundsBy.get(c.invoiceId));
                      return f ? <div className="mt-1.5"><Tag tone={f.tone}>{f.label}</Tag></div> : null;
                    })()}
                    {c.reviewId && c.invoiceId && (() => {
                      // Coordinator sign-off on the shifts behind a platform invoice (README: SC marks services payable).
                      if (release.error) return <div className="mt-1.5 text-[11px] text-destructive">Coordinator sign-off couldn’t be checked</div>;
                      const r = releaseTag(releaseBy.get(c.invoiceId));
                      return r ? <div className="mt-1.5"><Tag tone={r.tone}>{r.label}</Tag></div> : null;
                    })()}
                    {c.invoiceId && redirect.has(c.invoiceId) && <div className="mt-1.5"><Tag tone="accent">PRTCAS subcontractor — must bill through PRTCAS</Tag></div>}
                    {a && <div className="mt-2.5 flex flex-wrap gap-1.5">{a}</div>}
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Cards move as each decision, claim and payment is recorded — use the button on a card for its next step.</p>
      <DraftClaimDialog review={drafting} onClose={() => { setDrafting(null); void invoices.refetch(); }} />
      <Dialog open={!!asking} onOpenChange={(o) => { if (!o) setAsking(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{asking?.decision === "queried" ? "Query" : "Reject"} {asking?.card.title}</DialogTitle>
            <DialogDescription>
              {asking?.decision === "queried"
                ? "The invoice moves to Exceptions until the provider answers. Say what needs checking."
                : "The invoice won’t be paid or claimed. Say why — the reason is kept on the record."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="board-why">Reason</Label>
            <Textarea id="board-why" rows={3} maxLength={2000} value={why} onChange={(e) => setWhy(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>Cancel</Button>
            <Button disabled={!why.trim() || deciding} onClick={() => { if (asking) { onDecide(asking.card, asking.decision, why.trim()); setAsking(null); } }}>
              {asking?.decision === "queried" ? "Query invoice" : "Reject invoice"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
