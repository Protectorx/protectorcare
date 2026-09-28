import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Recycle, Trash2, RotateCcw, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

const SOFT_DELETE_TABLES = [
  { table: "crm_contacts", label: "Contact", nameCol: "name" },
  { table: "crm_deals", label: "Deal", nameCol: "title" },
  { table: "partners", label: "Partner", nameCol: "name" },
  { table: "products", label: "Product", nameCol: "name" },
  { table: "sales_orders", label: "Sales Order", nameCol: "order_number" },
  { table: "invoices", label: "Invoice", nameCol: "invoice_number" },
  { table: "projects", label: "Project", nameCol: "name" },
  { table: "employees", label: "Employee", nameCol: "full_name" },
  { table: "events", label: "Event", nameCol: "name" },
  { table: "email_campaigns", label: "Campaign", nameCol: "name" },
  { table: "blog_posts", label: "Blog Post", nameCol: "title" },
  { table: "knowledge_articles", label: "Article", nameCol: "title" },
  { table: "courses", label: "Course", nameCol: "title" },
] as const;

type DeletedRecord = {
  id: string;
  name: string;
  deleted_at: string;
  entity_type: string;
  table: string;
};

export default function DataRecycle() {
  const { tenantId } = useAuth();
  const queryClient = useQueryClient();
  const [actionId, setActionId] = useState<string | null>(null);
  const [pendingPurge, setPendingPurge] = useState<{ table: string; id: string } | null>(null);

  const { data: deletedRecords = [], isLoading } = useQuery({
    queryKey: ["data_recycle", tenantId],
    queryFn: async () => {
      const results: DeletedRecord[] = [];
      for (const t of SOFT_DELETE_TABLES) {
        const { data, error } = await supabase
          .from(t.table as any)
          .select(`id, deleted_at, ${t.nameCol}`)
          .not("deleted_at", "is", null)
          .order("deleted_at", { ascending: false })
          .limit(50);
        if (error) throw error;
        if (data) {
          data.forEach((r: any) =>
            results.push({
              id: r.id,
              name: r[t.nameCol] || r.id.slice(0, 8),
              deleted_at: r.deleted_at,
              entity_type: t.label,
              table: t.table,
            })
          );
        }
      }
      return results.sort((a, b) => new Date(b.deleted_at).getTime() - new Date(a.deleted_at).getTime());
    },
    enabled: !!tenantId,
  });

  const restoreMutation = useMutation({
    mutationFn: async ({ table, id }: { table: string; id: string }) => {
      setActionId(id);
      const { error } = await supabase
        .from(table as any)
        .update({ deleted_at: null } as any)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Record restored");
      queryClient.invalidateQueries({ queryKey: ["data_recycle"] });
      setActionId(null);
    },
    onError: (err: any) => {
      toast.error("Restore failed: " + err.message);
      setActionId(null);
    },
  });

  const purgeMutation = useMutation({
    mutationFn: async ({ table, id }: { table: string; id: string }) => {
      setActionId(id);
      await migrateMutation(table, "delete", {}, { id });
    },
    onSuccess: () => {
      toast.success("Record permanently deleted");
      queryClient.invalidateQueries({ queryKey: ["data_recycle"] });
      setActionId(null);
    },
    onError: (err: any) => {
      toast.error("Delete failed: " + err.message);
      setActionId(null);
    },
  });

  return (
    <div className="space-y-6">
      <ModuleHeader title="Data Recycle Bin" description="View, restore, or permanently delete soft-deleted records" />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground">Deleted Records</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{deletedRecords.length}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Deleted At</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center py-8">
                    <Loader2 className="h-5 w-5 mx-auto animate-spin text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ) : deletedRecords.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                    <Recycle className="h-8 w-8 mx-auto mb-2 opacity-50" />
                    No deleted records found
                  </TableCell>
                </TableRow>
              ) : (
                deletedRecords.map((r) => (
                  <TableRow key={`${r.table}-${r.id}`}>
                    <TableCell>
                      <Badge variant="outline">{r.entity_type}</Badge>
                    </TableCell>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      {new Date(r.deleted_at).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={actionId === r.id}
                          onClick={() => restoreMutation.mutate({ table: r.table, id: r.id })}
                        >
                          {actionId === r.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3 w-3 mr-1" />
                          )}
                          Restore
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-destructive hover:text-destructive"
                          disabled={actionId === r.id}
                          onClick={() => setPendingPurge({ table: r.table, id: r.id })}
                        >
                          <Trash2 className="h-3 w-3 mr-1" />
                          Purge
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <AlertDialog open={!!pendingPurge} onOpenChange={(open) => !open && setPendingPurge(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Permanently delete this record?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => pendingPurge && purgeMutation.mutate(pendingPurge)}
            >
              Purge
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
