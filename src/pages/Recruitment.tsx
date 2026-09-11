import { useState } from "react";
import { Plus, Loader2, UserPlus, Download, Pencil, Trash2 } from "lucide-react";
import { onApplicantHired } from "@/lib/automations/recruitment-hr";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { exportToCsv } from "@/lib/export-csv";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

const positionSchema = z.object({ title: z.string().min(2), department: z.string().optional(), description: z.string().optional(), requirements: z.string().optional(), employment_type: z.string().default("full_time") });
type PositionForm = z.infer<typeof positionSchema>;

const applicantSchema = z.object({ name: z.string().min(2), email: z.string().email().optional().or(z.literal("")), phone: z.string().optional(), job_position_id: z.string().optional(), source: z.string().optional(), notes: z.string().optional() });
type ApplicantForm = z.infer<typeof applicantSchema>;

const stageColors: Record<string, string> = { new: "bg-info/10 text-info", screening: "bg-warning/10 text-warning-emphasis", interview: "bg-primary/10 text-primary", offer: "bg-success/10 text-success", hired: "bg-success/10 text-success", rejected: "bg-destructive/10 text-destructive" };

export default function Recruitment() {
  const [posOpen, setPosOpen] = useState(false);
  const [appOpen, setAppOpen] = useState(false);
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const posForm = useForm<PositionForm>({ resolver: zodResolver(positionSchema) });
  const appForm = useForm<ApplicantForm>({ resolver: zodResolver(applicantSchema) });

  const { data: positions = [], isLoading: posLoading } = useQuery({
    queryKey: ["job_positions"],
    queryFn: async () => { const { data } = await supabase.from("job_positions").select("*").order("created_at", { ascending: false }); return data || []; },
    enabled: !!tenant,
  });

  const { data: applicants = [], isLoading: appLoading } = useQuery({
    queryKey: ["applicants"],
    queryFn: async () => { const { data } = await supabase.from("applicants").select("*, job_positions(title)").order("created_at", { ascending: false }); return data || []; },
    enabled: !!tenant,
  });

  const createPosMut = useMutation({
    mutationFn: async (d: PositionForm) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("job_positions", { tenant_id: tenant.id, title: d.title, department: d.department || null, description: d.description || null, requirements: d.requirements || null, employment_type: d.employment_type, created_by: user?.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["job_positions"] }); setPosOpen(false); posForm.reset(); toast.success("Position created"); },
    onError: (e) => toast.error(e.message),
  });

  const createAppMut = useMutation({
    mutationFn: async (d: ApplicantForm) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("applicants", { tenant_id: tenant.id, name: d.name, email: d.email || null, phone: d.phone || null, job_position_id: d.job_position_id || null, source: d.source || null, notes: d.notes || null, created_by: user?.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["applicants"] }); setAppOpen(false); appForm.reset(); toast.success("Applicant added"); },
    onError: (e) => toast.error(e.message),
  });

  const updateStageMut = useMutation({
    mutationFn: async ({ id, stage }: { id: string; stage: string }) => {
      await updateMutation("applicants", id, { stage });
      return { id, stage };
    },
    onSuccess: async (result) => {
      qc.invalidateQueries({ queryKey: ["applicants"] });
      toast.success("Stage updated");

      // Recruitment → HR: auto-create employee when hired
      if (result.stage === "hired" && tenant && user) {
        const applicant = applicants.find((a: any) => a.id === result.id);
        if (applicant) {
          await onApplicantHired(tenant.id, user.id, {
            id: applicant.id,
            name: applicant.name,
            email: applicant.email,
            phone: applicant.phone,
            job_position_id: applicant.job_position_id,
          });
          qc.invalidateQueries({ queryKey: ["employees"] });
        }
      }
    },
    onError: (e) => toast.error(e.message),
  });

  const isLoading = posLoading || appLoading;
  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div><h1 className="text-2xl font-bold">Recruitment</h1><p className="text-muted-foreground text-sm mt-1">Track job positions & candidates</p></div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setPosOpen(true)}><Plus className="h-4 w-4 mr-1" /> New Position</Button>
          <Button size="sm" onClick={() => setAppOpen(true)}><Plus className="h-4 w-4 mr-1" /> Add Applicant</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[{ label: "Open Positions", value: positions.filter((p: any) => p.is_published).length }, { label: "Total Applicants", value: applicants.length }, { label: "In Interview", value: applicants.filter((a: any) => a.stage === "interview").length }, { label: "Hired", value: applicants.filter((a: any) => a.stage === "hired").length }].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      {/* Position Dialog */}
      <Dialog open={posOpen} onOpenChange={setPosOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Job Position</DialogTitle></DialogHeader>
          <form onSubmit={posForm.handleSubmit((d) => createPosMut.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Title</Label><Input {...posForm.register("title")} /></div>
              <div className="space-y-2"><Label>Department</Label><Input {...posForm.register("department")} /></div>
            </div>
            <div className="space-y-2"><Label>Description</Label><Textarea {...posForm.register("description")} /></div>
            <div className="space-y-2"><Label>Requirements</Label><Textarea {...posForm.register("requirements")} /></div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setPosOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createPosMut.isPending}>{createPosMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Applicant Dialog */}
      <Dialog open={appOpen} onOpenChange={setAppOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Applicant</DialogTitle></DialogHeader>
          <form onSubmit={appForm.handleSubmit((d) => createAppMut.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Name</Label><Input {...appForm.register("name")} /></div>
              <div className="space-y-2"><Label>Email</Label><Input type="email" {...appForm.register("email")} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Phone</Label><Input {...appForm.register("phone")} /></div>
              <div className="space-y-2">
                <Label>Position</Label>
                <Select onValueChange={(v) => appForm.setValue("job_position_id", v)}>
                  <SelectTrigger><SelectValue placeholder="Select position" /></SelectTrigger>
                  <SelectContent>{positions.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2"><Label>Source</Label><Input placeholder="LinkedIn, Referral..." {...appForm.register("source")} /></div>
            <div className="space-y-2"><Label>Notes</Label><Textarea {...appForm.register("notes")} /></div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setAppOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createAppMut.isPending}>{createAppMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Add</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Tabs defaultValue="applicants">
        <TabsList><TabsTrigger value="applicants">Applicants</TabsTrigger><TabsTrigger value="positions">Positions</TabsTrigger></TabsList>
        <TabsContent value="applicants">
          {applicants.length === 0 ? <EmptyState icon={UserPlus} title="No applicants yet" description="Add candidates to track them through the pipeline." actionLabel="Add Applicant" onAction={() => setAppOpen(true)} /> : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Position</TableHead><TableHead className="hidden sm:table-cell">Source</TableHead><TableHead>Stage</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
                <TableBody>
                  {applicants.map((a: any) => (
                    <TableRow key={a.id}>
                      <TableCell className="font-medium">{a.name}</TableCell>
                      <TableCell>{(a as any).job_positions?.title || "—"}</TableCell>
                      <TableCell className="hidden sm:table-cell">{a.source || "—"}</TableCell>
                      <TableCell><Badge className={stageColors[a.stage] || ""}>{a.stage}</Badge></TableCell>
                      <TableCell>
                        <Select value={a.stage} onValueChange={(v) => updateStageMut.mutate({ id: a.id, stage: v })}>
                          <SelectTrigger className="h-7 w-28"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {["new","screening","interview","offer","hired","rejected"].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>
        <TabsContent value="positions">
          {positions.length === 0 ? <EmptyState icon={UserPlus} title="No positions yet" description="Create job positions to start recruiting." actionLabel="New Position" onAction={() => setPosOpen(true)} /> : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Title</TableHead><TableHead>Department</TableHead><TableHead>Type</TableHead><TableHead>Published</TableHead><TableHead>Applicants</TableHead></TableRow></TableHeader>
                <TableBody>
                  {positions.map((p: any) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-medium">{p.title}</TableCell>
                      <TableCell>{p.department || "—"}</TableCell>
                      <TableCell><Badge variant="outline">{p.employment_type.replace("_", " ")}</Badge></TableCell>
                      <TableCell><Badge variant={p.is_published ? "secondary" : "outline"}>{p.is_published ? "Yes" : "No"}</Badge></TableCell>
                      <TableCell>{applicants.filter((a: any) => a.job_position_id === p.id).length}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
