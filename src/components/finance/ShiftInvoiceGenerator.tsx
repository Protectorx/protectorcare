import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { dbRpc } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { toast } from "sonner";
import { CalendarDays, Clock, FileText, Loader2, Receipt, CheckCircle2, DollarSign, AlertTriangle } from "lucide-react";

function calcHours(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  return Math.round((diff / 60) * 100) / 100;
}

export default function ShiftInvoiceGenerator() {
  const { tenant, user } = useAuth();
  const { formatCurrency } = useTenantSettings();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewOpen, setPreviewOpen] = useState(false);

  // Fetch completed shifts that haven't been invoiced yet
  const { data: completedShifts = [], isLoading, error: loadError, refetch } = useQuery({
    queryKey: ["uninvoiced_shifts", tenant?.id],
    queryFn: async () => {
      const today = new Date().toISOString().split("T")[0];
      const { data: shifts, error } = await supabase
        .from("client_shifts")
        .select("*, employees(full_name), clients(name, email)")
        .eq("status", "completed")
        .eq("compliance_status", "completed")
        .lte("shift_date", today) // F-022: never invoice future-dated shifts
        .order("shift_date", { ascending: false })
        .limit(200);
      if (error) throw error;
      // Every shift invoice is keyed to its own shift (source_type client_shift, source_id = the
      // shift), the same key the automatic server billing uses, so this filter is exact.
      // Scoped to the shifts on screen, so the lookup can never be truncated by the row cap.
      const shiftIds = (shifts || []).map((s: any) => s.id as string);
      if (shiftIds.length === 0) return [];
      const { data: invoicedSources, error: invErr } = await supabase
        .from("invoices")
        .select("source_id")
        .eq("source_type", "client_shift")
        .in("source_id", shiftIds)
        .is("deleted_at", null);
      if (invErr) throw invErr;

      const invoicedIds = new Set((invoicedSources || []).map((i: any) => i.source_id));
      return (shifts || []).filter((s: any) => !invoicedIds.has(s.id));
    },
    enabled: !!tenant,
    staleTime: 15_000,
  });

  // The only rate is the shift's own price (snapshotted from the price guide). A shift with no
  // price is never billed at a made-up rate; it is blocked below until someone prices it.
  const getShiftRate = (s: any): number | null => {
    const unitPrice = Number(s.unit_price);
    return unitPrice > 0 ? unitPrice : null;
  };
  const selectedUnpriced = useMemo(
    () => completedShifts.filter((s: any) => selected.has(s.id) && getShiftRate(s) === null),
    [completedShifts, selected],
  );

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    if (selected.size === completedShifts.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(completedShifts.map((s: any) => s.id)));
    }
  };

  const groupedByClient = useMemo(() => {
    const groups: Record<string, { clientName: string; clientEmail: string | null; clientId: string; shifts: any[] }> = {};
    completedShifts.filter((s: any) => selected.has(s.id)).forEach((s: any) => {
      const key = s.client_id;
      if (!groups[key]) {
        groups[key] = {
          clientName: s.clients?.name || "Unknown",
          clientEmail: s.clients?.email || null,
          clientId: s.client_id,
          shifts: [],
        };
      }
      groups[key].shifts.push(s);
    });
    return groups;
  }, [completedShifts, selected]);

  const totalAmount = useMemo(() => {
    return Object.values(groupedByClient).reduce((total, group) => {
      return total + group.shifts.reduce((sum, s) => {
        const hours = calcHours(s.start_time, s.end_time);
        return sum + hours * (getShiftRate(s) ?? 0);
      }, 0);
    }, 0);
  }, [groupedByClient]);

  type BillResult = { shift_id: string; billed: boolean; existing?: boolean; invoice_id?: string; invoice_number?: string; total?: number; reason?: string };
  const REASONS: Record<string, string> = {
    no_unit_price: "no price", no_hours: "no hours", zero_total: "zero total", not_completed: "not completed",
    unauthorized_subcontractor: "subcontractor delivery not authorised", segment_not_billable: "segment not billable",
    shift_not_found: "not found",
  };

  // One invoice per shift through the same server chain as automatic billing (invoice, NDIS claim,
  // budget debit, remittance). Unpriced shifts make the server refuse the whole batch.
  const generateInvoices = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const ids = Object.values(groupedByClient).flatMap((g) => g.shifts.map((s: any) => s.id as string));
      if (ids.length === 0) throw new Error("No shifts selected");
      if (selectedUnpriced.length > 0) {
        throw new Error(`These shifts have no price, so nothing was invoiced: ${selectedUnpriced.map((s: any) => `${s.clients?.name || "participant"} on ${s.shift_date}`).join("; ")}`);
      }
      const { data, error } = await dbRpc<{ billed: number; not_billed: number; results: BillResult[] }>("bill_selected_shifts", { _shift_ids: ids });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Invoicing returned no result.");
      return data;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["uninvoiced_shifts"] });
      const created = data.results.filter((r) => r.billed && !r.existing);
      const already = data.results.filter((r) => r.billed && r.existing);
      const notBilled = data.results.filter((r) => !r.billed);
      for (const r of created) {
        if (tenant && user && r.invoice_id) {
          triggerWorkflow("invoice_created", tenant.id, { id: r.invoice_id, invoice_number: r.invoice_number, total: r.total }, user.id);
        }
      }
      setSelected(new Set());
      setPreviewOpen(false);
      if (created.length > 0) {
        toast.success(`${created.length} invoice(s) generated`, {
          description: created.map((r) => r.invoice_number).filter(Boolean).join(", "),
        });
      }
      if (already.length > 0) toast.info(`${already.length} shift(s) were already invoiced — no duplicate created.`);
      if (notBilled.length > 0) {
        const byId = new Map(completedShifts.map((s: any) => [s.id, s]));
        toast.error(`${notBilled.length} shift(s) were NOT invoiced`, {
          description: notBilled.map((r) => {
            const s: any = byId.get(r.shift_id);
            return `${s?.clients?.name || "Shift"} ${s?.shift_date || ""}: ${REASONS[r.reason ?? ""] ?? r.reason ?? "refused"}`;
          }).join("; "),
          duration: 12000,
        });
      }
    },
    onError: (e: Error) => toast.error(e.message, { duration: 12000 }),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (loadError) {
    return (
      <Card>
        <CardContent className="py-12 text-center space-y-3">
          <AlertTriangle className="h-10 w-10 mx-auto text-destructive" />
          <p className="font-medium">Couldn't load completed shifts</p>
          <p className="text-sm text-muted-foreground">{(loadError as Error).message}</p>
          <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  if (completedShifts.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <CheckCircle2 className="h-10 w-10 mx-auto text-muted-foreground/40 mb-3" />
          <p className="text-muted-foreground font-medium">All completed shifts have been invoiced</p>
          <p className="text-sm text-muted-foreground mt-1">Complete more shifts in Client Management to generate new invoices</p>
        </CardContent>
      </Card>
    );
  }

  const ndisShiftCount = completedShifts.filter((s: any) => Number(s.unit_price) > 0).length;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-lg flex items-center gap-2">
                <CalendarDays className="h-5 w-5 text-primary" />
                Completed Shifts Ready to Invoice
              </CardTitle>
              <CardDescription>
                {completedShifts.length} shift(s) completed with full compliance — {ndisShiftCount} priced.
                {" "}Each shift gets its own invoice, the same as automatic billing. Unpriced shifts can't be invoiced until a price is set.
              </CardDescription>
            </div>
            <div className="flex items-center gap-3">
              <Button
                size="sm"
                disabled={selected.size === 0 || selectedUnpriced.length > 0}
                onClick={() => setPreviewOpen(true)}
              >
                <Receipt className="h-4 w-4 mr-1" />
                Generate ({selected.size})
              </Button>
            </div>
          </div>
          {selectedUnpriced.length > 0 && (
            <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              <p className="font-medium flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> {selectedUnpriced.length} selected shift(s) have no price and can't be invoiced:</p>
              <p className="mt-1">{selectedUnpriced.map((s: any) => `${s.clients?.name || "participant"} on ${s.shift_date}`).join("; ")}</p>
              <p className="mt-1 text-xs">Set the support item / price on each shift (NDIS price guide), or unselect them.</p>
            </div>
          )}
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={selected.size === completedShifts.length && completedShifts.length > 0}
                    onCheckedChange={selectAll}
                  />
                </TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Client</TableHead>
                <TableHead>Worker</TableHead>
                <TableHead>Support Item</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Hours</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {completedShifts.map((s: any) => {
                const hours = calcHours(s.start_time, s.end_time);
                const rate = getShiftRate(s);
                const amount = rate === null ? null : hours * rate;
                return (
                  <TableRow key={s.id} className={selected.has(s.id) ? "bg-primary/5" : ""}>
                    <TableCell>
                      <Checkbox
                        checked={selected.has(s.id)}
                        onCheckedChange={() => toggleSelect(s.id)}
                      />
                    </TableCell>
                    <TableCell className="font-medium">{s.shift_date}</TableCell>
                    <TableCell>{s.clients?.name || "—"}</TableCell>
                    <TableCell>{s.employees?.full_name || "—"}</TableCell>
                    <TableCell>
                      {s.ndis_support_item_number ? (
                        <Badge variant="outline" className="text-[10px] font-mono">
                          <DollarSign className="h-3 w-3 mr-0.5" />
                          {s.ndis_support_item_number}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">Manual</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {s.start_time} – {s.end_time}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="text-xs">
                        <Clock className="h-3 w-3 mr-1" />
                        {hours}h
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right text-sm">
                      {rate !== null ? (
                        <span className="text-primary font-medium">${rate.toFixed(2)}</span>
                      ) : (
                        <Badge variant="outline" className="text-[10px] border-destructive/40 text-destructive">No price</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      {amount === null ? "—" : formatCurrency(amount)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              Invoice Preview
            </DialogTitle>
            <DialogDescription>
              {selected.size} invoice(s) will be generated — one per shift, at each shift's own price
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 max-h-[50vh] overflow-y-auto">
            {Object.entries(groupedByClient).map(([clientId, group]) => {
              const groupTotal = group.shifts.reduce((sum, s) => {
                return sum + calcHours(s.start_time, s.end_time) * (getShiftRate(s) ?? 0);
              }, 0);
              const ndisPricedCount = group.shifts.filter(s => Number(s.unit_price) > 0).length;
              return (
                <Card key={clientId}>
                  <CardContent className="pt-4 pb-3">
                    <div className="flex items-center justify-between mb-2">
                      <p className="font-semibold">{group.clientName}</p>
                      <p className="font-bold text-primary">{formatCurrency(groupTotal)}</p>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {group.shifts.length} shift(s) • {ndisPricedCount} priced
                    </p>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-2 border-t">
            <p className="text-sm text-muted-foreground">
              Estimated total: <span className="font-bold text-foreground">{formatCurrency(totalAmount)}</span>
              <span className="block text-[11px]">From rostered times; each invoice uses the delivered (attendance) hours where recorded.</span>
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setPreviewOpen(false)}>Cancel</Button>
              <Button onClick={() => generateInvoices.mutate()} disabled={generateInvoices.isPending}>
                {generateInvoices.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Generate Invoices
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
