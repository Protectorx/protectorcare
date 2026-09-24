import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { onBookingCreated } from "@/lib/automations/bookings-crm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, parseDateValue, type FieldErrors } from "@/lib/form-feedback";
import { Plus, CalendarDays } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function Appointments() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [typeOpen, setTypeOpen] = useState(false);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [typeForm, setTypeForm] = useState({ name: "", duration_minutes: "30" });
  const [typeErrors, setTypeErrors] = useState<FieldErrors>({});
  const [bookingForm, setBookingForm] = useState({ booker_name: "", booker_email: "", start_time: "", end_time: "" });
  const [bookingErrors, setBookingErrors] = useState<FieldErrors>({});

  const { data: types = [] } = useQuery({
    queryKey: ["appointment_types", tenantId],
    queryFn: async () => { const { data, error } = await supabase.from("appointment_types").select("*").order("name"); if (error) throw error; return data ?? []; },
    enabled: !!tenantId,
  });

  const { data: bookings = [] } = useQuery({
    queryKey: ["bookings", tenantId],
    queryFn: async () => { const { data, error } = await supabase.from("bookings").select("*").order("start_time", { ascending: false }); if (error) throw error; return data ?? []; },
    enabled: !!tenantId,
  });

  const createType = useMutation({
    mutationFn: async () => { await insertMutation("appointment_types", { name: typeForm.name.trim(), duration_minutes: parseInt(typeForm.duration_minutes), tenant_id: tenantId! }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["appointment_types"] }); setTypeOpen(false); setTypeForm({ name: "", duration_minutes: "30" }); setTypeErrors({}); reportSaveSuccess("Appointment type", "created"); },
    onError: (e) => reportSaveError(e, { entity: "appointment type", verb: "create" }),
  });

  const submitType = () => {
    const errs = validateRequired(typeForm, {
      name: { required: true, minLength: 2 },
      duration_minutes: { required: true, kind: "integer", min: 5, max: 1440, label: "Duration" },
    });
    setTypeErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    createType.mutate();
  };

  const submitBooking = () => {
    const errs = validateRequired(bookingForm, {
      booker_name: { required: true, label: "Name", minLength: 2 },
      booker_email: { kind: "email", label: "Email" },
      start_time: { required: true, kind: "datetime", label: "Start" },
      end_time: {
        required: true, kind: "datetime", label: "End",
        validate: (v, all) => {
          const s = parseDateValue(all.start_time), e = parseDateValue(v);
          return s !== null && e !== null && e <= s ? "End must be after start" : null;
        },
      },
    });
    setBookingErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    createBooking.mutate();
  };

  const createBooking = useMutation({
    mutationFn: async () => {
      const data = await insertMutation("bookings", { ...bookingForm, tenant_id: tenantId!, booker_email: bookingForm.booker_email || null }, { select: "id, booker_name, booker_email, start_time", single: true }); const error = null;
      return data;
    },
    onSuccess: async (booking) => {
      qc.invalidateQueries({ queryKey: ["bookings"] });
      setBookingOpen(false);
      setBookingForm({ booker_name: "", booker_email: "", start_time: "", end_time: "" });
      setBookingErrors({});
      reportSaveSuccess("Booking", "created");

      // Appointments → CRM: auto-create lead from booking. Best-effort side
      // effect — must not break booking creation, and onSuccess does not catch
      // throws, so swallow/log instead of awaiting.
      if (tenantId && user && booking) {
        onBookingCreated(tenantId, user.id, {
          id: booking.id,
          booker_name: booking.booker_name,
          booker_email: booking.booker_email,
          start_time: booking.start_time,
        }).catch((err) => console.warn("booking→CRM automation failed:", err));
      }
    },
    onError: (e) => reportSaveError(e, { entity: "booking", verb: "create" }),
  });

  return (
    <div className="space-y-6">
      <ModuleHeader moduleId="appointments" title="Appointments" description="Book meetings & manage schedules" />
      <Tabs defaultValue="bookings">
        <TabsList><TabsTrigger value="bookings">Bookings</TabsTrigger><TabsTrigger value="types">Appointment Types</TabsTrigger></TabsList>
        <TabsContent value="bookings" className="space-y-4">
          <div className="flex justify-end">
            <Dialog open={bookingOpen} onOpenChange={setBookingOpen}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Booking</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>New Booking</DialogTitle></DialogHeader>
                <div className="space-y-4">
                  <div>
                    <Input placeholder="Name *" aria-label="Name" value={bookingForm.booker_name} onChange={e => setBookingForm(f => ({ ...f, booker_name: e.target.value }))} {...fieldA11y(bookingErrors, "booker_name", "booking-name")} />
                    {bookingErrors.booker_name && <p id={errorId("booking-name")} className="text-xs text-destructive mt-1">{bookingErrors.booker_name}</p>}
                  </div>
                  <div>
                    <Input placeholder="Email" type="email" aria-label="Email" value={bookingForm.booker_email} onChange={e => setBookingForm(f => ({ ...f, booker_email: e.target.value }))} {...fieldA11y(bookingErrors, "booker_email", "booking-email")} />
                    {bookingErrors.booker_email && <p id={errorId("booking-email")} className="text-xs text-destructive mt-1">{bookingErrors.booker_email}</p>}
                  </div>
                  <div>
                    <label htmlFor="booking-start" className="text-sm text-muted-foreground">Start *</label>
                    <Input type="datetime-local" value={bookingForm.start_time} onChange={e => setBookingForm(f => ({ ...f, start_time: e.target.value }))} {...fieldA11y(bookingErrors, "start_time", "booking-start")} />
                    {bookingErrors.start_time && <p id={errorId("booking-start")} className="text-xs text-destructive mt-1">{bookingErrors.start_time}</p>}
                  </div>
                  <div>
                    <label htmlFor="booking-end" className="text-sm text-muted-foreground">End *</label>
                    <Input type="datetime-local" value={bookingForm.end_time} min={bookingForm.start_time || undefined} onChange={e => setBookingForm(f => ({ ...f, end_time: e.target.value }))} {...fieldA11y(bookingErrors, "end_time", "booking-end")} />
                    {bookingErrors.end_time && <p id={errorId("booking-end")} className="text-xs text-destructive mt-1">{bookingErrors.end_time}</p>}
                  </div>
                  <Button onClick={submitBooking} disabled={createBooking.isPending} className="w-full">{createBooking.isPending ? "Booking…" : "Book"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Start</TableHead><TableHead>End</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {bookings.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No bookings yet</TableCell></TableRow> :
                 bookings.map((b: any) => (
                  <TableRow key={b.id}><TableCell className="font-medium"><CalendarDays className="h-4 w-4 inline mr-1" />{b.booker_name}</TableCell><TableCell>{new Date(b.start_time).toLocaleString()}</TableCell><TableCell>{new Date(b.end_time).toLocaleString()}</TableCell><TableCell><Badge variant="secondary">{b.status}</Badge></TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
        <TabsContent value="types" className="space-y-4">
          <div className="flex justify-end">
            <Dialog open={typeOpen} onOpenChange={setTypeOpen}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Type</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Appointment Type</DialogTitle></DialogHeader>
                <div className="space-y-4">
                  <div>
                    <Input placeholder="Name *" aria-label="Name" value={typeForm.name} onChange={e => setTypeForm(f => ({ ...f, name: e.target.value }))} {...fieldA11y(typeErrors, "name", "apt-type-name")} />
                    {typeErrors.name && <p id={errorId("apt-type-name")} className="text-xs text-destructive mt-1">{typeErrors.name}</p>}
                  </div>
                  <div>
                    <Input type="number" min="5" step="5" placeholder="Duration (minutes)" aria-label="Duration (minutes)" value={typeForm.duration_minutes} onChange={e => setTypeForm(f => ({ ...f, duration_minutes: e.target.value }))} {...fieldA11y(typeErrors, "duration_minutes", "apt-type-duration")} />
                    {typeErrors.duration_minutes && <p id={errorId("apt-type-duration")} className="text-xs text-destructive mt-1">{typeErrors.duration_minutes}</p>}
                  </div>
                  <Button onClick={submitType} disabled={createType.isPending} className="w-full">{createType.isPending ? "Creating…" : "Create"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Duration</TableHead><TableHead>Active</TableHead></TableRow></TableHeader>
              <TableBody>
                {types.length === 0 ? <TableRow><TableCell colSpan={3} className="text-center py-8 text-muted-foreground">No types yet</TableCell></TableRow> :
                 types.map((t: any) => (
                  <TableRow key={t.id}><TableCell className="font-medium">{t.name}</TableCell><TableCell>{t.duration_minutes} min</TableCell><TableCell><Badge variant={t.is_active ? "default" : "secondary"}>{t.is_active ? "Active" : "Inactive"}</Badge></TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
