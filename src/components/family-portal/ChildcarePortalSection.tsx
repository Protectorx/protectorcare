import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import {
  AlertTriangle, Baby, CalendarDays, FileText, Heart, Image as ImageIcon,
  Lock, Receipt, Shield, Stethoscope, Sun,
} from "lucide-react";
import { dbRpc } from "@/integrations/supabase/db";

type Enrolment = {
  id: string;
  centre_name: string | null;
  room_name: string | null;
  child_first_name: string;
  child_last_name: string;
  child_date_of_birth: string;
  start_date: string;
  end_date: string | null;
  days_of_week: number[];
  status: string;
  ccs_eligible: boolean;
  ccs_percentage: number | null;
};

type DailyReport = {
  id: string;
  enrolment_id: string;
  report_date: string;
  meals: any[];
  sleeps: any[];
  nappies: any[];
  toileting: any[];
  activities: any[];
  mood: string | null;
  photo_urls: string[];
  educator_notes: string | null;
  published_at: string | null;
  parent_viewed_at: string | null;
};

type HealthRecord = {
  enrolment_id: string;
  allergies: any[];
  medical_conditions: any[];
  asthma_action_plan_expiry: string | null;
  anaphylaxis_action_plan_expiry: string | null;
  immunisation_status: string | null;
  immunisation_last_verified: string | null;
  immunisation_next_due: string | null;
  gp_name: string | null;
  gp_phone: string | null;
  medicare_number: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relationship: string | null;
  notes: string | null;
};

type Booking = {
  id: string;
  enrolment_id: string;
  booking_date: string;
  session_type: string;
  start_time: string | null;
  end_time: string | null;
  status: string;
  fee_cents: number | null;
};

type Attendance = {
  id: string;
  enrolment_id: string;
  attendance_date: string;
  sign_in_at: string | null;
  sign_out_at: string | null;
  is_absent: boolean;
  absence_code: string | null;
};

type CcsClaim = {
  id: string;
  enrolment_id: string;
  week_start: string;
  hours_attended: number;
  hourly_fee_cents: number;
  ccs_percent: number;
  ccs_subsidy_cents: number;
  parent_gap_cents: number;
  status: string;
  submitted_at: string | null;
  ccs_error_message: string | null;
};

type Invoice = {
  id: string;
  invoice_number: string;
  status: string;
  subtotal: number;
  tax_amount: number;
  total: number;
  due_date: string | null;
  issued_date: string | null;
  invoice_type: string | null;
  reference: string | null;
};

type Props = {
  // null for logged-in (JWT) families; the health-update RPC resolves them via
  // auth.uid() when the token is absent.
  accessToken: string | null;
  enrolments: Enrolment[];
  dailyReports: DailyReport[];
  healthRecords: HealthRecord[];
  bookings: Booking[];
  attendance: Attendance[];
  ccsClaims: CcsClaim[];
  invoices: Invoice[];
};

const cents = (c: number | null | undefined) => `$${(((c ?? 0) / 100).toFixed(2))}`;

