import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/workspace/primitives";
import { dbRpc } from "@/integrations/supabase/db";
import {
  buildPmBoard, type Batch, type BatchItem, type BoardCard, type IntakeItem, type PayableItem, type ReviewItem,
} from "@/lib/pm-claims-board";

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return (data ?? []) as T;
}

interface Props {
  /** Plan-management entity the caller administers; without it only the review lane data is visible. */
  entityId: string | null;
  onDecide: (card: BoardCard, decision: "approved" | "queried" | "rejected", reasoning?: string) => void;
  deciding: boolean;
  /** Only the firm's owners/admins may record a decision (record_pm_invoice_decision). */
  canDecide: boolean;
}

/**
 * Claims board (Desktop design → Plan Manager). Lanes are derived from the invoice's real state —
 * intake, review decision, payment run, payment — so a card moves by the decision that moves it,
 * never by dragging. Pending and queried reviews carry their decision buttons on the card.
 */
export function PmClaimsBoard({ entityId, onDecide, deciding, canDecide }: Props) {
  const reviews = useQuery({ queryKey: ["pm_invoice_queue"], queryFn: () => rpc<ReviewItem[]>("get_pm_invoice_queue") });
  // A PRTCAS subcontractor must bill through PRTCAS; its direct invoice can only be sent back.
  const payees = useQuery({ queryKey: ["pm_payees", entityId], enabled: !!entityId, queryFn: () => rpc<Array<{ invoice_id: string; must_bill_via_prtcas: boolean }>>("get_pm_invoice_payees", { _entity_id: entityId }) });
  const redirect = new Set((payees.data ?? []).filter((p) => p.must_bill_via_prtcas).map((p) => p.invoice_id));
  const intake = useQuery({ queryKey: ["pm_board_intake", entityId], enabled: !!entityId, queryFn: () => rpc<IntakeItem[]>("get_pm_intake_queue", { _entity_id: entityId }) });
  const payable = useQuery({ queryKey: ["pm_board_payable", entityId], enabled: !!entityId, queryFn: () => rpc<PayableItem[]>("get_pm_payable_invoices", { _entity_id: entityId }) });
  const batches = useQuery({ queryKey: ["pm_board_batches", entityId], enabled: !!entityId, queryFn: () => rpc<Batch[]>("get_pm_payment_batches", { _entity_id: entityId }) });
  const draft = (batches.data ?? []).filter((b) => b.status === "draft");
  const runItems = useQuery({
    queryKey: ["pm_board_run_items", draft.map((b) => b.id)],
    enabled: draft.length > 0,
    queryFn: async () => {
      const lists = await Promise.all(draft.map(async (b) => (await rpc<BatchItem[]>("get_pm_payment_batch_items", { _batch_id: b.id })).map((i) => ({ ...i, batch: b }))));
      return lists.flat();
    },
  });

  const loading = reviews.isLoading || (!!entityId && (intake.isLoading || payable.isLoading || batches.isLoading));
  const error = reviews.error || intake.error || payable.error || batches.error || runItems.error;
  if (loading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="py-8 text-center text-sm text-destructive">Couldn’t load the claims board.</p>;

  const lanes = buildPmBoard({
    intake: intake.data ?? [],
    reviews: reviews.data ?? [],
    payable: payable.data ?? [],
    openBatchItems: runItems.data ?? [],
    paidBatches: (batches.data ?? []).filter((b) => b.status === "paid").slice(0, 8),
  });

  return (
    <div className="space-y-2">
      {!entityId && (
        <p className="text-xs text-muted-foreground">Intake and payment lanes are visible to your firm’s administrators; you see the review lanes.</p>
      )}
      <div className="flex gap-3 overflow-x-auto pb-2">
        {lanes.map((lane) => (
          <section key={lane.id} aria-label={lane.name} className="flex min-w-[220px] flex-1 flex-col bg-card">
            <header className="flex items-baseline justify-between border-b-2 px-3 py-2.5">
              <h2 className="text-xs font-bold uppercase tracking-[0.08em]">{lane.name}</h2>
              <span className="text-xs tabular-nums text-muted-foreground">{lane.cards.length}</span>
            </header>
            <div className="flex flex-col gap-2 p-2">
              {lane.cards.length === 0 && <p className="px-1 py-3 text-xs text-muted-foreground">Nothing here.</p>}
              {lane.cards.map((c) => (
                <article key={c.key} className="bg-background p-3">
                  <div className="text-[13px] font-semibold leading-snug">{c.title}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">{c.sub}</div>
                  {c.tag && <Tag tone={c.tone} className="mt-2">{c.tag}</Tag>}
                  {c.invoiceId && redirect.has(c.invoiceId) && (
                    <Tag tone="accent" className="mt-2">PRTCAS subcontractor — must bill through PRTCAS</Tag>
                  )}
                  {c.reviewId && canDecide && c.invoiceId && redirect.has(c.invoiceId) && (
                    <div className="mt-2.5">
                      <Button variant="outline" className="h-8 px-2.5 text-xs" disabled={deciding}
                        onClick={() => onDecide(c, "rejected", "Provider is a PRTCAS subcontractor — it must invoice PRTCAS, and PRTCAS invoices the plan manager.")}>
                        Send back — bill via PRTCAS
                      </Button>
                    </div>
                  )}
                  {c.reviewId && canDecide && !(c.invoiceId && redirect.has(c.invoiceId)) && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <Button className="h-8 px-2.5 text-xs" disabled={deciding} onClick={() => onDecide(c, "approved")}>Approve</Button>
                      {lane.id === "awaiting_approval" && (
                        <Button variant="outline" className="h-8 px-2.5 text-xs" disabled={deciding} onClick={() => onDecide(c, "queried")}>Query</Button>
                      )}
                      <Button variant="outline" className="h-8 px-2.5 text-xs" disabled={deciding} onClick={() => onDecide(c, "rejected")}>Reject</Button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">Approved invoices move to Ready to pay; add them to a payment run under Payments. NDIA claiming for plan-managed participants runs through PRTCAS.</p>
    </div>
  );
}
