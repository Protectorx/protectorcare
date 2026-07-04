import { useState } from "react";
import { StubBanner } from "@/components/StubBanner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Plus, Mail, Send, Eye } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

export default function EmailMarketing() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", subject: "", body_html: "" });

  const { data: campaigns = [], isLoading } = useQuery({
    queryKey: ["email_campaigns", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("email_campaigns").select("*").is("deleted_at", null).order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => {
      await insertMutation("email_campaigns", { ...form, tenant_id: tenantId! });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["email_campaigns"] }); setOpen(false); setForm({ name: "", subject: "", body_html: "" }); toast.success("Campaign created"); },
  });

  const statusColor: Record<string, string> = { draft: "secondary", scheduled: "outline", sent: "default", cancelled: "destructive" };

  return (
    <div className="space-y-6">
      <StubBanner title="Not sending yet" message="Email campaign sending isn't wired up — campaigns are saved as drafts only. No emails are delivered." />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Email Marketing</h1>
          <p className="text-muted-foreground">Design, send & track email campaigns</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Campaign</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Campaign</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <Input placeholder="Campaign name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              <Input placeholder="Email subject" value={form.subject} onChange={e => setForm(f => ({ ...f, subject: e.target.value }))} />
              <Textarea placeholder="Email body (HTML)" value={form.body_html} onChange={e => setForm(f => ({ ...f, body_html: e.target.value }))} rows={6} />
              <Button onClick={() => create.mutate()} disabled={!form.name || create.isPending} className="w-full">Create</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Total Campaigns</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{campaigns.length}</p></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Sent</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{campaigns.filter((c: any) => c.status === "sent").length}</p></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Total Opens</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{campaigns.reduce((a: number, c: any) => a + (c.open_count || 0), 0)}</p></CardContent></Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Subject</TableHead><TableHead>Status</TableHead><TableHead>Sent</TableHead><TableHead>Opens</TableHead><TableHead>Clicks</TableHead></TableRow></TableHeader>
            <TableBody>
              {isLoading ? <TableRow><TableCell colSpan={6} className="text-center py-8">Loading…</TableCell></TableRow> :
               campaigns.length === 0 ? <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No campaigns yet</TableCell></TableRow> :
               campaigns.map((c: any) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell>{c.subject || "—"}</TableCell>
                  <TableCell><Badge variant={statusColor[c.status] as any}>{c.status}</Badge></TableCell>
                  <TableCell>{c.sent_count}</TableCell>
                  <TableCell>{c.open_count}</TableCell>
                  <TableCell>{c.click_count}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
