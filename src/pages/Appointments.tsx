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
import { toast } from "sonner";
import { Plus, CalendarDays } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

export default function Appointments() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [typeOpen, setTypeOpen] = useState(false);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [typeForm, setTypeForm] = useState({ name: "", duration_minutes: "30" });
  const [bookingForm, setBookingForm] = useState({ booker_name: "", booker_email: "", start_time: "", end_time: "" });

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
    mutationFn: async () => { await insertMutation("appointment_types", { name: typeForm.name, duration_minutes: parseInt(typeForm.duration_minutes), tenant_id: tenantId! }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["appointment_types"] }); setTypeOpen(false); toast.success("Type created"); },
  });

  const createBooking = useMutation({
    mutationFn: async () => {
      const data = await insertMutation("bookings", { ...bookingForm, tenant_id: tenantId!, booker_email: bookingForm.booker_email || null }, { select: "id, booker_name, booker_email, start_time", single: true }); const error = null;
      return data;
    },
    onSuccess: async (booking) => {
      qc.invalidateQueries({ queryKey: ["bookings"] });
      setBookingOpen(false);
      toast.success("Booking created");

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
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Appointments</h1><p className="text-muted-foreground">Book meetings & manage schedules</p></div>
      <Tabs defaultValue="bookings">
        <TabsList><TabsTrigger value="bookings">Bookings</TabsTrigger><TabsTrigger value="types">Appointment Types</TabsTrigger></TabsList>
        <TabsContent value="bookings" className="space-y-4">
          <div className="flex justify-end">
            <Dialog open={bookingOpen} onOpenChange={setBookingOpen}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Booking</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>New Booking</DialogTitle></DialogHeader>
                <div className="space-y-4">
                  <Input placeholder="Name" value={bookingForm.booker_name} onChange={e => setBookingForm(f => ({ ...f, booker_name: e.target.value }))} />
                  <Input placeholder="Email" value={bookingForm.booker_email} onChange={e => setBookingForm(f => ({ ...f, booker_email: e.target.value }))} />
                  <div><label className="text-sm text-muted-foreground">Start</label><Input type="datetime-local" value={bookingForm.start_time} onChange={e => setBookingForm(f => ({ ...f, start_time: e.target.value }))} /></div>
                  <div><label className="text-sm text-muted-foreground">End</label><Input type="datetime-local" value={bookingForm.end_time} onChange={e => setBookingForm(f => ({ ...f, end_time: e.target.value }))} /></div>
                  <Button onClick={() => createBooking.mutate()} disabled={!bookingForm.booker_name || !bookingForm.start_time || !bookingForm.end_time} className="w-full">Book</Button>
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
                  <Input placeholder="Name" value={typeForm.name} onChange={e => setTypeForm(f => ({ ...f, name: e.target.value }))} />
                  <Input type="number" placeholder="Duration (minutes)" value={typeForm.duration_minutes} onChange={e => setTypeForm(f => ({ ...f, duration_minutes: e.target.value }))} />
                  <Button onClick={() => createType.mutate()} disabled={!typeForm.name} className="w-full">Create</Button>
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
