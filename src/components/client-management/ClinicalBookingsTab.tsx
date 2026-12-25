// Clinical bookings (Tier C) + auto escort shifts — INTEGRATION-ARCHITECTURE
// §3/§3.1. The coordinator books from inside the participant context; a
// handoff deep-links to the clinic's own booking page and holds a PROVISIONAL
// record (draft → handed_off → confirmed | expired — never silently assumed
// booked). Confirming with escort ON creates the linked shift spanning
// appointment ± travel, which then runs through every existing gate: the
// screening trigger on assignment, the roster-time cost estimate (2h
// min-engagement floor, broken-shift detection), and — if the clinic cancels —
// the G1 two-rule-set cancellation flow.
import { orgToday } from "@/lib/org-date";
import { appointmentTelehealthApi, isTelehealthUrl, telehealthHost } from "@/lib/calendar-feed";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import CancellationDialog from "@/components/client-management/CancellationDialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CalendarClock, Plus, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { segmentOf, terminologyFor } from "@/lib/segment-config";

interface Appt {
  id: string;
  client_id: string;
  clinic_name: string;
  practitioner: string | null;
  discipline: string | null;
  clinic_address: string | null;
  booking_url: string | null;
  appointment_start: string;
  appointment_end: string;
  state: string;
  funded: boolean;
  funding_item: string | null;
  escort_requested: boolean;
  travel_lead_minutes: number;
  return_travel_minutes: number;
  escort_shift_id: string | null;
}

