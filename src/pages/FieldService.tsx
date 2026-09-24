import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { onFieldTaskCompleted } from "@/lib/automations/fieldservice-finance";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, MapPin } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function FieldService() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: "", description: "", location: "", priority: "medium", scheduled_date: "" });

  const { data: tasks = [] } = useQuery({
    queryKey: ["field_tasks", tenantId],
    queryFn: async () => { const { data, error } = await supabase.from("field_tasks").select("*").order("created_at", { ascending: false }); if (error) throw error; return data ?? []; },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => { await insertMutation("field_tasks", { ...form, tenant_id: tenantId!, created_by: user?.id, scheduled_date: form.scheduled_date || null, description: form.description || null, location: form.location || null }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["field_tasks"] }); setOpen(false); toast.success("Task created"); },
  });

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="field-service"
        title="Field Service"
        description="Schedule & track onsite operations"
        actions={
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Task</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Field Service Task</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <Input placeholder="Title" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
              <Textarea placeholder="Description" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} rows={3} />
              <Input placeholder="Location" value={form.location} onChange={e => setForm(f => ({ ...f, location: e.target.value }))} />
              <Input type="date" value={form.scheduled_date} onChange={e => setForm(f => ({ ...f, scheduled_date: e.target.value }))} />
              <Select value={form.priority} onValueChange={v => setForm(f => ({ ...f, priority: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="low">Low</SelectItem><SelectItem value="medium">Medium</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="urgent">Urgent</SelectItem></SelectContent>
              </Select>
              <Button onClick={() => create.mutate()} disabled={!form.title} className="w-full">Create</Button>
            </div>
          </DialogContent>
        </Dialog>
        }
      />
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Title</TableHead><TableHead>Location</TableHead><TableHead>Priority</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {tasks.length === 0 ? <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No field tasks yet</TableCell></TableRow> :
             tasks.map((t: any) => (
              <TableRow key={t.id}><TableCell className="font-medium"><MapPin className="h-4 w-4 inline mr-1" />{t.title}</TableCell><TableCell>{t.location || "—"}</TableCell><TableCell><Badge variant={t.priority === "urgent" ? "destructive" : "secondary"}>{t.priority}</Badge></TableCell><TableCell><Badge variant="outline">{t.status}</Badge></TableCell><TableCell>{t.scheduled_date || "—"}</TableCell>
              <TableCell>
                {t.status !== "done" && (
                  <Button size="sm" variant="outline" onClick={async () => {
                    try {
                      await updateMutation("field_tasks", t.id, { status: "done" as any });
                    } catch (err: any) {
                      toast.error(err?.message || "Failed to complete task");
                      return;
                    }
                    qc.invalidateQueries({ queryKey: ["field_tasks"] });
                    if (tenantId && user) {
                      onFieldTaskCompleted(tenantId, user.id, { id: t.id, title: t.title, billable_amount: t.billable_amount, partner_id: t.partner_id })
                        .catch((err) => console.warn("field task→finance automation failed:", err));
                    }
                    toast.success("Task completed");
                  }}>Complete</Button>
                )}
              </TableCell></TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
