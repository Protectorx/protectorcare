import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { onApprovalDecision } from "@/lib/automations/approvals-dispatch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, CheckCircle, XCircle, Clock } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ApprovalInbox from "@/components/approvals/ApprovalInbox";
import ApprovalWorkflowsAdmin from "@/components/approvals/ApprovalWorkflowsAdmin";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function Approvals() {
  const { tenantId, user, hasRole } = useAuth();
  const canManage = hasRole?.("company_admin") || hasRole?.("platform_admin");
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: "", description: "", request_type: "general" });

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ["approval_requests", tenantId],
    queryFn: async () => {
      // Worker-portal access requests are handled in Requests (/requests), where approving
      // actually links the login to a staff record and grants the role. Listing them here too let
      // this page "approve" them by flipping a status that grants nothing (QA 2026-09-24).
      const { data, error } = await supabase
        .from("approval_requests")
        .select("*")
        .neq("request_type", "worker_access")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const create = useMutation({
    mutationFn: async () => {
      await insertMutation("approval_requests", { ...form, tenant_id: tenantId!, requested_by: user?.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["approval_requests"] }); setOpen(false); setForm({ title: "", description: "", request_type: "general" }); toast.success("Approval request created"); },
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await updateMutation("approval_requests", id, { status, approved_by: user?.id, approved_at: status === "approved" ? new Date().toISOString() : null });
      return { id, status };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["approval_requests"] });
      toast.success("Status updated");
      if (tenantId && user) {
        const req = requests.find((r: any) => r.id === result.id);
        if (req) {
          onApprovalDecision(tenantId, user.id, {
            id: result.id,
            title: (req as any).title,
            request_type: (req as any).request_type,
            entity_id: (req as any).entity_id,
            entity_type: (req as any).entity_type,
            status: result.status,
          });
        }
      }
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const statusIcon: Record<string, any> = { pending: Clock, approved: CheckCircle, rejected: XCircle };
  const statusColor: Record<string, string> = { pending: "secondary", approved: "default", rejected: "destructive" };

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="approvals"
        title="Approvals"
        description="Create & validate approval requests"
        actions={<>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Request</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Approval Request</DialogTitle></DialogHeader>
            <div className="space-y-4">
              <Input placeholder="Title" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
              <Select value={form.request_type} onValueChange={v => setForm(f => ({ ...f, request_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">General</SelectItem>
                  <SelectItem value="purchase">Purchase</SelectItem>
                  <SelectItem value="expense">Expense</SelectItem>
                  <SelectItem value="leave">Leave</SelectItem>
                </SelectContent>
              </Select>
              <Textarea placeholder="Description" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} rows={3} />
              <Button onClick={() => create.mutate()} disabled={!form.title || create.isPending} className="w-full">Submit</Button>
            </div>
          </DialogContent>
        </Dialog>
        </>}
      />

      <Tabs defaultValue="inbox">
        <TabsList>
          <TabsTrigger value="inbox">My approvals</TabsTrigger>
          <TabsTrigger value="requests">Requests</TabsTrigger>
          {canManage && <TabsTrigger value="workflows">Workflows</TabsTrigger>}
        </TabsList>

        <TabsContent value="inbox" className="mt-4">
          <ApprovalInbox />
        </TabsContent>

        {canManage && (
          <TabsContent value="workflows" className="mt-4">
            <ApprovalWorkflowsAdmin />
          </TabsContent>
        )}

        <TabsContent value="requests" className="mt-4 space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Pending</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{requests.filter((r: any) => r.status === "pending").length}</p></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Approved</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{requests.filter((r: any) => r.status === "approved").length}</p></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Rejected</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{requests.filter((r: any) => r.status === "rejected").length}</p></CardContent></Card>
      </div>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Title</TableHead><TableHead>Type</TableHead><TableHead>Status</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {isLoading ? <TableRow><TableCell colSpan={4} className="text-center py-8">Loading…</TableCell></TableRow> :
             requests.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No requests yet</TableCell></TableRow> :
             requests.map((r: any) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium">{r.title}</TableCell>
                <TableCell><Badge variant="outline">{r.request_type}</Badge></TableCell>
                <TableCell><Badge variant={statusColor[r.status] as any}>{r.status}</Badge></TableCell>
                <TableCell>
                  {r.status === "pending" && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => updateStatus.mutate({ id: r.id, status: "approved" })}><CheckCircle className="h-4 w-4 text-success" /></Button>
                      <Button size="sm" variant="ghost" onClick={() => updateStatus.mutate({ id: r.id, status: "rejected" })}><XCircle className="h-4 w-4 text-destructive" /></Button>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
