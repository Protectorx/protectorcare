import { useState } from "react";
import { Send, Loader2, CheckCircle, XCircle, Clock, Package, AlertTriangle } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { createAndSubmitSuperBatch } from "@/lib/super-provider-adapter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";

const batchStatusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  submitted: "bg-primary/10 text-primary",
  processing: "bg-warning/10 text-warning-emphasis",
  completed: "bg-primary/10 text-primary",
  failed: "bg-destructive/10 text-destructive",
};

const batchStatusIcons: Record<string, React.ReactNode> = {
  draft: <Package className="h-4 w-4" />,
  submitted: <Send className="h-4 w-4" />,
  processing: <Clock className="h-4 w-4" />,
  completed: <CheckCircle className="h-4 w-4" />,
  failed: <XCircle className="h-4 w-4" />,
};

export default function SuperBatchManager() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [selectedRunId, setSelectedRunId] = useState("");
  const [provider, setProvider] = useState("beam");

  const { data: batches = [], isLoading } = useQuery({
    queryKey: ["super_batches"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("super_batches")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  const { data: payrollRuns = [] } = useQuery({
    queryKey: ["payroll_runs_for_super"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("payroll_runs")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .in("status", ["approved", "processed", "paid"])
        .order("period_end", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRunId || !tenant || !user) throw new Error("Select a payroll run");
      return createAndSubmitSuperBatch(tenant.id, user.id, selectedRunId, provider);
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["super_batches"] });
      if (result.status === "submitted") {
        toast.success(`Super batch submitted: ${result.batchId.slice(0, 8)}`);
      } else {
        // Beam clearing-house integration isn't live — the batch is recorded for
        // reconciliation but must still be lodged manually. Don't imply success.
        toast.warning(
          `Batch prepared (${result.batchId.slice(0, 8)}) — NOT yet lodged. The super clearing-house integration isn't live; lodge this batch manually.`,
        );
      }
      setSelectedRunId("");
    },
    onError: (err: any) => toast.error(err.message || "Failed to submit super batch"),
  });

  const totalPayable = batches
    .filter((b: any) => ["draft", "submitted", "processing", "manual_pending"].includes(b.status))
    .reduce((s: number, b: any) => s + Number(b.total_amount || 0), 0);

  const overdueCount = batches.filter((b: any) => b.status === "failed").length;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Super Payable</p>
            <p className="text-2xl font-bold">${totalPayable.toLocaleString("en-AU", { minimumFractionDigits: 2 })}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Batches Pending</p>
            <p className="text-2xl font-bold">{batches.filter((b: any) => ["submitted", "processing"].includes(b.status)).length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              {overdueCount > 0 && <AlertTriangle className="h-3 w-3 text-destructive" />}
              Failed Batches
            </p>
            <p className={`text-2xl font-bold ${overdueCount > 0 ? "text-destructive" : ""}`}>{overdueCount}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Submit Super Batch</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2 flex-wrap">
            <Select value={selectedRunId} onValueChange={setSelectedRunId}>
              <SelectTrigger className="w-[220px]">
                <SelectValue placeholder="Select payroll run" />
              </SelectTrigger>
              <SelectContent>
                {payrollRuns.map((run: any) => (
                  <SelectItem key={run.id} value={run.id}>
                    {run.run_number || run.id.slice(0, 8)} · {run.period_start} → {run.period_end}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger className="w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="beam">Beam</SelectItem>
                <SelectItem value="manual">Manual</SelectItem>
              </SelectContent>
            </Select>
            <Button onClick={() => submitMutation.mutate()} disabled={!selectedRunId || submitMutation.isPending}>
              {submitMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
              Submit Batch
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Super Batch History</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : batches.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">No super batches yet</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Employees</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Reference</TableHead>
                  <TableHead>Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {batches.map((batch: any) => (
                  <TableRow key={batch.id}>
                    <TableCell className="font-medium capitalize">{batch.provider}</TableCell>
                    <TableCell className="font-semibold">
                      ${Number(batch.total_amount || 0).toLocaleString("en-AU", { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell>{batch.employee_count}</TableCell>
                    <TableCell>
                      <Badge className={`gap-1 ${batchStatusColors[batch.status] || ""}`}>
                        {batchStatusIcons[batch.status]}
                        {batch.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-xs text-muted-foreground">
                      {batch.provider_reference_id || "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      {new Date(batch.created_at).toLocaleDateString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
