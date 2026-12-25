import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { generateSubscriptionInvoices } from "@/lib/automations/subscriptions-finance";
import { onSubscriptionChurnRisk } from "@/lib/automations/subscriptions-crm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, Repeat, FileText, Loader2 } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function Subscriptions() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [form, setForm] = useState({ name: "", recurring_interval: "monthly", recurring_amount: "0", start_date: orgToday() });

  const { data: subs = [], isLoading } = useQuery({
    queryKey: ["subscriptions", tenantId],
    queryFn: async () => {
      // Customer contracts only — the tenant's own PRTCAS plan lives in this table too and used to
      // appear here (and in MRR).
      const { data, error } = await dbUntyped.from("subscriptions").select("*").eq("is_platform_billing", false).is("deleted_at", null).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      await insertMutation("subscriptions", {
        name: form.name,
        recurring_interval: form.recurring_interval,
        recurring_amount: parseFloat(form.recurring_amount),
        start_date: form.start_date,
        tenant_id: tenantId,
      }, { tenantId, userId: user.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["subscriptions"] }); setOpen(false); toast.success("Subscription created"); },
    onError: (e: any) => toast.error(e?.message ?? "Failed to create subscription"),
  });

  const mrr = subs.filter((s: any) => s.status === "active").reduce((a: number, s: any) => {
    const amt = s.recurring_amount || 0;
    if (s.recurring_interval === "yearly") return a + amt / 12;
    if (s.recurring_interval === "weekly") return a + amt * 4.33;
    return a + amt;
  }, 0);

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="subscriptions"
        title="Subscriptions"
        description="Recurring invoices & renewals"
        actions={<>
          <Button variant="outline" disabled={!tenantId || !user || generating || subs.filter((s: any) => s.status === "active").length === 0}
            onClick={async () => {
              if (!tenantId || !user || generating) return;
              setGenerating(true);
              try {
                await generateSubscriptionInvoices(tenantId, user.id);
                qc.invalidateQueries({ queryKey: ["subscriptions"] });
                toast.success("Recurring invoices generated");
              } catch (e: any) {
                toast.error(e?.message ?? "Failed to generate invoices");
              } finally {
                setGenerating(false);
              }
            }}>
            <FileText className="h-4 w-4 mr-2" />{generating ? "Generating…" : "Generate Invoices"}
          </Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Subscription</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Subscription</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <Input placeholder="Name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              <Select value={form.recurring_interval} onValueChange={v => setForm(f => ({ ...f, recurring_interval: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="weekly">Weekly</SelectItem><SelectItem value="monthly">Monthly</SelectItem><SelectItem value="yearly">Yearly</SelectItem></SelectContent>
              </Select>
              <Input type="number" placeholder="Amount" value={form.recurring_amount} onChange={e => setForm(f => ({ ...f, recurring_amount: e.target.value }))} />
              <Input type="date" value={form.start_date} onChange={e => setForm(f => ({ ...f, start_date: e.target.value }))} />
              <Button onClick={() => create.mutate()} disabled={!form.name} className="w-full">Create</Button>
            </div>
          </DialogContent>
        </Dialog>
        </>}
      />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Active</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{subs.filter((s: any) => s.status === "active").length}</p></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">MRR</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">${mrr.toFixed(2)}</p></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Total</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{subs.length}</p></CardContent></Card>
      </div>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Interval</TableHead><TableHead>Amount</TableHead><TableHead>Status</TableHead><TableHead>Start</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {subs.length === 0 ? <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No subscriptions yet</TableCell></TableRow> :
             subs.map((s: any) => (
              <TableRow key={s.id}>
                <TableCell className="font-medium"><Repeat className="h-4 w-4 inline mr-1" />{s.name}</TableCell>
                <TableCell><Badge variant="outline">{s.recurring_interval}</Badge></TableCell>
                <TableCell>${s.recurring_amount}</TableCell>
                <TableCell><Badge variant={s.status === "active" ? "default" : "secondary"}>{s.status}</Badge></TableCell>
                <TableCell>{s.start_date}</TableCell>
                <TableCell>
                  {s.status === "active" && (
                    <Button size="sm" variant="outline" onClick={async () => {
                      if (!tenantId || !user) return;
                      try {
                        await updateMutation("subscriptions", s.id, { status: "cancelled" }, { tenantId, userId: user.id });
                      } catch (err: any) {
                        toast.error(err?.message || "Failed to cancel subscription");
                        return;
                      }
                      qc.invalidateQueries({ queryKey: ["subscriptions"] });
                      onSubscriptionChurnRisk(tenantId, user.id, { id: s.id, customerName: s.name, reason: "cancellation", value: s.recurring_amount })
                        .catch((err) => console.warn("subscription churn-risk automation failed:", err));
                      toast.success("Subscription cancelled");
                    }}>Cancel</Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}