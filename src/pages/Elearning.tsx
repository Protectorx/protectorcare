import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { insertMutation } from "@/lib/migrate-mutation";
import { StubBanner } from "@/components/StubBanner";
import {
  GraduationCap, Plus, Users, BookOpen, CheckCircle2,
  Clock, Award, Send, ChevronRight, Loader2, Shield,
} from "lucide-react";
import { dbUntyped } from "@/integrations/supabase/db";

const CARE_CATEGORIES = [
  "Manual Handling & Moving",
  "Infection Control",
  "Medication Management",
  "NDIS Practice Standards",
  "Restrictive Practices",
  "Mental Health First Aid",
  "Behaviour Support",
  "Food Safety & Nutrition",
  "Fire Safety & Evacuation",
  "First Aid Refresher",
  "Cultural Competency",
  "Safeguarding & Abuse Prevention",
  "Documentation & Progress Notes",
  "End of Life Care",
  "Positive Behaviour Support",
];

const STATUS_CONFIG: Record<string, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  draft:     { label: "Draft",     variant: "secondary" },
  published: { label: "Published", variant: "default" },
  archived:  { label: "Archived",  variant: "outline" },
};

export default function Elearning() {
  const { tenantId, roles } = useAuth();
  const qc = useQueryClient();
  const isAdmin = roles.some(r => ["platform_admin", "company_admin", "manager"].includes(r));

  const [courseOpen, setCourseOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [selectedCourse, setSelectedCourse] = useState<any>(null);
  const [form, setForm] = useState({
    title: "", description: "", category: CARE_CATEGORIES[0],
    duration_hours: "1", pass_mark: "80", is_mandatory: true,
  });

  const { data: courses = [], isLoading } = useQuery({
    queryKey: ["courses", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped.from("courses").select("*")
        .is("deleted_at", null).order("created_at", { ascending: false });
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const { data: enrollments = [] } = useQuery({
    queryKey: ["course_enrollments", tenantId],
    queryFn: async () => {
      const { data } = await dbUntyped.from("enrollments")
        .select("*, profiles(full_name), courses(title)").order("enrolled_at", { ascending: false }).limit(100);
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const { data: workers = [] } = useQuery({
    queryKey: ["workers_for_invite", tenantId],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, full_name")
        .eq("tenant_id", tenantId!).not("full_name", "is", null);
      return data ?? [];
    },
    enabled: !!tenantId && inviteOpen,
  });

  const createCourse = useMutation({
    mutationFn: async () => {
      await insertMutation("courses", {
        ...form, tenant_id: tenantId!,
        duration_hours: parseFloat(form.duration_hours),
        pass_mark: parseInt(form.pass_mark),
        is_mandatory: form.is_mandatory,
        status: "draft",
        enrollment_count: 0,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["courses"] });
      setCourseOpen(false);
      setForm({ title: "", description: "", category: CARE_CATEGORIES[0], duration_hours: "1", pass_mark: "80", is_mandatory: true });
      toast.success("Course created. Set it to Published when ready to assign.");
    },
  });

  const publishCourse = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped.from("courses").update({ status: "published" }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["courses"] }); toast.success("Course published — workers can now be enrolled"); },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const inviteWorkers = useMutation({
    mutationFn: async ({ courseId, workerIds }: { courseId: string; workerIds: string[] }) => {
      const rows = workerIds.map(uid => ({
        course_id: courseId, user_id: uid, tenant_id: tenantId!,
        status: "not_started", progress: 0,
      }));
      const { error } = await dbUntyped.from("enrollments").upsert(rows, { onConflict: "course_id,user_id" });
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["course_enrollments"] }); setInviteOpen(false); toast.success("Workers invited to complete course"); },
    onError: (e: any) => toast.error(e?.message ?? "Failed to invite workers"),
  });

  // Completion path: a manager records a worker's training as done (attestation-based — the
  // standard model for compliance training whose content is delivered off-platform). This makes
  // the Completions / Avg-progress KPIs real instead of frozen at "assigned".
  const setEnrollmentStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "not_started" | "in_progress" | "completed" }) => {
      const patch: Record<string, unknown> =
        status === "completed"
          ? { status, progress: 100, completed_at: new Date().toISOString() }
          : status === "in_progress"
            ? { status, progress: 50, completed_at: null }
            : { status, progress: 0, completed_at: null };
      const { error } = await dbUntyped.from("enrollments").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["course_enrollments"] }); toast.success("Training record updated"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't update the record"),
  });

  const [selectedWorkers, setSelectedWorkers] = useState<string[]>([]);
  const toggleWorker = (id: string) =>
    setSelectedWorkers(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const published = courses.filter((c: any) => c.status === "published");
  const mandatory  = courses.filter((c: any) => c.is_mandatory);
  const completed  = enrollments.filter((e: any) => e.status === "completed");
  const avgCompletion = enrollments.length
    ? Math.round(enrollments.reduce((s: number, e: any) => s + (e.progress ?? 0), 0) / enrollments.length)
    : 0;

  return (
    <div className="space-y-6">
      <StubBanner title="Attestation-based training" message="Create courses, assign workers, and record completions here. Course content is delivered off-platform (documents, in-person, external LMS); an in-app course player is on the roadmap." />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <GraduationCap className="h-6 w-6 text-primary" /> Worker Training
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            Assign compliance courses and track your team's training progress
          </p>
        </div>
        {isAdmin && (
          <Dialog open={courseOpen} onOpenChange={setCourseOpen}>
            <DialogTrigger asChild>
              <Button><Plus className="h-4 w-4 mr-2" />New Course</Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Create Training Course</DialogTitle></DialogHeader>
              <div className="space-y-4 pt-2">
                <Input placeholder="Course title" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} />
                <Textarea placeholder="What will workers learn? (shown on enrolment)" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} rows={3} />
                <Select value={form.category} onValueChange={v => setForm(f => ({ ...f, category: v }))}>
                  <SelectTrigger><SelectValue placeholder="Category" /></SelectTrigger>
                  <SelectContent>
                    {CARE_CATEGORIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-muted-foreground mb-1 block">Duration (hours)</label>
                    <Input type="number" min="0.5" step="0.5" value={form.duration_hours} onChange={e => setForm(f => ({ ...f, duration_hours: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground mb-1 block">Pass mark (%)</label>
                    <Input type="number" min="50" max="100" value={form.pass_mark} onChange={e => setForm(f => ({ ...f, pass_mark: e.target.value }))} />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input type="checkbox" id="mandatory" checked={form.is_mandatory} onChange={e => setForm(f => ({ ...f, is_mandatory: e.target.checked }))} className="h-4 w-4" />
                  <label htmlFor="mandatory" className="text-sm">Mark as mandatory (all workers must complete)</label>
                </div>
                <Button onClick={() => createCourse.mutate()} disabled={!form.title || createCourse.isPending} className="w-full">
                  {createCourse.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  Create Course
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Published Courses</p><p className="text-2xl font-bold mt-1">{published.length}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Mandatory</p><p className="text-2xl font-bold mt-1">{mandatory.length}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Completions</p><p className="text-2xl font-bold mt-1">{completed.length}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-xs text-muted-foreground">Avg Progress</p>
          <p className="text-2xl font-bold mt-1">{avgCompletion}%</p>
          <Progress value={avgCompletion} className="h-1.5 mt-2" />
        </CardContent></Card>
      </div>

      <Tabs defaultValue="courses">
        <TabsList>
          <TabsTrigger value="courses">Courses</TabsTrigger>
          <TabsTrigger value="enrolments">Enrolments</TabsTrigger>
        </TabsList>

        <TabsContent value="courses" className="mt-4">
          {isLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : courses.length === 0 ? (
            <Card className="border-dashed"><CardContent className="py-12 text-center text-muted-foreground">
              <GraduationCap className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No courses yet</p>
              <p className="text-sm mt-1">Create your first training course and assign it to your support workers.</p>
            </CardContent></Card>
          ) : (
            <div className="grid gap-3">
              {courses.map((c: any) => (
                <Card key={c.id} className="hover:shadow-sm transition-shadow">
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-medium">{c.title}</p>
                          <Badge variant={STATUS_CONFIG[c.status]?.variant ?? "secondary"}>
                            {STATUS_CONFIG[c.status]?.label ?? c.status}
                          </Badge>
                          {c.is_mandatory && <Badge variant="outline" className="text-warning-emphasis border-warning"><Shield className="h-3 w-3 mr-1" />Mandatory</Badge>}
                        </div>
                        <p className="text-sm text-muted-foreground mt-0.5">{c.category}</p>
                        {c.description && <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{c.description}</p>}
                        <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1"><Clock className="h-3 w-3" />{c.duration_hours}h</span>
                          <span className="flex items-center gap-1"><Award className="h-3 w-3" />Pass: {c.pass_mark}%</span>
                          <span className="flex items-center gap-1"><Users className="h-3 w-3" />{c.enrollment_count ?? 0} enrolled</span>
                        </div>
                      </div>
                      {isAdmin && (
                        <div className="flex gap-2 shrink-0">
                          {c.status === "draft" && (
                            <Button size="sm" variant="outline" onClick={() => publishCourse.mutate(c.id)}>Publish</Button>
                          )}
                          {c.status === "published" && (
                            <Dialog open={inviteOpen && selectedCourse?.id === c.id} onOpenChange={o => { setInviteOpen(o); if (o) { setSelectedCourse(c); setSelectedWorkers([]); } }}>
                              <DialogTrigger asChild>
                                <Button size="sm"><Send className="h-3 w-3 mr-1.5" />Assign Workers</Button>
                              </DialogTrigger>
                              <DialogContent className="max-w-md">
                                <DialogHeader><DialogTitle>Assign to Workers — {c.title}</DialogTitle></DialogHeader>
                                <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                                  {workers.map((w: any) => (
                                    <label key={w.id} className="flex items-center gap-3 cursor-pointer hover:bg-muted/50 p-2 rounded-md">
                                      <input type="checkbox" checked={selectedWorkers.includes(w.id)} onChange={() => toggleWorker(w.id)} className="h-4 w-4" />
                                      <span className="text-sm">{w.full_name}</span>
                                    </label>
                                  ))}
                                  {workers.length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No workers found</p>}
                                </div>
                                <Button onClick={() => inviteWorkers.mutate({ courseId: c.id, workerIds: selectedWorkers })}
                                  disabled={selectedWorkers.length === 0 || inviteWorkers.isPending} className="w-full mt-2">
                                  {inviteWorkers.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                                  Assign {selectedWorkers.length} Worker{selectedWorkers.length !== 1 ? "s" : ""}
                                </Button>
                              </DialogContent>
                            </Dialog>
                          )}
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="enrolments" className="mt-4">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Worker</TableHead>
                  <TableHead>Course</TableHead>
                  <TableHead>Progress</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Enrolled</TableHead>
                  {isAdmin && <TableHead className="text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {enrollments.length === 0 ? (
                  <TableRow><TableCell colSpan={isAdmin ? 6 : 5} className="text-center py-8 text-muted-foreground">No enrolments yet</TableCell></TableRow>
                ) : enrollments.map((e: any) => (
                  <TableRow key={e.id}>
                    <TableCell className="font-medium">{(e.profiles as any)?.full_name ?? "—"}</TableCell>
                    <TableCell className="text-sm">{e.courses?.title ?? e.course_id}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Progress value={e.progress ?? 0} className="h-1.5 w-20" />
                        <span className="text-xs text-muted-foreground">{e.progress ?? 0}%</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={e.status === "completed" ? "default" : "secondary"}>
                        {e.status === "completed" && <CheckCircle2 className="h-3 w-3 mr-1" />}
                        {e.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{new Date(e.enrolled_at).toLocaleDateString()}</TableCell>
                    {isAdmin && (
                      <TableCell className="text-right">
                        {e.status === "completed" ? (
                          <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={setEnrollmentStatus.isPending}
                            onClick={() => setEnrollmentStatus.mutate({ id: e.id, status: "not_started" })}>
                            Reopen
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={setEnrollmentStatus.isPending}
                            onClick={() => setEnrollmentStatus.mutate({ id: e.id, status: "completed" })}>
                            <CheckCircle2 className="h-3 w-3 mr-1" /> Mark complete
                          </Button>
                        )}
                      </TableCell>
                    )}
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
