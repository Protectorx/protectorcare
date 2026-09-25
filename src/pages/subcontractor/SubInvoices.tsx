import { useMemo } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { groupClaimsByMonth, useSubClaims, type ClaimMonth } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { AUD } from "./format";

// There is no "submit" step: each completed visit is staged to PRTCAS the moment it completes
// (tg_stage_subcontractor_claim). PRTCAS reviews it, bills the payer and remits the balance after
// the flat umbrella fee, so the amounts below are the server's, never recomputed here.
function monthStatus(m: ClaimMonth): { label: string; tone: TagTone } {
  if (m.paid) return { label: "Paid", tone: "neutral" };
  if (m.staged > 0) return { label: `${m.staged} awaiting PRTCAS review`, tone: "outline" };
  if (m.rejected === m.lines) return { label: "Rejected", tone: "accent" };
  return { label: "Authorised — remittance pending", tone: "outline" };
}

export default function SubInvoices() {
  const claims = useSubClaims();
  const months = useMemo(() => groupClaimsByMonth(claims.data ?? []), [claims.data]);

  return (
    <SubcontractorShell
      title="Invoices to PRTCAS"
      description="You invoice PRTCAS only — never clients, plan managers or the NDIA. PRTCAS submits to the payer, retains 18% and remits the balance."
    >
      <SectionState
        loading={claims.isLoading}
        error={claims.error}
        empty={months.length === 0 ? "No delivered visits yet. Complete a visit for one of your clients and it’s staged here automatically." : null}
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
            </TableRow>
          </TableHeader>
          <TableBody>
            {months.map((m) => {
              const st = monthStatus(m);
              return (
                <TableRow key={m.key}>
                  <TableCell className="text-[13px] font-semibold">{m.label}</TableCell>
                  <TableCell className="text-[13px]">{m.lines} {m.lines === 1 ? "visit" : "visits"}{m.rejected ? ` · ${m.rejected} rejected` : ""}</TableCell>
                  <TableCell className="text-[13px] tabular-nums">{AUD(m.value)}</TableCell>
                  <TableCell className="text-[13px] tabular-nums">{m.value != null && m.received != null ? AUD(m.value - m.received) : "—"}</TableCell>
                  <TableCell>{m.received != null ? <Tag tone="accent">{AUD(m.received)}</Tag> : "—"}</TableCell>
                  <TableCell><Tag tone={st.tone}>{st.label}</Tag></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <p className="text-xs text-muted-foreground">Values appear once PRTCAS authorises a visit and prices it against the payer.</p>
      </SectionState>
    </SubcontractorShell>
  );
}
