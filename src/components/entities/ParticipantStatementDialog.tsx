import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { downloadCsv, toCsv } from "@/lib/csv";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, Download, AlertTriangle } from "lucide-react";
import { format, parseISO } from "date-fns";

/**
 * "Where did my money go?" — the question a participant actually asks, and the one a plan manager
 * is obliged to be able to answer. The budget panel next door shows current balances; that is a
 * snapshot with no history, no provider breakdown and no period, so it answers "how much is left"
 * and nothing more.
 *
 * Every figure here is derived on the server in one query, so the on-screen view, the CSV and any
 * future PDF cannot drift apart.
 */

type Statement = {
  participant: { id: string; name: string | null; ndis_number: string | null; plan_management_type: string | null };
  period: { from: string; to: string };
  generated_at: string;
  totals: {
    allocated: number; spent: number; committed: number; remaining: number;
    invoiced_in_period: number; paid_in_period: number;
  };
  categories: {
    category_name: string | null; category_code: string | null;
    allocated: number; spent: number; committed: number; remaining: number;
    effective_from: string | null; effective_until: string | null;
  }[];
  providers: { provider_name: string; invoice_count: number; total: number; paid: number | null }[];
  transactions: {
    invoice_id: string; invoice_number: string | null; date: string; provider_name: string;
    budget_category: string | null; amount: number; status: string; paid_at: string | null;
  }[];
  uncategorised_invoice_count: number;
};

const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const money = (v: unknown) => num(v).toLocaleString(undefined, { style: "currency", currency: "AUD" });

/** First day of the current Australian financial year — the period a participant expects by default. */
function fyStart(): string {
  const now = new Date();
  const y = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  return `${y}-07-01`;
}

export default function ParticipantStatementDialog({
  participantId, participantName, open, onOpenChange,
}: {
  participantId: string | null;
  participantName: string | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(format(new Date(), "yyyy-MM-dd"));

  const { data, isLoading, error } = useQuery({
    queryKey: ["participant_statement", participantId, from, to],
    queryFn: async () => {
      const { data, error } = await dbRpc<Statement>("get_participant_plan_statement", {
        _participant_id: participantId,
        _from: from,
        _to: to,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    enabled: open && !!participantId && !!from && !!to,
  });

  function handleDownload() {
    if (!data) return;
    const name = data.participant.name || "participant";
    const rows: string[][] = [
      ["Statement for", name],
      ["NDIS number", data.participant.ndis_number ?? ""],
      ["Period", `${data.period.from} to ${data.period.to}`],
      ["Generated", format(parseISO(data.generated_at), "d MMM yyyy HH:mm")],
      [],
      ["Budget category", "Allocated", "Spent", "Committed", "Remaining"],
      ...data.categories.map((c) => [
        c.category_name ?? "", num(c.allocated).toFixed(2), num(c.spent).toFixed(2),
        num(c.committed).toFixed(2), num(c.remaining).toFixed(2),
      ]),
      [],
      ["Date", "Provider", "Invoice", "Charged to", "Amount", "Status", "Paid"],
      ...data.transactions.map((t) => [
        t.date, t.provider_name, t.invoice_number ?? "", t.budget_category ?? "",
        num(t.amount).toFixed(2), t.status, t.paid_at ? format(parseISO(t.paid_at), "yyyy-MM-dd") : "",
      ]),
    ];
    downloadCsv(
      `statement-${name.replace(/\W+/g, "-").toLowerCase()}-${data.period.from}-to-${data.period.to}.csv`,
      toCsv(rows),
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Plan statement — {data?.participant.name || participantName || "Participant"}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label className="text-xs">From</Label>
            <Input className="h-9 w-40" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input className="h-9 w-40" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          {data?.participant.ndis_number && (
            <Badge variant="outline" className="mb-1 text-[10px]">NDIS {data.participant.ndis_number}</Badge>
          )}
        </div>

        {isLoading ? (
          <div className="py-16 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <p className="py-10 text-center text-sm text-destructive">{(error as Error).message}</p>
        ) : !data ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No statement available.</p>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Stat label="Allocated" value={money(data.totals.allocated)} />
              <Stat label="Spent" value={money(data.totals.spent)} />
              <Stat label="Committed" value={money(data.totals.committed)} />
              <Stat label="Remaining" value={money(data.totals.remaining)} emphasis />
            </div>

            <p className="text-xs text-muted-foreground">
              In this period {money(data.totals.invoiced_in_period)} was invoiced and {money(data.totals.paid_in_period)} paid.
              Allocated, spent and remaining are current plan balances, not period figures.
            </p>

            {data.uncategorised_invoice_count > 0 && (
              <p className="text-[12px] text-destructive dark:text-destructive flex items-start gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                {data.uncategorised_invoice_count} invoice{data.uncategorised_invoice_count === 1 ? " is" : "s are"} not
                charged to a budget category, so the category totals below will not add up to the transaction total.
              </p>
            )}

            <Section title="By budget category">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Allocated</TableHead>
                    <TableHead className="text-right">Spent</TableHead>
                    <TableHead className="text-right">Committed</TableHead>
                    <TableHead className="text-right">Remaining</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.categories.length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-xs text-muted-foreground text-center py-6">No funding categories recorded.</TableCell></TableRow>
                  ) : data.categories.map((c) => (
                    <TableRow key={c.category_name ?? Math.random()}>
                      <TableCell className="text-xs">{c.category_name || "—"}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{money(c.allocated)}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{money(c.spent)}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{money(c.committed)}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums font-medium">{money(c.remaining)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>

            <Section title="By provider">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Provider</TableHead>
                    <TableHead className="text-right">Invoices</TableHead>
                    <TableHead className="text-right">Invoiced</TableHead>
                    <TableHead className="text-right">Paid</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.providers.length === 0 ? (
                    <TableRow><TableCell colSpan={4} className="text-xs text-muted-foreground text-center py-6">No invoices in this period.</TableCell></TableRow>
                  ) : data.providers.map((p) => (
                    <TableRow key={p.provider_name}>
                      <TableCell className="text-xs">{p.provider_name}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{p.invoice_count}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{money(p.total)}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{money(p.paid)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>

            <Section title="Transactions">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Provider</TableHead>
                    <TableHead>Invoice</TableHead>
                    <TableHead>Charged to</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.transactions.length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="text-xs text-muted-foreground text-center py-6">No invoices in this period.</TableCell></TableRow>
                  ) : data.transactions.map((t) => (
                    <TableRow key={t.invoice_id}>
                      <TableCell className="text-xs whitespace-nowrap">{format(parseISO(t.date), "d MMM yyyy")}</TableCell>
                      <TableCell className="text-xs">{t.provider_name}</TableCell>
                      <TableCell className="text-xs">{t.invoice_number || "—"}</TableCell>
                      <TableCell className="text-xs">{t.budget_category || <span className="text-muted-foreground">Not charged</span>}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{money(t.amount)}</TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="outline" className="text-[10px] capitalize">
                          {t.paid_at ? `Paid ${format(parseISO(t.paid_at), "d MMM")}` : t.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button disabled={!data} onClick={handleDownload}><Download className="h-4 w-4 mr-1" /> Download</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value, emphasis }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={`tabular-nums ${emphasis ? "text-base font-semibold" : "text-sm font-medium"}`}>{value}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="rounded-md border overflow-x-auto">{children}</div>
    </div>
  );
}
