import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/workspace/primitives";
import { invoiceState, invoiceTitle, useSubInvoices, useSubmitSubInvoice } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { AUD } from "./format";

// Completed visits are staged as draft lines on the month's auto-built invoice. Only visits with a
// geofence-verified check-in are billable; submitting sends those to PRTCAS, which reviews them,
// claims the payer, retains 18% and remits the balance. Draft values are the roster estimate; once
// PRTCAS authorises a line its priced amount replaces the estimate.
export default function SubInvoices() {
  const invoices = useSubInvoices();
  const submit = useSubmitSubInvoice();
  const rows = invoices.data ?? [];
  const anyEstimate = rows.some((i) => i.value_is_estimate && i.value != null);
  const anyUnpriced = rows.some((i) => i.unpriced_lines > 0);

  return (
    <SubcontractorShell
      title="Invoices to PRTCAS"
      description="You invoice PRTCAS only — never clients, plan managers or the NDIA. PRTCAS submits to the payer, retains 18% and remits the balance."
    >
      <SectionState
        loading={invoices.isLoading}
        error={invoices.error}
        empty={rows.length === 0 ? "No invoices yet. When a visit for one of your clients is completed, it’s added to this month’s draft automatically." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Invoice</TableHead>
              <TableHead>Lines</TableHead>
              <TableHead>Value</TableHead>
              <TableHead>18% retained</TableHead>
              <TableHead>You receive</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((i) => {
              const st = invoiceState(i);
              return (
                <TableRow key={i.id}>
                  <TableCell className="text-[13px] font-semibold">{invoiceTitle(i)}</TableCell>
                  <TableCell className="text-[13px]">
                    {i.billable_lines} {i.billable_lines === 1 ? "visit" : "visits"}
                    {i.unverified_lines > 0 && <div className="text-xs text-muted-foreground">{i.unverified_lines} without a verified check-in — not billable</div>}
                    {i.rejected > 0 && <div className="text-xs text-muted-foreground">{i.rejected} rejected by PRTCAS</div>}
                  </TableCell>
                  <TableCell className="text-[13px] tabular-nums">{AUD(i.value)}{i.value != null && i.value_is_estimate ? " est." : ""}</TableCell>
                  <TableCell className="text-[13px] tabular-nums">{AUD(i.retained)}</TableCell>
                  <TableCell>{i.receive != null ? <Tag tone="accent">{AUD(i.receive)}</Tag> : "—"}</TableCell>
                  <TableCell><Tag tone={st.tone}>{st.label}</Tag></TableCell>
                  <TableCell className="text-right">
                    {st.canSubmit && (
                      <Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={submit.isPending} onClick={() => submit.mutate(i.id)}>
                        Submit to PRTCAS
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {(anyEstimate || anyUnpriced) && (
          <p className="mt-2 text-xs text-muted-foreground">
            {anyEstimate ? "“est.” values use the rate set when the visit was rostered; PRTCAS confirms the amount against the payer when it approves each visit." : ""}
            {anyUnpriced ? " Visits rostered without a rate are priced by PRTCAS on approval." : ""}
          </p>
        )}
      </SectionState>
    </SubcontractorShell>
  );
}
