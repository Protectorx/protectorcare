import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Ticket, Plus, CheckCircle2, Clock, AlertTriangle } from "lucide-react";
import { format, parseISO } from "date-fns";
import { dbUntyped } from "@/integrations/supabase/db";

interface Props {
  tenantId?: string | null;
  userId?: string;
  employeeId?: string;
}

export default function WorkerSupportTickets({ tenantId, userId, employeeId }: Props) {
  const qc = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ title: "", description: "", category: "general", priority: "medium" });

  const { data: tickets = [], isLoading } = useQuery({
    queryKey: ["worker_tickets", userId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("worker_support_tickets")
        .select("*")
        .eq("submitted_by", userId!)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
    enabled: !!userId,
  });

  const submitTicket = useMutation({
    mutationFn: async () => {
      if (!tenantId || !userId) throw new Error("Missing data");
      if (!form.title.trim()) throw new Error("Title is required");
      const { error } = await dbUntyped.from("worker_support_tickets").insert({
        tenant_id: tenantId,
        subject: form.title.trim(),
        description: form.description.trim() || null,
        category: form.category,
        priority: form.priority,
        status: "open",
        submitted_by: userId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker_tickets"] });
      setForm({ title: "", description: "", category: "general", priority: "medium" });
      setShowForm(false);
      toast.success("Support ticket submitted — admin has been notified");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const statusIcon = (status: string) => {
    switch (status) {
      case "open": return <AlertTriangle className="h-3.5 w-3.5 text-warning-emphasis" />;
      case "in_progress": return <Clock className="h-3.5 w-3.5 text-info" />;
      case "resolved": case "closed": return <CheckCircle2 className="h-3.5 w-3.5 text-success" />;
      default: return <Ticket className="h-3.5 w-3.5" />;
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold flex items-center gap-2">
          <Ticket className="h-5 w-5" /> Support Tickets
        </h3>
        <Button size="sm" onClick={() => setShowForm(!showForm)}>
          <Plus className="h-3.5 w-3.5 mr-1" /> New Ticket
        </Button>
      </div>

      {showForm && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Submit a Support Ticket</CardTitle>
            <CardDescription>Describe your issue and an admin will respond.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <Label className="text-xs">Subject *</Label>
              <Input value={form.title} onChange={e => setForm(p => ({ ...p, title: e.target.value }))} placeholder="Brief summary of the issue" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Category</Label>
                <Select value={form.category} onValueChange={v => setForm(p => ({ ...p, category: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="general">General</SelectItem>
                    <SelectItem value="shift_issue">Shift Issue</SelectItem>
                    <SelectItem value="payroll">Payroll</SelectItem>
                    <SelectItem value="leave">Leave</SelectItem>
                    <SelectItem value="technical">Technical</SelectItem>
                    <SelectItem value="compliance">Compliance</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Priority</Label>
                <Select value={form.priority} onValueChange={v => setForm(p => ({ ...p, priority: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="urgent">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label className="text-xs">Description</Label>
              <Textarea value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} placeholder="Provide details about the issue..." rows={4} />
            </div>
            <div className="flex gap-2">
              <Button onClick={() => submitTicket.mutate()} disabled={!form.title.trim() || submitTicket.isPending}>
                {submitTicket.isPending ? "Submitting…" : "Submit Ticket"}
              </Button>
              <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Status</TableHead>
              <TableHead>Subject</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Priority</TableHead>
              <TableHead>Submitted</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : tickets.length === 0 ? (
              <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No tickets yet</TableCell></TableRow>
            ) : tickets.map((t: any) => (
              <TableRow key={t.id}>
                <TableCell>
                  <div className="flex items-center gap-1.5">
                    {statusIcon(t.status)}
                    <span className="text-xs capitalize">{t.status?.replace("_", " ")}</span>
                  </div>
                </TableCell>
                <TableCell className="font-medium text-sm">{t.subject}</TableCell>
                <TableCell><Badge variant="outline" className="text-[10px] capitalize">{t.category}</Badge></TableCell>
                <TableCell>
                  <Badge variant={t.priority === "urgent" ? "destructive" : t.priority === "high" ? "default" : "secondary"} className="text-[10px]">
                    {t.priority}
                  </Badge>
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {t.created_at ? format(parseISO(t.created_at), "dd MMM, HH:mm") : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
