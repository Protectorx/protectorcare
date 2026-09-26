import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { insertMutation } from "@/lib/migrate-mutation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

interface Props {
  invoice: { id: string; invoice_number: string; total: number } | null;
  existingPayments: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Mark paid": pre-fill the full outstanding balance. The invoice only becomes paid once the
   *  payment row exists (the check_invoice_paid trigger flips it when payments cover the total). */
  settleInFull?: boolean;
}

export function PartialPaymentDialog({ invoice, existingPayments, open, onOpenChange, settleInFull = false }: Props) {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");

  // The page's payment list is capped, so read the invoice's real paid-to-date from the database.
  const { data: paidToDate, isLoading: paidLoading, error: paidError } = useQuery({
    queryKey: ["invoice_paid_to_date", invoice?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("payments").select("amount").eq("invoice_id", invoice!.id);
      if (error) throw error;
      return (data ?? []).reduce((sum: number, p: { amount: number }) => sum + Number(p.amount || 0), 0);
    },
    enabled: open && !!invoice,
  });
  const alreadyPaid = paidToDate ?? existingPayments;
  const remaining = invoice ? Math.round((Number(invoice.total) - alreadyPaid) * 100) / 100 : 0;

  useEffect(() => {
    if (open && settleInFull && paidToDate !== undefined && remaining > 0) setAmount(remaining.toFixed(2));
  }, [open, settleInFull, paidToDate, remaining]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || !invoice) throw new Error("Not authenticated");
      if (paidToDate === undefined) throw new Error("Couldn't confirm what has already been paid on this invoice — try again.");
      const numAmount = parseFloat(amount);
      if (isNaN(numAmount) || numAmount <= 0) throw new Error("Invalid amount");
      if (numAmount > remaining) throw new Error(`Amount exceeds remaining balance of $${remaining.toFixed(2)}`);

      await insertMutation("payments", {
        tenant_id: tenant.id,
        invoice_id: invoice.id,
        amount: numAmount,
        method,
        reference: reference || null,
        is_partial: numAmount < remaining,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => {
      const settled = Number(amount) >= remaining;
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["invoice_paid_to_date"] });
      onOpenChange(false);
      setAmount("");
      setReference("");
      toast.success(settled ? "Payment recorded — invoice paid in full" : "Partial payment recorded");
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{settleInFull ? "Record payment (mark paid)" : "Record Partial Payment"}</DialogTitle>
        </DialogHeader>
        {invoice && (
          <div className="space-y-4">
            <div className="p-3 rounded-lg bg-muted/50 space-y-1 text-sm">
              <p>Invoice: <span className="font-medium">{invoice.invoice_number}</span></p>
              <p>Total: <span className="font-medium">${Number(invoice.total).toFixed(2)}</span></p>
              {paidError ? (
                <p className="text-destructive">Couldn't load payments already made: {(paidError as Error).message}</p>
              ) : paidLoading ? (
                <p className="text-muted-foreground">Checking payments already made…</p>
              ) : (
                <>
                  <p>Already paid: <span className="font-medium">${alreadyPaid.toFixed(2)}</span></p>
                  <p className="text-primary font-semibold">Remaining: ${remaining.toFixed(2)}</p>
                </>
              )}
            </div>
            <div className="space-y-2">
              <Label>Payment Amount ($)</Label>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                max={remaining}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={`Max: ${remaining.toFixed(2)}`}
              />
            </div>
            <div className="space-y-2">
              <Label>Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                  <SelectItem value="credit_card">Credit Card</SelectItem>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="check">Check</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Reference</Label>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transaction ID, check #, etc." />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || paidToDate === undefined}>
                {mutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Record Payment
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}