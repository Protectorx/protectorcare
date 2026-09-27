import { useState } from "react";
import { Plus, Loader2, Award, Download, Users, ArrowRight } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { exportToCsv } from "@/lib/export-csv";
import { onReferralSubmitted } from "@/lib/automations/referrals-recruitment";
import { ModuleHeader } from "@/components/ModuleHeader";
import { format, parseISO } from "date-fns";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

const schema = z.object({
  candidate_name: z.string().min(2),
  candidate_email: z.string().email().optional().or(z.literal("")),
  candidate_phone: z.string().optional(),
  job_position_id: z.string().optional(),
  referred_by: z.string().optional(),
  notes: z.string().optional(),
});
type Form = z.infer<typeof schema>;

const statusColors: Record<string, string> = {
  pending: "bg-warning/10 text-warning-emphasis",
  contacted: "bg-primary/10 text-primary",
  hired: "bg-success/10 text-success",
  rejected: "bg-destructive/10 text-destructive",
};

export default function Referrals() {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("recruitment");
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema) });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => { const { data, error } = await supabase.from("employees").select("id, full_name").is("deleted_at", null).order("full_name");
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: positions = [] } = useQuery({
    queryKey: ["job_positions"],
    queryFn: async () => { const { data, error } = await supabase.from("job_positions").select("id, title").order("title");
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  const { data: referrals = [], isLoading } = useQuery({
    queryKey: ["referrals"],
    queryFn: async () => { const { data, error } = await supabase.from("referrals").select("*, employees(full_name), job_positions(title)").order("created_at", { ascending: false });
    if (error) throw error; return data || []; },
    enabled: !!tenant,
  });

  // Portal referrals (from workers & families)
  const { data: portalReferrals = [], isLoading: portalLoading } = useQuery({
    queryKey: ["portal_referrals"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("worker_referrals")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const createMut = useMutation({
    mutationFn: async (d: Form) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("referrals", { tenant_id: tenant.id, candidate_name: d.candidate_name, candidate_email: d.candidate_email || null, candidate_phone: d.candidate_phone || null, job_position_id: d.job_position_id || null, referred_by: d.referred_by || null, notes: d.notes || null });
      return d;
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ["referrals"] });
      setIsOpen(false);
      reset();
      toast.success("Referral created");
      if (tenant) {
        onReferralSubmitted(tenant.id, "", {
          candidateName: d.candidate_name,
          candidateEmail: d.candidate_email || undefined,
          candidatePhone: d.candidate_phone || undefined,
          jobPositionId: d.job_position_id || undefined,
          referrerName: employees.find((e: any) => e.id === d.referred_by)?.full_name || "Unknown",
          notes: d.notes || undefined,
        });
      }
    },
    onError: (e) => toast.error(e.message),
  });

  const updateStatusMut = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await updateMutation("referrals", id, { status });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["referrals"] }); toast.success("Updated"); },
    onError: (e) => toast.error(e.message),
  });

  const updatePortalStatusMut = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await updateMutation("worker_referrals", id, { status });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["portal_referrals"] }); toast.success("Status updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const moveToRecruitmentMut = useMutation({
    mutationFn: async (ref: any) => {
      if (!tenant) throw new Error("No tenant");
      await onReferralSubmitted(tenant.id, "", {
        candidateName: ref.name,
        candidatePhone: ref.phone || ref.contact || undefined,
        referrerName: ref.source === "family" ? "Family Portal" : "Worker Portal",
        // Preserve the real submitter identity — previously dropped, losing
        // referral attribution when a portal referral was promoted.
        notes: [ref.notes, ref.care_type ? `Care type: ${ref.care_type}` : "", ref.address ? `Address: ${ref.address}` : "", ref.submitted_by ? `Referred by (portal user id): ${ref.submitted_by}` : ""].filter(Boolean).join(" | "),
      });
      await updateMutation("worker_referrals", ref.id, { status: "in_progress" });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portal_referrals"] });
      qc.invalidateQueries({ queryKey: ["referrals"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const totalPortalPending = portalReferrals.filter((r: any) => r.status === "pending").length;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="referrals"
        title="Referrals"
        description="Employee referral program & portal referrals"
        actions={<Button size="sm" onClick={() => { reset(); setIsOpen(true); }}><Plus className="h-4 w-4 mr-1" /> New Referral</Button>}
      />

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: "Recruitment", value: referrals.length },
          { label: "Portal Referrals", value: portalReferrals.length },
          { label: "Pending Action", value: totalPortalPending },
          { label: "Hired", value: referrals.filter((r: any) => (r as any).status === "hired").length },
          { label: "Positions", value: positions.length },
        ].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Referral</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMut.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Candidate Name</Label><Input {...register("candidate_name")} />{errors.candidate_name && <p className="text-sm text-destructive">{errors.candidate_name.message}</p>}</div>
              <div className="space-y-2"><Label>Email</Label><Input type="email" {...register("candidate_email")} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Phone</Label><Input {...register("candidate_phone")} /></div>
              <div className="space-y-2">
                <Label>Position</Label>
                <Select onValueChange={(v) => setValue("job_position_id", v)}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>{positions.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Referred By</Label>
              <Select onValueChange={(v) => setValue("referred_by", v)}>
                <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2"><Label>Notes</Label><Textarea {...register("notes")} /></div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMut.isPending}>{createMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Submit</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="recruitment" className="gap-1.5">
            <Award className="h-3.5 w-3.5" /> Recruitment Referrals
          </TabsTrigger>
          <TabsTrigger value="portal" className="gap-1.5">
            <Users className="h-3.5 w-3.5" /> Portal Referrals
            {totalPortalPending > 0 && (
              <Badge variant="destructive" className="ml-1 text-[10px] px-1.5 py-0">{totalPortalPending}</Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* Recruitment Referrals */}
        <TabsContent value="recruitment">
          {referrals.length === 0 ? (
            <EmptyState icon={Award} title="No referrals yet" description="Encourage employees to refer candidates." actionLabel="New Referral" onAction={() => setIsOpen(true)} />
          ) : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Candidate</TableHead><TableHead>Position</TableHead><TableHead className="hidden sm:table-cell">Referred By</TableHead><TableHead>Status</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
                <TableBody>
                  {referrals.map((r: any) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{(r as any).candidate_name}</TableCell>
                      <TableCell>{(r as any).job_positions?.title || "—"}</TableCell>
                      <TableCell className="hidden sm:table-cell">{(r as any).employees?.full_name || "—"}</TableCell>
                      <TableCell><Badge className={statusColors[(r as any).status] || ""}>{(r as any).status}</Badge></TableCell>
                      <TableCell>
                        <Select value={(r as any).status} onValueChange={(v) => updateStatusMut.mutate({ id: r.id, status: v })}>
                          <SelectTrigger className="h-7 w-28"><SelectValue /></SelectTrigger>
                          <SelectContent>{["pending","contacted","hired","rejected"].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                        </Select>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>

        {/* Portal Referrals (Worker + Family) */}
        <TabsContent value="portal">
          {portalLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
          ) : portalReferrals.length === 0 ? (
            <EmptyState icon={Users} title="No portal referrals" description="Referrals from workers and families will appear here." />
          ) : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Address</TableHead>
                    <TableHead>Care Type</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {portalReferrals.map((r: any) => (
                    <TableRow key={r.id} className={r.status === "pending" ? "bg-warning/5" : ""}>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px] capitalize">{r.source || "worker"}</Badge>
                      </TableCell>
                      <TableCell className="capitalize text-sm">{r.referral_type === "worker" ? "New Worker" : "New Client"}</TableCell>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="text-sm">{r.phone || r.contact || "—"}</TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-[150px] truncate">{r.address || "—"}</TableCell>
                      <TableCell>
                        <Badge variant="secondary" className="capitalize text-[10px]">{(r.care_type || "").replace("_", " ") || "—"}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-[150px] truncate">{r.notes || "—"}</TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {r.created_at ? format(parseISO(r.created_at), "dd MMM yyyy") : "—"}
                      </TableCell>
                      <TableCell><Badge className={statusColors[r.status] || ""}>{r.status}</Badge></TableCell>
                      <TableCell className="flex items-center gap-1">
                        <Select value={r.status} onValueChange={(v) => updatePortalStatusMut.mutate({ id: r.id, status: v })}>
                          <SelectTrigger className="h-7 w-28"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {["pending","contacted","in_progress","completed","rejected"].map(s => (
                              <SelectItem key={s} value={s} className="capitalize">{s.replace("_", " ")}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {r.referral_type === "worker" && r.status === "pending" && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs gap-1 whitespace-nowrap"
                            disabled={moveToRecruitmentMut.isPending}
                            onClick={() => moveToRecruitmentMut.mutate(r)}
                          >
                            <ArrowRight className="h-3 w-3" /> To Recruitment
                          </Button>
                        )}
                      </TableCell>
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
