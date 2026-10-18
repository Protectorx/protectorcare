// The tenant's ProtectorCare subscription invoices, read live from Stripe (billing/invoices).
// A failed read is shown as an error — never as "no invoices".
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileDown } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { QueryError } from "@/components/QueryError";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { formatAud } from "@/lib/plan-schemas";
import type { BillingInvoiceRow } from "../../../supabase/functions/_shared/billing-invoices";

type Result = { invoices: BillingInvoiceRow[]; customer: boolean; has_more?: boolean };

export const INVOICE_STATUS_LABEL: Record<BillingInvoiceRow["status"], string> = {
  paid: "Paid", open: "Due", draft: "Draft", void: "Void", uncollectible: "Uncollectible", unknown: "Unknown",
};

export function BillingInvoicesCard({ tenantId }: { tenantId: string | null | undefined }) {
  const q = useQuery({
    queryKey: ["billing-invoices", tenantId],
    enabled: !!tenantId,
    meta: { errorInline: true },
    queryFn: async (): Promise<Result> => {
      const { data, error } = await supabase.functions.invoke("billing/invoices", { body: {} });
      if (error || (data as { error?: string } | null)?.error) {
        throw new Error(await edgeFunctionMessage(error, data, "Invoices could not be loaded from Stripe"));
      }
      return data as Result;
    },
    staleTime: 60_000,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Invoices</CardTitle>
        <CardDescription>Your ProtectorCare subscription invoices, straight from Stripe.</CardDescription>
      </CardHeader>
      <CardContent>
        {q.isLoading && <p className="text-sm text-muted-foreground">Loading invoices…</p>}
        {q.error && <QueryError compact what="invoices" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
        {q.data && !q.data.customer && (
          <p className="text-sm text-muted-foreground">Nothing has been invoiced yet — invoices appear here once payment details are added.</p>
        )}
        {q.data?.customer && q.data.invoices.length === 0 && (
          <p className="text-sm text-muted-foreground">Stripe has no invoices for this workspace yet.</p>
        )}
        {q.data && q.data.invoices.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="billing-invoices">
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr><th className="py-2 pr-3">Invoice</th><th className="py-2 pr-3">Issued</th><th className="py-2 pr-3">For</th><th className="py-2 pr-3 text-right">Amount</th><th className="py-2 pr-3">Status</th><th className="py-2" /></tr>
              </thead>
              <tbody>
                {q.data.invoices.map((i) => (
                  <tr key={i.id} className="border-b last:border-0">
                    <td className="py-2 pr-3 font-medium">{i.number ?? "—"}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{new Date(i.issued_at).toLocaleDateString("en-AU")}</td>
                    <td className="py-2 pr-3 text-muted-foreground">{i.reason ?? "—"}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatAud(i.total_cents)}{i.currency !== "AUD" ? ` ${i.currency}` : ""}
                      {i.status === "open" && i.remaining_cents > 0 && i.remaining_cents !== i.total_cents && (
                        <span className="block text-xs text-destructive">{formatAud(i.remaining_cents)} outstanding</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <Badge variant={i.status === "paid" ? "default" : i.status === "open" || i.status === "uncollectible" ? "destructive" : "outline"}>
                        {INVOICE_STATUS_LABEL[i.status]}
                      </Badge>
                    </td>
                    <td className="py-2 whitespace-nowrap text-right">
                      {i.hosted_url && (
                        <a href={i.hosted_url} target="_blank" rel="noreferrer" className="mr-3 inline-flex items-center gap-1 text-xs underline">
                          {i.status === "open" ? "Pay" : "View"} <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {i.pdf_url && (
                        <a href={i.pdf_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs underline">
                          PDF <FileDown className="h-3 w-3" />
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {q.data.has_more && <p className="mt-2 text-xs text-muted-foreground">Showing the latest 36 — older invoices are in the Stripe billing portal.</p>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
