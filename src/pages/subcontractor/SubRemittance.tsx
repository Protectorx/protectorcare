import { useMemo } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/contexts/AuthContext";
import { useSubInvoices, useSubPayee } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { AUD } from "./format";

// Payments PRTCAS has made against the subcontractor's invoices (one row per invoice once its
// approved visits are paid). Amounts are PRTCAS's: the priced value, the flat 18% it retains and
// the balance paid to the subcontractor's bank.
export default function SubRemittance() {
  const { tenant } = useAuth();
  const invoices = useSubInvoices();
  const payee = useSubPayee();
  const rows = useMemo(() => (invoices.data ?? []).filter((i) => i.paid_lines > 0), [invoices.data]);
  const p = payee.data;
  const account = p?.account_last4 ? ` · ${p.bsb ? `BSB ${p.bsb} ` : ""}····${p.account_last4}` : "";

  return (
    <SubcontractorShell
      title="Remittance"
      description={`Payments from PRTCAS to ${p?.entity_name ?? tenant?.name ?? "you"}${account}. You pay your own workers and expenses.`}
    >
      <SectionState
        loading={invoices.isLoading}
        error={invoices.error}
        empty={rows.length === 0 ? "No remittances yet. When PRTCAS is paid for visits you’ve delivered, your share appears here." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Reference</TableHead>
              <TableHead>Invoice value</TableHead>
              <TableHead>Retained (18%)</TableHead>
              <TableHead>Paid to you</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((i) => {
              const partial = i.paid_lines < i.billable_lines;
              return (
                <TableRow key={i.id}>
                  <TableCell className="text-[13px]">
                    {i.paid_at ? new Date(i.paid_at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "Part paid"}
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {i.invoice_number}{partial ? ` · ${i.paid_lines} of ${i.billable_lines} visits paid` : ""}
                  </TableCell>
                  <TableCell className="text-[13px] tabular-nums">{partial ? "—" : AUD(i.value)}</TableCell>
                  <TableCell className="text-[13px] tabular-nums">{partial ? "—" : AUD(i.retained)}</TableCell>
                  <TableCell className="text-[13px] tabular-nums font-semibold">{AUD(i.paid_amount)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}
