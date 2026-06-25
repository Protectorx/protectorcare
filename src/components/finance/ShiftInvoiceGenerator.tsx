import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { toast } from "sonner";
import { CalendarDays, Clock, FileText, Loader2, Receipt, CheckCircle2, DollarSign } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

function calcHours(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  return Math.round((diff / 60) * 100) / 100;
}

export default function ShiftInvoiceGenerator() {
  const { tenant, user } = useAuth();
  const { settings, formatCurrency, generateNumber } = useTenantSettings();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [fallbackRate, setFallbackRate] = useState<number>(55);
  const [previewOpen, setPreviewOpen] = useState(false);

  // Fetch completed shifts that haven't been invoiced yet
  const { data: completedShifts = [], isLoading } = useQuery({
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
      const { data: invoicedSources } = await supabase
        .from("invoices")
        .select("source_id")
        .eq("source_type", "client_shift")
        .is("deleted_at", null);

      const invoicedIds = new Set((invoicedSources || []).map((i: any) => i.source_id));
      return (shifts || []).filter((s: any) => !invoicedIds.has(s.id));
    },
    enabled: !!tenant,
    staleTime: 15_000,
  });

  const { data: invoiceCount = 0 } = useQuery({
    queryKey: ["invoice_count", tenant?.id],
    queryFn: async () => {
      const { count } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .is("deleted_at", null);
      return count || 0;
    },
    enabled: !!tenant,
  });

  const getShiftRate = (s: any) => {
    // Use NDIS price guide rate if available, otherwise fallback
    const unitPrice = Number(s.unit_price);
    return unitPrice > 0 ? unitPrice : fallbackRate;
  };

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
        return sum + hours * getShiftRate(s);
      }, 0);
    }, 0);
  }, [groupedByClient, fallbackRate]);

  const generateInvoices = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      if (Object.keys(groupedByClient).length === 0) throw new Error("No shifts selected");

      const results: { invoiceId: string; invoiceNumber: string; clientName: string; total: number }[] = [];
      let invoiceIdx = invoiceCount;

      for (const [clientId, group] of Object.entries(groupedByClient)) {
        invoiceIdx++;
        const invoiceNumber = generateNumber(settings.invoice_prefix, invoiceIdx - 1);

        let partnerId: string | null = null;
        const { data: existingPartner } = await supabase
          .from("partners")
          .select("id")
          .eq("tenant_id", tenant.id)
          .eq("name", group.clientName)
          .is("deleted_at", null)
          .single();

        if (existingPartner) {
          partnerId = existingPartner.id;
        } else {
          const { data: newPartner, error } = await supabase
            .from("partners")
            .insert({
              tenant_id: tenant.id,
              name: group.clientName,
              email: group.clientEmail,
              created_by: user.id,
            } as any)
            .select("id")
            .single();
          partnerId = newPartner.id;
        }

        const lineItems = group.shifts.map(s => {
          const hours = calcHours(s.start_time, s.end_time);
          const rate = getShiftRate(s);
          const supportItem = s.ndis_support_item_number;
          return {
            description: supportItem
              ? `NDIS ${supportItem}: ${s.shift_date} (${s.start_time}–${s.end_time}) — ${s.employees?.full_name || "Worker"}`
              : `Care shift: ${s.shift_date} (${s.start_time}–${s.end_time}) — ${s.employees?.full_name || "Worker"}`,
            quantity: hours,
            unit_price: rate,
            total: Math.round(hours * rate * 100) / 100,
          };
        });

        const subtotal = lineItems.reduce((s, li) => s + li.total, 0);
        const taxAmount = 0; // GST-free for NDIS
        const total = subtotal + taxAmount;

        const { data: invoice, error: invError } = await supabase
          .from("invoices")
          .insert({
            tenant_id: tenant.id,
            partner_id: partnerId,
            invoice_number: invoiceNumber,
            subtotal,
            tax_amount: taxAmount,
            total,
            due_date: new Date(Date.now() + settings.default_payment_terms_days * 86400000).toISOString().split("T")[0],
            created_by: user.id,
            source_type: "client_shift",
            source_id: group.shifts[0].id,
            notes: `Generated from ${group.shifts.length} completed NDIS shift(s) for ${group.clientName}`,
          } as any)
          .select("id")
          .single();
        for (const li of lineItems) {
          await insertMutation("invoice_items", {
            invoice_id: invoice.id,
            description: li.description,
            quantity: li.quantity,
            unit_price: li.unit_price,
            total: li.total,
          });
        }

        if (group.shifts.length > 1) {
          const allShiftIds = group.shifts.map(s => s.id);
          await updateMutation("invoices", invoice.id, {
            notes: `Generated from ${group.shifts.length} completed NDIS shift(s).\nShift IDs: ${allShiftIds.join(", ")}`,
          });
        }

        logAuditAction(tenant.id, user.id, "created", "invoice", invoice.id, null, {
          invoice_number: invoiceNumber,
          total,
          source: "shift_invoice_generator",
          shift_count: group.shifts.length,
          ndis_priced: group.shifts.some((s: any) => Number(s.unit_price) > 0),
        });

        triggerWorkflow("invoice_created", tenant.id, {
          id: invoice.id,
          invoice_number: invoiceNumber,
          total,
          client_name: group.clientName,
        }, user.id);

        results.push({ invoiceId: invoice.id, invoiceNumber, clientName: group.clientName, total });
      }

      return results;
    },
    onSuccess: (results) => {
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["uninvoiced_shifts"] });
      qc.invalidateQueries({ queryKey: ["invoice_count"] });
      setSelected(new Set());
      setPreviewOpen(false);
      toast.success(`${results.length} invoice(s) generated`, {
        description: results.map(r => `${r.invoiceNumber}: ${r.clientName}`).join(", "),
      });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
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
                {completedShifts.length} shift(s) completed with full compliance — {ndisShiftCount} with NDIS pricing
              </CardDescription>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <Label className="text-xs whitespace-nowrap">Fallback Rate</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={fallbackRate}
                  onChange={e => setFallbackRate(Number(e.target.value))}
                  className="w-24 h-8 text-sm"
                />
              </div>
              <Button
                size="sm"
                disabled={selected.size === 0}
                onClick={() => setPreviewOpen(true)}
              >
                <Receipt className="h-4 w-4 mr-1" />
                Generate ({selected.size})
              </Button>
            </div>
          </div>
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
                const amount = hours * rate;
                const hasNdisRate = Number(s.unit_price) > 0;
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
                      {hasNdisRate ? (
                        <span className="text-primary font-medium">${rate.toFixed(2)}</span>
                      ) : (
                        <span className="text-muted-foreground">${rate.toFixed(2)}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      {formatCurrency(amount)}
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
              {Object.keys(groupedByClient).length} invoice(s) will be generated — NDIS rates applied automatically
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 max-h-[50vh] overflow-y-auto">
            {Object.entries(groupedByClient).map(([clientId, group]) => {
              const groupTotal = group.shifts.reduce((sum, s) => {
                return sum + calcHours(s.start_time, s.end_time) * getShiftRate(s);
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
                      {group.shifts.length} shift(s) • {ndisPricedCount} NDIS-priced
                    </p>
                    {group.clientEmail && (
                      <p className="text-xs text-muted-foreground mt-1">
                        📧 Will send to: {group.clientEmail}
                      </p>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-2 border-t">
            <p className="text-sm text-muted-foreground">
              Total: <span className="font-bold text-foreground">{formatCurrency(totalAmount)}</span>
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
