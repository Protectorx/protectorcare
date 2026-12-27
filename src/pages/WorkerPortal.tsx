import { orgToday } from "@/lib/org-date";
import { useState, useMemo, useEffect } from "react";
import { ClientRiskSummary } from "@/components/worker/ClientRiskSummary";
import { CalendarFeedCard } from "@/components/calendar/CalendarFeedCard";
import { isTelehealthUrl, telehealthHost } from "@/lib/calendar-feed";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation, migrateMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { Link, Navigate } from "react-router-dom";
import { useCoordinationAccess } from "@/hooks/use-coordination";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { QueryError } from "@/components/QueryError";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SpeakUpLinks } from "@/components/SpeakUpLinks";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WorkerReadinessPanel } from "@/components/worker/WorkerReadinessPanel";
import { WorkerTaxCard } from "@/components/worker/WorkerTaxCard";
import { useSetMyDateOfBirth } from "@/hooks/use-worker-readiness";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  CalendarDays, Clock, MapPin, LogIn, LogOut, Shield, CheckCircle2,
  User, AlertTriangle, FileText, Heart, Award, ChevronRight, Wallet, Download,
  Lock, Send, Timer, Users, MessageSquare, Ticket, CalendarOff, Plane, Receipt, Megaphone, LifeBuoy,
  Loader2, Baby,
} from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { enqueueWrite } from "@/lib/offline/sync-queue";
import { OfflineIndicator } from "@/components/OfflineIndicator";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { cacheWorkerShifts, readWorkerShifts, cacheWorkerAttendance, readWorkerAttendance, getWorkerCacheStamp, clearWorkerCache } from "@/lib/offline/worker-cache";
import { RequiresOnline } from "@/components/worker/RequiresOnline";
import { SleepoverActiveLog } from "@/components/worker/SleepoverActiveLog";
import WorkerHelpTab from "@/components/worker/WorkerHelpTab";
import { offlineDb } from "@/lib/offline/db";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import WorkerTimesheetsTab from "@/components/worker/WorkerTimesheetsTab";
import WorkerUnavailabilityTab from "@/components/worker/WorkerUnavailabilityTab";
import WorkerLeaveTab from "@/components/worker/WorkerLeaveTab";
import WorkerPayslipsTab from "@/components/worker/WorkerPayslipsTab";
import WorkerExpensesTab from "@/components/worker/WorkerExpensesTab";
import WorkerDocumentsTab from "@/components/worker/WorkerDocumentsTab";
import WorkerShiftOffersTab from "@/components/worker/WorkerShiftOffersTab";
import WorkerKeyWorkerTab from "@/components/worker/WorkerKeyWorkerTab";
import { ecApi } from "@/lib/early-childhood";
import ShiftCompletionWizard from "@/components/compliance/ShiftCompletionWizard";
import PreShiftComplianceDialog from "@/components/compliance/PreShiftComplianceDialog";
import { ClientAlertsPanel } from "@/components/clients/ClientAlertsPanel";
import MessagingCenter from "@/components/MessagingCenter";
import MessagingLauncher from "@/components/MessagingLauncher";
import { checkShiftGeofence, logGeofenceViolation } from "@/lib/geofence-engine";
import { hasBlockingExpiredDocuments } from "@/lib/document-compliance";
import { withinShiftWindow } from "@/lib/worker-mobile";
import WorkerSupportTickets from "@/components/WorkerSupportTickets";
import { WorkerTeamLinks } from "@/components/worker/WorkerTeamLinks";
import { format, isToday, isTomorrow, parseISO, differenceInMinutes } from "date-fns";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { segmentOf, shiftBillingCode, terminologyFor } from "@/lib/segment-config";

/* ─── SLA Countdown ─── */
function SlaCountdown({ shiftDate, endTime }: { shiftDate: string; endTime: string }) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const iv = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(iv);
  }, []);

  const deadline = new Date(`${shiftDate}T${endTime}`);
  deadline.setHours(deadline.getHours() + 2);
  const minsLeft = differenceInMinutes(deadline, now);

  if (minsLeft <= 0) return <Badge variant="destructive" className="text-xs">⏰ OVERDUE</Badge>;
  const hrs = Math.floor(minsLeft / 60);
  const mins = minsLeft % 60;
  const color = minsLeft > 60 ? "text-primary" : minsLeft > 30 ? "text-warning-emphasis" : "text-destructive";
  return (
    <span className={`text-xs font-medium flex items-center gap-1 ${color}`}>
      <Timer className="h-3 w-3" />
      {hrs}h {mins}m remaining
    </span>
  );
}

