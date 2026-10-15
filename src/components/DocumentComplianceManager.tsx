import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { Shield, AlertTriangle, CheckCircle, Upload, FileWarning, Clock, Printer } from "lucide-react";
import { format, differenceInDays } from "date-fns";
import { dbUntyped } from "@/integrations/supabase/db";
import { usePrintDocument } from "@/hooks/use-print-document";
import { MetricValue } from "@/components/dashboard/MetricValue";
import { safePercent, formatPercent } from "@/lib/metric-format";

export default function DocumentComplianceManager() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<string>("all");
  const { print, isPrinting } = usePrintDocument();

  const { data: documents = [], isLoading } = useQuery({
    queryKey: ["document_compliance", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("document_compliance")
        .select("*, employees(full_name)")
        .eq("tenant_id", tenant!.id)
        .order("expiry_date", { ascending: true });
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const today = new Date();
  const filtered = documents.filter((d: any) => {
    if (filter === "all") return true;
    if (filter === "expired") return d.expiry_date && new Date(d.expiry_date) < today;
    if (filter === "expiring") {
      const exp = new Date(d.expiry_date);
      return d.expiry_date && exp >= today && differenceInDays(exp, today) <= 30;
    }
    if (filter === "valid") return d.status !== "pending_review" && (!d.expiry_date || new Date(d.expiry_date) >= today);
    return true;
  });

  const stats = {
    total: documents.length,
    valid: documents.filter((d: any) => d.status !== "pending_review" && (!d.expiry_date || new Date(d.expiry_date) >= today)).length,
    expiring: documents.filter((d: any) => {
      if (!d.expiry_date) return false;
      const days = differenceInDays(new Date(d.expiry_date), today);
      return days >= 0 && days <= 30;
    }).length,
    expired: documents.filter((d: any) => d.expiry_date && new Date(d.expiry_date) < today).length,
  };

  // Same 0/0 trap as the Worker Compliance Hub: no documents on file is not "100% compliant".
  // safePercent returns null so the badge reads "—" and the progress bar is withheld entirely.
  const complianceRate = safePercent(stats.valid, stats.total);

  const getStatusBadge = (doc: any) => {
    // A worker's phone upload counts only once a manager ticks it off on the employee file.
    if (doc.status === "pending_review" && !doc.verified_at) return <Badge variant="outline">Awaiting check</Badge>;
    if (!doc.expiry_date) return <Badge variant="outline">No Expiry</Badge>;
    const days = differenceInDays(new Date(doc.expiry_date), today);
    if (days < 0) return <Badge variant="destructive">Expired {Math.abs(days)}d ago</Badge>;
    if (days <= 7) return <Badge variant="destructive">Expires in {days}d</Badge>;
    if (days <= 30) return <Badge className="bg-warning text-white">Expires in {days}d</Badge>;
    return <Badge variant="secondary">Valid</Badge>;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Shield className="h-5 w-5" /> Document Compliance
        </h2>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card className="cursor-pointer" onClick={() => setFilter("all")}>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Total Documents</p>
            <p className="text-xl font-bold">{stats.total}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer" onClick={() => setFilter("valid")}>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1"><CheckCircle className="h-3 w-3 text-success" />Valid</p>
            <p className="text-xl font-bold text-success">{stats.valid}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer" onClick={() => setFilter("expiring")}>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3 text-warning-emphasis" />Expiring Soon</p>
            <p className="text-xl font-bold text-warning-emphasis">{stats.expiring}</p>
          </CardContent>
        </Card>
        <Card className="cursor-pointer" onClick={() => setFilter("expired")}>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-destructive" />Expired</p>
            <p className="text-xl font-bold text-destructive">{stats.expired}</p>
          </CardContent>
        </Card>
      </div>

      {/* Compliance rate */}
      <Card>
        <CardContent className="pt-4">
          <div className="flex justify-between mb-2">
            <span className="text-sm font-medium">Compliance Rate</span>
            <Badge
              variant={
                complianceRate === null ? "outline"
                  : complianceRate < 80 ? "destructive"
                  : complianceRate < 95 ? "secondary"
                  : "default"
              }
            >
              <MetricValue
                value={complianceRate}
                format={(n) => formatPercent(n)}
                reason="Not computable — no compliance documents on file yet"
              />
            </Badge>
          </div>
          {complianceRate === null ? (
            <p className="text-xs text-muted-foreground">No compliance documents on file yet.</p>
          ) : (
            <Progress value={complianceRate} className="h-2" />
          )}
        </CardContent>
      </Card>

      {/* Document list */}
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Worker</TableHead>
              <TableHead>Document Type</TableHead>
              <TableHead>Document Name</TableHead>
              <TableHead>Expiry Date</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Blocks Shifts</TableHead>
              <TableHead className="w-[60px]">Print</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((d: any) => (
              <TableRow key={d.id}>
                <TableCell className="font-medium text-sm">{d.employees?.full_name || "—"}</TableCell>
                <TableCell className="text-sm capitalize">{d.document_type?.replace(/_/g, " ")}</TableCell>
                <TableCell className="text-sm">{d.document_name}</TableCell>
                <TableCell className="text-sm">{d.expiry_date ? format(new Date(d.expiry_date), "dd MMM yyyy") : "—"}</TableCell>
                <TableCell>{getStatusBadge(d)}</TableCell>
                <TableCell>
                  {d.blocks_shifts ? (
                    <Badge variant="destructive" className="text-[10px]">Blocks</Badge>
                  ) : (
                    <span className="text-xs text-muted-foreground">No</span>
                  )}
                </TableCell>
                <TableCell>
                  {d.file_path ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={isPrinting}
                      title="Print compliance document (opens signed URL in new tab, logs to print_jobs)"
                      onClick={() => print("document_compliance", d.id)}
                    >
                      <Printer className="h-4 w-4" />
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                  No documents found
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
