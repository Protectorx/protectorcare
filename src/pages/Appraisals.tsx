import { useState } from "react";
import { Plus, Loader2, Star, Download } from "lucide-react";
import { onAppraisalCompleted } from "@/lib/automations/appraisals-hr";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { exportToCsv } from "@/lib/export-csv";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

const schema = z.object({
  employee_id: z.string().min(1, "Select employee"),
  rating: z.coerce.number().min(1).max(5),
  strengths: z.string().optional(),
  improvements: z.string().optional(),
  goals: z.string().optional(),
  notes: z.string().optional(),
});
type Form = z.infer<typeof schema>;

const statusColors: Record<string, string> = { draft: "bg-muted text-muted-foreground", confirmed: "bg-primary/10 text-primary", done: "bg-success/10 text-success" };

export default function Appraisals() {
  const [isOpen, setIsOpen] = useState(false);
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof schema>, unknown, Form>({ resolver: zodResolver(schema) });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => { const { data, error } = await supabase.from("employees").select("id, full_name").is("deleted_at", null).order("full_name");
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: appraisals = [], isLoading } = useQuery({
    queryKey: ["appraisals"],
    queryFn: async () => { const { data, error } = await supabase.from("appraisals").select("*, employees(full_name)").order("appraisal_date", { ascending: false });
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const createMut = useMutation({
    mutationFn: async (d: Form) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("appraisals", { tenant_id: tenant.id, employee_id: d.employee_id, rating: d.rating, strengths: d.strengths || null, improvements: d.improvements || null, goals: d.goals || null, notes: d.notes || null, reviewer_id: user?.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["appraisals"] }); setIsOpen(false); reset(); toast.success("Appraisal created"); },
    onError: (e) => toast.error(e.message),
  });

  const updateStatusMut = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await updateMutation("appraisals", id, { status });
      return { id, status };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["appraisals"] });
      toast.success("Status updated");
      if (result.status === "done" && tenant && user) {
        const a = appraisals.find((ap: any) => ap.id === result.id);
        if (a) {
          onAppraisalCompleted(tenant.id, user.id, {
            id: result.id,
            employee_id: (a as any).employee_id,
            employee_name: (a as any).employees?.full_name || "Unknown",
            rating: (a as any).rating || 0,
          }).catch((err) => console.warn("appraisal→HR automation failed:", err));
        }
      }
    },
    onError: (e) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const avgRating = appraisals.length > 0 ? Math.round((appraisals.reduce((s: number, a: any) => s + ((a as any).rating || 0), 0) / appraisals.length) * 10) / 10 : 0;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="appraisals"
        title="Appraisals"
        description="Assess employee performance"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => exportToCsv("appraisals", ["Employee","Date","Rating","Status"], appraisals.map((a: any) => [(a as any).employees?.full_name || "", (a as any).appraisal_date, (a as any).rating, (a as any).status]))}><Download className="h-4 w-4 mr-1" /> Export</Button>
          <Button size="sm" onClick={() => { reset(); setIsOpen(true); }}><Plus className="h-4 w-4 mr-1" /> New Appraisal</Button>
        </>}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[{ label: "Total", value: appraisals.length }, { label: "Avg Rating", value: `${avgRating}/5` }, { label: "Draft", value: appraisals.filter((a: any) => (a as any).status === "draft").length }, { label: "Completed", value: appraisals.filter((a: any) => (a as any).status === "done").length }].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>New Appraisal</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMut.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Employee</Label>
                <Select onValueChange={(v) => setValue("employee_id", v)}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
                </Select>
                {errors.employee_id && <p className="text-sm text-destructive">{errors.employee_id.message}</p>}
              </div>
              <div className="space-y-2"><Label>Rating (1-5)</Label><Input type="number" min="1" max="5" {...register("rating")} />{errors.rating && <p className="text-sm text-destructive">{errors.rating.message}</p>}</div>
            </div>
            <div className="space-y-2"><Label>Strengths</Label><Textarea {...register("strengths")} /></div>
            <div className="space-y-2"><Label>Areas for Improvement</Label><Textarea {...register("improvements")} /></div>
            <div className="space-y-2"><Label>Goals</Label><Textarea {...register("goals")} /></div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMut.isPending}>{createMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {appraisals.length === 0 ? (
        <EmptyState icon={Star} title="No appraisals yet" description="Create performance appraisals for your team." actionLabel="New Appraisal" onAction={() => setIsOpen(true)} />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Date</TableHead><TableHead>Rating</TableHead><TableHead>Status</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {appraisals.map((a: any) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{(a as any).employees?.full_name || "—"}</TableCell>
                  <TableCell>{new Date((a as any).appraisal_date).toLocaleDateString()}</TableCell>
                  <TableCell>{"⭐".repeat((a as any).rating || 0)}</TableCell>
                  <TableCell><Badge className={statusColors[(a as any).status] || ""}>{(a as any).status}</Badge></TableCell>
                  <TableCell>
                    <Select value={(a as any).status} onValueChange={(v) => updateStatusMut.mutate({ id: a.id, status: v })}>
                      <SelectTrigger className="h-7 w-28"><SelectValue /></SelectTrigger>
                      <SelectContent>{["draft","confirmed","done"].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                    </Select>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
