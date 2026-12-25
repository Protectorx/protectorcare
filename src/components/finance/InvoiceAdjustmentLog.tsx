import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

interface Props {
  invoiceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function InvoiceAdjustmentLog({ invoiceId, open, onOpenChange }: Props) {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const [isAdding, setIsAdding] = useState(false);
  const [adjustmentType, setAdjustmentType] = useState("credit_note");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");

  const { data: adjustments = [], isLoading } = useQuery({
    queryKey: ["invoice_adjustments", invoiceId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("invoice_adjustments")
        .select("*")
        .eq("invoice_id", invoiceId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: open && !!invoiceId,
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      if (!reason || reason.length < 10) throw new Error("Reason must be at least 10 characters");
      const numAmount = parseFloat(amount);
      if (isNaN(numAmount) || numAmount === 0) throw new Error("Invalid amount");

      // The type says which way it goes; the server stores the amount positive, keeps a credit within
      // what is owed and settles the invoice (record_credit_note).
      const { error } = await dbRpc("record_credit_note", {
        _invoice_id: invoiceId, _amount: Math.abs(numAmount), _reason: reason, _adjustment_type: adjustmentType,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoice_adjustments", invoiceId] });
      // A credit or debit note can settle or reopen the invoice, so its status and balance change too.
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["invoice_outstanding"] });
      setIsAdding(false);
      setAmount("");
      setReason("");
      toast.success("Adjustment recorded");
    },
    onError: (e) => toast.error(e.message),
  });

  const typeColors: Record<string, string> = {
    credit_note: "bg-info/10 text-info",
    debit_note: "bg-warning/10 text-warning-emphasis",
    discount: "bg-success/10 text-success",
    write_off: "bg-destructive/10 text-destructive",
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between">
            Invoice Adjustments
            <Button size="sm" variant="outline" onClick={() => setIsAdding(!isAdding)}>
              <Plus className="h-4 w-4 mr-1" /> Add
            </Button>
          </DialogTitle>
        </DialogHeader>

        {isAdding && (
          <div className="space-y-3 p-3 border rounded-lg bg-muted/30">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Type</Label>
                <Select value={adjustmentType} onValueChange={setAdjustmentType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="credit_note">Credit Note</SelectItem>
                    <SelectItem value="debit_note">Debit Note</SelectItem>
                    <SelectItem value="discount">Discount</SelectItem>
                    <SelectItem value="write_off">Write-off</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Amount ($)</Label>
                <Input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Reason (min 10 chars)</Label>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Explain the adjustment..." rows={2} />
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setIsAdding(false)}>Cancel</Button>
              <Button size="sm" onClick={() => createMutation.mutate()} disabled={createMutation.isPending}>
                {createMutation.isPending && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}Save
              </Button>
            </div>
          </div>
        )}

        {isLoading ? (
          <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : adjustments.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No adjustments recorded</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {adjustments.map((adj: any) => (
                <TableRow key={adj.id}>
                  <TableCell><Badge className={typeColors[adj.adjustment_type] || ""}>{adj.adjustment_type.replace("_", " ")}</Badge></TableCell>
                  <TableCell className="font-semibold">${Number(adj.amount).toFixed(2)}</TableCell>
                  <TableCell className="text-sm max-w-[200px] truncate">{adj.reason}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{new Date(adj.created_at).toLocaleDateString()}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
}