export default function ChildcarePortalSection(props: Props) {
  const { accessToken, enrolments } = props;
  const qc = useQueryClient();

  const [selectedEnrolmentId, setSelectedEnrolmentId] = useState<string>(
    enrolments[0]?.id ?? "",
  );
  const [tab, setTab] = useState("today");
  const [openReportId, setOpenReportId] = useState<string | null>(null);

  const enrolment = enrolments.find((e) => e.id === selectedEnrolmentId);

  // Filter all data by selected enrolment.
  const filtReports = useMemo(
    () => props.dailyReports.filter((r) => r.enrolment_id === selectedEnrolmentId),
    [props.dailyReports, selectedEnrolmentId],
  );
  const health = useMemo(
    () => props.healthRecords.find((h) => h.enrolment_id === selectedEnrolmentId),
    [props.healthRecords, selectedEnrolmentId],
  );
  const filtBookings = useMemo(
    () => props.bookings.filter((b) => b.enrolment_id === selectedEnrolmentId),
    [props.bookings, selectedEnrolmentId],
  );
  const filtAttendance = useMemo(
    () => props.attendance.filter((a) => a.enrolment_id === selectedEnrolmentId),
    [props.attendance, selectedEnrolmentId],
  );
  const filtCcs = useMemo(
    () => props.ccsClaims.filter((c) => c.enrolment_id === selectedEnrolmentId),
    [props.ccsClaims, selectedEnrolmentId],
  );
  // Invoices are per-guardian, not per-enrolment, so always show all.
  const invoices = props.invoices;

  const todayStr = new Date().toISOString().split("T")[0];
  const todayBooking = filtBookings.find((b) => b.booking_date === todayStr);
  const latestReport = filtReports[0];

  // ─── Health record edit (whitelisted fields only) ─────────────────────
  const [editForm, setEditForm] = useState<Partial<HealthRecord> | null>(null);

  const updateHealth = useMutation({
    mutationFn: async (patch: Record<string, string | null>) => {
      if (!enrolment) throw new Error("No enrolment selected");
      const { data, error } = await dbRpc("family_portal_update_health_record",
        {
          _token: accessToken,
          _enrolment_id: enrolment.id,
          _patch: patch as any,
        },
      );
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => {
      toast.success("Saved. Centre staff will be notified.");
      setEditForm(null);
      // Invalidate the whole family_portal_data prefix: the query is keyed by
      // the user id for logged-in (JWT) families and by access token for the
      // legacy flow, so match on the prefix rather than a specific suffix.
      qc.invalidateQueries({ queryKey: ["family_portal_data"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!enrolment) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-muted-foreground">
          <Baby className="h-10 w-10 mx-auto mb-3 opacity-50" />
          <p>No active childcare enrolments on file.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Child banner */}
      <Card className="border-primary/20 bg-primary/5">
        <CardContent className="py-4 flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="font-semibold text-lg">
              {enrolment.child_first_name} {enrolment.child_last_name}
            </h2>
            <p className="text-sm text-muted-foreground">
              {enrolment.centre_name || "Centre"}
              {enrolment.room_name && ` • ${enrolment.room_name}`}
              {" • "}DOB {format(parseISO(enrolment.child_date_of_birth), "dd MMM yyyy")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {enrolments.length > 1 && (
              <Select value={selectedEnrolmentId} onValueChange={setSelectedEnrolmentId}>
                <SelectTrigger className="w-[200px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {enrolments.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.child_first_name} {e.child_last_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Badge variant={enrolment.status === "active" ? "default" : "secondary"} className="capitalize">
              {enrolment.status}
            </Badge>
          </div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex flex-wrap h-auto gap-1 p-1">
          <TabsTrigger value="today" className="gap-1.5 text-xs"><Sun className="h-3.5 w-3.5" /> Today</TabsTrigger>
          <TabsTrigger value="reports" className="gap-1.5 text-xs"><FileText className="h-3.5 w-3.5" /> Daily Reports</TabsTrigger>
          <TabsTrigger value="health" className="gap-1.5 text-xs"><Heart className="h-3.5 w-3.5" /> Health Record</TabsTrigger>
          <TabsTrigger value="bookings" className="gap-1.5 text-xs"><CalendarDays className="h-3.5 w-3.5" /> Bookings</TabsTrigger>
          <TabsTrigger value="statements" className="gap-1.5 text-xs"><Receipt className="h-3.5 w-3.5" /> Statements</TabsTrigger>
        </TabsList>

        {/* Today */}
        <TabsContent value="today" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Today's Booking</CardTitle></CardHeader>
            <CardContent>
              {todayBooking ? (
                <div className="text-sm">
                  <p className="font-medium capitalize">{todayBooking.session_type.replace("_", " ")}</p>
                  <p className="text-muted-foreground">
                    {todayBooking.start_time || "—"} – {todayBooking.end_time || "—"} • {todayBooking.status}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No booking scheduled today.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Latest Daily Report</CardTitle>
              {latestReport && (
                <CardDescription>{format(parseISO(latestReport.report_date), "EEEE, dd MMM yyyy")}</CardDescription>
              )}
            </CardHeader>
            <CardContent>
              {latestReport ? (
                <ReportSummary report={latestReport} onOpen={() => { setOpenReportId(latestReport.id); setTab("reports"); }} />
              ) : (
                <p className="text-sm text-muted-foreground">No daily reports published yet.</p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Daily Reports */}
        <TabsContent value="reports" className="space-y-3">
          {filtReports.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-muted-foreground">
              <FileText className="h-10 w-10 mx-auto mb-3 opacity-50" />
              <p>No daily reports published yet.</p>
            </CardContent></Card>
          ) : (
            filtReports.map((r) => (
              <Card key={r.id}>
                <CardHeader className="pb-2 flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-sm">{format(parseISO(r.report_date), "EEEE, dd MMM yyyy")}</CardTitle>
                    {r.mood && <Badge variant="outline" className="mt-1 capitalize text-xs">{r.mood}</Badge>}
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setOpenReportId(openReportId === r.id ? null : r.id)}>
                    {openReportId === r.id ? "Hide" : "View"}
                  </Button>
                </CardHeader>
                {openReportId === r.id && (
                  <CardContent className="space-y-4">
                    <ReportDetail report={r} />
                  </CardContent>
                )}
              </Card>
            ))
          )}
        </TabsContent>

        {/* Health Record */}
        <TabsContent value="health" className="space-y-4">
          <Card className="border-destructive/15 bg-destructive/15 dark:bg-destructive/15">
            <CardContent className="py-3 flex gap-2 items-start">
              <Lock className="h-4 w-4 text-destructive mt-0.5 flex-shrink-0" />
              <p className="text-xs text-destructive dark:text-destructive">
                Allergies, medical conditions, action plans, and immunisation status are managed by the centre.
                To update these, contact your centre director — they're updated only with proof and operator review for child safety.
              </p>
            </CardContent>
          </Card>

          {/* Read-only medical sections */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-destructive" /> Allergies</CardTitle>
            </CardHeader>
            <CardContent>
              {(health?.allergies?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">None recorded.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {health!.allergies.map((a: any, i: number) => (
                    <li key={i} className="flex items-center justify-between border rounded p-2">
                      <span>{a.name || a.allergen || "Unnamed allergen"}</span>
                      {a.severity && <Badge variant={a.severity === "severe" ? "destructive" : "secondary"} className="capitalize">{a.severity}</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><Stethoscope className="h-4 w-4" /> Medical Conditions</CardTitle>
            </CardHeader>
            <CardContent>
              {(health?.medical_conditions?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">None recorded.</p>
              ) : (
                <ul className="space-y-1 text-sm list-disc pl-4">
                  {health!.medical_conditions.map((c: any, i: number) => (
                    <li key={i}>{c.name || c.condition || JSON.stringify(c)}</li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Action Plans & Immunisation</CardTitle></CardHeader>
            <CardContent className="text-sm space-y-1">
              <p>Asthma plan expiry: <span className="text-muted-foreground">{health?.asthma_action_plan_expiry ? format(parseISO(health.asthma_action_plan_expiry), "dd MMM yyyy") : "—"}</span></p>
              <p>Anaphylaxis plan expiry: <span className="text-muted-foreground">{health?.anaphylaxis_action_plan_expiry ? format(parseISO(health.anaphylaxis_action_plan_expiry), "dd MMM yyyy") : "—"}</span></p>
              <p>Immunisation status: <span className="text-muted-foreground capitalize">{health?.immunisation_status || "unknown"}</span></p>
              {health?.immunisation_last_verified && (
                <p>Last verified: <span className="text-muted-foreground">{format(parseISO(health.immunisation_last_verified), "dd MMM yyyy")}</span></p>
              )}
            </CardContent>
          </Card>

          {/* Editable */}
          <Card className="border-primary/30">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm flex items-center gap-2"><Shield className="h-4 w-4 text-primary" /> You Can Update</CardTitle>
                <CardDescription className="text-xs">Emergency contact, GP, Medicare, notes.</CardDescription>
              </div>
              {!editForm && (
                <Button size="sm" variant="outline" onClick={() => setEditForm({
                  emergency_contact_name: health?.emergency_contact_name ?? "",
                  emergency_contact_phone: health?.emergency_contact_phone ?? "",
                  emergency_contact_relationship: health?.emergency_contact_relationship ?? "",
                  gp_name: health?.gp_name ?? "",
                  gp_phone: health?.gp_phone ?? "",
                  medicare_number: health?.medicare_number ?? "",
                  notes: health?.notes ?? "",
                })}>Edit</Button>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {editForm ? (
                <>
                  <FieldEdit label="Emergency contact name" value={editForm.emergency_contact_name ?? ""} onChange={(v) => setEditForm({ ...editForm, emergency_contact_name: v })} />
                  <FieldEdit label="Emergency contact phone" value={editForm.emergency_contact_phone ?? ""} onChange={(v) => setEditForm({ ...editForm, emergency_contact_phone: v })} />
                  <FieldEdit label="Relationship" value={editForm.emergency_contact_relationship ?? ""} onChange={(v) => setEditForm({ ...editForm, emergency_contact_relationship: v })} />
                  <FieldEdit label="GP name" value={editForm.gp_name ?? ""} onChange={(v) => setEditForm({ ...editForm, gp_name: v })} />
                  <FieldEdit label="GP phone" value={editForm.gp_phone ?? ""} onChange={(v) => setEditForm({ ...editForm, gp_phone: v })} />
                  <FieldEdit label="Medicare number" value={editForm.medicare_number ?? ""} onChange={(v) => setEditForm({ ...editForm, medicare_number: v })} />
                  <div>
                    <Label className="text-xs">Notes</Label>
                    <Textarea rows={3} value={editForm.notes ?? ""} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} />
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={updateHealth.isPending} onClick={() => {
                      // Strip empty strings to nulls so we don't blank fields by accident? Send all keys present.
                      const patch: Record<string, string | null> = {};
                      (Object.keys(editForm) as Array<keyof HealthRecord>).forEach((k) => {
                        const v = (editForm as any)[k];
                        if (typeof v === "string") patch[k as string] = v.length > 0 ? v : null;
                      });
                      if (Object.keys(patch).length === 0) { toast.error("Nothing to save"); return; }
                      updateHealth.mutate(patch);
                    }}>{updateHealth.isPending ? "Saving…" : "Save changes"}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditForm(null)}>Cancel</Button>
                  </div>
                </>
              ) : (
                <div className="text-sm space-y-1">
                  <p><span className="text-muted-foreground">Emergency:</span> {health?.emergency_contact_name || "—"} {health?.emergency_contact_phone && `(${health.emergency_contact_phone})`} {health?.emergency_contact_relationship && `— ${health.emergency_contact_relationship}`}</p>
                  <p><span className="text-muted-foreground">GP:</span> {health?.gp_name || "—"} {health?.gp_phone && `(${health.gp_phone})`}</p>
                  <p><span className="text-muted-foreground">Medicare:</span> {health?.medicare_number || "—"}</p>
                  <p><span className="text-muted-foreground">Notes:</span> {health?.notes || "—"}</p>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Bookings */}
        <TabsContent value="bookings" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Upcoming (next 14 days)</CardTitle></CardHeader>
            <CardContent>
              {filtBookings.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No upcoming bookings.</p>
              ) : (
                <Table>
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Session</TableHead><TableHead>Time</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {filtBookings.map((b) => (
                      <TableRow key={b.id}>
                        <TableCell className="text-sm">{format(parseISO(b.booking_date), "EEE dd MMM")}</TableCell>
                        <TableCell className="text-sm capitalize">{b.session_type.replace("_", " ")}</TableCell>
                        <TableCell className="text-sm">{b.start_time || "—"}–{b.end_time || "—"}</TableCell>
                        <TableCell><Badge variant="secondary" className="capitalize text-xs">{b.status}</Badge></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Recent Attendance</CardTitle></CardHeader>
            <CardContent>
              {filtAttendance.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No attendance records yet.</p>
              ) : (
                <Table>
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>In</TableHead><TableHead>Out</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {filtAttendance.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="text-sm">{format(parseISO(a.attendance_date), "EEE dd MMM")}</TableCell>
                        <TableCell className="text-sm">{a.sign_in_at ? format(parseISO(a.sign_in_at), "HH:mm") : "—"}</TableCell>
                        <TableCell className="text-sm">{a.sign_out_at ? format(parseISO(a.sign_out_at), "HH:mm") : "—"}</TableCell>
                        <TableCell><Badge variant={a.is_absent ? "outline" : "default"} className="text-xs">{a.is_absent ? `Absent${a.absence_code ? ` (${a.absence_code})` : ""}` : "Present"}</Badge></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Statements */}
        <TabsContent value="statements" className="space-y-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Invoices (last 12 months)</CardTitle>
              <CardDescription className="text-xs">Use your browser's print dialog to save a copy as PDF.</CardDescription>
            </CardHeader>
            <CardContent>
              {invoices.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No invoices on file.</p>
              ) : (
                <Table>
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Number</TableHead><TableHead>Total</TableHead><TableHead>Status</TableHead><TableHead></TableHead></TableRow></TableHeader>
                  <TableBody>
                    {invoices.map((inv) => (
                      <TableRow key={inv.id}>
                        <TableCell className="text-sm">{inv.issued_date ? format(parseISO(inv.issued_date), "dd MMM yyyy") : "—"}</TableCell>
                        <TableCell className="text-sm font-mono">{inv.invoice_number}</TableCell>
                        <TableCell className="text-sm">${Number(inv.total ?? 0).toFixed(2)}</TableCell>
                        <TableCell><Badge variant={inv.status === "paid" ? "default" : "secondary"} className="capitalize text-xs">{inv.status}</Badge></TableCell>
                        <TableCell>
                          <Button size="sm" variant="ghost" onClick={() => printInvoice(inv)}>Print / PDF</Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">CCS Subsidy Statement (last 90 days)</CardTitle>
              <CardDescription className="text-xs">Per-week subsidy and parent gap.</CardDescription>
            </CardHeader>
            <CardContent>
              {filtCcs.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No CCS records yet.</p>
              ) : (
                <>
                  <div className="flex justify-end mb-2">
                    <Button size="sm" variant="outline" onClick={() => printCcs(enrolment, filtCcs)}>Print / PDF</Button>
                  </div>
                  <Table>
                    <TableHeader><TableRow><TableHead>Week</TableHead><TableHead>Hrs</TableHead><TableHead>Fee</TableHead><TableHead>CCS%</TableHead><TableHead>Subsidy</TableHead><TableHead>Gap</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {filtCcs.map((c) => (
                        <TableRow key={c.id}>
                          <TableCell className="text-sm">{format(parseISO(c.week_start), "dd MMM")}</TableCell>
                          <TableCell className="text-sm">{Number(c.hours_attended).toFixed(1)}</TableCell>
                          <TableCell className="text-sm">{cents(c.hourly_fee_cents * Number(c.hours_attended))}</TableCell>
                          <TableCell className="text-sm">{Number(c.ccs_percent).toFixed(0)}%</TableCell>
                          <TableCell className="text-sm">{cents(c.ccs_subsidy_cents)}</TableCell>
                          <TableCell className="text-sm">{cents(c.parent_gap_cents)}</TableCell>
                          <TableCell><Badge variant={c.status === "approved" ? "default" : "secondary"} className="capitalize text-xs">{c.status}</Badge></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ─── Sub-components ─────────────────────────────────────────────────────── */

function FieldEdit({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <Label className="text-xs">{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function ReportSummary({ report, onOpen }: { report: DailyReport; onOpen: () => void }) {
  return (
    <div className="space-y-2 text-sm">
      <div className="flex gap-3 flex-wrap">
        {report.mood && <Badge variant="outline" className="capitalize">{report.mood}</Badge>}
        <span className="text-muted-foreground">{report.meals.length} meals</span>
        <span className="text-muted-foreground">{report.sleeps.length} sleeps</span>
        {report.nappies.length > 0 && <span className="text-muted-foreground">{report.nappies.length} nappies</span>}
        {report.activities.length > 0 && <span className="text-muted-foreground">{report.activities.length} activities</span>}
        {report.photo_urls.length > 0 && (
          <span className="text-muted-foreground inline-flex items-center gap-1"><ImageIcon className="h-3 w-3" /> {report.photo_urls.length}</span>
        )}
      </div>
      {report.educator_notes && <p className="text-xs text-muted-foreground line-clamp-2">{report.educator_notes}</p>}
      <Button size="sm" variant="ghost" onClick={onOpen}>Open full report →</Button>
    </div>
  );
}

function ReportDetail({ report }: { report: DailyReport }) {
  return (
    <div className="space-y-3 text-sm">
      {report.photo_urls.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-2">
          {report.photo_urls.map((u, i) => (
            <img key={i} src={u} alt={`Photo ${i + 1}`} className="h-32 w-32 object-cover rounded flex-shrink-0" loading="lazy" />
          ))}
        </div>
      )}
      <ReportBlock title="Meals" items={report.meals} />
      <ReportBlock title="Sleeps" items={report.sleeps} />
      <ReportBlock title="Nappies / Toileting" items={[...report.nappies, ...report.toileting]} />
      <ReportBlock title="Activities" items={report.activities} />
      {report.educator_notes && (
        <div>
          <p className="font-medium text-xs">Educator notes</p>
          <p className="text-muted-foreground whitespace-pre-line">{report.educator_notes}</p>
        </div>
      )}
    </div>
  );
}

function ReportBlock({ title, items }: { title: string; items: any[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div>
      <p className="font-medium text-xs">{title}</p>
      <ul className="text-muted-foreground text-xs list-disc pl-4 space-y-0.5">
        {items.map((it, i) => (
          <li key={i}>{typeof it === "string" ? it : (it.label || it.type || it.name || JSON.stringify(it))}{it.time && ` — ${it.time}`}{it.notes && ` — ${it.notes}`}</li>
        ))}
      </ul>
    </div>
  );
}

/* ─── Print-friendly PDF helpers (browser Save-as-PDF). ─────────────────── */

// Escape every DB/free-text value before it is interpolated into the
// document.write() HTML below. Without this, a child name or invoice reference
// like `<img src=x onerror=...>` executes JS in the same-origin print popup and
// can read the Supabase session tokens from localStorage (account takeover).
function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function openPrintWindow(html: string) {
  // No "noopener" — it makes window.open() return null, which we would misread
  // as a blocked pop-up (and w.document.write below would throw on null).
  const w = window.open("", "_blank", "width=900,height=1000");
  if (!w) { toast.error("Pop-ups blocked. Allow pop-ups to print."); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Statement</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; padding: 24px; color: #111; }
      h1 { font-size: 18px; margin: 0 0 4px; }
      h2 { font-size: 14px; margin: 16px 0 4px; }
      table { border-collapse: collapse; width: 100%; margin-top: 8px; font-size: 12px; }
      th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
      th { background: #f5f5f5; }
      .muted { color: #666; font-size: 12px; }
      @media print { button { display: none; } }
    </style></head><body>${html}<script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`);
  w.document.close();
}

function printInvoice(inv: Invoice) {
  openPrintWindow(`
    <h1>Invoice ${esc(inv.invoice_number)}</h1>
    <p class="muted">Issued ${esc(inv.issued_date || "—")} • Due ${esc(inv.due_date || "—")} • Status: ${esc(inv.status)}</p>
    <table>
      <tr><th>Subtotal</th><td>$${Number(inv.subtotal ?? 0).toFixed(2)}</td></tr>
      <tr><th>Tax</th><td>$${Number(inv.tax_amount ?? 0).toFixed(2)}</td></tr>
      <tr><th>Total</th><td>$${Number(inv.total ?? 0).toFixed(2)}</td></tr>
      ${inv.reference ? `<tr><th>Reference</th><td>${esc(inv.reference)}</td></tr>` : ""}
    </table>
  `);
}

function printCcs(enrolment: Enrolment, rows: CcsClaim[]) {
  const body = rows.map((c) => `
    <tr>
      <td>${esc(c.week_start)}</td>
      <td>${Number(c.hours_attended).toFixed(1)}</td>
      <td>${(c.ccs_percent).toFixed(0)}%</td>
      <td>$${(c.ccs_subsidy_cents / 100).toFixed(2)}</td>
      <td>$${(c.parent_gap_cents / 100).toFixed(2)}</td>
      <td>${esc(c.status)}</td>
    </tr>`).join("");
  openPrintWindow(`
    <h1>CCS Subsidy Statement</h1>
    <p class="muted">${esc(enrolment.child_first_name)} ${esc(enrolment.child_last_name)} — last 90 days</p>
    <table>
      <thead><tr><th>Week</th><th>Hours</th><th>CCS%</th><th>Subsidy</th><th>Gap</th><th>Status</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
  `);
}
