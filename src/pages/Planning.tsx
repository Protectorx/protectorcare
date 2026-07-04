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
import { toast } from "sonner";
import { Plus, Calendar } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { formatDateTime } from "@/lib/display-format";

export default function Planning() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ role: "", start_datetime: "", end_datetime: "" });

  const { data: slots = [] } = useQuery({
    queryKey: ["planning_slots", tenantId],
    queryFn: async () => { const { data, error } = await supabase.from("planning_slots").select("*").order("start_datetime"); if (error) throw error; return data ?? []; },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => { await insertMutation("planning_slots", { ...form, tenant_id: tenantId!, role: form.role || null }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["planning_slots"] }); setOpen(false); toast.success("Slot created"); },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div><h1 className="text-2xl font-bold">Rostering</h1><p className="text-muted-foreground">Manage roster templates and schedules</p></div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Slot</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Planning Slot</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <Input placeholder="Role" value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value }))} />
              <div><label className="text-sm text-muted-foreground">Start</label><Input type="datetime-local" value={form.start_datetime} onChange={e => setForm(f => ({ ...f, start_datetime: e.target.value }))} /></div>
              <div><label className="text-sm text-muted-foreground">End</label><Input type="datetime-local" value={form.end_datetime} onChange={e => setForm(f => ({ ...f, end_datetime: e.target.value }))} /></div>
              <Button onClick={() => create.mutate()} disabled={!form.start_datetime || !form.end_datetime} className="w-full">Create</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Role</TableHead><TableHead>Start</TableHead><TableHead>End</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>
            {slots.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No planning slots yet</TableCell></TableRow> :
             slots.map((s: any) => (
              <TableRow key={s.id}><TableCell className="font-medium"><Calendar className="h-4 w-4 inline mr-1" />{s.role || "—"}</TableCell><TableCell>{formatDateTime(s.start_datetime)}</TableCell><TableCell>{formatDateTime(s.end_datetime)}</TableCell><TableCell><Badge variant="secondary">{s.status}</Badge></TableCell></TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
