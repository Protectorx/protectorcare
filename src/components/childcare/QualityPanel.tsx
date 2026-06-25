import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus, Award, Calendar, AlertCircle, ClipboardCheck } from "lucide-react";
import { toast } from "sonner";
import { qipActionSchema, acecqaAssessmentSchema, isQipActionOverdue } from "@/lib/childcare-schemas";
import { dbUntyped } from "@/integrations/supabase/db";

const RATING_COLOR: Record<string, string> = {
  excellent: "bg-violet-500/15 text-violet-700 border-violet-500/30",
  exceeding: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30",
  meeting: "bg-blue-500/15 text-blue-700 border-blue-500/30",
  working_towards: "bg-amber-500/15 text-amber-700 border-amber-500/30",
  significant_improvement_required: "bg-destructive/15 text-destructive border-destructive/30",
  not_yet_assessed: "bg-muted text-muted-foreground border-border",
};

const RATINGS = [
  "excellent", "exceeding", "meeting", "working_towards", "significant_improvement_required",
] as const;

const STATUS_COLUMNS: Array<{ id: string; label: string }> = [
  { id: "open", label: "Open" },
  { id: "in_progress", label: "In Progress" },
  { id: "complete", label: "Complete" },
  { id: "blocked", label: "Blocked" },
];

