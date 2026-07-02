import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Baby, Plus, Building2, DoorOpen, Users, CalendarDays, Tablet, Activity, LogIn, LogOut, Award, Stethoscope } from "lucide-react";
import QualityPanel from "@/components/childcare/QualityPanel";
import HealthPanel from "@/components/childcare/HealthPanel";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { dbUntyped } from "@/integrations/supabase/db";

type Centre = { id: string; name: string; code: string | null; suburb: string | null; licensed_capacity: number; status: string };
type Room = { id: string; centre_id: string; name: string; room_type: string; age_min_months: number; age_max_months: number; licensed_capacity: number; educator_ratio: number; status: string };
type Enrolment = {
  id: string; centre_id: string; room_id: string | null;
  child_first_name: string; child_last_name: string; child_date_of_birth: string;
  parent_name: string; parent_email: string | null; parent_phone: string | null;
  start_date: string; end_date: string | null; status: string;
  ccs_eligible: boolean; ccs_percentage: number | null;
};
type Booking = { id: string; enrolment_id: string; centre_id: string; room_id: string | null; booking_date: string; session_type: string; status: string; fee_amount: number | null };
type Kiosk = { id: string; centre_id: string; device_code: string; device_name: string; paired: boolean; last_seen_at: string | null };
type Attendance = { id: string; enrolment_id: string; centre_id: string; room_id: string | null; attendance_date: string; sign_in_at: string | null; sign_out_at: string | null; sign_in_by_name: string | null; sign_out_by_name: string | null; is_absent: boolean; is_late: boolean };

const TODAY = () => new Date().toISOString().slice(0, 10);

