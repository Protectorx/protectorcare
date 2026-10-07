// Recruitment — a tenant's own job positions and applicants. Only the tenant's company admins and
// managers (and platform admins) publish, edit and delete positions (recruitment_save_position /
// recruitment_delete_position; RLS refuses direct writes) and see applicants (candidate PII).
// Published, open positions appear live on the public careers page — the link is shown here.
import { useState } from "react";
import { Link } from "react-router-dom";
import { Plus, Loader2, UserPlus, Pencil, Trash2, ExternalLink, Globe } from "lucide-react";
import { onApplicantHired, type HireResult } from "@/lib/automations/recruitment-hr";
import { WorkerMobileInviteButton } from "@/components/employees/WorkerMobileInviteButton";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { EmptyState } from "@/components/EmptyState";
import { QueryError } from "@/components/QueryError";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";
import {
  EMPLOYMENT_TYPES, careersPath, employmentTypeLabel, formatCareerDate, isListedPublicly, recruitmentError,
} from "@/lib/careers";

interface Position {
  id: string; title: string; department: string | null; description: string | null; requirements: string | null;
  employment_type: string; location: string | null; closes_at: string | null; is_published: boolean; status: string;
  published_at: string | null; deleted_at: string | null; created_at: string;
}

const positionSchema = z.object({
  title: z.string().trim().min(2, "At least 2 characters").max(200),
  department: z.string().max(120).optional(),
  location: z.string().max(120).optional(),
  employment_type: z.enum(EMPLOYMENT_TYPES),
  description: z.string().max(20000).optional(),
  requirements: z.string().max(10000).optional(),
  closes_at: z.string().optional(),
  is_published: z.boolean(),
  status: z.enum(["open", "closed"]),
}).refine((d) => !d.is_published || (d.description ?? "").trim().length >= 20, {
  path: ["description"], message: "Add a description (at least 20 characters) before publishing.",
});
type PositionForm = z.infer<typeof positionSchema>;

const applicantSchema = z.object({ name: z.string().min(2), email: z.string().email().optional().or(z.literal("")), phone: z.string().optional(), job_position_id: z.string().optional(), source: z.string().optional(), notes: z.string().optional() });
type ApplicantForm = z.infer<typeof applicantSchema>;

const stageColors: Record<string, string> = { new: "bg-info/10 text-info", screening: "bg-warning/10 text-warning-emphasis", interview: "bg-primary/10 text-primary", offer: "bg-success/10 text-success", hired: "bg-success/10 text-success", rejected: "bg-destructive/10 text-destructive" };

const EMPTY_POSITION: PositionForm = { title: "", department: "", location: "", employment_type: "full_time", description: "", requirements: "", closes_at: "", is_published: false, status: "open" };