/* ─── Worker Self-Link Flow ─── */
function WorkerSelfLinkFlow({ userId, tenantId }: { userId?: string; tenantId?: string | null }) {
  const [claiming, setClaiming] = useState(false);
  const [requestSent, setRequestSent] = useState(false);
  const qc = useQueryClient();

  const { data: matchedEmployee, isLoading: matchLoading, error: matchError, refetch: refetchMatch, isFetching: matchFetching } = useQuery({
    queryKey: ["worker_email_match", userId],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data: authUser, error: error2 } = await supabase.auth.getUser();
      if (error2) throw error2;
      const email = authUser?.user?.email;
      if (!email) return null;
      const { data, error } = await supabase
        .from("employees")
        .select("id, full_name, department, email")
        .eq("email", email)
        .eq("is_active", true)
        .is("user_id", null)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!userId,
  });

  const claimRecord = useMutation({
    mutationFn: async () => {
      if (!matchedEmployee || !userId) throw new Error("No match");
      await updateMutation("employees", matchedEmployee.id, {
        user_id: userId, updated_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_employee_record"] });
      toast.success("Account linked successfully!");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const requestAccess = async () => {
    if (!tenantId || !userId) return;
    try {
      const { data: authUser } = await supabase.auth.getUser();
      await insertMutation("approval_requests", {
        tenant_id: tenantId,
        title: "Worker Portal Access Request",
        description: `User ${authUser?.user?.email || userId} is requesting to be linked to an employee record.`,
        request_type: "worker_access",
        requested_by: userId,
        // The admin queue (Portal Requests) needs an unambiguous target for "approve" — approving
        // means linking THIS auth user to an employee record, so name the user explicitly rather
        // than leaving the reviewer to parse the description.
        entity_type: "auth_user",
        entity_id: userId,
        status: "pending",
      }, { tenantId: tenantId!, userId: userId! });
      setRequestSent(true);
      toast.success("Access request submitted. An admin will review it.");
    } catch {
      toast.error("Failed to submit request");
    }
  };

  return (
    <div className="flex flex-col items-center justify-center h-[60vh] gap-4">
      <User className="h-16 w-16 text-muted-foreground" />
      <h2 className="text-xl font-semibold">Worker Portal</h2>
      {matchError ? (
        <div className="max-w-md w-full">
          <QueryError what="your employee record" error={matchError} onRetry={() => void refetchMatch()} retrying={matchFetching} />
        </div>
      ) : matchLoading ? (
        <p className="text-muted-foreground">Checking for matching employee record…</p>
      ) : matchedEmployee ? (
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="text-base">Employee Record Found</CardTitle>
            <CardDescription>
              We found an employee record matching your email. Claim it to access your portal.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-sm space-y-1">
              <p><span className="text-muted-foreground">Name:</span> {matchedEmployee.full_name}</p>
              <p><span className="text-muted-foreground">Department:</span> {matchedEmployee.department || "—"}</p>
              <p><span className="text-muted-foreground">Email:</span> {matchedEmployee.email}</p>
            </div>
            <Button className="w-full" onClick={() => claimRecord.mutate()} disabled={claimRecord.isPending}>
              {claimRecord.isPending ? "Linking…" : "Link This Account"}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card className="max-w-md w-full">
          <CardContent className="py-8 text-center space-y-4">
            <AlertTriangle className="h-10 w-10 text-muted-foreground mx-auto" />
            <p className="text-muted-foreground">
              No employee record matches your email address.
            </p>
            {requestSent ? (
              <Badge variant="secondary" className="text-sm py-1 px-3">
                <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" /> Request Submitted
              </Badge>
            ) : (
              <Button onClick={requestAccess} className="w-full">
                <Send className="h-4 w-4 mr-2" /> Request Access
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              An administrator will review your request and link your account.
            </p>
          </CardContent>
        </Card>
      )}
      {/* Audit fix: this screen renders outside AppLayout (no sidebar) and previously had NO way
          out — a worker whose record wasn't linked yet was simply trapped here. */}
      <Button
        variant="ghost"
        size="sm"
        onClick={async () => { await supabase.auth.signOut(); window.location.assign("/login"); }}
      >
        <LogOut className="h-4 w-4 mr-1" /> Sign out
      </Button>
    </div>
  );
}

/* ─── Change Request Dialog ─── */
function ChangeRequestDialog({ open, onClose, section, employee, tenantId, userId }: {
  open: boolean; onClose: () => void; section: string; employee: any; tenantId?: string | null; userId?: string;
}) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const qc = useQueryClient();

  const fieldDefs: Record<string, { label: string; key: string }[]> = {
    emergency_contact: [
      { label: "Emergency Contact Name", key: "emergency_contact_name" },
      { label: "Emergency Contact Phone", key: "emergency_contact_phone" },
      { label: "Relationship", key: "emergency_contact_relationship" },
    ],
    bank: [
      { label: "BSB", key: "bank_bsb" },
      { label: "Account Number", key: "bank_account_number" },
      { label: "Account Name", key: "bank_account_name" },
    ],
    super: [
      { label: "Super Fund Name", key: "super_fund_name" },
      { label: "Member Number", key: "super_member_number" },
      { label: "USI", key: "super_usi" },
    ],
  };

  useEffect(() => {
    if (open) {
      const init: Record<string, string> = {};
      (fieldDefs[section] || []).forEach(f => { init[f.key] = employee?.[f.key] || ""; });
      setFields(init);
    }
  }, [open, section]);

  const submit = useMutation({
    mutationFn: async () => {
      if (!tenantId || !userId || !employee?.id) throw new Error("Missing data");
      await insertMutation("profile_change_requests", {
        tenant_id: tenantId,
        employee_id: employee.id,
        requested_by: userId,
        field_section: section,
        requested_changes: fields,
        status: "pending",
      }, { tenantId: tenantId!, userId: userId! });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_change_requests"] });
      logAuditAction(tenantId, userId, "change_request_created", "profile_change_requests", undefined, null, { section, ...fields });
      toast.success("Change request submitted for admin approval");
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const sectionLabels: Record<string, string> = {
    emergency_contact: "Emergency Contact",
    bank: "Bank Details",
    super: "Superannuation",
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Request Change — {sectionLabels[section] || section}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Submit your requested changes below. An administrator will review and approve them.
          </p>
          {(fieldDefs[section] || []).map(f => (
            <div key={f.key}>
              <Label className="text-xs">{f.label}</Label>
              <Input
                value={fields[f.key] || ""}
                onChange={e => setFields(p => ({ ...p, [f.key]: e.target.value }))}
                placeholder={`New ${f.label.toLowerCase()}`}
              />
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => submit.mutate()} disabled={submit.isPending}>
            {submit.isPending ? "Submitting…" : "Submit Request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Worker Profile Sub-Tab (Rewritten) ─── */
// Date of birth: read-only once on file (identity — a manager corrects it). When it's missing the
// readiness checklist asks for it, so the worker can fill it in here (set_my_date_of_birth).
function MyDateOfBirth({ value }: { value: string | null }) {
  const save = useSetMyDateOfBirth();
  const [dob, setDob] = useState("");
  if (value) {
    return (
      <div>
        <Label className="text-xs text-muted-foreground flex items-center gap-1"><Lock className="h-3 w-3" /> Date of birth</Label>
        <p className="font-medium">{new Date(`${value}T00:00:00`).toLocaleDateString()}</p>
      </div>
    );
  }
  return (
    <div>
      <Label htmlFor="my-dob" className="text-xs text-muted-foreground">Date of birth (missing)</Label>
      <div className="flex gap-2">
        <Input id="my-dob" type="date" value={dob} onChange={(e) => setDob(e.target.value)} autoComplete="bday" className="max-w-[12rem]" />
        <Button size="sm" disabled={!dob || save.isPending} onClick={() => save.mutate(dob)}>{save.isPending ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}

function WorkerProfileTab({ employee, tenantId, userId }: { employee: any; tenantId?: string | null; userId?: string }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ phone: "", email: "", address: "", emergency_contact_name: "", emergency_contact_phone: "", emergency_contact_relationship: "" });
  const [changeSection, setChangeSection] = useState<string | null>(null);

  // Fetch pending change requests
  const { data: changeRequests = [] } = useQuery({
    queryKey: ["my_change_requests", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profile_change_requests")
        .select("*")
        .eq("requested_by", userId!)
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      return data || [];
    },
    enabled: !!userId,
  });

  const startEdit = () => {
    setForm({
      phone: employee?.phone || "", email: employee?.email || "", address: employee?.address || "",
      emergency_contact_name: employee?.emergency_contact_name || "",
      emergency_contact_phone: employee?.emergency_contact_phone || "",
      emergency_contact_relationship: employee?.emergency_contact_relationship || "",
    });
    setEditing(true);
  };

  const saveProfile = useMutation({
    mutationFn: async () => {
      await updateMutation("employees", employee.id, {
        phone: form.phone || null,
        email: form.email || null,
        address: form.address || null,
        emergency_contact_name: form.emergency_contact_name || null,
        emergency_contact_phone: form.emergency_contact_phone || null,
        emergency_contact_relationship: form.emergency_contact_relationship || null,
        updated_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_employee_record"] });
      logAuditAction(tenantId, userId, "updated_profile", "employee", employee.id, null, form as any);
      setEditing(false);
      toast.success("Profile updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelChange = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("cancel_profile_change", { p_id: id, p_reason: null });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my_change_requests"] }); toast.success("Queued change cancelled."); },
    onError: (e: Error) => toast.error(e.message),
  });

  // Check for incomplete profile
  const missingFields: string[] = [];
  if (!employee.bank_bsb && !employee.bank_account_number_mask) missingFields.push("Bank Details");
  if (!employee.super_fund_name) missingFields.push("Superannuation");
  if (!employee.emergency_contact_name) missingFields.push("Emergency Contact");

  if (!employee) return null;

  const ReadOnlyField = ({ label, value }: { label: string; value?: string | null }) => (
    <div>
      <Label className="text-xs text-muted-foreground flex items-center gap-1">
        <Lock className="h-3 w-3" /> {label}
      </Label>
      <p className="font-medium text-sm">{value || "—"}</p>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Incomplete Profile Warning */}
      {missingFields.length > 0 && (
        <Card className="border-warning bg-warning/15">
          <CardContent className="py-3 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-warning-emphasis">Incomplete Profile</p>
              <p className="text-xs text-warning-emphasis">
                Missing: {missingFields.join(", ")}. Edit your contact details directly; bank &amp; super changes go to an admin for approval.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Section 1: Personal Info (Editable) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2"><User className="h-4 w-4" /> Personal Information</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label className="text-xs text-muted-foreground flex items-center gap-1"><Lock className="h-3 w-3" /> Full Name</Label>
              <p className="font-medium">{employee.full_name}</p>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground flex items-center gap-1"><Lock className="h-3 w-3" /> Department</Label>
              <p className="font-medium">{employee.department || "—"}</p>
            </div>
            <MyDateOfBirth value={employee.date_of_birth ?? null} />
            <div>
              <Label className="text-xs text-muted-foreground">Phone</Label>
              {editing ? (
                <Input value={form.phone} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))} />
              ) : (
                <p className="font-medium">{employee.phone || "—"}</p>
              )}
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Email</Label>
              {editing ? (
                <Input value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))} />
              ) : (
                <p className="font-medium">{employee.email || "—"}</p>
              )}
            </div>
            <div className="sm:col-span-2">
              <Label className="text-xs text-muted-foreground">Address</Label>
              {editing ? (
                <Input value={form.address} onChange={e => setForm(p => ({ ...p, address: e.target.value }))} />
              ) : (
                <p className="font-medium">{employee.address || "—"}</p>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            {editing ? (
              <>
                <Button size="sm" onClick={() => saveProfile.mutate()} disabled={saveProfile.isPending}>Save</Button>
                <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={startEdit}>Edit Contact Details</Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Section 2: Emergency Contact (directly editable — audited) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2"><Heart className="h-4 w-4" /> Emergency Contact</CardTitle>
          {editing && <p className="text-xs text-muted-foreground">Editing above — changes save with your personal information.</p>}
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <Label className="text-xs text-muted-foreground">Name</Label>
              {editing ? (
                <Input value={form.emergency_contact_name} onChange={e => setForm(p => ({ ...p, emergency_contact_name: e.target.value }))} />
              ) : (
                <p className="font-medium text-sm">{employee.emergency_contact_name || "—"}</p>
              )}
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Phone</Label>
              {editing ? (
                <Input value={form.emergency_contact_phone} onChange={e => setForm(p => ({ ...p, emergency_contact_phone: e.target.value }))} />
              ) : (
                <p className="font-medium text-sm">{employee.emergency_contact_phone || "—"}</p>
              )}
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Relationship</Label>
              {editing ? (
                <Input value={form.emergency_contact_relationship} onChange={e => setForm(p => ({ ...p, emergency_contact_relationship: e.target.value }))} />
              ) : (
                <p className="font-medium text-sm">{employee.emergency_contact_relationship || "—"}</p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Section 3: Bank Details (Read-only) */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm flex items-center gap-2"><Wallet className="h-4 w-4" /> Bank Details</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setChangeSection("bank")}>
              <Send className="h-3 w-3 mr-1" /> Request Change
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <ReadOnlyField label="BSB" value={employee.bank_bsb} />
            <ReadOnlyField label="Account Number" value={employee.bank_account_number_mask} />
            <ReadOnlyField label="Account Name" value={employee.bank_account_name} />
          </div>
        </CardContent>
      </Card>

      {/* Section 4: Superannuation (Read-only) */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm flex items-center gap-2"><Shield className="h-4 w-4" /> Superannuation</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setChangeSection("super")}>
              <Send className="h-3 w-3 mr-1" /> Request Change
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <ReadOnlyField label="Fund Name" value={employee.super_fund_name} />
            <ReadOnlyField label="Member Number" value={employee.super_member_number_mask} />
            <ReadOnlyField label="USI" value={employee.super_usi_mask} />
          </div>
        </CardContent>
      </Card>

      {/* Pending Change Requests */}
      {changeRequests.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Pending Change Requests</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Section</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead>Takes effect</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {changeRequests.map((cr: any) => {
                  const queued = cr.status === "approved" && cr.effective_at && new Date(cr.effective_at).getTime() > Date.now();
                  const statusLabel = queued ? "queued (24h)" : cr.status === "approved" ? "applied" : cr.status;
                  return (
                    <TableRow key={cr.id}>
                      <TableCell className="capitalize text-sm">{(cr.field_section || "").replace(/_/g, " ")}</TableCell>
                      <TableCell>
                        <Badge variant={cr.status === "rejected" || cr.status === "cancelled" ? "destructive" : queued ? "secondary" : cr.status === "applied" || cr.status === "approved" ? "default" : "secondary"}>
                          {statusLabel}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {cr.created_at ? format(parseISO(cr.created_at), "dd MMM yyyy") : "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {queued && cr.effective_at ? format(parseISO(cr.effective_at), "dd MMM HH:mm") : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {queued && (
                          <Button size="sm" variant="outline" className="h-7" disabled={cancelChange.isPending} onClick={() => cancelChange.mutate(cr.id)}>
                            Cancel
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Change Request Dialog */}
      <ChangeRequestDialog
        open={!!changeSection}
        onClose={() => setChangeSection(null)}
        section={changeSection || ""}
        employee={employee}
        tenantId={tenantId}
        userId={userId}
      />
    </div>
  );
}

/* WorkerPayslipsTab extracted to @/components/worker/WorkerPayslipsTab.tsx (real payslips from
   payroll_entries + generate-payslip PDF + FY income statement). */

/* ─── Referrals Tab ─── */
function WorkerReferralsTab({ tenantId, userId }: { tenantId?: string | null; userId?: string }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ referral_type: "worker", name: "", phone: "", address: "", notes: "", care_type: "ndis" });

  const { data: referrals = [] } = useQuery({
    queryKey: ["worker_referrals", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("worker_referrals")
        .select("*")
        .eq("submitted_by", userId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!userId,
  });

  const submitReferral = useMutation({
    mutationFn: async () => {
      if (!tenantId || !userId) throw new Error("Missing data");
      if (!form.name.trim()) throw new Error("Full name is required");
      await insertMutation("worker_referrals", {
        tenant_id: tenantId,
        submitted_by: userId,
        referral_type: form.referral_type,
        name: form.name.trim(),
        contact: form.phone || null,
        phone: form.phone || null,
        address: form.address || null,
        notes: form.notes || null,
        care_type: form.care_type,
        source: "worker",
        status: "pending",
      }, { tenantId: tenantId!, userId: userId! });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker_referrals"] });
      setForm({ referral_type: "worker", name: "", phone: "", address: "", notes: "", care_type: "ndis" });
      toast.success("Referral submitted successfully");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2"><Users className="h-4 w-4" /> Submit a Referral</CardTitle>
          <CardDescription>Refer a new worker or client to your organisation.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Referral Type *</Label>
              <Select value={form.referral_type} onValueChange={v => setForm(p => ({ ...p, referral_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="worker">New Worker</SelectItem>
                  <SelectItem value="client">New Client</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Care Type *</Label>
              <Select value={form.care_type} onValueChange={v => setForm(p => ({ ...p, care_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ndis">NDIS</SelectItem>
                  <SelectItem value="aged_care">Aged Care</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label className="text-xs">Full Name *</Label>
            <Input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} placeholder="Full name" />
          </div>
          <div>
            <Label className="text-xs">Contact Phone</Label>
            <Input value={form.phone} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))} placeholder="Phone number" />
          </div>
          <div>
            <Label className="text-xs">Address</Label>
            <Input value={form.address} onChange={e => setForm(p => ({ ...p, address: e.target.value }))} placeholder="Street address" />
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <Textarea value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} placeholder="Any relevant information" rows={2} />
          </div>
          <Button onClick={() => submitReferral.mutate()} disabled={!form.name.trim() || submitReferral.isPending} className="w-full">
            {submitReferral.isPending ? "Submitting…" : "Submit Referral"}
          </Button>
        </CardContent>
      </Card>

      {referrals.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Past Referrals</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Care Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {referrals.map((r: any) => (
                  <TableRow key={r.id}>
                    <TableCell className="capitalize text-sm">{r.referral_type === "worker" ? "New Worker" : "New Client"}</TableCell>
                    <TableCell className="font-medium text-sm">{r.name}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.phone || r.contact || "—"}</TableCell>
                    <TableCell><Badge variant="outline" className="capitalize text-[10px]">{(r.care_type || "").replace("_", " ") || "—"}</Badge></TableCell>
                    <TableCell><Badge variant="secondary">{r.status}</Badge></TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.created_at ? format(parseISO(r.created_at), "dd MMM") : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/* ─── Main Portal ─── */
function formatCacheAge(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "moments ago";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export default function WorkerPortal() {
  const { tenantId, user, profile, roles, signOut } = useAuth();
  const qc = useQueryClient();
  // ?tab= deep links (e.g. a helpdesk reply notification → /worker?tab=tickets).
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get("tab") || "today");
  // R06: the Early childhood tab shows only for a therapist on a child's early childhood team (or a deep link to it).
  const { data: ecChildren } = useQuery({ queryKey: ["ec_my_children"], queryFn: () => ecApi.myChildren(), enabled: !!tenantId });
  const showEarlyChildhood = (ecChildren?.length ?? 0) > 0 || tab === "key_worker";
  const [completionShiftId, setCompletionShiftId] = useState<string | null>(null);
  const [preShiftDialog, setPreShiftDialog] = useState<{ open: boolean; shift: any } | null>(null);
  // Support coordinators reach their Coordination workspace from here; a coordinator with no
  // employee (support-worker) record has no worker portal and is sent there instead.
  const { data: coordAccess, isLoading: coordLoading } = useCoordinationAccess();
  // /coordination needs Client Management; the worker portal does not (Q70), so it links there only while it is on
  const { isModuleEnabled, isLoading: modulesLoading } = useTenantModules();
  const coordinationOn = isModuleEnabled("client-management");

  // Find current employee record
  const {
    data: currentEmployee, refetch: refetchEmployee,
    isPending: employeePending, error: employeeError, isFetching: employeeFetching,
  } = useQuery({
    queryKey: ["my_employee_record", user?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await (dbUntyped
        .from("employees"))
        .select("id, full_name, department, phone, email, is_active, address, bank_bsb, bank_account_number_mask, bank_account_name, super_fund_name, super_member_number_mask, super_usi_mask, emergency_contact_name, emergency_contact_phone, emergency_contact_relationship, onboarding_status, onboarding_rejection_reason, date_of_birth")
        .eq("user_id", user!.id)
        .maybeSingle();
      if (error) throw error;
      return data as any;
    },
    enabled: !!user?.id && !!tenantId,
  });


  // Fetch assigned shifts — online-first, falling back to the worker-scoped offline cache.
  const { data: myShifts = [] } = useQuery({
    queryKey: ["worker_shifts", currentEmployee?.id, tenantId],
    queryFn: async () => {
      if (navigator.onLine) {
        const { data, error } = await supabase
          .from("client_shifts")
          .select("*, clients(name, segment)")
          .eq("employee_id", currentEmployee!.id)
          .in("status", ["scheduled", "approved", "completed"])
          .order("shift_date", { ascending: true })
          .limit(50);
        if (!error && data) { await cacheWorkerShifts(currentEmployee!.id, data); return data as any[]; }
      }
      return await readWorkerShifts(currentEmployee!.id);
    },
    enabled: !!currentEmployee?.id,
  });

  // Fetch my attendance records — online-first, cache fallback.
  const { data: myAttendance = [] } = useQuery({
    queryKey: ["worker_attendance", currentEmployee?.id, tenantId],
    queryFn: async () => {
      if (navigator.onLine) {
        const { data, error } = await supabase
          .from("client_attendance")
          .select("*, clients(name)")
          .eq("employee_id", currentEmployee!.id)
          .order("check_in", { ascending: false })
          .limit(20);
        if (!error && data) { await cacheWorkerAttendance(currentEmployee!.id, data); return data as any[]; }
      }
      return await readWorkerAttendance(currentEmployee!.id);
    },
    enabled: !!currentEmployee?.id,
  });

  // Offline staleness — honest banner showing how old the cached copy is.
  const { isOnline } = useNetworkStatus();
  const { data: cacheStamp } = useQuery({
    queryKey: ["worker_cache_stamp", isOnline],
    queryFn: () => getWorkerCacheStamp(),
    enabled: !isOnline,
  });

  // Fetch my skills/certifications
  const { data: mySkills = [] } = useQuery({
    queryKey: ["worker_skills", currentEmployee?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("carer_skills")
        .select("*")
        .eq("employee_id", currentEmployee!.id);
      if (error) throw error;
      return data || [];
    },
    enabled: !!currentEmployee?.id,
  });

  const openRecord = myAttendance.find((r: any) => !r.check_out);
  const todayStr = orgToday();

  const todayShifts = useMemo(() =>
    myShifts.filter(s => s.shift_date === todayStr), [myShifts, todayStr]
  );
  const upcomingShifts = useMemo(() =>
    myShifts.filter(s => s.shift_date > todayStr), [myShifts, todayStr]
  );
  const pendingCompliance = useMemo(() =>
    myShifts.filter(s =>
      (s.status === "approved" || s.status === "scheduled") &&
      s.compliance_status !== "completed"
    ), [myShifts]
  );

  const getLocation = (): Promise<{ lat: number; lng: number } | null> =>
    new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { timeout: 10000 }
      );
    });

  const checkIn = useMutation({
    mutationFn: async ({ clientId, shiftId }: { clientId: string; shiftId?: string }) => {
      if (!currentEmployee) throw new Error("No employee record linked");
      // Same window the server enforces; checked here so an offline check-in isn't queued only to be refused.
      const sh = shiftId ? (myShifts as any[]).find((x: any) => x.id === shiftId) : null;
      if (sh && !withinShiftWindow(sh.shift_date, sh.start_time, sh.end_time)) {
        throw new Error("Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.");
      }
      const loc = await getLocation();
      if (!loc) throw new Error("Location access is required for check-in. Please enable GPS.");

      // 1. Geofence check, on the participant's pin (not for a shift held away from it, #182; the location is
      // still recorded).
      const geoResult = await checkShiftGeofence(sh, clientId, loc.lat, loc.lng);
      if (!geoResult.allowed) {
        await logGeofenceViolation(
          tenantId!, user!.id, shiftId || null, currentEmployee.id,
          clientId, loc.lat, loc.lng, geoResult
        );
        throw new Error(`Check-in blocked: You are ${geoResult.distanceMeters}m from the client (max ${geoResult.radiusMeters}m). Admin has been notified.`);
      }

      // 2. Document compliance check
      const docCheck = await hasBlockingExpiredDocuments(tenantId!, currentEmployee.id);
      if (docCheck.blocked) {
        throw new Error(`Check-in blocked: Expired documents — ${docCheck.expiredDocs.join(", ")}. Please contact admin.`);
      }

      const tempId = crypto.randomUUID();
      const payload = {
        id: tempId,
        tenant_id: tenantId!,
        client_id: clientId,
        employee_id: currentEmployee.id,
        shift_id: shiftId || null,
        check_in: new Date().toISOString(),
        check_in_lat: loc.lat,
        check_in_lng: loc.lng,
      };
      await enqueueWrite({ table: "client_attendance", action: "insert", payload, tempId, userId: user?.id, tenantId: tenantId! });
      if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker_attendance"] });
      logAuditAction(tenantId, user?.id, "check_in", "client_attendance");
      toast.success(navigator.onLine ? "Checked in ✓" : "Check-in queued offline. The time recorded is when it reaches the server; if that is late, your manager checks the time on this device before the shift is paid.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const checkOut = useMutation({
    mutationFn: async (recordId: string) => {
      const loc = await getLocation();
      const record = myAttendance.find((r: any) => r.id === recordId);
      const workedHours = record
        ? Math.round((Date.now() - new Date(record.check_in).getTime()) / 3600000 * 100) / 100
        : null;
      const payload = {
        id: recordId,
        check_out: new Date().toISOString(),
        check_out_lat: loc?.lat || null,
        check_out_lng: loc?.lng || null,
        worked_hours: workedHours,
      };
      await enqueueWrite({ table: "client_attendance", action: "update", payload, tempId: crypto.randomUUID(), userId: user?.id, tenantId: tenantId! });
      if (navigator.onLine) setTimeout(() => processSyncQueue(), 300);

      // NOTE: this used to ALSO insert a mirror row into `attendances` "to sync to payroll".
      // That double-paid every care shift: payroll-engine reads BOTH `attendances` and
      // `client_attendance` for the period and concatenates them, so the same hours were counted
      // twice. The mirror was never needed — client_attendance is already a payroll source.
      // Do not reintroduce it; see src/test/payroll-attendance-dedupe.test.ts.
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker_attendance"] });
      qc.invalidateQueries({ queryKey: ["attendances"] });
      toast.success(navigator.onLine ? "Checked out" : "Check-out queued offline. The time recorded is when it reaches the server; if that is late, your manager checks the time on this device before the shift is paid.");
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  // "HCP" was the old Home Care Packages brand — the program is Support at Home
  // since 2025-11-01, so the badge follows the segment layer, not a hardcoded acronym.
  const segmentBadge = (segment: string) => {
    const seg = segmentOf(segment);
    return (
      <Badge variant={seg === "ndis" ? "default" : "secondary"} className="text-[10px]">
        {terminologyFor(seg).segmentName}
      </Badge>
    );
  };

  const formatShiftDate = (dateStr: string) => {
    try {
      const d = parseISO(dateStr);
      if (isToday(d)) return "Today";
      if (isTomorrow(d)) return "Tomorrow";
      return format(d, "EEE, dd MMM");
    } catch {
      return dateStr;
    }
  };

  // Loading and failure are NOT "no employee record": only a successful lookup that found nothing
  // shows the self-link flow (which offers to file an access request).
  const employeeQueryEnabled = !!user?.id && !!tenantId;
  // A failed background refetch keeps the record already on screen (don't blank a working portal).
  if (employeeQueryEnabled && employeeError && currentEmployee === undefined) {
    return (
      <div className="mx-auto mt-16 max-w-md px-4">
        <QueryError what="your employee record" error={employeeError} onRetry={() => void refetchEmployee()} retrying={employeeFetching} />
      </div>
    );
  }
  if ((employeeQueryEnabled && employeePending) || (!currentEmployee && (coordLoading || modulesLoading))) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // Access Control: No employee record
  if (!currentEmployee && coordinationOn && (coordAccess?.active_assignments ?? 0) > 0) {
    return <Navigate to="/coordination" replace />;
  }
  if (!currentEmployee) {
    return <WorkerSelfLinkFlow userId={user?.id} tenantId={tenantId} />;
  }

  // Access Control: Inactive employee
  if (!currentEmployee.is_active) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] gap-4">
        <AlertTriangle className="h-16 w-16 text-destructive" />
        <h2 className="text-xl font-semibold">Account Inactive</h2>
        <p className="text-muted-foreground text-center max-w-md">
          Your employee record is currently inactive. Please contact your administrator to restore access.
        </p>
        <Button variant="outline" onClick={() => signOut()}>
          <LogOut className="h-4 w-4 mr-1" />Sign out
        </Button>
      </div>
    );
  }

  const isAdminPreview =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("admin_preview") === "1" &&
    (roles.includes("company_admin") || roles.includes("platform_admin"));
  const isAdmin = roles.includes("company_admin") || roles.includes("platform_admin");

  return (
    <div className="space-y-6">
      {isAdminPreview && (
        <div className="rounded-md border border-warning/15 bg-warning/15 px-4 py-2 text-sm text-warning-emphasis flex items-center justify-between">
          <span>👀 Admin preview — read-only worker view.</span>
          <a href="/dashboard" className="underline font-medium">← Back to admin</a>
        </div>
      )}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Welcome, {currentEmployee.full_name}</h1>
          <p className="text-muted-foreground">Your shifts, compliance & attendance dashboard</p>
          {isAdmin && !isAdminPreview && (
            <a href="/dashboard" className="text-xs text-primary hover:underline">← Switch to admin view</a>
          )}
          {coordinationOn && (coordAccess?.active_assignments ?? 0) > 0 && (
            <Link to="/coordination" className="block text-sm font-medium text-primary hover:underline">
              Coordination — {coordAccess!.active_assignments} participant{coordAccess!.active_assignments === 1 ? "" : "s"} you coordinate →
            </Link>
          )}
        </div>
        <div className="flex items-center gap-2">
          <OfflineIndicator />
          {openRecord ? (
            <Button variant="destructive" size="lg" onClick={() => checkOut.mutate(openRecord.id)} disabled={checkOut.isPending}>
              <LogOut className="h-4 w-4 mr-2" />Check Out
            </Button>
          ) : todayShifts.length > 0 ? (
            <Button size="lg" onClick={() => setPreShiftDialog({ open: true, shift: todayShifts[0] })} disabled={checkIn.isPending}>
              <LogIn className="h-4 w-4 mr-2" />Check In to {(todayShifts[0] as any).clients?.name}
            </Button>
          ) : null}
          {/* Sign out — visible to every role so a support worker is never trapped
              (this portal renders outside the sidebar layout). */}
          <Button variant="outline" size="sm" onClick={async () => { await clearWorkerCache(); signOut(); }}>
            <LogOut className="h-4 w-4 mr-1" />Sign out
          </Button>
        </div>
      </div>

      {/* Offline staleness — honest about serving a cached copy */}
      {!isOnline && (
        <div className="rounded-md border border-warning/15 bg-warning/15 px-4 py-2 text-sm text-warning-emphasis flex items-center gap-2">
          <CalendarOff className="h-4 w-4 shrink-0" />
          <span>
            You're offline — showing your saved schedule{cacheStamp ? ` from ${formatCacheAge(cacheStamp)}` : ""}. Clock-ons are saved and sync automatically when you're back online.
          </span>
        </div>
      )}

      {/* Active Check-In Card */}
      {openRecord && (
        <Card className="border-primary bg-primary/5">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-primary flex items-center gap-2">
              <MapPin className="h-4 w-4" /> Currently Checked In
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-medium">{openRecord.clients?.name || "Client"}</p>
            <p className="text-sm text-muted-foreground">Since {new Date(openRecord.check_in).toLocaleTimeString()}</p>
            {openRecord.check_in_lat && (
              <p className="text-xs text-muted-foreground mt-1">
                📍 {openRecord.check_in_lat.toFixed(4)}, {openRecord.check_in_lng?.toFixed(4)}
              </p>
            )}
            <ClientAlertsPanel clientId={openRecord.client_id} title="Know before you start" />
          </CardContent>
        </Card>
      )}

      {/* Before your first shift: readiness checklist, manager feedback, submit for approval */}
      {currentEmployee && <WorkerReadinessPanel onOpenTab={setTab} />}

      {/* Stats Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-4 pb-3 text-center">
            <p className="text-2xl font-bold">{todayShifts.length}</p>
            <p className="text-xs text-muted-foreground">Today's Shifts</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 text-center">
            <p className="text-2xl font-bold">{upcomingShifts.length}</p>
            <p className="text-xs text-muted-foreground">Upcoming</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 text-center">
            <p className="text-2xl font-bold text-destructive">{pendingCompliance.length}</p>
            <p className="text-xs text-muted-foreground">Pending Compliance</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3 text-center">
            <p className="text-2xl font-bold">{mySkills.length}</p>
            <p className="text-xs text-muted-foreground">Certifications</p>
          </CardContent>
        </Card>
      </div>

      {/* Tabs */}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex flex-wrap h-auto gap-1 p-1">
          <TabsTrigger value="today" className="gap-1.5 text-xs">
            <CalendarDays className="h-3.5 w-3.5" /> Today
          </TabsTrigger>
          <TabsTrigger value="upcoming" className="gap-1.5 text-xs">
            <ChevronRight className="h-3.5 w-3.5" /> Upcoming
          </TabsTrigger>
          <TabsTrigger value="offers" className="gap-1.5 text-xs">
            <Megaphone className="h-3.5 w-3.5" /> Offers
          </TabsTrigger>
          <TabsTrigger value="compliance" className="gap-1.5 text-xs">
            <Shield className="h-3.5 w-3.5" /> Compliance
          </TabsTrigger>
          <TabsTrigger value="attendance" className="gap-1.5 text-xs">
            <Clock className="h-3.5 w-3.5" /> Attendance
          </TabsTrigger>
          <TabsTrigger value="profile" className="gap-1.5 text-xs">
            <User className="h-3.5 w-3.5" /> Profile
          </TabsTrigger>
          <TabsTrigger value="timesheets" className="gap-1.5 text-xs">
            <Timer className="h-3.5 w-3.5" /> Timesheet
          </TabsTrigger>
          <TabsTrigger value="unavailability" className="gap-1.5 text-xs">
            <CalendarOff className="h-3.5 w-3.5" /> Availability
          </TabsTrigger>
          <TabsTrigger value="leave" className="gap-1.5 text-xs">
            <Plane className="h-3.5 w-3.5" /> Leave
          </TabsTrigger>
          <TabsTrigger value="expenses" className="gap-1.5 text-xs">
            <Receipt className="h-3.5 w-3.5" /> Expenses
          </TabsTrigger>
          <TabsTrigger value="payslips" className="gap-1.5 text-xs">
            <Wallet className="h-3.5 w-3.5" /> Payslips
          </TabsTrigger>
          <TabsTrigger value="documents" className="gap-1.5 text-xs">
            <FileText className="h-3.5 w-3.5" /> Documents
          </TabsTrigger>
          <TabsTrigger value="skills" className="gap-1.5 text-xs">
            <Award className="h-3.5 w-3.5" /> My Skills
          </TabsTrigger>
          {showEarlyChildhood && (
            <TabsTrigger value="key_worker" className="gap-1.5 text-xs">
              <Baby className="h-3.5 w-3.5" /> Early childhood
            </TabsTrigger>
          )}
          <TabsTrigger value="referrals" className="gap-1.5 text-xs">
            <Users className="h-3.5 w-3.5" /> Referrals
          </TabsTrigger>
          <TabsTrigger value="messages" className="gap-1.5 text-xs">
            <MessageSquare className="h-3.5 w-3.5" /> Messages
          </TabsTrigger>
          <TabsTrigger value="tickets" className="gap-1.5 text-xs">
            <Ticket className="h-3.5 w-3.5" /> Support
          </TabsTrigger>
          <TabsTrigger value="help" className="gap-1.5 text-xs">
            <LifeBuoy className="h-3.5 w-3.5" /> Help
          </TabsTrigger>
        </TabsList>

        {/* Today's Shifts */}
        <TabsContent value="today">
          {todayShifts.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-muted-foreground">
              <CalendarDays className="h-10 w-10 mx-auto mb-3 opacity-50" />
              <p>No shifts scheduled for today</p>
            </CardContent></Card>
          ) : (
            <div className="space-y-3">
              {todayShifts.map((s: any) => (
                <Card key={s.id} className="hover:border-primary/40 transition-colors">
                  <CardContent className="py-4">
                    <div className="flex items-center justify-between">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold">{s.clients?.name || "Client"}</h3>
                          {segmentBadge(s.clients?.segment || s.segment || "ndis")}
                          <Badge variant={s.status === "approved" ? "default" : "secondary"}>{s.status}</Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          🕐 {s.start_time} – {s.end_time}
                          {shiftBillingCode(s) && (
                            <span className="ml-2 font-mono text-xs" title={terminologyFor(segmentOf(s)).billingItemTitle}>
                              • {shiftBillingCode(s)}
                            </span>
                          )}
                        </p>
                        {s.compliance_status !== "completed" && s.end_time && (
                          <SlaCountdown shiftDate={s.shift_date} endTime={s.end_time} />
                        )}
                        {s.notes && <p className="text-xs text-muted-foreground">{s.notes}</p>}
                        {s.client_id && <ClientRiskSummary clientId={s.client_id} clientName={s.clients?.name || "the client"} />}
                        {isTelehealthUrl(s.telehealth_url) && (
                          <a href={s.telehealth_url} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-primary underline">
                            Join video call ({telehealthHost(s.telehealth_url)})
                          </a>
                        )}
                      </div>
                      <div className="flex gap-2">
                        {!openRecord && (s.status === "approved" || s.status === "scheduled") && (
                          <Button size="sm" onClick={() => setPreShiftDialog({ open: true, shift: s })}>
                            <LogIn className="h-3.5 w-3.5 mr-1" /> Check In
                          </Button>
                        )}
                        {(s.status === "approved" || s.status === "scheduled") && s.compliance_status !== "completed" && (
                          <Button variant="outline" size="sm" onClick={() => setCompletionShiftId(s.id)}>
                            <Shield className="h-3.5 w-3.5 mr-1" /> Complete
                          </Button>
                        )}
                      </div>
                    </div>
                    {s.is_sleepover && (
                      <SleepoverActiveLog
                        tenantId={tenantId!}
                        shiftId={s.id}
                        employeeId={currentEmployee?.id ?? null}
                        userId={user?.id}
                      />
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {/* Upcoming Shifts */}
        <TabsContent value="upcoming">
          {upcomingShifts.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-muted-foreground">
              No upcoming shifts
            </CardContent></Card>
          ) : (
            <Card><CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Client</TableHead>
                    <TableHead>Segment</TableHead>
                    <TableHead>Time</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {upcomingShifts.map((s: any) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-medium">{formatShiftDate(s.shift_date)}</TableCell>
                      <TableCell>
                        {s.clients?.name || "—"}
                        {s.client_id && <ClientRiskSummary clientId={s.client_id} clientName={s.clients?.name || "the client"} />}
                      </TableCell>
                      <TableCell>{segmentBadge(s.clients?.segment || "ndis")}</TableCell>
                      <TableCell className="text-sm">
                        {s.start_time} – {s.end_time}
                        {isTelehealthUrl(s.telehealth_url) && (
                          <a href={s.telehealth_url} target="_blank" rel="noopener noreferrer" className="ml-2 text-xs text-primary underline" title={telehealthHost(s.telehealth_url)}>Video call</a>
                        )}
                      </TableCell>
                      <TableCell><Badge variant="secondary">{s.status}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent></Card>
          )}
        </TabsContent>

        {/* Compliance */}
        <TabsContent value="compliance">
          {pendingCompliance.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-muted-foreground">
              <CheckCircle2 className="h-10 w-10 mx-auto mb-3 text-primary opacity-70" />
              <p>All compliance tasks completed ✓</p>
            </CardContent></Card>
          ) : (
            <div className="space-y-3">
              {pendingCompliance.map((s: any) => (
                <Card key={s.id} className="border-destructive/30">
                  <CardContent className="py-4">
                    <div className="flex items-center justify-between">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 text-destructive" />
                          <h3 className="font-medium">{s.clients?.name}</h3>
                          {segmentBadge(s.clients?.segment || "ndis")}
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {formatShiftDate(s.shift_date)} • {s.start_time} – {s.end_time}
                        </p>
                        {s.end_time && (
                          <SlaCountdown shiftDate={s.shift_date} endTime={s.end_time} />
                        )}
                      </div>
                      <Button size="sm" variant="destructive" onClick={() => setCompletionShiftId(s.id)}>
                        <Shield className="h-3.5 w-3.5 mr-1" /> Complete Now
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {/* Attendance History */}
        <TabsContent value="attendance">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Client</TableHead>
                  <TableHead>Check In</TableHead>
                  <TableHead>Check Out</TableHead>
                  <TableHead>Hours</TableHead>
                  <TableHead>Location</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {myAttendance.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No attendance records</TableCell></TableRow>
                ) : myAttendance.map((r: any) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.clients?.name || "—"}</TableCell>
                    <TableCell className="text-sm">{new Date(r.check_in).toLocaleString()}</TableCell>
                    <TableCell className="text-sm">
                      {r.check_out ? new Date(r.check_out).toLocaleString() : <Badge variant="secondary">Active</Badge>}
                    </TableCell>
                    <TableCell>{r.worked_hours ? `${r.worked_hours}h` : "—"}</TableCell>
                    <TableCell>
                      {r.check_in_lat ? (
                        <span className="text-xs text-muted-foreground">
                          📍 {r.check_in_lat.toFixed(2)}, {r.check_in_lng?.toFixed(2)}
                        </span>
                      ) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        {/* Skills / Certifications */}
        <TabsContent value="skills">
          {mySkills.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-muted-foreground">
              <Award className="h-10 w-10 mx-auto mb-3 opacity-50" />
              <p>No certifications recorded. Contact your admin.</p>
            </CardContent></Card>
          ) : (
            <Card><CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Skill / Certification</TableHead>
                    <TableHead>Certified</TableHead>
                    <TableHead>Expiry</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mySkills.map((sk: any) => {
                    const expired = sk.expiry_date && new Date(sk.expiry_date) < new Date();
                    return (
                      <TableRow key={sk.id}>
                        <TableCell className="font-medium">{sk.skill_type}</TableCell>
                        <TableCell className="text-sm">{sk.certification_date || "—"}</TableCell>
                        <TableCell className="text-sm">{sk.expiry_date || "N/A"}</TableCell>
                        <TableCell>
                          <Badge variant={expired ? "destructive" : "default"}>
                            {expired ? "Expired" : "Valid"}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent></Card>
          )}
        </TabsContent>

        {/* Profile Tab */}
        <TabsContent value="profile">
          <div className="space-y-4">
            <WorkerProfileTab employee={currentEmployee} tenantId={tenantId} userId={user?.id} />
            {currentEmployee && <WorkerTaxCard defaultName={currentEmployee.full_name} />}
            {currentEmployee && <CalendarFeedCard kind="worker" subjectId={currentEmployee.id} />}
          </div>
        </TabsContent>

        {/* Payslips Tab */}
        <TabsContent value="timesheets">
          <RequiresOnline label="Timesheets"><WorkerTimesheetsTab employeeId={currentEmployee?.id} /></RequiresOnline>
        </TabsContent>

        <TabsContent value="unavailability">
          <RequiresOnline label="Unavailability"><WorkerUnavailabilityTab employeeId={currentEmployee?.id} tenantId={tenantId} /></RequiresOnline>
        </TabsContent>

        <TabsContent value="leave">
          <RequiresOnline label="Leave"><WorkerLeaveTab employee={currentEmployee} employeeId={currentEmployee?.id} /></RequiresOnline>
        </TabsContent>

        <TabsContent value="expenses">
          <RequiresOnline label="Expenses"><WorkerExpensesTab employeeId={currentEmployee?.id} tenantId={tenantId} /></RequiresOnline>
        </TabsContent>

        <TabsContent value="payslips">
          <RequiresOnline label="Payslips"><WorkerPayslipsTab employeeId={currentEmployee?.id} tenantId={tenantId} /></RequiresOnline>
        </TabsContent>

        <TabsContent value="documents">
          <RequiresOnline label="Documents"><WorkerDocumentsTab employeeId={currentEmployee?.id} tenantId={tenantId} /></RequiresOnline>
        </TabsContent>

        <TabsContent value="offers">
          <RequiresOnline label="Shift offers"><WorkerShiftOffersTab employeeId={currentEmployee?.id} /></RequiresOnline>
        </TabsContent>

        {/* Early childhood teams (R06) */}
        <TabsContent value="key_worker">
          <WorkerKeyWorkerTab />
        </TabsContent>
        {/* Referrals Tab */}
        <TabsContent value="referrals">
          <WorkerReferralsTab tenantId={tenantId} userId={user?.id} />
        </TabsContent>
        {/* Messages Tab */}
        <TabsContent value="messages">
          <MessagingCenter portalMode />
        </TabsContent>

        {/* Support Tickets Tab */}
        <TabsContent value="tickets">
          <WorkerSupportTickets tenantId={tenantId} userId={user?.id} employeeId={currentEmployee?.id} onMessageManager={() => setTab("messages")} />
        </TabsContent>

        {/* Help Centre Tab */}
        <TabsContent value="help" className="space-y-4">
          <WorkerTeamLinks />
          <WorkerHelpTab onContactSupport={() => setTab("tickets")} />
          <SpeakUpLinks title="Report a concern or give feedback" />
        </TabsContent>
      </Tabs>

      {completionShiftId && (
        <ShiftCompletionWizard
          shiftId={completionShiftId}
          open={!!completionShiftId}
          onOpenChange={(o) => { if (!o) setCompletionShiftId(null); }}
        />
      )}

      {preShiftDialog?.open && preShiftDialog.shift && (
        <PreShiftComplianceDialog
          open={preShiftDialog.open}
          onOpenChange={(o) => { if (!o) setPreShiftDialog(null); }}
          shift={preShiftDialog.shift}
          clientId={preShiftDialog.shift.client_id}
          onConfirm={() => {
            checkIn.mutate({ clientId: preShiftDialog.shift.client_id, shiftId: preShiftDialog.shift.id });
          }}
        />
      )}
      <MessagingLauncher />
    </div>
  );
}
