import { useMemo, useState } from "react";
import { useParams, useNavigate, Link, useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Plus, Trash2, Pencil, AlertCircle, FileText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { updateMutation as updateMut } from "@/lib/migrate-mutation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import {
  useEmployeeQualifications,
  useDeleteEmployeeQualification,
  QUALIFICATION_LABELS,
  EmployeeQualification,
} from "@/hooks/use-employee-qualifications";
import { QualificationDialog } from "@/components/employees/QualificationDialog";
import { QualificationStatusBadge } from "@/components/employees/QualificationStatusBadge";
import { ModuleHeader } from "@/components/ModuleHeader";
import { CalendarFeedCard } from "@/components/calendar/CalendarFeedCard";
import { EmployeeDocumentsTab } from "@/components/employees/EmployeeDocumentsTab";
import { QualificationCheck, useQualificationChecks } from "@/components/employees/QualificationCheck";
import { checkPayrollId, payrollIdSaveError } from "@/lib/payroll-id";

const SCHADS_LEVEL_LABELS: Record<number, string> = {
  1: "Level 1 — Entry-level support worker",
  2: "Level 2 — Support worker",
  3: "Level 3 — Experienced support worker",
  4: "Level 4 — Team leader",
  5: "Level 5 — Coordinator",
  6: "Level 6 — Senior coordinator",
  7: "Level 7 — Manager",
  8: "Level 8 — Senior manager",
};

function formatDate(d?: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" });
}

