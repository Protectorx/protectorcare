import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, AlertTriangle, Receipt } from "lucide-react";
import { format, parseISO } from "date-fns";

/**
 * What this entity has billed for its coordination hours.
 *
 * Coordination time is captured against the participant record, priced off the real NDIS line items
 * (07_001 Support Connection, 07_002 Coordination of Supports, 07_004 Specialist), approved by
 * Protector & Care, then invoiced. All of that was staff-side only, so a coordinator could see their
 * participants and budgets but never the money — they had to ask.
 *
 * Payment deliberately is NOT shown as a "paid to you" figure: coordination payment follows the
 * invoice being processed, not the entry being submitted, so we surface the invoice's real status
 * instead of implying cash has moved.
 */

type BillingRow = {
  entry_id: string;
  participant_id: string;
  participant_name: string | null;
  coordinator_name: string | null;
  support_item_number: string | null;
  description: string | null;
  duration_minutes: number | string | null;
  unit_price: number | string | null;
  total_amount: number | string | null;
  status: string | null;
  created_at: string;
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_status: string | null;
};

const num = (v: number | string | null | undefined) => {
  if (v == null) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "AUD", maximumFractionDigits: 2 });

const hours = (mins: number) => `${(mins / 60).toFixed(2)}h`;

/** The NDIS coordination line items, so a coordinator sees what they billed under, not a raw code. */
const ITEM_LABEL: Record<string, string> = {
  "07_001_0106_8_3": "L1 Support Connection",
  "07_002_0106_8_3": "L2 Coordination of Supports",
  "10_002_0106_8_3": "L2 Coordination of Supports",
  "07_004_0132_8_3": "L3 Specialist Support Coordination",
};

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  approved: "bg-info/15 text-info border-info/15",
  billed: "bg-success/15 text-success border-success/15",
  rejected: "bg-destructive/15 text-destructive border-destructive/15",
};

export default function CoordinationBillingPanel() {
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["my_coordination_billing"],
    queryFn: async () => {
      const { data, error } = await dbRpc<BillingRow[]>("get_my_coordination_billing");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const totals = useMemo(() => {
    let unbilled = 0;
    let invoiced = 0;
    let minutes = 0;
    for (const r of rows) {
      const amt = num(r.total_amount);
      minutes += num(r.duration_minutes);
      if (r.invoice_id) invoiced += amt;
      else unbilled += amt;
    }
    return { unbilled, invoiced, minutes, count: rows.length };
  }, [rows]);

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load your coordination billing: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          <Receipt className="h-5 w-5 mx-auto mb-2 opacity-60" />
          No coordination time has been billed yet. Time your team logs against an engaged
          participant appears here once it's captured, with its approval and invoice status.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{money(totals.unbilled)}</p>
            <p className="text-xs text-muted-foreground">Not yet invoiced</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{money(totals.invoiced)}</p>
            <p className="text-xs text-muted-foreground">On an invoice</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{hours(totals.minutes)}</p>
            <p className="text-xs text-muted-foreground">Coordination time billed</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{totals.count}</p>
            <p className="text-xs text-muted-foreground">Entries</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Participant</TableHead>
                  <TableHead>Coordinator</TableHead>
                  <TableHead>Line item</TableHead>
                  <TableHead className="text-right">Time</TableHead>
                  <TableHead className="text-right">Rate</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Invoice</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.entry_id}>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {format(parseISO(r.created_at), "dd MMM yy")}
                    </TableCell>
                    <TableCell className="text-sm">{r.participant_name || "Participant"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.coordinator_name}</TableCell>
                    <TableCell className="text-xs">
                      {r.support_item_number ? ITEM_LABEL[r.support_item_number] ?? r.support_item_number : "—"}
                      {r.description && (
                        <span className="block text-[11px] text-muted-foreground truncate max-w-[200px]">
                          {r.description}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-sm">
                      {hours(num(r.duration_minutes))}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                      {money(num(r.unit_price))}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-sm font-medium">
                      {money(num(r.total_amount))}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={`text-[10px] capitalize ${STATUS_STYLE[r.status ?? ""] ?? ""}`}
                      >
                        {r.status ?? "unknown"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.invoice_number ? (
                        <>
                          {r.invoice_number}
                          {r.invoice_status && (
                            <span className="block text-[11px] text-muted-foreground capitalize">
                              {r.invoice_status}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">Not invoiced</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <p className="text-[11px] text-muted-foreground">
        You see time your own team logged against participants currently engaged with your business.
        Coordination payment follows the invoice being processed by Protector & Care, not the entry
        being captured — the invoice status above is the real position. Rates come from the current
        NDIS price limits for support coordination.
      </p>
    </div>
  );
}