export default function Childcare() {
  const { tenantId } = useAuth();
  const { childcare, isLoading: capLoading } = useTenantCapabilities();
  const qc = useQueryClient();

  const centresQ = useQuery({
    queryKey: ["cc_centres", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("childcare_centres").select("*").is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as unknown as Centre[];
    },
    enabled: !!tenantId && childcare,
  });

  const [centreId, setCentreId] = useState<string | null>(null);
  const activeCentreId = centreId ?? centresQ.data?.[0]?.id ?? null;

  const roomsQ = useQuery({
    queryKey: ["cc_rooms", activeCentreId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("childcare_rooms").select("*").is("deleted_at", null).eq("centre_id", activeCentreId!).order("name");
      if (error) throw error;
      return (data ?? []) as unknown as Room[];
    },
    enabled: !!activeCentreId,
  });

  const enrolmentsQ = useQuery({
    queryKey: ["cc_enrolments", activeCentreId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("childcare_enrolments").select("*").is("deleted_at", null).eq("centre_id", activeCentreId!).order("child_last_name");
      if (error) throw error;
      return (data ?? []) as unknown as Enrolment[];
    },
    enabled: !!activeCentreId,
  });

  const bookingsQ = useQuery({
    queryKey: ["cc_bookings", activeCentreId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("childcare_bookings").select("*").eq("centre_id", activeCentreId!).gte("booking_date", TODAY()).order("booking_date").limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as Booking[];
    },
    enabled: !!activeCentreId,
  });

  const kiosksQ = useQuery({
    queryKey: ["cc_kiosks", activeCentreId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("childcare_kiosk_devices").select("*").eq("centre_id", activeCentreId!).order("device_name");
      if (error) throw error;
      return (data ?? []) as unknown as Kiosk[];
    },
    enabled: !!activeCentreId,
  });

  const attendanceQ = useQuery({
    queryKey: ["cc_attendance", activeCentreId, TODAY()],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("childcare_attendance").select("*").eq("centre_id", activeCentreId!).eq("attendance_date", TODAY()).order("sign_in_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as Attendance[];
    },
    enabled: !!activeCentreId,
    refetchInterval: 30_000,
  });

  if (capLoading) return <div className="p-8 text-muted-foreground">Loading…</div>;
  if (!childcare) {
    return (
      <div className="p-8">
        <Alert>
          <Baby className="h-4 w-4" />
          <AlertTitle>Childcare is not enabled</AlertTitle>
          <AlertDescription>
            Enable the <strong>Childcare</strong> capability in <a className="underline" href="/settings/care-services">Care Services</a> to access centres, rooms, enrolments, bookings, and kiosk sign-in.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const centres = centresQ.data ?? [];
  const rooms = roomsQ.data ?? [];
  const enrolments = enrolmentsQ.data ?? [];
  const activeCentre = centres.find((c) => c.id === activeCentreId);

  return (
    <div className="space-y-6 p-6">
      <Helmet><title>Childcare — Early Learning Operations</title></Helmet>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2"><Baby className="h-6 w-6" /> Childcare</h1>
          <p className="text-muted-foreground">Centres, rooms, enrolments, bookings & kiosk sign-in</p>
        </div>
        <div className="flex items-center gap-3">
          {centres.length > 0 && (
            <Select value={activeCentreId ?? undefined} onValueChange={setCentreId}>
              <SelectTrigger className="w-[220px]"><SelectValue placeholder="Select centre" /></SelectTrigger>
              <SelectContent>
                {centres.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <NewCentreDialog tenantId={tenantId!} onCreated={() => qc.invalidateQueries({ queryKey: ["cc_centres"] })} />
        </div>
      </div>

      {centres.length === 0 ? (
        <Card><CardContent className="py-16 text-center text-muted-foreground">
          <Building2 className="h-10 w-10 mx-auto mb-3 opacity-50" />
          <p>No centres yet. Create your first centre to get started.</p>
        </CardContent></Card>
      ) : (
        <Tabs defaultValue="overview" className="space-y-4">
          <TabsList className="grid grid-cols-8 w-full max-w-5xl">
            <TabsTrigger value="overview"><Activity className="h-4 w-4 mr-1" />Overview</TabsTrigger>
            <TabsTrigger value="rooms"><DoorOpen className="h-4 w-4 mr-1" />Rooms</TabsTrigger>
            <TabsTrigger value="enrolments"><Users className="h-4 w-4 mr-1" />Enrolments</TabsTrigger>
            <TabsTrigger value="bookings"><CalendarDays className="h-4 w-4 mr-1" />Bookings</TabsTrigger>
            <TabsTrigger value="kiosk"><Tablet className="h-4 w-4 mr-1" />Kiosks</TabsTrigger>
            <TabsTrigger value="signin"><LogIn className="h-4 w-4 mr-1" />Sign-in</TabsTrigger>
            <TabsTrigger value="quality"><Award className="h-4 w-4 mr-1" />Quality</TabsTrigger>
            <TabsTrigger value="health"><Stethoscope className="h-4 w-4 mr-1" />Health</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <OverviewPanel centre={activeCentre} rooms={rooms} enrolments={enrolments} attendance={attendanceQ.data ?? []} />
          </TabsContent>

          <TabsContent value="rooms">
            <RoomsPanel tenantId={tenantId!} centreId={activeCentreId!} rooms={rooms} attendance={attendanceQ.data ?? []} />
          </TabsContent>

          <TabsContent value="enrolments">
            <EnrolmentsPanel tenantId={tenantId!} centreId={activeCentreId!} rooms={rooms} enrolments={enrolments} />
          </TabsContent>

          <TabsContent value="bookings">
            <BookingsPanel tenantId={tenantId!} centreId={activeCentreId!} rooms={rooms} enrolments={enrolments} bookings={bookingsQ.data ?? []} />
          </TabsContent>

          <TabsContent value="kiosk">
            <KiosksPanel tenantId={tenantId!} centreId={activeCentreId!} kiosks={kiosksQ.data ?? []} />
          </TabsContent>

          <TabsContent value="signin">
            <SignInPanel tenantId={tenantId!} centreId={activeCentreId!} enrolments={enrolments} attendance={attendanceQ.data ?? []} />
          </TabsContent>

          <TabsContent value="quality">
            <QualityPanel tenantId={tenantId!} centreId={activeCentreId!} />
          </TabsContent>

          <TabsContent value="health">
            <HealthPanel tenantId={tenantId!} centreId={activeCentreId!} enrolments={enrolments} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

// ─────────── Overview ───────────
function OverviewPanel({ centre, rooms, enrolments, attendance }: { centre?: Centre; rooms: Room[]; enrolments: Enrolment[]; attendance: Attendance[] }) {
  const present = attendance.filter((a) => a.sign_in_at && !a.sign_out_at && !a.is_absent).length;
  const activeEnrol = enrolments.filter((e) => e.status === "active").length;
  return (
    <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
      <StatCard icon={Building2} label="Licensed capacity" value={centre?.licensed_capacity ?? 0} />
      <StatCard icon={DoorOpen} label="Rooms" value={rooms.length} />
      <StatCard icon={Users} label="Active enrolments" value={activeEnrol} />
      <StatCard icon={Activity} label="Children present now" value={present} highlight />
    </div>
  );
}

function StatCard({ icon: Icon, label, value, highlight }: { icon: any; label: string; value: number | string; highlight?: boolean }) {
  return (
    <Card className={highlight ? "border-primary" : ""}>
      <CardContent className="p-6">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">{label}</span>
          <Icon className="h-4 w-4 text-muted-foreground" />
        </div>
        <div className="text-3xl font-bold mt-2">{value}</div>
      </CardContent>
    </Card>
  );
}

// ─────────── New Centre ───────────
function NewCentreDialog({ tenantId, onCreated }: { tenantId: string; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", code: "", suburb: "", licensed_capacity: 60 });
  const m = useMutation({
    mutationFn: async () => {
      const { error } = await dbUntyped.from("childcare_centres").insert({ ...form, tenant_id: tenantId });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Centre created"); setOpen(false); setForm({ name: "", code: "", suburb: "", licensed_capacity: 60 }); onCreated(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New centre</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>New childcare centre</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Code</Label><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
            <div><Label>Suburb</Label><Input value={form.suburb} onChange={(e) => setForm({ ...form, suburb: e.target.value })} /></div>
          </div>
          <div><Label>Licensed capacity</Label><Input type="number" value={form.licensed_capacity} onChange={(e) => setForm({ ...form, licensed_capacity: Number(e.target.value) })} /></div>
        </div>
        <DialogFooter><Button onClick={() => m.mutate()} disabled={!form.name || m.isPending}>Create</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─────────── Rooms ───────────
function RoomsPanel({ tenantId, centreId, rooms, attendance }: { tenantId: string; centreId: string; rooms: Room[]; attendance: Attendance[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", room_type: "standard", age_min_months: 0, age_max_months: 36, licensed_capacity: 12, educator_ratio: 5 });

  const presentByRoom = useMemo(() => {
    const map = new Map<string, number>();
    attendance.forEach((a) => {
      if (a.sign_in_at && !a.sign_out_at && !a.is_absent && a.room_id) {
        map.set(a.room_id, (map.get(a.room_id) ?? 0) + 1);
      }
    });
    return map;
  }, [attendance]);

  const m = useMutation({
    mutationFn: async () => {
      const { error } = await dbUntyped.from("childcare_rooms").insert({ ...form, tenant_id: tenantId, centre_id: centreId });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Room added"); setOpen(false); qc.invalidateQueries({ queryKey: ["cc_rooms"] }); },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div><CardTitle>Rooms</CardTitle><CardDescription>Live ratio status updates every 30s</CardDescription></div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Add room</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>New room</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Type</Label>
                  <Select value={form.room_type} onValueChange={(v) => setForm({ ...form, room_type: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="nursery">Nursery</SelectItem>
                      <SelectItem value="toddler">Toddler</SelectItem>
                      <SelectItem value="preschool">Preschool</SelectItem>
                      <SelectItem value="kinder">Kinder</SelectItem>
                      <SelectItem value="osh">OSHC</SelectItem>
                      <SelectItem value="standard">Standard</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div><Label>Capacity</Label><Input type="number" value={form.licensed_capacity} onChange={(e) => setForm({ ...form, licensed_capacity: +e.target.value })} /></div>
                <div><Label>Age min (months)</Label><Input type="number" value={form.age_min_months} onChange={(e) => setForm({ ...form, age_min_months: +e.target.value })} /></div>
                <div><Label>Age max (months)</Label><Input type="number" value={form.age_max_months} onChange={(e) => setForm({ ...form, age_max_months: +e.target.value })} /></div>
                <div className="col-span-2"><Label>Educator ratio (children per educator)</Label><Input type="number" value={form.educator_ratio} onChange={(e) => setForm({ ...form, educator_ratio: +e.target.value })} /></div>
              </div>
            </div>
            <DialogFooter><Button onClick={() => m.mutate()} disabled={!form.name || m.isPending}>Create</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Room</TableHead><TableHead>Type</TableHead><TableHead>Age</TableHead>
            <TableHead>Capacity</TableHead><TableHead>Ratio</TableHead><TableHead>Present now</TableHead><TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rooms.length === 0 ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No rooms yet</TableCell></TableRow> :
              rooms.map((r) => {
                const present = presentByRoom.get(r.id) ?? 0;
                const required = Math.ceil(present / Math.max(r.educator_ratio, 1));
                const over = present > r.licensed_capacity;
                return (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.name}</TableCell>
                    <TableCell><Badge variant="outline">{r.room_type}</Badge></TableCell>
                    <TableCell>{r.age_min_months}–{r.age_max_months}m</TableCell>
                    <TableCell>{r.licensed_capacity}</TableCell>
                    <TableCell>1:{r.educator_ratio}</TableCell>
                    <TableCell>
                      <span className={over ? "text-destructive font-semibold" : ""}>{present}</span>
                      <span className="text-muted-foreground"> · need {required} educator{required === 1 ? "" : "s"}</span>
                    </TableCell>
                    <TableCell>{over ? <Badge variant="destructive">Over capacity</Badge> : <Badge variant="secondary">{r.status}</Badge>}</TableCell>
                  </TableRow>
                );
              })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ─────────── Enrolments ───────────
function EnrolmentsPanel({ tenantId, centreId, rooms, enrolments }: { tenantId: string; centreId: string; rooms: Room[]; enrolments: Enrolment[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    child_first_name: "", child_last_name: "", child_date_of_birth: "",
    parent_name: "", parent_email: "", parent_phone: "",
    room_id: "", start_date: TODAY(), days_of_week: [1, 2, 3, 4, 5],
    ccs_eligible: false, ccs_percentage: "",
  });

  const m = useMutation({
    mutationFn: async () => {
      const payload: any = {
        tenant_id: tenantId, centre_id: centreId,
        room_id: form.room_id || null,
        child_first_name: form.child_first_name, child_last_name: form.child_last_name,
        child_date_of_birth: form.child_date_of_birth,
        parent_name: form.parent_name, parent_email: form.parent_email || null, parent_phone: form.parent_phone || null,
        start_date: form.start_date, status: "active",
        days_of_week: form.days_of_week,
        ccs_eligible: form.ccs_eligible,
        ccs_percentage: form.ccs_percentage ? Number(form.ccs_percentage) : null,
      };
      const { error } = await dbUntyped.from("childcare_enrolments").insert(payload);
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Enrolment created"); setOpen(false); qc.invalidateQueries({ queryKey: ["cc_enrolments"] }); },
    onError: (e: any) => toast.error(e.message),
  });

  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? "—";

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div><CardTitle>Enrolments</CardTitle><CardDescription>Children enrolled at this centre</CardDescription></div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />New enrolment</Button></DialogTrigger>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>New enrolment</DialogTitle></DialogHeader>
            <div className="space-y-3 max-h-[60vh] overflow-auto pr-2">
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Child first name</Label><Input value={form.child_first_name} onChange={(e) => setForm({ ...form, child_first_name: e.target.value })} /></div>
                <div><Label>Child last name</Label><Input value={form.child_last_name} onChange={(e) => setForm({ ...form, child_last_name: e.target.value })} /></div>
              </div>
              <div><Label>Date of birth</Label><Input type="date" value={form.child_date_of_birth} onChange={(e) => setForm({ ...form, child_date_of_birth: e.target.value })} /></div>
              <div><Label>Parent / guardian name</Label><Input value={form.parent_name} onChange={(e) => setForm({ ...form, parent_name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Parent email</Label><Input type="email" value={form.parent_email} onChange={(e) => setForm({ ...form, parent_email: e.target.value })} /></div>
                <div><Label>Parent phone</Label><Input value={form.parent_phone} onChange={(e) => setForm({ ...form, parent_phone: e.target.value })} /></div>
              </div>
              <div><Label>Room</Label>
                <Select value={form.room_id} onValueChange={(v) => setForm({ ...form, room_id: v })}>
                  <SelectTrigger><SelectValue placeholder="Select room" /></SelectTrigger>
                  <SelectContent>{rooms.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Start date</Label><Input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex items-center gap-2 mt-6">
                  <input id="ccs" type="checkbox" checked={form.ccs_eligible} onChange={(e) => setForm({ ...form, ccs_eligible: e.target.checked })} />
                  <Label htmlFor="ccs">CCS eligible</Label>
                </div>
                <div><Label>CCS %</Label><Input type="number" disabled={!form.ccs_eligible} value={form.ccs_percentage} onChange={(e) => setForm({ ...form, ccs_percentage: e.target.value })} /></div>
              </div>
            </div>
            <DialogFooter><Button onClick={() => m.mutate()} disabled={!form.child_first_name || !form.child_last_name || !form.child_date_of_birth || !form.parent_name || m.isPending}>Create</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Child</TableHead><TableHead>DOB</TableHead><TableHead>Parent</TableHead>
            <TableHead>Room</TableHead><TableHead>Start</TableHead><TableHead>CCS</TableHead><TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {enrolments.length === 0 ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No enrolments yet</TableCell></TableRow> :
              enrolments.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="font-medium">{e.child_first_name} {e.child_last_name}</TableCell>
                  <TableCell>{e.child_date_of_birth}</TableCell>
                  <TableCell>{e.parent_name}</TableCell>
                  <TableCell>{roomName(e.room_id)}</TableCell>
                  <TableCell>{e.start_date}</TableCell>
                  <TableCell>{e.ccs_eligible ? <Badge>CCS {e.ccs_percentage ?? "?"}%</Badge> : <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell><Badge variant={e.status === "active" ? "default" : "secondary"}>{e.status}</Badge></TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ─────────── Bookings ───────────
function BookingsPanel({ tenantId, centreId, rooms, enrolments, bookings }: { tenantId: string; centreId: string; rooms: Room[]; enrolments: Enrolment[]; bookings: Booking[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ enrolment_id: "", booking_date: TODAY(), session_type: "full_day", fee_amount: "" });

  const m = useMutation({
    mutationFn: async () => {
      const enrol = enrolments.find((e) => e.id === form.enrolment_id);
      const payload: any = {
        tenant_id: tenantId, centre_id: centreId,
        enrolment_id: form.enrolment_id, room_id: enrol?.room_id ?? null,
        booking_date: form.booking_date, session_type: form.session_type,
        fee_amount: form.fee_amount ? Number(form.fee_amount) : null,
      };
      const { error } = await dbUntyped.from("childcare_bookings").insert(payload);
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Booking created"); setOpen(false); qc.invalidateQueries({ queryKey: ["cc_bookings"] }); },
    onError: (e: any) => toast.error(e.message),
  });

  const childName = (id: string) => {
    const e = enrolments.find((x) => x.id === id);
    return e ? `${e.child_first_name} ${e.child_last_name}` : "—";
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div><CardTitle>Bookings</CardTitle><CardDescription>Upcoming sessions</CardDescription></div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm" disabled={enrolments.length === 0}><Plus className="h-4 w-4 mr-1" />Add booking</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>New booking</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Child</Label>
                <Select value={form.enrolment_id} onValueChange={(v) => setForm({ ...form, enrolment_id: v })}>
                  <SelectTrigger><SelectValue placeholder="Select child" /></SelectTrigger>
                  <SelectContent>{enrolments.map((e) => <SelectItem key={e.id} value={e.id}>{e.child_first_name} {e.child_last_name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Date</Label><Input type="date" value={form.booking_date} onChange={(e) => setForm({ ...form, booking_date: e.target.value })} /></div>
                <div><Label>Session</Label>
                  <Select value={form.session_type} onValueChange={(v) => setForm({ ...form, session_type: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="full_day">Full day</SelectItem>
                      <SelectItem value="half_day_am">Half day AM</SelectItem>
                      <SelectItem value="half_day_pm">Half day PM</SelectItem>
                      <SelectItem value="casual">Casual</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div><Label>Fee amount ($)</Label><Input type="number" step="0.01" value={form.fee_amount} onChange={(e) => setForm({ ...form, fee_amount: e.target.value })} /></div>
            </div>
            <DialogFooter><Button onClick={() => m.mutate()} disabled={!form.enrolment_id || m.isPending}>Create</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Date</TableHead><TableHead>Child</TableHead><TableHead>Session</TableHead><TableHead>Fee</TableHead><TableHead>Status</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {bookings.length === 0 ? <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No upcoming bookings</TableCell></TableRow> :
              bookings.map((b) => (
                <TableRow key={b.id}>
                  <TableCell>{b.booking_date}</TableCell>
                  <TableCell>{childName(b.enrolment_id)}</TableCell>
                  <TableCell><Badge variant="outline">{b.session_type.replace(/_/g, " ")}</Badge></TableCell>
                  <TableCell>{b.fee_amount != null ? `$${Number(b.fee_amount).toFixed(2)}` : "—"}</TableCell>
                  <TableCell><Badge variant={b.status === "confirmed" ? "default" : "secondary"}>{b.status}</Badge></TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ─────────── Kiosks ───────────
function KiosksPanel({ tenantId, centreId, kiosks }: { tenantId: string; centreId: string; kiosks: Kiosk[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ device_name: "" });

  const m = useMutation({
    mutationFn: async () => {
      const code = Math.random().toString(36).slice(2, 8).toUpperCase();
      const { error } = await dbUntyped.from("childcare_kiosk_devices").insert({
        tenant_id: tenantId, centre_id: centreId,
        device_name: form.device_name, device_code: code,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Kiosk registered"); setOpen(false); setForm({ device_name: "" }); qc.invalidateQueries({ queryKey: ["cc_kiosks"] }); },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div><CardTitle>Kiosk devices</CardTitle><CardDescription>Tablets at the front desk for parent sign-in</CardDescription></div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Register kiosk</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Register kiosk</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Device name</Label><Input value={form.device_name} onChange={(e) => setForm({ device_name: e.target.value })} placeholder="Front desk iPad" /></div>
            </div>
            <DialogFooter><Button onClick={() => m.mutate()} disabled={!form.device_name || m.isPending}>Register</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Device</TableHead><TableHead>Code</TableHead><TableHead>Paired</TableHead><TableHead>Last seen</TableHead></TableRow></TableHeader>
          <TableBody>
            {kiosks.length === 0 ? <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">No kiosks registered</TableCell></TableRow> :
              kiosks.map((k) => (
                <TableRow key={k.id}>
                  <TableCell className="font-medium">{k.device_name}</TableCell>
                  <TableCell><code className="px-2 py-1 bg-muted rounded text-xs">{k.device_code}</code></TableCell>
                  <TableCell>{k.paired ? <Badge>Paired</Badge> : <Badge variant="secondary">Pending</Badge>}</TableCell>
                  <TableCell>{k.last_seen_at ? new Date(k.last_seen_at).toLocaleString() : "—"}</TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ─────────── Sign-in ───────────
function SignInPanel({ tenantId, centreId, enrolments, attendance }: { tenantId: string; centreId: string; enrolments: Enrolment[]; attendance: Attendance[] }) {
  const qc = useQueryClient();
  const [signerName, setSignerName] = useState("");

  const todays = useMemo(() => {
    const map = new Map(attendance.map((a) => [a.enrolment_id, a]));
    return enrolments
      .filter((e) => e.status === "active")
      .map((e) => ({ enrolment: e, record: map.get(e.id) ?? null }));
  }, [enrolments, attendance]);

  const signIn = useMutation({
    mutationFn: async (enrolment: Enrolment) => {
      // Link this attendance to today's booking for the enrolment (if one
      // exists). The sign-out billing trigger no-ops when booking_id IS NULL,
      // so without this link real-time CCS never fires and billing falls to
      // the weekly batch only. If no booking is pre-created, booking_id stays
      // null and the weekly batch still covers it.
      const { data: booking } = await dbUntyped.from("childcare_bookings")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("enrolment_id", enrolment.id)
        .eq("booking_date", TODAY())
        .limit(1)
        .maybeSingle();

      const { error } = await dbUntyped.from("childcare_attendance").insert({
        tenant_id: tenantId, centre_id: centreId, enrolment_id: enrolment.id, room_id: enrolment.room_id,
        booking_id: booking?.id ?? null,
        attendance_date: TODAY(), sign_in_at: new Date().toISOString(), sign_in_by_name: signerName || "Front desk",
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Signed in"); qc.invalidateQueries({ queryKey: ["cc_attendance"] }); },
    onError: (e: any) => toast.error(e.message),
  });

  const signOut = useMutation({
    mutationFn: async (record: Attendance) => {
      const { error } = await dbUntyped.from("childcare_attendance").update({
        sign_out_at: new Date().toISOString(), sign_out_by_name: signerName || "Front desk",
      }).eq("id", record.id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Signed out"); qc.invalidateQueries({ queryKey: ["cc_attendance"] }); },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-4 flex flex-wrap items-center gap-3">
          <Label className="shrink-0">Signed in by</Label>
          <Input value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Parent / guardian name" className="max-w-xs" />
          <p className="text-xs text-muted-foreground">Recorded against each sign-in / sign-out event.</p>
        </CardContent>
      </Card>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {todays.length === 0 && <p className="text-muted-foreground col-span-full text-center py-8">No active enrolments to sign in</p>}
        {todays.map(({ enrolment, record }) => {
          const inOnly = record?.sign_in_at && !record?.sign_out_at;
          const done = record?.sign_in_at && record?.sign_out_at;
          return (
            <Card key={enrolment.id} className={inOnly ? "border-primary" : ""}>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold">{enrolment.child_first_name} {enrolment.child_last_name}</div>
                    <div className="text-xs text-muted-foreground">{enrolment.parent_name}</div>
                  </div>
                  {inOnly && <Badge>Present</Badge>}
                  {done && <Badge variant="secondary">Signed out</Badge>}
                </div>
                {record?.sign_in_at && <div className="text-xs text-muted-foreground">In: {new Date(record.sign_in_at).toLocaleTimeString()} {record.sign_in_by_name && `by ${record.sign_in_by_name}`}</div>}
                {record?.sign_out_at && <div className="text-xs text-muted-foreground">Out: {new Date(record.sign_out_at).toLocaleTimeString()} {record.sign_out_by_name && `by ${record.sign_out_by_name}`}</div>}
                <div className="flex gap-2">
                  {!record && <Button size="sm" className="flex-1" onClick={() => signIn.mutate(enrolment)} disabled={signIn.isPending}><LogIn className="h-4 w-4 mr-1" />Sign in</Button>}
                  {inOnly && <Button size="sm" variant="outline" className="flex-1" onClick={() => signOut.mutate(record!)} disabled={signOut.isPending}><LogOut className="h-4 w-4 mr-1" />Sign out</Button>}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
