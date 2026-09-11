import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/EmptyState";
import { Inbox, Check, X, Loader2, Clock } from "lucide-react";
import { toast } from "sonner";
import { REQUEST_TYPE_LABELS, REQUEST_STATUS_LABELS } from "@/lib/portal-requests";

const statusColors: Record<string, string> = {
  pending: "bg-warning/10 text-warning-emphasis",
  approved: "bg-success/10 text-success",
  rejected: "bg-destructive/10 text-destructive",
  actioned: "bg-info/10 text-info",
};

export default function Requests() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>("pending");

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ["portal_requests", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("portal_requests")
        .select("*, clients(name)")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const actionMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "approved" | "rejected" | "actioned" }) => {
      const { error } = await dbUntyped
        .from("portal_requests")
        .update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portal_requests"] });
      toast.success("Request updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const filtered = (requests as any[]).filter((r) => statusFilter === "all" || r.status === statusFilter);
  const pendingCount = (requests as any[]).filter((r) => r.status === "pending").length;

  const renderPayload = (r: any) => {
    const p = r.payload || {};
    if (r.request_type === "additional_hours" && p.hours) return `${p.hours} hrs/week`;
    if (r.request_type === "service" && p.service) return String(p.service);
    if (r.request_type === "update_details" && p.fields) return `Fields: ${Object.keys(p.fields).join(", ")}`;
    return r.message ? "" : "—";
  };

  return (
    <div className="space-y-6">
      <div className="module-header">
        <div>
          <h1 className="text-2xl font-bold">Portal Requests</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Detail updates, service and additional-hours requests from families and clients.
            {pendingCount > 0 && <span className="ml-1 font-medium text-warning-emphasis">{pendingCount} pending.</span>}
          </p>
        </div>
      </div>

      <Tabs value={statusFilter} onValueChange={setStatusFilter}>
        <TabsList>
          <TabsTrigger value="pending">Pending</TabsTrigger>
          <TabsTrigger value="approved">Approved</TabsTrigger>
          <TabsTrigger value="rejected">Rejected</TabsTrigger>
          <TabsTrigger value="actioned">Actioned</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {isLoading ? (
        <div className="flex items-center justify-center h-40"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={Inbox} title="No requests" description="Requests submitted from the family and client portals will appear here." />
      ) : (
        <Card className="overflow-x-auto">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>From</TableHead>
                  <TableHead>Client</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Detail</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((r: any) => (
                  <TableRow key={r.id}>
                    <TableCell><Badge variant="outline" className="capitalize">{r.requester_role}</Badge></TableCell>
                    <TableCell className="font-medium">{r.clients?.name || "—"}</TableCell>
                    <TableCell>{REQUEST_TYPE_LABELS[r.request_type as keyof typeof REQUEST_TYPE_LABELS] || r.request_type}</TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[200px] truncate">{renderPayload(r)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[220px] truncate">{r.message || "—"}</TableCell>
                    <TableCell><Badge className={statusColors[r.status] || ""}>{REQUEST_STATUS_LABELS[r.status] || r.status}</Badge></TableCell>
                    <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                      <Clock className="h-3 w-3 inline mr-1" />{new Date(r.created_at).toLocaleDateString()}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.status === "pending" ? (
                        <div className="flex items-center justify-end gap-1">
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-success" disabled={actionMutation.isPending}
                            onClick={() => actionMutation.mutate({ id: r.id, status: "approved" })}>
                            <Check className="h-3 w-3 mr-1" /> Approve
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" disabled={actionMutation.isPending}
                            onClick={() => actionMutation.mutate({ id: r.id, status: "rejected" })}>
                            <X className="h-3 w-3 mr-1" /> Reject
                          </Button>
                        </div>
                      ) : r.status === "approved" ? (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-info" disabled={actionMutation.isPending}
                          onClick={() => actionMutation.mutate({ id: r.id, status: "actioned" })}>
                          Mark actioned
                        </Button>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