export default function Recruitment() {
  const [editing, setEditing] = useState<Position | "new" | null>(null);
  const [deleting, setDeleting] = useState<Position | null>(null);
  const [appOpen, setAppOpen] = useState(false);
  const { tenant, user, hasRole, isReadOnly } = useAuth();
  const canManage = !isReadOnly && (hasRole("company_admin") || hasRole("manager") || hasRole("platform_admin"));
  const qc = useQueryClient();
  const appForm = useForm<ApplicantForm>({ resolver: zodResolver(applicantSchema) });

  const positionsQ = useQuery({
    queryKey: ["job_positions", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("job_positions").select("*").is("deleted_at", null).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as Position[];
    },
    enabled: !!tenant,
  });

  const applicantsQ = useQuery({
    queryKey: ["applicants", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("applicants").select("*, job_positions(title)").order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant && canManage,
  });
  const positions = positionsQ.data ?? [];
  const applicants = applicantsQ.data ?? [];

  const createAppMut = useMutation({
    mutationFn: async (d: ApplicantForm) => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("applicants", { tenant_id: tenant.id, name: d.name, email: d.email || null, phone: d.phone || null, job_position_id: d.job_position_id || null, source: d.source || null, notes: d.notes || null, created_by: user?.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["applicants"] }); setAppOpen(false); appForm.reset(); toast.success("Applicant added"); },
    onError: (e: Error) => toast.error(recruitmentError(e.message)),
  });

  const deleteMut = useMutation({
    mutationFn: async (p: Position) => {
      const { data, error } = await dbRpc<{ ok: boolean; applicants_kept: number }>("recruitment_delete_position", { _id: p.id });
      if (error) throw new Error(error.message);
      return data!;
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["job_positions"] });
      setDeleting(null);
      toast.success(r.applicants_kept > 0 ? `Position deleted — it's off the careers page. Its ${r.applicants_kept} applicant${r.applicants_kept === 1 ? "" : "s"} stay in the pipeline.` : "Position deleted — it's off the careers page.");
    },
    onError: (e: Error) => toast.error(recruitmentError(e.message)),
  });

  const [hired, setHired] = useState<HireResult | null>(null);
  const updateStageMut = useMutation({
    mutationFn: async ({ id, stage }: { id: string; stage: string }) => {
      // Hiring runs on the server in one step: stage, employee record, link — then the app invite.
      if (stage === "hired") {
        if (!tenant || !user) throw new Error("Not signed in");
        return { id, stage, hire: await onApplicantHired(tenant.id, user.id, { id }) };
      }
      await updateMutation("applicants", id, { stage });
      return { id, stage, hire: null };
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["applicants"] });
      if (result.hire) {
        qc.invalidateQueries({ queryKey: ["employees"] });
        setHired(result.hire);
      } else {
        toast.success("Stage updated");
      }
    },
    onError: (e: Error) => toast.error(recruitmentError(e.message)),
  });

  if (positionsQ.isLoading || (canManage && applicantsQ.isLoading)) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const publicPath = tenant ? careersPath({ slug: tenant.slug, is_platform: !!tenant.is_platform }) : "/jobs/listings";
  const listed = positions.filter((p) => isListedPublicly(p));

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="recruitment"
        title="Recruitment"
        description="Your job positions, your public careers listing and your candidates"
        actions={canManage ? <>
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4 mr-1" /> New Position</Button>
          <Button size="sm" onClick={() => setAppOpen(true)}><Plus className="h-4 w-4 mr-1" /> Add Applicant</Button>
        </> : undefined}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[{ label: "On the careers page", value: listed.length }, { label: "Total Applicants", value: applicants.length }, { label: "In Interview", value: applicants.filter((a: any) => a.stage === "interview").length }, { label: "Hired", value: applicants.filter((a: any) => a.stage === "hired").length }].map(k => (
          <Card key={k.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{k.label}</p><p className="text-2xl font-bold mt-1">{k.value}</p></CardContent></Card>
        ))}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-2 pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 text-sm">
            <Globe className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <p>Published, open positions appear on your public careers page{listed.length === 0 ? " — none are listed right now" : ""}. Applications from it arrive below as applicants with source “Careers page”, and your admins and managers are notified.</p>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0"><Link to={publicPath} target="_blank" rel="noreferrer">Open careers page <ExternalLink className="ml-1 h-3.5 w-3.5" /></Link></Button>
        </CardContent>
      </Card>

      {editing && <PositionDialog position={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>It comes off the careers page immediately and can't be edited again. Applicants who applied for it stay in your pipeline with the role recorded.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={deleteMut.isPending} onClick={(e) => { e.preventDefault(); if (deleting) deleteMut.mutate(deleting); }}>
              {deleteMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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
                  <SelectContent>{positions.map((p) => <SelectItem key={p.id} value={p.id}>{p.title}</SelectItem>)}</SelectContent>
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

      <Dialog open={!!hired} onOpenChange={(o) => { if (!o) setHired(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{hired?.full_name} is hired</DialogTitle></DialogHeader>
          {hired && (
            <div className="space-y-3 text-sm">
              <p>{hired.created ? "An employee record was created." : "They were already on staff, so the applicant was linked to their existing employee record."}
                {hired.has_login ? " Their existing login is linked." : ""}</p>
              <p>Next: send the worker app invite. They set up their PIN, confirm their details, add bank, super and their tax file number declaration, and their onboarding comes back to you in Onboarding approvals.</p>
              <div className="flex flex-wrap gap-2">
                {hired.email ? <WorkerMobileInviteButton employeeId={hired.employee_id} employeeEmail={hired.email} size="default" />
                  : <p className="text-destructive">No email on the applicant — add one to the employee record before sending the invite.</p>}
                <Button variant="outline" asChild><Link to="/hr/onboarding-approvals">Onboarding approvals</Link></Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Tabs defaultValue={canManage ? "applicants" : "positions"}>
        <TabsList>
          {canManage && <TabsTrigger value="applicants">Applicants</TabsTrigger>}
          <TabsTrigger value="positions">Positions</TabsTrigger>
        </TabsList>
        {canManage && (
          <TabsContent value="applicants">
            {applicantsQ.error ? <QueryError what="applicants" error={applicantsQ.error} onRetry={() => applicantsQ.refetch()} />
            : applicants.length === 0 ? <EmptyState icon={UserPlus} title="No applicants yet" description="Applications from your careers page and candidates you add appear here." actionLabel="Add Applicant" onAction={() => setAppOpen(true)} /> : (
              <Card className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Position</TableHead><TableHead className="hidden sm:table-cell">Source</TableHead><TableHead>Stage</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {applicants.map((a: any) => (
                      <TableRow key={a.id}>
                        <TableCell className="font-medium">{a.name}{a.email && <div className="text-xs text-muted-foreground">{a.email}</div>}</TableCell>
                        <TableCell>{a.job_positions?.title || "—"}</TableCell>
                        <TableCell className="hidden sm:table-cell">{a.source || "—"}</TableCell>
                        <TableCell><Badge className={stageColors[a.stage] || ""}>{a.stage}</Badge></TableCell>
                        <TableCell className="flex items-center gap-2">
                          <Select value={a.stage} onValueChange={(v) => updateStageMut.mutate({ id: a.id, stage: v })}>
                            <SelectTrigger className="h-7 w-28"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {["new","screening","interview","offer","hired","rejected"].map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          {a.stage === "hired" && a.employee_id && (
                            <WorkerMobileInviteButton employeeId={a.employee_id} employeeEmail={a.email ?? null} />
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            )}
          </TabsContent>
        )}
        <TabsContent value="positions">
          {positionsQ.error ? <QueryError what="job positions" error={positionsQ.error} onRetry={() => positionsQ.refetch()} />
          : positions.length === 0 ? <EmptyState icon={UserPlus} title="No positions yet" description="Create a position and publish it to list it on your careers page." actionLabel={canManage ? "New Position" : undefined} onAction={canManage ? () => setEditing("new") : undefined} /> : (
            <Card className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Title</TableHead><TableHead className="hidden md:table-cell">Department</TableHead><TableHead>Type</TableHead><TableHead>Careers page</TableHead>{canManage && <TableHead>Applicants</TableHead>}{canManage && <TableHead className="text-right">Actions</TableHead>}</TableRow></TableHeader>
                <TableBody>
                  {positions.map((p) => {
                    const onPage = isListedPublicly(p);
                    const why = !p.is_published ? "Draft" : p.status === "closed" ? "Closed" : !onPage ? "Closing date passed" : "Listed";
                    return (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium">{p.title}{p.location && <div className="text-xs text-muted-foreground">{p.location}</div>}</TableCell>
                        <TableCell className="hidden md:table-cell">{p.department || "—"}</TableCell>
                        <TableCell><Badge variant="outline">{employmentTypeLabel(p.employment_type)}</Badge></TableCell>
                        <TableCell>
                          <Badge variant={onPage ? "secondary" : "outline"}>{why}</Badge>
                          {p.closes_at && <div className="text-xs text-muted-foreground">Closes {formatCareerDate(p.closes_at)}</div>}
                        </TableCell>
                        {canManage && <TableCell>{applicants.filter((a: any) => a.job_position_id === p.id).length}</TableCell>}
                        {canManage && (
                          <TableCell className="text-right whitespace-nowrap">
                            <Button size="icon" variant="ghost" aria-label={`Edit ${p.title}`} onClick={() => setEditing(p)}><Pencil className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" aria-label={`Delete ${p.title}`} onClick={() => setDeleting(p)}><Trash2 className="h-4 w-4" /></Button>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function PositionDialog({ position, onClose }: { position: Position | null; onClose: () => void }) {
  const qc = useQueryClient();
  const form = useForm<PositionForm>({
    resolver: zodResolver(positionSchema),
    defaultValues: position ? {
      title: position.title, department: position.department ?? "", location: position.location ?? "",
      employment_type: (EMPLOYMENT_TYPES as readonly string[]).includes(position.employment_type) ? position.employment_type as PositionForm["employment_type"] : "full_time",
      description: position.description ?? "", requirements: position.requirements ?? "", closes_at: position.closes_at ?? "",
      is_published: position.is_published, status: position.status === "closed" ? "closed" : "open",
    } : EMPTY_POSITION,
  });
  const save = useMutation({
    mutationFn: async (d: PositionForm) => {
      const { data, error } = await dbRpc<Position>("recruitment_save_position", {
        _id: position?.id ?? null, _title: d.title, _department: d.department || null, _description: d.description || null,
        _requirements: d.requirements || null, _employment_type: d.employment_type, _location: d.location || null,
        _closes_at: d.closes_at || null, _is_published: d.is_published, _status: d.status,
      });
      if (error) throw new Error(error.message);
      return data!;
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ["job_positions"] });
      toast.success(isListedPublicly(p) ? "Saved — it's on your careers page now." : p.is_published ? "Saved — published, but not listed (closed or past its closing date)." : "Saved as a draft — not on the careers page.");
      onClose();
    },
    onError: (e: Error) => toast.error(recruitmentError(e.message)),
  });
  const errs = form.formState.errors;
  const published = form.watch("is_published");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{position ? "Edit position" : "New position"}</DialogTitle>
          <DialogDescription>Published, open positions are listed on your public careers page.</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit((d) => save.mutate(d))} className="space-y-4">
          <div className="space-y-2"><Label htmlFor="pos-title">Title *</Label><Input id="pos-title" {...form.register("title")} />{errs.title && <p className="text-xs text-destructive">{errs.title.message}</p>}</div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><Label htmlFor="pos-dept">Department</Label><Input id="pos-dept" {...form.register("department")} /></div>
            <div className="space-y-2"><Label htmlFor="pos-loc">Location</Label><Input id="pos-loc" placeholder="e.g. Parramatta / Remote" {...form.register("location")} /></div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Employment type</Label>
              <Select value={form.watch("employment_type")} onValueChange={(v) => form.setValue("employment_type", v as PositionForm["employment_type"])}>
                <SelectTrigger aria-label="Employment type"><SelectValue /></SelectTrigger>
                <SelectContent>{EMPLOYMENT_TYPES.map((t) => <SelectItem key={t} value={t}>{employmentTypeLabel(t)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2"><Label htmlFor="pos-closes">Applications close</Label><Input id="pos-closes" type="date" {...form.register("closes_at")} /></div>
          </div>
          <div className="space-y-2"><Label htmlFor="pos-desc">Description{published ? " *" : ""}</Label><Textarea id="pos-desc" rows={5} {...form.register("description")} />{errs.description && <p className="text-xs text-destructive">{errs.description.message}</p>}</div>
          <div className="space-y-2"><Label htmlFor="pos-req">Requirements</Label><Textarea id="pos-req" rows={3} {...form.register("requirements")} /></div>
          <div className="flex flex-wrap items-center gap-6 rounded-md border border-border p-3">
            <label className="flex items-center gap-2 text-sm"><Switch checked={published} onCheckedChange={(v) => form.setValue("is_published", v, { shouldValidate: form.formState.isSubmitted })} aria-label="Published" /> Published</label>
            <label className="flex items-center gap-2 text-sm"><Switch checked={form.watch("status") === "open"} onCheckedChange={(v) => form.setValue("status", v ? "open" : "closed")} aria-label="Open for applications" /> Open for applications</label>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{position ? "Save" : "Create"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