const STATE_BADGE: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  draft: "secondary", handed_off: "outline", confirmed: "default",
  cancelled_by_clinic: "destructive", completed: "secondary", expired: "destructive",
};

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export default function ClinicalBookingsTab({ segment }: { segment?: string } = {}) {
  const { tenant, user } = useAuth();
  // Labels follow the view; the escort SHIFT follows the client's own segment (below).
  const t = terminologyFor(segmentOf(segment ?? null));
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [cancellingShiftId, setCancellingShiftId] = useState<string | null>(null);
  const [form, setForm] = useState({
    client_id: "", clinic_name: "", practitioner: "", discipline: "physio",
    clinic_address: "", booking_url: "", telehealth_url: "",
    date: orgToday(), start: "10:00", duration: "60",
    funding_item: "", escort: true, travel_lead: "30", return_travel: "30",
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["cb-clients", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("clients").select("id, name, segment")
        .eq("tenant_id", tenant!.id).is("deleted_at", null).order("name");
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
  });
  const clientName = (id: string) => clients.find((c: { id: string }) => c.id === id)?.name ?? "—";
  /** The escort shift must be filed under the CLIENT's programme, not the view's. */
  const clientSegment = (id: string) =>
    segmentOf(clients.find((c: { id: string }) => c.id === id) as { segment?: string } | undefined ?? null);

  const { data: appts = [] } = useQuery({
    queryKey: ["clinical-appointments", tenant?.id],
    queryFn: async (): Promise<Appt[]> => {
      const { data, error } = await dbUntyped.from("clinical_appointments")
        .select("*").eq("tenant_id", tenant!.id)
        .order("appointment_start", { ascending: false }).limit(100);
      if (error) throw new Error(error.message);
      return (data ?? []) as Appt[];
    },
    enabled: !!tenant,
  });

  // P11: video links are kept apart from the appointment (every login of the organisation reads appointments); the
  // office reads and sets them through two server functions. Anyone else gets none.
  const apptIds = appts.map((a) => a.id);
  const { data: links = {} } = useQuery({
    queryKey: ["clinical-appointment-links", apptIds],
    queryFn: () => appointmentTelehealthApi.forAppointments(apptIds).catch(() => ({} as Record<string, string>)),
    enabled: apptIds.length > 0,
  });
  const setLink = useMutation({
    mutationFn: async ({ id, current }: { id: string; current: string }) => {
      const next = window.prompt("Video call link (https://). Leave it empty to remove the link.", current);
      if (next === null) return false;
      if (next.trim() && !isTelehealthUrl(next.trim())) throw new Error("The telehealth link must be an https:// web address.");
      await appointmentTelehealthApi.set(id, next.trim() || null);
      return true;
    },
    onSuccess: (changed) => {
      if (!changed) return;
      qc.invalidateQueries({ queryKey: ["clinical-appointment-links"] });
      toast.success("Video call link saved.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const create = useMutation({
    mutationFn: async (handOff: boolean) => {
      if (!form.client_id || !form.clinic_name) throw new Error(`${t.personTitle} and clinic are required`);
      if (form.telehealth_url.trim() && !isTelehealthUrl(form.telehealth_url.trim())) throw new Error("The telehealth link must be an https:// web address.");
      const start = new Date(`${form.date}T${form.start}:00`);
      const end = new Date(start.getTime() + Math.max(15, Number(form.duration) || 60) * 60000);
      const { data: made, error } = await dbUntyped.from("clinical_appointments").insert({
        tenant_id: tenant!.id, client_id: form.client_id,
        clinic_name: form.clinic_name.trim(), practitioner: form.practitioner || null,
        discipline: form.discipline || null, clinic_address: form.clinic_address || null,
        booking_url: form.booking_url || null,
        appointment_start: start.toISOString(), appointment_end: end.toISOString(),
        state: handOff ? "handed_off" : "draft",
        handed_off_at: handOff ? new Date().toISOString() : null,
        funding_item: form.funding_item || null, funded: !!form.funding_item,
        escort_requested: form.escort,
        travel_lead_minutes: Math.max(0, Number(form.travel_lead) || 30),
        return_travel_minutes: Math.max(0, Number(form.return_travel) || 30),
        created_by: user?.id ?? null,
      }).select("id").single();
      if (error) throw new Error(error.message);
      if (form.telehealth_url.trim()) {
        try {
          await appointmentTelehealthApi.set((made as { id: string }).id, form.telehealth_url.trim());
        } catch (e) {
          toast.warning(`Saved, but the video call link wasn't: ${(e as Error).message}`);
        }
      }
      if (handOff && form.booking_url) window.open(form.booking_url, "_blank", "noopener");
      return handOff;
    },
    onSuccess: (handOff) => {
      qc.invalidateQueries({ queryKey: ["clinical-appointments"] });
      setOpen(false);
      toast.success(handOff
        ? "Handed off — provisional until confirmed. It nags at 24h and expires unconfirmed at 7 days."
        : "Draft appointment saved.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Confirmation creates the escort shift: appointment ± travel, through the
  // normal shift gates (screening on assignment, cost estimate with the
  // min-engagement floor). No worker yet — rostering assigns one.
  const confirm = useMutation({
    mutationFn: async (a: Appt) => {
      let escortShiftId: string | null = null;
      if (a.escort_requested) {
        const start = new Date(Date.parse(a.appointment_start) - a.travel_lead_minutes * 60000);
        const end = new Date(Date.parse(a.appointment_end) + a.return_travel_minutes * 60000);
        // Was hardcoded 'ndis': every escort shift for an aged-care client was filed
        // under the wrong programme, so it billed and claimed down the NDIS chain.
        const escortSegment = clientSegment(a.client_id);
        const shiftDate = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
        const { data: shift, error: shiftErr } = await dbUntyped.from("client_shifts").insert({
          tenant_id: tenant!.id, client_id: a.client_id,
          shift_date: shiftDate,
          start_time: hhmm(start), end_time: hhmm(end),
          status: "scheduled", segment: escortSegment,
          notes: `ESCORT: ${a.clinic_name}${a.practitioner ? ` (${a.practitioner})` : ""}${a.clinic_address ? `, ${a.clinic_address}` : ""}. Appointment ${format(new Date(a.appointment_start), "HH:mm")}–${format(new Date(a.appointment_end), "HH:mm")} inside the shift window (travel ${a.travel_lead_minutes}+${a.return_travel_minutes} min).`,
        }).select("id").single();
        if (shiftErr) throw new Error(`Appointment not confirmed — the escort shift failed: ${shiftErr.message}`);
        escortShiftId = shift.id;
        // Roster-time cost snapshot: min-engagement floor + broken-shift
        // detection priced honestly before anyone commits a worker.
        // This was called with the bare shift id (the untyped client hid the mismatch),
        // so every field the estimator needs arrived undefined and nothing was ever
        // stored for an escort shift. Pass the real input.
        void estimateAndStoreShiftCost({
          tenantId: tenant!.id,
          shiftId: shift.id,
          userId: user?.id ?? null,
          employeeId: null,           // no worker yet — rostering assigns one
          shiftDate,
          startTime: hhmm(start),
          endTime: hhmm(end),
          unitPrice: null,            // escort shifts are unpriced until an item is set
          segment: escortSegment,
        });
      }
      const { error } = await dbUntyped.from("clinical_appointments")
        .update({ state: "confirmed", confirmation_source: "user_tap", escort_shift_id: escortShiftId })
        .eq("id", a.id);
      if (error) throw new Error(error.message);
      return escortShiftId;
    },
    onSuccess: (shiftId) => {
      qc.invalidateQueries({ queryKey: ["clinical-appointments"] });
      qc.invalidateQueries({ queryKey: ["shifts"] });
      toast.success(shiftId
        ? "Confirmed — escort shift created (assign a worker via rostering; the screening gate applies)."
        : "Confirmed.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // The appointment happened — close the record so it stops looking like an
  // open booking. (confirmed → completed is the state machine's only exit
  // besides a clinic cancellation.)
  const complete = useMutation({
    mutationFn: async (a: Appt) => {
      const { error } = await dbUntyped.from("clinical_appointments")
        .update({ state: "completed" }).eq("id", a.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["clinical-appointments"] }); toast.success("Marked completed."); },
    onError: (e: Error) => toast.error(e.message),
  });

  // A clinic cancellation drives the LINKED SHIFT through the G1 two-rule-set
  // flow — payability evaluated, pay item queued, fill pool — never a silent
  // calendar delete.
  const clinicCancel = useMutation({
    mutationFn: async (a: Appt) => {
      const { error } = await dbUntyped.from("clinical_appointments")
        .update({ state: "cancelled_by_clinic" }).eq("id", a.id);
      if (error) throw new Error(error.message);
      return a.escort_shift_id;
    },
    onSuccess: (shiftId) => {
      qc.invalidateQueries({ queryKey: ["clinical-appointments"] });
      if (shiftId) {
        toast.info("Clinic cancellation recorded — now resolve the escort shift (both rule sets).");
        setCancellingShiftId(shiftId);
      } else {
        toast.success("Clinic cancellation recorded.");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><CalendarClock className="h-5 w-5" /> Clinic bookings</h2>
          <p className="text-sm text-muted-foreground">
            Specialist clinic appointments: open the clinic's own booking page, keep a provisional record
            here, and confirm only once the clinic has. Confirming with an escort creates the linked shift.
          </p>
        </div>
        <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-4 w-4 mr-1" /> Book</Button>
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Appointments</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {appts.length === 0 && <p className="text-sm text-muted-foreground py-4 text-center">No clinical bookings yet.</p>}
          {appts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center gap-2 border rounded px-3 py-2 text-sm">
              <span className="font-medium">{clientName(a.client_id)}</span>
              <span>· {a.clinic_name}{a.practitioner ? ` (${a.practitioner})` : ""}</span>
              <span className="text-xs text-muted-foreground">
                {format(new Date(a.appointment_start), "dd MMM HH:mm")}–{format(new Date(a.appointment_end), "HH:mm")}
              </span>
              <Badge variant={STATE_BADGE[a.state] ?? "secondary"}>{a.state.replace(/_/g, " ")}</Badge>
              {!a.funded && a.state === "confirmed" && <Badge variant="outline">unfunded</Badge>}
              {a.escort_shift_id && <Badge variant="outline">escort shift</Badge>}
              <span className="ml-auto flex gap-1.5">
                {isTelehealthUrl(links[a.id]) && (
                  <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                    <a href={links[a.id]} target="_blank" rel="noopener noreferrer" title={telehealthHost(links[a.id])}>
                      <ExternalLink className="h-3 w-3 mr-1" /> Video call
                    </a>
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={setLink.isPending}
                        onClick={() => setLink.mutate({ id: a.id, current: links[a.id] ?? "" })}>
                  {links[a.id] ? "Change video link" : "Add video link"}
                </Button>
                {a.booking_url && a.state === "handed_off" && (
                  <Button size="sm" variant="ghost" className="h-7 text-xs" asChild>
                    <a href={a.booking_url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-3 w-3 mr-1" /> Clinic page</a>
                  </Button>
                )}
                {(a.state === "draft" || a.state === "handed_off") && (
                  <Button size="sm" className="h-7 text-xs" onClick={() => confirm.mutate(a)} disabled={confirm.isPending}>
                    Booked it{a.escort_requested ? " + escort" : ""}
                  </Button>
                )}
                {a.state === "expired" && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => confirm.mutate(a)} disabled={confirm.isPending}
                    title="The handoff expired unconfirmed, but the clinic did book it — revive the record">
                    Booked it after all{a.escort_requested ? " + escort" : ""}
                  </Button>
                )}
                {a.state === "confirmed" && (
                  <>
                    <Button size="sm" variant="outline" className="h-7 text-xs"
                      onClick={() => complete.mutate(a)} disabled={complete.isPending}>
                      Completed
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs text-destructive"
                      onClick={() => clinicCancel.mutate(a)} disabled={clinicCancel.isPending}>
                      Clinic cancelled
                    </Button>
                  </>
                )}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Book a clinical appointment</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>{t.personTitle} *</Label>
              <Select value={form.client_id} onValueChange={(v) => setForm((p) => ({ ...p, client_id: v }))}>
                <SelectTrigger><SelectValue placeholder={`Choose ${t.person}`} /></SelectTrigger>
                <SelectContent>{clients.map((c: { id: string; name: string }) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Clinic *</Label><Input value={form.clinic_name} onChange={(e) => setForm((p) => ({ ...p, clinic_name: e.target.value }))} /></div>
              <div><Label>Practitioner</Label><Input value={form.practitioner} onChange={(e) => setForm((p) => ({ ...p, practitioner: e.target.value }))} placeholder="treating physio…" /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div><Label>Date *</Label><Input type="date" value={form.date} onChange={(e) => setForm((p) => ({ ...p, date: e.target.value }))} /></div>
              <div><Label>Start *</Label><Input type="time" value={form.start} onChange={(e) => setForm((p) => ({ ...p, start: e.target.value }))} /></div>
              <div><Label>Minutes</Label><Input type="number" min={15} value={form.duration} onChange={(e) => setForm((p) => ({ ...p, duration: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Address</Label><Input value={form.clinic_address} onChange={(e) => setForm((p) => ({ ...p, clinic_address: e.target.value }))} /></div>
              <div><Label>Clinic booking URL</Label><Input value={form.booking_url} onChange={(e) => setForm((p) => ({ ...p, booking_url: e.target.value }))} placeholder="https://…" /></div>
              <div><Label>Telehealth link (if it is a video appointment)</Label><Input type="url" aria-label="Telehealth link" value={form.telehealth_url} onChange={(e) => setForm((p) => ({ ...p, telehealth_url: e.target.value }))} placeholder="https://…" /></div>
            </div>
            <div>
              <Label>Funding line (therapy item)</Label>
              <Input value={form.funding_item} onChange={(e) => setForm((p) => ({ ...p, funding_item: e.target.value }))} placeholder="e.g. 15_055_0128_1_3 — blank = flagged unfunded" />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.escort} onChange={(e) => setForm((p) => ({ ...p, escort: e.target.checked }))} />
              Assign a support worker to attend (escort shift on confirmation)
            </label>
            {form.escort && (
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Travel lead (min)</Label><Input type="number" min={0} value={form.travel_lead} onChange={(e) => setForm((p) => ({ ...p, travel_lead: e.target.value }))} /></div>
                <div><Label>Return travel (min)</Label><Input type="number" min={0} value={form.return_travel} onChange={(e) => setForm((p) => ({ ...p, return_travel: e.target.value }))} /></div>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              The escort window is travel WITH the {t.person} — claimable support delivery, distinct
              from the worker's own provider-travel. A short escort still pays the SCHADS 2h minimum
              engagement; the roster-time estimate prices the paid hours, not the rostered hours.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="secondary" onClick={() => create.mutate(false)} disabled={create.isPending}>Save draft</Button>
            <Button onClick={() => create.mutate(true)} disabled={create.isPending}>
              <ExternalLink className="h-4 w-4 mr-1" /> Hand off to clinic
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {cancellingShiftId && (
        <CancellationDialog
          shiftId={cancellingShiftId}
          open={!!cancellingShiftId}
          onOpenChange={(o) => { if (!o) setCancellingShiftId(null); }}
        />
      )}
    </div>
  );
}