export default function QualityPanel({ tenantId, centreId }: { tenantId: string; centreId: string }) {
  const qc = useQueryClient();

  const areasQ = useQuery({
    queryKey: ["nqf_areas", centreId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("childcare_nqf_quality_areas")
        .select("*")
        .eq("centre_id", centreId)
        .order("area_number");
      if (error) throw error;
      return data as any[];
    },
    enabled: !!centreId,
  });

  const qipQ = useQuery({
    queryKey: ["qip_actions", centreId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("childcare_qip_actions")
        .select("*")
        .eq("centre_id", centreId)
        .is("deleted_at", null)
        .order("due_date", { ascending: true });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!centreId,
  });

  const acecqaQ = useQuery({
    queryKey: ["acecqa_assessments", centreId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("childcare_acecqa_assessments")
        .select("*")
        .eq("centre_id", centreId)
        .order("assessed_at", { ascending: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!centreId,
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { error } = await supabase
        .from("childcare_qip_actions")
        .update({ status, completed_at: status === "complete" ? new Date().toISOString() : null })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["qip_actions"] });
      toast.success("Action updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const areas = areasQ.data ?? [];
  const qips = qipQ.data ?? [];
  const acecqa = acecqaQ.data ?? [];
  const qipsByArea = useMemo(() => {
    const m = new Map<number, any[]>();
    for (const q of qips) {
      if (!m.has(q.area_number)) m.set(q.area_number, []);
      m.get(q.area_number)!.push(q);
    }
    return m;
  }, [qips]);

  return (
    <div className="space-y-6">
      {/* NQF Areas grid */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Award className="h-5 w-5" /> NQF Quality Areas</CardTitle>
          <CardDescription>Current ratings across the 7 National Quality Framework areas.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {areas.map((a) => {
              const open = (qipsByArea.get(a.area_number) ?? []).filter(
                (q) => q.status !== "complete" && q.status !== "cancelled",
              ).length;
              return (
                <Card key={a.id} className="border">
                  <CardContent className="p-4 space-y-2">
                    <div className="flex items-start justify-between">
                      <div className="text-xs text-muted-foreground">Area {a.area_number}</div>
                      <Badge variant="outline" className={RATING_COLOR[a.current_rating]}>
                        {a.current_rating.replace(/_/g, " ")}
                      </Badge>
                    </div>
                    <div className="text-sm font-medium leading-tight">{a.area_name}</div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>{open} open action{open === 1 ? "" : "s"}</span>
                      <RatingEditor area={a} />
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* QIP board */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><ClipboardCheck className="h-5 w-5" /> QIP Actions</CardTitle>
            <CardDescription>Quality Improvement Plan — drag-equivalent quick status changes.</CardDescription>
          </div>
          <NewQipActionDialog tenantId={tenantId} centreId={centreId} />
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            {STATUS_COLUMNS.map((col) => {
              const cards = qips.filter((q) => q.status === col.id);
              return (
                <div key={col.id} className="space-y-2">
                  <div className="text-xs font-semibold uppercase text-muted-foreground tracking-wide">
                    {col.label} <span className="ml-1 text-muted-foreground">({cards.length})</span>
                  </div>
                  {cards.length === 0 && (
                    <div className="text-xs text-muted-foreground border border-dashed rounded p-3 text-center">
                      Empty
                    </div>
                  )}
                  {cards.map((q) => {
                    const overdue = isQipActionOverdue(q);
                    return (
                      <Card key={q.id} className="border">
                        <CardContent className="p-3 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="text-sm font-medium">{q.title}</div>
                            <Badge variant="outline" className="shrink-0 text-[10px]">A{q.area_number}</Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <Badge variant={q.priority === "critical" ? "destructive" : "secondary"} className="text-[10px]">
                              {q.priority}
                            </Badge>
                            {q.due_date && (
                              <span className={overdue ? "text-destructive font-medium" : "text-muted-foreground"}>
                                <Calendar className="inline h-3 w-3 mr-0.5" />
                                {q.due_date}
                              </span>
                            )}
                          </div>
                          <Select
                            value={q.status}
                            onValueChange={(v) => updateStatus.mutate({ id: q.id, status: v })}
                          >
                            <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {STATUS_COLUMNS.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* ACECQA history */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>ACECQA Assessment History</CardTitle>
            <CardDescription>Append-only — past assessments can't be edited.</CardDescription>
          </div>
          <NewAcecqaDialog tenantId={tenantId} centreId={centreId} />
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Assessed</TableHead>
                <TableHead>Overall</TableHead>
                <TableHead>Areas</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {acecqa.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                  No assessments recorded yet.
                </TableCell></TableRow>
              ) : acecqa.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{a.assessed_at}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={RATING_COLOR[a.overall_rating]}>
                      {a.overall_rating.replace(/_/g, " ")}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-0.5 flex-wrap">
                      {[1,2,3,4,5,6,7].map((n) => {
                        const r = a.area_ratings?.[String(n)] ?? "not_yet_assessed";
                        return (
                          <span key={n} title={`Area ${n}: ${r}`}
                            className={`text-[10px] px-1.5 py-0.5 rounded border ${RATING_COLOR[r]}`}>
                            {n}
                          </span>
                        );
                      })}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[300px] truncate">{a.notes}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function RatingEditor({ area }: { area: any }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(area.current_rating);
  const m = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("childcare_nqf_quality_areas")
        .update({ current_rating: rating, last_assessed_at: new Date().toISOString().slice(0, 10) })
        .eq("id", area.id);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["nqf_areas"] }); setOpen(false); toast.success("Rating updated"); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs">Edit</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Area {area.area_number}: {area.area_name}</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <Label>Rating</Label>
          <Select value={rating} onValueChange={setRating}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {["not_yet_assessed", ...RATINGS].map((r) => (
                <SelectItem key={r} value={r}>{r.replace(/_/g, " ")}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter><Button onClick={() => m.mutate()} disabled={m.isPending}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewQipActionDialog({ tenantId, centreId }: { tenantId: string; centreId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    title: "", description: "", area_number: 1, priority: "medium" as const, due_date: "",
  });
  const m = useMutation({
    mutationFn: async () => {
      const parsed = qipActionSchema.safeParse({
        centre_id: centreId,
        area_number: form.area_number,
        title: form.title,
        description: form.description || undefined,
        priority: form.priority,
        due_date: form.due_date || undefined,
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const { error } = await dbUntyped.from("childcare_qip_actions").insert({
        ...parsed.data, tenant_id: tenantId, status: "open",
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["qip_actions"] });
      setOpen(false);
      setForm({ title: "", description: "", area_number: 1, priority: "medium", due_date: "" });
      toast.success("Action created");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Add action</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>New QIP action</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Title</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
          <div><Label>Description</Label><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <Label>Area</Label>
              <Select value={String(form.area_number)} onValueChange={(v) => setForm({ ...form, area_number: Number(v) })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[1,2,3,4,5,6,7].map((n) => <SelectItem key={n} value={String(n)}>Area {n}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Priority</Label>
              <Select value={form.priority} onValueChange={(v: any) => setForm({ ...form, priority: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["low","medium","high","critical"].map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Due</Label>
              <Input type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
            </div>
          </div>
        </div>
        <DialogFooter><Button onClick={() => m.mutate()} disabled={m.isPending}>Create</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewAcecqaDialog({ tenantId, centreId }: { tenantId: string; centreId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [assessed, setAssessed] = useState(new Date().toISOString().slice(0, 10));
  const [overall, setOverall] = useState<typeof RATINGS[number]>("meeting");
  const [areas, setAreas] = useState<Record<string, string>>(
    Object.fromEntries([1,2,3,4,5,6,7].map((n) => [String(n), "meeting"])),
  );
  const [notes, setNotes] = useState("");
  const m = useMutation({
    mutationFn: async () => {
      const parsed = acecqaAssessmentSchema.safeParse({
        centre_id: centreId, assessed_at: assessed, overall_rating: overall,
        area_ratings: areas, notes: notes || undefined,
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const { error } = await dbUntyped.from("childcare_acecqa_assessments").insert({
        ...parsed.data, tenant_id: tenantId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["acecqa_assessments"] });
      setOpen(false); setNotes("");
      toast.success("Assessment recorded");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><Plus className="h-4 w-4 mr-1" />Record assessment</Button></DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Record ACECQA assessment</DialogTitle></DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-2">
            <div><Label>Assessed at</Label><Input type="date" value={assessed} onChange={(e) => setAssessed(e.target.value)} /></div>
            <div>
              <Label>Overall</Label>
              <Select value={overall} onValueChange={(v: any) => setOverall(v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {RATINGS.map((r) => <SelectItem key={r} value={r}>{r.replace(/_/g, " ")}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Per-area ratings</Label>
            <div className="space-y-2 mt-2">
              {[1,2,3,4,5,6,7].map((n) => (
                <div key={n} className="flex items-center gap-2">
                  <span className="w-12 text-xs text-muted-foreground">Area {n}</span>
                  <Select value={areas[String(n)]} onValueChange={(v) => setAreas({ ...areas, [String(n)]: v })}>
                    <SelectTrigger className="flex-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {RATINGS.map((r) => <SelectItem key={r} value={r}>{r.replace(/_/g, " ")}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </div>
          <div><Label>Notes</Label><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        <DialogFooter><Button onClick={() => m.mutate()} disabled={m.isPending}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