export default function EmployeeProfile() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const initialTab = ["overview", "qualifications", "documents"].includes(params.get("tab") ?? "") ? params.get("tab")! : "overview";

  const { data: employee, isLoading } = useQuery({
    queryKey: ["employee", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("*").eq("id", id!).maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!id,
  });

  const { data: qualifications = [], isLoading: qualsLoading } = useEmployeeQualifications(id);
  const { data: checks = {} } = useQualificationChecks(id);
  const deleteQual = useDeleteEmployeeQualification(id ?? "");

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeeQualification | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Overview form local state
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [department, setDepartment] = useState("");
  const [position, setPosition] = useState("");
  const [salary, setSalary] = useState<string>("");
  const [schadsLevel, setSchadsLevel] = useState<string>("");
  const [schadsEmploymentType, setSchadsEmploymentType] = useState<string>("");
  const [payrollId, setPayrollId] = useState("");
  const payrollCheck = checkPayrollId(payrollId);

  // Initialize form when employee loads
  useMemo(() => {
    if (employee) {
      setFullName((employee as any).full_name ?? "");
      setEmail((employee as any).email ?? "");
      setPhone((employee as any).phone ?? "");
      setDepartment((employee as any).department ?? "");
      setPosition((employee as any).position ?? "");
      setSalary(String((employee as any).salary ?? ""));
      setSchadsLevel((employee as any).schads_level ? String((employee as any).schads_level) : "");
      setSchadsEmploymentType((employee as any).schads_employment_type ?? "");
      setPayrollId((employee as any).external_id ?? "");
    }
  }, [employee]);

  const saveOverview = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || !id) throw new Error("Not authenticated");
      // The payroll export refuses an ID that would break its file, so the same check runs before saving.
      const saved = String((employee as any)?.external_id ?? "").trim();
      const pid = checkPayrollId(payrollId);
      const payrollIdChanged = (pid.value ?? "") !== saved;
      if (payrollIdChanged && pid.error) throw new Error(pid.error);
      await updateMut("employees", id, {
        full_name: fullName,
        email: email || null,
        phone: phone || null,
        department: department || null,
        position: position || null,
        salary: salary ? Number(salary) : null,
        schads_level: schadsLevel ? Number(schadsLevel) : null,
        schads_employment_type: schadsEmploymentType || null,
        // Only when changed: an ID saved earlier (e.g. by the data migration import) never blocks other edits.
        ...(payrollIdChanged ? { external_id: pid.value } : {}),
      } as any, { tenantId: tenant.id, userId: user.id }).catch((e: any) => {
        throw new Error(payrollIdSaveError(e?.message ?? String(e), pid.value));
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["employee", id] });
      qc.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Employee saved");
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }
  if (!employee) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate("/hr")}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
        <Card><CardContent className="pt-6">Employee not found.</CardContent></Card>
      </div>
    );
  }

  const graceUntil = (employee as any).compliance_grace_until as string | null;
  const inGrace = graceUntil && new Date(graceUntil) > new Date();

  return (
    <div className="space-y-6">
      <ModuleHeader
        breadcrumbs={[{ label: "Employees", to: "/hr" }, { label: (employee as any).full_name }]}
        title={(employee as any).full_name}
        description={
          <div className="flex items-center gap-2 mt-1">
            <Badge variant={(employee as any).is_active ? "secondary" : "outline"}>
              {(employee as any).is_active ? "Active" : "Inactive"}
            </Badge>
            {(employee as any).position && <span className="text-sm text-muted-foreground">{(employee as any).position}</span>}
          </div>
        }
        actions={
          <Button variant="ghost" size="sm" asChild>
            <Link to="/hr"><ArrowLeft className="h-4 w-4 mr-1" /> Employees</Link>
          </Button>
        }
      />

      {inGrace && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Add qualifications before {formatDate(graceUntil)}</AlertTitle>
          <AlertDescription>
            During the grace period, this employee can be rostered without recorded qualifications.
            After {formatDate(graceUntil)}, qualifications must be on file before they can be assigned shifts.
          </AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue={initialTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="qualifications">
            Qualifications {qualifications.length > 0 && <Badge variant="secondary" className="ml-2">{qualifications.length}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <Card>
            <CardHeader><CardTitle>Profile</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2"><Label>Full name</Label><Input value={fullName} onChange={(e) => setFullName(e.target.value)} /></div>
                <div className="space-y-2"><Label>Email</Label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
                <div className="space-y-2"><Label>Phone</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
                <div className="space-y-2"><Label>Department</Label><Input value={department} onChange={(e) => setDepartment(e.target.value)} /></div>
                <div className="space-y-2"><Label>Position</Label><Input value={position} onChange={(e) => setPosition(e.target.value)} /></div>
                <div className="space-y-2"><Label>Salary ($)</Label><Input type="number" value={salary} onChange={(e) => setSalary(e.target.value)} /></div>
                <div className="space-y-2">
                  <Label>SCHADS level</Label>
                  <Select value={schadsLevel} onValueChange={setSchadsLevel}>
                    <SelectTrigger><SelectValue placeholder="Not set" /></SelectTrigger>
                    <SelectContent>
                      {Object.entries(SCHADS_LEVEL_LABELS).map(([lvl, label]) => (
                        <SelectItem key={lvl} value={lvl}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Employment type</Label>
                  <Select value={schadsEmploymentType} onValueChange={setSchadsEmploymentType}>
                    <SelectTrigger><SelectValue placeholder="Not set" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="full_time">Full-time</SelectItem>
                      <SelectItem value="part_time">Part-time</SelectItem>
                      <SelectItem value="casual">Casual</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="emp-payroll-id">Payroll ID</Label>
                  <Input id="emp-payroll-id" value={payrollId} maxLength={60} onChange={(e) => setPayrollId(e.target.value)}
                    placeholder="Employee external ID (Employment Hero) or Employee Card ID (MYOB)" />
                  <p className="text-xs text-muted-foreground">
                    The worker's ID in your payroll system. The payroll export uses it to match their hours; the Xero entry
                    sheet does not need it.
                  </p>
                  {payrollCheck.error && <p className="text-xs text-destructive">{payrollCheck.error}</p>}
                  {payrollCheck.warning && <p className="text-xs text-warning-emphasis">{payrollCheck.warning}</p>}
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => saveOverview.mutate()} disabled={saveOverview.isPending}>
                  {saveOverview.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save changes
                </Button>
              </div>
            </CardContent>
          </Card>
          {/* P11: the office can see and stop the worker's calendar links */}
          {id && <div className="mt-4"><CalendarFeedCard kind="worker" subjectId={id} manage /></div>}
        </TabsContent>

        <TabsContent value="qualifications">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Qualifications</CardTitle>
              <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>
                <Plus className="h-4 w-4 mr-1" /> Add qualification
              </Button>
            </CardHeader>
            <CardContent>
              {qualsLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : qualifications.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">
                  No qualifications recorded yet. Click "Add qualification" to get started.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Type</TableHead>
                      <TableHead>Number</TableHead>
                      <TableHead>State</TableHead>
                      <TableHead>Expires</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Document</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {qualifications.map((q) => (
                      <TableRow key={q.id}>
                        <TableCell className="font-medium">{QUALIFICATION_LABELS[q.qualification_type] ?? q.qualification_type}</TableCell>
                        <TableCell>{q.qualification_number || "—"}</TableCell>
                        <TableCell>{q.issuing_state || "—"}</TableCell>
                        <TableCell>{formatDate(q.expiry_date)}</TableCell>
                        <TableCell>
                          <QualificationStatusBadge expiryDate={q.expiry_date} />
                          {id && <QualificationCheck row={checks[q.id]} employeeId={id} />}
                        </TableCell>
                        <TableCell>
                          {q.document_url ? (
                            <Button
                              variant="ghost" size="sm" className="h-7 px-2"
                              onClick={async () => {
                                const { data } = await supabase.storage
                                  .from("qualification-documents")
                                  .createSignedUrl(q.document_url!, 900);
                                if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
                                else toast.error("Could not open document");
                              }}
                            >
                              <FileText className="h-3 w-3 mr-1" /> View
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">No document</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => { setEditing(q); setDialogOpen(true); }}>
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(q.id)}>
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="documents">
          {id && <EmployeeDocumentsTab employeeId={id} />}
        </TabsContent>
      </Tabs>

      {id && (
        <QualificationDialog
          open={dialogOpen}
          onOpenChange={(o) => { setDialogOpen(o); if (!o) setEditing(null); }}
          employeeId={id}
          initial={editing}
        />
      )}

      <AlertDialog open={!!deletingId} onOpenChange={(o) => !o && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove qualification?</AlertDialogTitle>
            <AlertDialogDescription>This soft-deletes the record. You can re-add it later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (deletingId) { deleteQual.mutate(deletingId); setDeletingId(null); } }}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
