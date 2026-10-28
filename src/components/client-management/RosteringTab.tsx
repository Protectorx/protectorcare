import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "sonner";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { Plus, Calendar, Copy, Trash2 } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { useCanRosterEducator } from "@/hooks/use-can-roster-educator";
import { RosteringBlockAlert } from "@/components/childcare/RosteringBlockAlert";
import { dbUntyped } from "@/integrations/supabase/db";
import { useActiveSegment } from "@/contexts/ActiveSegmentContext";
import { normalizeSegment, segmentOf, terminologyFor, type Segment } from "@/lib/segment-config";
import { addDays, mondayOf, todayIso } from "@/lib/rn-coverage-week";
import { firstClash, time12 } from "@/lib/schedule";
import { workerClash } from "@/lib/schedule-actions";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Roster templates (Schedule → Add Shift → Templates). `weekStart` (a Monday) is the week "Generate"
 *  fills — the week on screen in the Schedule; the current week when omitted. */
export default function RosteringTab({ segment, weekStart: targetWeek }: { segment?: string; weekStart?: string }) {
  const qc = useQueryClient();
  const { tenantId, user, roles } = useAuth();
  const { childcare } = useTenantCapabilities();
  // Segment for labels + the client picker: an explicit prop wins, else the app-wide active
  // segment. (Early Learning never reaches this tab — ClientManagement renders its own module.)
  const { activeSegment } = useActiveSegment();
  const viewSegment: Segment | null = normalizeSegment(segment) ?? normalizeSegment(activeSegment);
  const t = terminologyFor(viewSegment ?? "ndis");
  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin");
  const [open, setOpen] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", recurrence_pattern: "weekly" });
  const [shiftForm, setShiftForm] = useState({ client_id: "", employee_id: "", day_of_week: "1", start_time: "09:00", end_time: "17:00" });

  // Template shifts have no concrete date — use today as the reference for the
  // qualification check ("could this educator work this template right now").
  // The per-shift check in the Schedule's shift form re-validates against the actual date
  // when the template is later expanded.
  const todayAtTime = useMemo(() => {
    if (!shiftForm.start_time) return "";
    return `${new Date().toISOString().slice(0, 10)}T${shiftForm.start_time}:00`;
  }, [shiftForm.start_time]);

  const rosterCheck = useCanRosterEducator({
    employeeId: shiftForm.employee_id,
    shiftStart: todayAtTime,
    enabled: childcare && !!shiftForm.employee_id && !!shiftForm.start_time,
  });

  const isBlocked = !!(childcare && rosterCheck.data && !rosterCheck.data.ok);

  const { data: templates } = useQuery({
    queryKey: ["roster-templates"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("roster_templates").select("*").eq("is_active", true).order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: templateShifts } = useQuery({
    queryKey: ["roster-template-shifts", selectedTemplate],
    enabled: !!selectedTemplate,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("roster_template_shifts")
        .select("*, clients(name, segment), employees(full_name)")
        .eq("template_id", selectedTemplate)
        .order("day_of_week");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: clients } = useQuery({
    queryKey: ["clients-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name, segment").order("name");
      if (error) throw error;
      return data || [];
    },
  });

  // Template-shift picker: only clients filed under the view's segment — a generated shift bills
  // by the client's segment (NDIS vs Services Australia), so the two must not be mixed silently.
  const rosterableClients = useMemo(
    () => (viewSegment ? (clients ?? []).filter((c) => segmentOf(c) === viewSegment) : (clients ?? [])),
    [clients, viewSegment],
  );

  const { data: employees } = useQuery({
    queryKey: ["employees-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true).order("full_name");
      if (error) throw error;
      return data || [];
    },
  });

  const createTemplate = useMutation({
    mutationFn: async () => {
      const { data: profile } = await supabase.from("profiles").select("tenant_id, id").single();
      if (!profile?.tenant_id) throw new Error("No tenant");
      await insertMutation("roster_templates", {
        tenant_id: profile.tenant_id, ...form, created_by: profile.id,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roster-templates"] });
      setOpen(false);
      setForm({ name: "", recurrence_pattern: "weekly" });
      toast.success("Template created");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const addShift = useMutation({
    mutationFn: async () => {
      const { data: profile } = await supabase.from("profiles").select("tenant_id").single();
      if (!profile?.tenant_id) throw new Error("No tenant");
      await insertMutation("roster_template_shifts", {
        tenant_id: profile.tenant_id,
        template_id: selectedTemplate,
        client_id: shiftForm.client_id || null,
        employee_id: shiftForm.employee_id || null,
        day_of_week: parseInt(shiftForm.day_of_week),
        start_time: shiftForm.start_time,
        end_time: shiftForm.end_time,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roster-template-shifts"] });
      setShiftOpen(false);
      setShiftForm({ client_id: "", employee_id: "", day_of_week: "1", start_time: "09:00", end_time: "17:00" });
      toast.success("Shift added to template");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const addShiftWithOverride = useMutation({
    mutationFn: async ({ justification }: { justification: string }) => {
      if (!rosterCheck.data || rosterCheck.data.ok) {
        throw new Error("Override called but no block detected");
      }
      const { data: profile } = await supabase.from("profiles").select("tenant_id").single();
      const _tenantId = tenantId || profile?.tenant_id;
      if (!_tenantId) throw new Error("No tenant");

      // Today-anchored start/end ISO strings for the audit row.
      const today = new Date().toISOString().slice(0, 10);
      const shiftStartIso = `${today}T${shiftForm.start_time}:00`;
      const shiftEndIso = `${today}T${shiftForm.end_time}:00`;

      // 1. Append-only override audit row.
      const { error: ovErr } = await dbUntyped
        .from("childcare_rostering_overrides")
        .insert({
          tenant_id: _tenantId,
          employee_id: shiftForm.employee_id,
          shift_start: shiftStartIso,
          shift_end: shiftEndIso,
          blocked_reasons: rosterCheck.data.reasons,
          override_justification: justification,
          overridden_by: user?.id,
        });
      if (ovErr) throw ovErr;

      // 2. General audit log.
      await dbUntyped.from("audit_logs").insert({
        tenant_id: _tenantId,
        user_id: user?.id,
        action: "childcare_rostering_override",
        entity_type: "roster_template_shifts",
        entity_id: null,
        new_data: {
          template_id: selectedTemplate,
          employee_id: shiftForm.employee_id,
          day_of_week: parseInt(shiftForm.day_of_week),
          start_time: shiftForm.start_time,
          blocked_reasons: rosterCheck.data.reasons,
          justification,
          note: "Template shift override; per-shift re-check applies on expansion",
        },
      });

      // 3. Add the template shift.
      await insertMutation("roster_template_shifts", {
        tenant_id: _tenantId,
        template_id: selectedTemplate,
        client_id: shiftForm.client_id || null,
        employee_id: shiftForm.employee_id || null,
        day_of_week: parseInt(shiftForm.day_of_week),
        start_time: shiftForm.start_time,
        end_time: shiftForm.end_time,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roster-template-shifts"] });
      qc.invalidateQueries({ queryKey: ["can-roster-educator"] });
      setShiftOpen(false);
      setShiftForm({ client_id: "", employee_id: "", day_of_week: "1", start_time: "09:00", end_time: "17:00" });
      toast.success("Template shift added with regulatory override (logged)");
    },
    onError: (e: any) => toast.error(e.message),
  });

  // The Schedule passes the week on screen; a week already gone is never filled from a template.
  const pastWeek = !!targetWeek && targetWeek < mondayOf(todayIso());
  const generateShifts = useMutation({
    mutationFn: async () => {
      if (pastWeek) throw new Error("That week has passed — templates only generate into this week or a later one.");
      const { data: profile } = await supabase.from("profiles").select("tenant_id, id").single();
      if (!profile?.tenant_id) throw new Error("No tenant");

      // "This week" = the current Monday–Sunday week (the roster convention), computed on
      // calendar dates so no UTC round-trip shifts a day. The old code took the NEXT occurrence
      // of each weekday from today, so a Monday template generated on a Thursday landed next
      // week (QA 2026-09-24).
      const weekStart = targetWeek ?? mondayOf(todayIso());
      const shifts = templateShifts.map((ts: any) => {
        const dow = Number(ts.day_of_week); // 0 = Sunday … 6 = Saturday
        const offset = dow === 0 ? 6 : dow - 1; // Monday-based offset within the week
        return {
          tenant_id: profile.tenant_id,
          client_id: ts.client_id,
          employee_id: ts.employee_id,
          shift_date: addDays(weekStart, offset),
          start_time: ts.start_time,
          end_time: ts.end_time,
          status: "scheduled",
          // The CLIENT's segment drives claiming. Without this, client_shifts.segment defaulted
          // to 'ndis' for every generated shift — aged-care clients included.
          segment: ts.clients ? segmentOf(ts.clients) : (viewSegment ?? "ndis"),
          created_by: profile.id,
        };
      });

      // A worker can't be on two shifts at once (the database refuses it at save, and the whole week with
      // it). Check each row first — against the worker's existing shifts and the rows already kept — and
      // leave out the ones that clash, saying which. Template rows carry no billing item, so a group
      // activity can't be told apart here: add those from the Schedule with a group-activity item.
      const kept: typeof shifts = [];
      const skipped: string[] = [];
      for (const [i, row] of shifts.entries()) {
        const who = (templateShifts[i] as any)?.employees?.full_name ?? "A worker";
        const when = `${row.shift_date} ${time12(row.start_time)}–${time12(row.end_time)}`;
        if (row.start_time === row.end_time) { skipped.push(`${when}: start and end time are the same`); continue; }
        if (row.employee_id) {
          const mine = kept.filter((k) => k.employee_id === row.employee_id);
          if (firstClash(row, mine)) { skipped.push(`${who}, ${when}: overlaps another row of this template`); continue; }
          const clash = await workerClash(row.employee_id, row.shift_date, row.start_time, row.end_time, null);
          if (clash) { skipped.push(`${who}, ${when}: ${clash}`); continue; }
        }
        kept.push(row);
      }
      if (kept.length) await insertMutation("client_shifts", kept);
      return { count: kept.length, skipped, weekStart };
    },
    onSuccess: ({ count, skipped, weekStart }) => {
      for (const k of ["client_shifts", "roster_week_flags", "worker_capacity_week", "roster_week_shifts", "open-shifts"]) qc.invalidateQueries({ queryKey: [k] });
      const range = `the week ${weekStart} to ${addDays(weekStart, 6)}`;
      if (skipped.length) {
        // Some rows were left out: say which, and don't call it a success.
        toast.warning(`${count} shift${count === 1 ? "" : "s"} generated for ${range}; ${skipped.length} left out`, {
          description: skipped.slice(0, 4).join(" · ") + (skipped.length > 4 ? ` · and ${skipped.length - 4} more` : ""),
          duration: 15000,
        });
        return;
      }
      toast.success(`${count} shift${count === 1 ? "" : "s"} generated for ${range}`, {
        // Templates carry no billing item, so generated shifts are unbillable until one is set.
        description: "Set each shift's billing item before it is completed — generated shifts have no support item or rate yet. In the Schedule: Bulk edit → tick them → Set billing item.",
        duration: 10000,
      });
    },
    onError: (e: any) => toast.error(e.message),
  });

  const [pendingConfirm, setPendingConfirm] = useState<{ title: string; description: string; label: string; run: () => void } | null>(null);
  const deleteShift = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("roster_template_shifts", "delete", {}, { id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["roster-template-shifts"] });
      toast.success("Shift removed");
    },
  });

  // Group shifts by day
  const shiftsByDay: Record<number, any[]> = {};
  templateShifts?.forEach((s: any) => {
    if (!shiftsByDay[s.day_of_week]) shiftsByDay[s.day_of_week] = [];
    shiftsByDay[s.day_of_week].push(s);
  });

  return (
    <div className="space-y-4">
      <ConfirmActionDialog
        open={!!pendingConfirm}
        onOpenChange={(o) => { if (!o) setPendingConfirm(null); }}
        title={pendingConfirm?.title ?? ""}
        description={<p>{pendingConfirm?.description}</p>}
        confirmLabel={pendingConfirm?.label ?? "Confirm"}
        destructive
        onConfirm={() => { pendingConfirm?.run(); setPendingConfirm(null); }}
      />
      <div className="flex items-center gap-3 flex-wrap">
        <Select value={selectedTemplate || ""} onValueChange={setSelectedTemplate}>
          <SelectTrigger className="w-[250px]"><SelectValue placeholder="Select template" /></SelectTrigger>
          <SelectContent>{templates?.map((t: any) => <SelectItem key={t.id} value={t.id}>{t.name} ({t.recurrence_pattern})</SelectItem>)}</SelectContent>
        </Select>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button variant="outline"><Plus className="h-4 w-4 mr-1" />New Template</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Roster Template</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Name *</Label><Input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} /></div>
              <div>
                <Label>Recurrence</Label>
                <Select value={form.recurrence_pattern} onValueChange={v => setForm(p => ({ ...p, recurrence_pattern: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="weekly">Weekly</SelectItem>
                    <SelectItem value="fortnightly">Fortnightly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button className="w-full" onClick={() => createTemplate.mutate()} disabled={!form.name || createTemplate.isPending}>Create</Button>
            </div>
          </DialogContent>
        </Dialog>
        {selectedTemplate && (
          <>
            <Button variant="outline" onClick={() => setShiftOpen(true)}><Plus className="h-4 w-4 mr-1" />Add Shift</Button>
            <Button onClick={() => generateShifts.mutate()} disabled={generateShifts.isPending || pastWeek}
              title={pastWeek ? "That week has passed — go to this week or a later one on the Schedule to generate." : `Create this template's shifts in the week of ${targetWeek ?? mondayOf(todayIso())}`}>
              <Copy className="h-4 w-4 mr-1" />{targetWeek && targetWeek !== mondayOf(todayIso()) ? `Generate week of ${targetWeek}` : "Generate This Week"}
            </Button>
          </>
        )}
      </div>

      {!selectedTemplate ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground">Select or create a roster template</CardContent></Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-7">
          {DAYS.map((day, idx) => (
            <Card key={idx} className={shiftsByDay[idx]?.length ? "" : "opacity-60"}>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{day}</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {(shiftsByDay[idx] || []).map((s: any) => (
                  <div key={s.id} className="p-2 rounded bg-muted text-xs space-y-1">
                    <div className="flex justify-between items-center">
                      <span className="font-medium">{s.start_time?.slice(0, 5)}–{s.end_time?.slice(0, 5)}</span>
                      <Button size="icon" variant="ghost" className="h-5 w-5" aria-label="Remove template shift" onClick={() => setPendingConfirm({
                        title: "Remove this template shift?",
                        description: `The ${s.start_time?.slice(0, 5) ?? ""}–${s.end_time?.slice(0, 5) ?? ""} shift is removed from the roster template. Shifts already generated from it are not changed.`,
                        label: "Remove shift",
                        run: () => deleteShift.mutate(s.id),
                      })}><Trash2 className="h-3 w-3" /></Button>
                    </div>
                    {s.clients?.name && (
                      <p className="text-muted-foreground">
                        {s.clients.name}
                        {/* Flag a client from the other segment so a mixed template is visible. */}
                        {viewSegment && segmentOf(s.clients) !== viewSegment && (
                          <span className="ml-1 font-mono">[{terminologyFor(segmentOf(s.clients)).segmentName}]</span>
                        )}
                      </p>
                    )}
                    {s.employees?.full_name && <Badge variant="outline" className="text-xs">{s.employees.full_name}</Badge>}
                  </div>
                ))}
                {!shiftsByDay[idx]?.length && <p className="text-xs text-muted-foreground text-center">—</p>}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={shiftOpen} onOpenChange={setShiftOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Template Shift</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Day of Week</Label>
              <Select value={shiftForm.day_of_week} onValueChange={v => setShiftForm(p => ({ ...p, day_of_week: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{DAYS.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Start Time</Label><Input type="time" value={shiftForm.start_time} onChange={e => setShiftForm(p => ({ ...p, start_time: e.target.value }))} /></div>
              <div><Label>End Time</Label><Input type="time" value={shiftForm.end_time} onChange={e => setShiftForm(p => ({ ...p, end_time: e.target.value }))} /></div>
            </div>
            <div>
              <Label>{t.personTitle}</Label>
              <Select value={shiftForm.client_id} onValueChange={v => setShiftForm(p => ({ ...p, client_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Optional" /></SelectTrigger>
                <SelectContent>{rosterableClients.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Worker</Label>
              <Select value={shiftForm.employee_id} onValueChange={v => setShiftForm(p => ({ ...p, employee_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Optional" /></SelectTrigger>
                <SelectContent>{employees?.map(e => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {isBlocked && rosterCheck.data && (
              <RosteringBlockAlert
                reasons={rosterCheck.data.reasons}
                canOverride={isAdmin}
                onOverride={async (justification) => {
                  await addShiftWithOverride.mutateAsync({ justification });
                }}
                isOverriding={addShiftWithOverride.isPending}
                contextNote="This block is checked against today's date. Individual shifts created from this template will be re-checked against their actual date."
              />
            )}
            <Button
              className="w-full"
              onClick={() => addShift.mutate()}
              disabled={addShift.isPending || isBlocked}
            >
              Add Shift
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
