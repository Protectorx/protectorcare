import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { Plus, Zap } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { StubBanner } from "@/components/StubBanner";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function MarketingAutomation() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", trigger_type: "event", action_type: "send_email" });

  const { data: rules = [], isLoading } = useQuery({
    queryKey: ["automation_rules", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("automation_rules").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => {
      await insertMutation("automation_rules", { ...form, tenant_id: tenantId! });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["automation_rules"] }); setOpen(false); setForm({ name: "", trigger_type: "event", action_type: "send_email" }); toast.success("Automation rule created"); },
  });

  const toggleActive = useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      await updateMutation("automation_rules", id, { is_active });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["automation_rules"] }),
  });

  return (
    <div className="space-y-6">
      <StubBanner title="Not yet wired" message="Automation rules can be created and toggled, but no engine executes them yet — rules won't fire. Use the Workflows module for automations that run today." />
      <ModuleHeader
        moduleId="marketing-automation"
        title="Marketing Automation"
        description="Build automated campaign workflows"
        actions={
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Rule</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Automation Rule</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <Input placeholder="Rule name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              <Select value={form.trigger_type} onValueChange={v => setForm(f => ({ ...f, trigger_type: v }))}>
                <SelectTrigger><SelectValue placeholder="Trigger" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="event">Event Based</SelectItem>
                  <SelectItem value="time">Time Based</SelectItem>
                  <SelectItem value="condition">Condition Based</SelectItem>
                </SelectContent>
              </Select>
              <Select value={form.action_type} onValueChange={v => setForm(f => ({ ...f, action_type: v }))}>
                <SelectTrigger><SelectValue placeholder="Action" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="send_email">Send Email</SelectItem>
                  <SelectItem value="send_sms">Send SMS</SelectItem>
                  <SelectItem value="add_tag">Add Tag</SelectItem>
                  <SelectItem value="create_task">Create Task</SelectItem>
                </SelectContent>
              </Select>
              <Button onClick={() => create.mutate()} disabled={!form.name || create.isPending} className="w-full">Create</Button>
            </div>
          </DialogContent>
        </Dialog>
        }
      />
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Trigger</TableHead><TableHead>Action</TableHead><TableHead>Runs</TableHead><TableHead>Active</TableHead></TableRow></TableHeader>
          <TableBody>
            {isLoading ? <TableRow><TableCell colSpan={5} className="text-center py-8">Loading…</TableCell></TableRow> :
             rules.length === 0 ? <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No automation rules yet</TableCell></TableRow> :
             rules.map((r: any) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium"><Zap className="h-4 w-4 inline mr-1" />{r.name}</TableCell>
                <TableCell><Badge variant="outline">{r.trigger_type}</Badge></TableCell>
                <TableCell><Badge variant="secondary">{r.action_type}</Badge></TableCell>
                <TableCell>{r.run_count}</TableCell>
                <TableCell><Switch checked={r.is_active} onCheckedChange={v => toggleActive.mutate({ id: r.id, is_active: v })} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
