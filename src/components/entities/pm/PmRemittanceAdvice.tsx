// Plan Manager → Remittance → "Receipt" (Desktop design): the remittance advice for a provider invoice the
// firm has paid — what was paid, when, under which transfer reference — to print or save as PDF and send
// to the provider. Read from the paid payment run (get_pm_invoice_remittance); nothing is composed here.
import { useRef } from "react";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { pmGapError, useRemittanceAdvice } from "@/hooks/use-pm-gaps";

const aud = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" }));
const esc = (s: string) => s.replace(/[<>&"]/g, "");

export function PmRemittanceAdviceDialog({ invoiceId, onClose }: { invoiceId: string | null; onClose: () => void }) {
  const advice = useRemittanceAdvice(invoiceId);
  const ref = useRef<HTMLDivElement>(null);
  const a = advice.data;

  const print = () => {
    const html = ref.current?.innerHTML;
    const w = html ? window.open("", "_blank") : null;
    if (!w || !html) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Remittance advice — ${esc(a?.invoice_number ?? "invoice")}</title>
      <style>body{font-family:Archivo,Arial,sans-serif;color:#201e1d;padding:32px;max-width:680px}dt{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#666;margin-top:10px}dd{margin:2px 0 0;font-size:14px}</style></head>
      <body>${html}</body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <Dialog open={!!invoiceId} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Remittance advice</DialogTitle>
          <DialogDescription>For the provider — print it or save it as a PDF and send it with the payment.</DialogDescription>
        </DialogHeader>
        {advice.isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : advice.error ? <p className="text-sm text-destructive">{pmGapError(advice.error)}</p>
        : a && (
          <div ref={ref}>
            <div className="border-t-2 border-foreground pt-3">
              <div className="text-[11px] uppercase tracking-[0.14em] text-sidebar-primary">{a.firm_name ?? "Plan manager"}{a.firm_abn ? ` · ABN ${a.firm_abn}` : ""}</div>
              <div className="mt-1 text-xl font-bold">Remittance advice</div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
              <div><dt className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Paid to</dt><dd>{a.provider_name ?? "Provider"}{a.provider_abn ? ` · ABN ${a.provider_abn}` : ""}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Participant</dt><dd>{a.participant_name ?? "—"}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Your invoice</dt><dd>{a.invoice_number ?? "—"}{a.invoice_date ? ` · ${format(parseISO(a.invoice_date), "d MMM yyyy")}` : ""} · {aud(a.invoice_total)}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Amount paid</dt><dd className="font-bold">{aud(a.amount)}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Paid on</dt><dd>{format(parseISO(a.paid_at), "d MMM yyyy")}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Transfer reference</dt><dd>{a.payment_reference ?? "—"} · run {a.batch_number}</dd></div>
            </dl>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button disabled={!a} onClick={print}>Print / save as PDF</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
