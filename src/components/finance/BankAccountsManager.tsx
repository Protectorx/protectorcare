import { useState } from "react";
import { Plus, Building2, Trash2, Pencil } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

interface BankAccountForm {
  account_name: string;
  account_number: string;
  bsb: string;
  currency: string;
}

const defaultForm: BankAccountForm = { account_name: "", account_number: "", bsb: "", currency: "AUD" };

export default function BankAccountsManager() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<BankAccountForm>(defaultForm);

  const { data: accounts = [], isLoading } = useQuery({
    queryKey: ["bank_accounts"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bank_accounts")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .eq("is_active", true)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  const upsertMutation = useMutation({
    mutationFn: async (f: BankAccountForm) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      if (editId) {
        await updateMutation("bank_accounts", editId, {
          account_name: f.account_name,
          account_number: f.account_number,
          bsb: f.bsb || null,
          currency: f.currency,
          updated_at: new Date().toISOString(),
        }, { tenantId: tenant.id, userId: user.id });
      } else {
        await insertMutation("bank_accounts", {
          tenant_id: tenant.id,
          account_name: f.account_name,
          account_number: f.account_number,
          bsb: f.bsb || null,
          currency: f.currency,
          created_by: user.id,
        }, { tenantId: tenant.id, userId: user.id });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank_accounts"] });
      setOpen(false);
      setEditId(null);
      setForm(defaultForm);
      toast.success(editId ? "Account updated" : "Account added");
    },
    onError: (e) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await updateMutation("bank_accounts", id, { is_active: false, updated_at: new Date().toISOString() });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank_accounts"] });
      toast.success("Account removed");
    },
    onError: (e) => toast.error(e.message),
  });

  const openEdit = (acc: any) => {
    setEditId(acc.id);
    setForm({ account_name: acc.account_name, account_number: acc.account_number, bsb: acc.bsb || "", currency: acc.currency });
    setOpen(true);
  };

  const maskNumber = (n: string) => n.length > 4 ? "•••• " + n.slice(-4) : n;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Bank Accounts</h3>
        <Button size="sm" onClick={() => { setEditId(null); setForm(defaultForm); setOpen(true); }}>
          <Plus className="h-4 w-4 mr-1" /> Add Account
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : accounts.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground">No bank accounts yet. Add one to start importing statements.</CardContent></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accounts.map((acc: any) => (
            <Card key={acc.id}>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2">
                    <Building2 className="h-5 w-5 text-primary" />
                    <CardTitle className="text-base">{acc.account_name}</CardTitle>
                  </div>
                  <Badge variant="outline">{acc.currency}</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                <p className="text-sm text-muted-foreground">{maskNumber(acc.account_number)}{acc.bsb ? ` · BSB ${acc.bsb}` : ""}</p>
                <p className="text-lg font-semibold">${Number(acc.balance || 0).toLocaleString("en-AU", { minimumFractionDigits: 2 })}</p>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(acc)}><Pencil className="h-3.5 w-3.5" /></Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => deleteMutation.mutate(acc.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editId ? "Edit" : "Add"} Bank Account</DialogTitle></DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); upsertMutation.mutate(form); }} className="space-y-4">
            <div><Label>Account Name</Label><Input value={form.account_name} onChange={(e) => setForm({ ...form, account_name: e.target.value })} required /></div>
            <div><Label>Account Number</Label><Input value={form.account_number} onChange={(e) => setForm({ ...form, account_number: e.target.value })} required /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>BSB</Label><Input value={form.bsb} onChange={(e) => setForm({ ...form, bsb: e.target.value })} placeholder="Optional" /></div>
              <div><Label>Currency</Label><Input value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} /></div>
            </div>
            <Button type="submit" className="w-full" disabled={upsertMutation.isPending}>{editId ? "Update" : "Add"} Account</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
