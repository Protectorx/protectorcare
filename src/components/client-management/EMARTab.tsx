import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, Pill, Clock, AlertTriangle, User } from "lucide-react";
import { format } from "date-fns";
import { insertMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { reportSaveError, reportSaveSuccess } from "@/lib/form-feedback";
import { QueryError } from "@/components/QueryError";
import {
  allergyConflicts, acknowledgementNote, conflictAllergenSummary, hasSevereConflict,
  type AllergyConflict, type AllergyLike,
} from "@/lib/medication-safety";

const ROUTES = ["oral", "topical", "subcutaneous", "intramuscular", "inhalation", "rectal", "sublingual", "other"];
const FREQUENCIES = ["once daily", "twice daily", "three times daily", "four times daily", "weekly", "as needed (PRN)", "other"];
const EMAR_STATUSES = ["given", "refused", "withheld", "not_available"];

const statusBadge: Record<string, string> = {
  given: "bg-success/15 text-success",
  refused: "bg-destructive/15 text-destructive",
  withheld: "bg-warning/15 text-warning-emphasis",
  not_available: "bg-muted text-muted-foreground",
  pending: "bg-info/15 text-info",
};

/**
 * The allergy cross-check, rendered where the decision is made.
 *
 * QA found the eMAR would accept "Penicillin 500mg" for a person with a recorded penicillin allergy
 * and then accept an administration against it, in silence. The check itself lives in
 * src/lib/medication-safety.ts (unit-tested); this component is the part a nurse sees. It never
 * blocks — it requires an explicit, recorded statement that a prescriber confirmed the drug anyway,
 * because a warning that can be dismissed without a trace is a warning that teaches people to
 * dismiss warnings.
 */
function AllergyWarning({
  conflicts, acknowledged, onAcknowledge, idPrefix,
}: {
  conflicts: AllergyConflict[];
  acknowledged: boolean;
  onAcknowledge: (v: boolean) => void;
  idPrefix: string;
}) {
  if (!conflicts.length) return null;
  const ackId = `${idPrefix}-allergy-ack`;
  return (
    <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
      <div className="flex gap-2">
        <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
        <div className="space-y-1 text-sm">
          <p className="font-medium text-destructive">
            {hasSevereConflict(conflicts) ? "Severe allergy on record" : "Allergy on record"} —{" "}
            {conflictAllergenSummary(conflicts)}
          </p>
          {conflicts.map((c) => (
            <p key={`${c.allergen}-${c.matchedOn}`} className="text-muted-foreground">{c.message}</p>
          ))}
        </div>
      </div>
      <label htmlFor={ackId} className="flex items-start gap-2 text-sm cursor-pointer">
        <Checkbox
          id={ackId}
          checked={acknowledged}
          onCheckedChange={(v) => onAcknowledge(v === true)}
          aria-describedby={`${ackId}-hint`}
          className="mt-0.5"
        />
        <span>
          Prescriber has confirmed this despite the recorded allergy
          <span id={`${ackId}-hint`} className="block text-xs text-muted-foreground">
            Recorded against this entry with your name and the allergy it contradicts.
          </span>
        </span>
      </label>
    </div>
  );
}

/**
 * eMAR: the medication chart plus administration records. The coordinator workspace passes
 * `clientId` (one participant, no picker) and `chartOnly`: the chart can be added to, amended and
 * discontinued (never deleted — RLS can_delete_client_plan), but recording administration and the
 * administration history stay with the people delivering care.
 */
export default function EMARTab({ clientId, chartOnly = false }: { clientId?: string; chartOnly?: boolean } = {}) {
  const qc = useQueryClient();
  const { tenantId, user } = useAuth();
  const [selectedClient, setSelectedClient] = useState(clientId ?? "");
  const [editMedId, setEditMedId] = useState<string | null>(null);
  const [medOpen, setMedOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [selectedMedId, setSelectedMedId] = useState("");
  const [medAllergyAck, setMedAllergyAck] = useState(false);
  const [adminAllergyAck, setAdminAllergyAck] = useState(false);

  const [medForm, setMedForm] = useState({
    medication_name: "", dosage: "", frequency: "once daily", route: "oral",
    prescriber: "", instructions: "", is_prn: false,
    start_date: new Date().toISOString().split("T")[0], end_date: "",
  });

  const [adminForm, setAdminForm] = useState({
    status: "given", refusal_reason: "", notes: "",
  });

  const { data: clients } = useQuery({
    queryKey: ["clients-list"],
    enabled: !clientId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: medications, isLoading: medsLoading, error: medsError, refetch: refetchMeds, isFetching: medsFetching } = useQuery({
    queryKey: ["medications", selectedClient],
    enabled: !!selectedClient,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("medications")
        .select("*")
        .eq("client_id", selectedClient)
        .eq("is_active", true)
        .order("medication_name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: emarRecords, error: emarError, refetch: refetchEmar, isFetching: emarFetching } = useQuery({
    queryKey: ["emar-records", selectedClient],
    enabled: !!selectedClient && !chartOnly,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("emar_records")
        .select("*, medications(medication_name, dosage)")
        .eq("client_id", selectedClient)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
  });

  // The clinical record this tab was ignoring. Only CURRENT allergies (ended_at null) — a ceased
  // allergy is history, not a contraindication.
  const { data: allergies = [], error: allergiesError, refetch: refetchAllergies, isFetching: allergiesFetching } = useQuery({
    queryKey: ["client-allergies", selectedClient],
    enabled: !!selectedClient,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_allergies")
        .select("id, allergen, severity, reaction, ended_at")
        .eq("client_id", selectedClient)
        .is("ended_at", null);
      if (error) throw error;
      return (data ?? []) as AllergyLike[];
    },
  });

  // Staff directory: resolves "who administered" for the history, and this user's own employee
  // record so an administration can be attributed to a staff member as well as an auth user.
  const { data: staff = [] } = useQuery({
    queryKey: ["emar-staff", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name, user_id");
      if (error) throw error;
      return (data ?? []) as { id: string; full_name: string; user_id: string | null }[];
    },
  });

  const myEmployeeId = useMemo(
    () => staff.find((s) => s.user_id && s.user_id === user?.id)?.id ?? null,
    [staff, user?.id],
  );

  /** Name for an eMAR row's administering person: the staff record first, then the auth user. */
  const administeredByName = (rec: { employee_id?: string | null; administered_by?: string | null }) => {
    if (rec.employee_id) {
      const byEmployee = staff.find((s) => s.id === rec.employee_id);
      if (byEmployee) return byEmployee.full_name;
    }
    if (rec.administered_by) {
      const byUser = staff.find((s) => s.user_id === rec.administered_by);
      if (byUser) return byUser.full_name;
      if (rec.administered_by === user?.id) return "you";
    }
    return null;
  };

  const selectedMed = useMemo(
    () => (medications ?? []).find((m: any) => m.id === selectedMedId) ?? null,
    [medications, selectedMedId],
  );

  // Two separate cross-checks: one on the drug being prescribed, one on the drug being given.
  // A standing prescription override is not consent for every subsequent dose.
  const medConflicts = useMemo(
    () => allergyConflicts(medForm.medication_name, allergies),
    [medForm.medication_name, allergies],
  );
  const adminConflicts = useMemo(
    () => allergyConflicts(selectedMed?.medication_name, allergies),
    [selectedMed?.medication_name, allergies],
  );
  // Only GIVING the drug overrides the allergy. Recording a refusal or a withheld dose is the
  // opposite of an override, and demanding a prescriber sign-off for it would be nonsense.
  const adminOverrideNeeded = adminConflicts.length > 0 && adminForm.status === "given";

  const resetMedForm = () => {
    setMedForm({ medication_name: "", dosage: "", frequency: "once daily", route: "oral", prescriber: "", instructions: "", is_prn: false, start_date: new Date().toISOString().split("T")[0], end_date: "" });
    setMedAllergyAck(false);
    setEditMedId(null);
  };

  const openEditMed = (med: any) => {
    setEditMedId(med.id);
    setMedForm({
      medication_name: med.medication_name ?? "", dosage: med.dosage ?? "", frequency: med.frequency ?? "once daily",
      route: med.route ?? "oral", prescriber: med.prescriber ?? "", instructions: med.instructions ?? "",
      is_prn: !!med.is_prn, start_date: med.start_date ?? "", end_date: med.end_date ?? "",
    });
    setMedAllergyAck(!!med.allergy_override_ack);
    setMedOpen(true);
  };

  const addMed = useMutation({
    mutationFn: async () => {
      if (!tenantId) throw new Error("No tenant");
      if (!medForm.medication_name.trim()) throw new Error("Medication name is required");
      if (allergiesError) throw new Error("The client's allergies couldn't be loaded, so the allergy check can't run. Reload and try again.");
      if (medConflicts.length && !medAllergyAck) {
        throw new Error(`This medication conflicts with a recorded allergy (${conflictAllergenSummary(medConflicts)}). Confirm the prescriber has authorised it before saving.`);
      }
      if (editMedId) {
        const { data, error } = await dbUntyped.from("medications").update({
          ...medForm,
          start_date: medForm.start_date || null,
          end_date: medForm.end_date || null,
          allergy_override_ack: medConflicts.length > 0,
          allergy_override_detail: medConflicts.length ? acknowledgementNote(medForm.medication_name, medConflicts) : null,
          updated_at: new Date().toISOString(),
        }).eq("id", editMedId).select("id");
        if (error) throw error;
        // RLS refuses a chart change by returning zero rows — never report that as saved.
        if (!data || data.length === 0) throw new Error("Medication not updated — you don't have permission to change this medication chart.");
        return "updated" as const;
      }
      await insertMutation("medications", {
        tenant_id: tenantId,
        client_id: selectedClient,
        ...medForm,
        end_date: medForm.end_date || null,
        // The override is the clinically significant fact — it is stored, not just displayed.
        allergy_override_ack: medConflicts.length > 0,
        allergy_override_detail: medConflicts.length
          ? acknowledgementNote(medForm.medication_name, medConflicts)
          : null,
      });
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["medications"] });
      qc.invalidateQueries({ queryKey: ["coordinator-caseload"] });
      setMedOpen(false);
      resetMedForm();
      reportSaveSuccess("Medication", result === "updated" ? "updated" : "added");
    },
    onError: (e) => reportSaveError(e, { entity: "medication", verb: editMedId ? "update" : "add" }),
  });

  const recordAdmin = useMutation({
    mutationFn: async () => {
      if (!tenantId) throw new Error("No tenant");
      if (!user?.id) throw new Error("You are not signed in");
      if (adminForm.status === "refused" && !adminForm.refusal_reason) throw new Error("Refusal reason is mandatory");
      if (adminOverrideNeeded && !adminAllergyAck) {
        throw new Error(`${selectedMed?.medication_name || "This medication"} conflicts with a recorded allergy (${conflictAllergenSummary(adminConflicts)}). Confirm the prescriber has authorised it before recording.`);
      }
      const ackNote = adminOverrideNeeded
        ? acknowledgementNote(selectedMed?.medication_name, adminConflicts)
        : "";
      await insertMutation("emar_records", {
        tenant_id: tenantId,
        medication_id: selectedMedId,
        client_id: selectedClient,
        // Who gave it. Previously BOTH of these were null, so the chart could not answer the first
        // question any review asks. administered_by is the authenticated user; employee_id is their
        // staff record when they have one.
        administered_by: user.id,
        employee_id: myEmployeeId,
        administered_at: adminForm.status === "given" ? new Date().toISOString() : null,
        status: adminForm.status,
        refusal_reason: adminForm.status === "refused" ? adminForm.refusal_reason : null,
        // The acknowledgement also goes in the notes so it is legible on any surface that renders
        // the chart without knowing about the override columns.
        notes: [adminForm.notes.trim(), ackNote].filter(Boolean).join(" — ") || null,
        allergy_override_ack: adminOverrideNeeded,
        allergy_override_detail: ackNote || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["emar-records"] });
      setAdminOpen(false);
      setAdminForm({ status: "given", refusal_reason: "", notes: "" });
      setAdminAllergyAck(false);
      reportSaveSuccess("Administration", "recorded");
    },
    onError: (e) => reportSaveError(e, { entity: "administration", verb: "record" }),
  });

  const discontinueMed = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await dbUntyped.from("medications")
        .update({ is_active: false, end_date: new Date().toISOString().split("T")[0], updated_at: new Date().toISOString() })
        .eq("id", id)
        .select("id");
      if (error) throw error;
      // RLS refuses a chart change by returning zero rows (medication charts are written by managers,
      // company admins and the client's support coordinator) — don't report it as discontinued.
      if (!data || data.length === 0) throw new Error("Medication not discontinued — you don't have permission to change this medication chart.");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["medications"] });
      reportSaveSuccess("Medication", "discontinued");
    },
    onError: (e) => reportSaveError(e, { entity: "medication", verb: "discontinue" }),
  });

  return (
    <div className="space-y-4">
      {!clientId && (
        <div className="flex items-center gap-3">
          <Select value={selectedClient} onValueChange={setSelectedClient}>
            <SelectTrigger className="w-[250px]"><SelectValue placeholder="Select client" /></SelectTrigger>
            <SelectContent>{clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}

      {!selectedClient ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground">Select a client to manage medications</CardContent></Card>
      ) : (
        <Tabs defaultValue="medications">
          <TabsList>
            <TabsTrigger value="medications"><Pill className="h-4 w-4 mr-1" />Medications</TabsTrigger>
            {!chartOnly && <TabsTrigger value="history"><Clock className="h-4 w-4 mr-1" />Administration History</TabsTrigger>}
          </TabsList>

          <TabsContent value="medications" className="space-y-3">
            <div className="flex justify-end">
              <Dialog open={medOpen} onOpenChange={(o) => { setMedOpen(o); if (!o) resetMedForm(); }}>
                <DialogTrigger asChild><Button disabled={!!allergiesError}><Plus className="h-4 w-4 mr-1" />Add Medication</Button></DialogTrigger>
                <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
                  <DialogHeader><DialogTitle>{editMedId ? "Amend Medication" : "Add Medication"}</DialogTitle></DialogHeader>
                  <div className="space-y-3">
                    <div>
                      <Label htmlFor="emar-med-name">Medication Name *</Label>
                      <Input
                        id="emar-med-name"
                        value={medForm.medication_name}
                        onChange={e => { setMedForm(p => ({ ...p, medication_name: e.target.value })); setMedAllergyAck(false); }}
                        aria-invalid={medConflicts.length > 0 || undefined}
                        placeholder="e.g. Amoxicillin"
                      />
                    </div>

                    <AllergyWarning
                      conflicts={medConflicts}
                      acknowledged={medAllergyAck}
                      onAcknowledge={setMedAllergyAck}
                      idPrefix="emar-med"
                    />

                    <div className="grid grid-cols-2 gap-3">
                      <div><Label>Dosage</Label><Input value={medForm.dosage} onChange={e => setMedForm(p => ({ ...p, dosage: e.target.value }))} placeholder="e.g. 500mg" /></div>
                      <div>
                        <Label>Route</Label>
                        <Select value={medForm.route} onValueChange={v => setMedForm(p => ({ ...p, route: v }))}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>{ROUTES.map(r => <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div>
                      <Label>Frequency</Label>
                      <Select value={medForm.frequency} onValueChange={v => setMedForm(p => ({ ...p, frequency: v }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{FREQUENCIES.map(f => <SelectItem key={f} value={f} className="capitalize">{f}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    <div><Label>Prescriber</Label><Input value={medForm.prescriber} onChange={e => setMedForm(p => ({ ...p, prescriber: e.target.value }))} /></div>
                    <div><Label>Instructions</Label><Textarea value={medForm.instructions} onChange={e => setMedForm(p => ({ ...p, instructions: e.target.value }))} rows={2} /></div>
                    <div className="grid grid-cols-2 gap-3">
                      <div><Label>Start Date</Label><Input type="date" value={medForm.start_date} onChange={e => setMedForm(p => ({ ...p, start_date: e.target.value }))} /></div>
                      <div><Label>End Date</Label><Input type="date" value={medForm.end_date} onChange={e => setMedForm(p => ({ ...p, end_date: e.target.value }))} /></div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch checked={medForm.is_prn} onCheckedChange={v => setMedForm(p => ({ ...p, is_prn: v }))} />
                      <Label>PRN (As Needed)</Label>
                    </div>
                    <Button
                      className="w-full"
                      onClick={() => addMed.mutate()}
                      disabled={!medForm.medication_name.trim() || addMed.isPending || (medConflicts.length > 0 && !medAllergyAck)}
                    >
                      {medConflicts.length > 0 && !medAllergyAck ? "Acknowledge the allergy to continue" : editMedId ? "Save changes" : "Add Medication"}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
            </div>

            {allergiesError && (
              <QueryError compact what="this client's allergies — the allergy check can't run until they load" error={allergiesError}
                onRetry={() => void refetchAllergies()} retrying={allergiesFetching} />
            )}
            {allergies.length > 0 && (
              <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
                <p>
                  <span className="font-medium">Allergies on record: </span>
                  <span className="text-muted-foreground">
                    {allergies.map((a) => `${a.allergen}${a.severity && a.severity !== "unknown" ? ` (${a.severity})` : ""}`).join(" · ")}
                  </span>
                </p>
              </div>
            )}

            {medsError ? (
              <QueryError what="medications" error={medsError} onRetry={() => void refetchMeds()} retrying={medsFetching} />
            ) : medsLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !medications?.length ? (
              <Card><CardContent className="py-6 text-center text-muted-foreground">No active medications</CardContent></Card>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {medications.map((med: any) => {
                  const conflicts = allergyConflicts(med.medication_name, allergies);
                  return (
                  <Card key={med.id} className={conflicts.length ? "border-destructive/40" : undefined}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-base flex items-center gap-2">
                          <Pill className="h-4 w-4" />
                          {med.medication_name}
                          {med.is_prn && <Badge variant="outline">PRN</Badge>}
                          {conflicts.length > 0 && (
                            <Badge className="bg-destructive/15 text-destructive gap-1">
                              <AlertTriangle className="h-3 w-3" /> Allergy
                            </Badge>
                          )}
                        </CardTitle>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-1 text-sm">
                      {med.dosage && <p><strong>Dosage:</strong> {med.dosage}</p>}
                      <p><strong>Route:</strong> {med.route} · <strong>Frequency:</strong> {med.frequency}</p>
                      {med.prescriber && <p className="text-muted-foreground">Prescriber: {med.prescriber}</p>}
                      {med.instructions && <p className="text-muted-foreground italic">{med.instructions}</p>}
                      {conflicts.length > 0 && (
                        <p className="text-destructive">
                          Conflicts with a recorded allergy: {conflictAllergenSummary(conflicts)}.
                          {med.allergy_override_ack ? " Prescriber confirmed at prescribing." : ""}
                        </p>
                      )}
                      <div className="flex gap-2 pt-2">
                        {!chartOnly && (
                          <Button size="sm" onClick={() => { setSelectedMedId(med.id); setAdminAllergyAck(false); setAdminOpen(true); }}>Record Admin</Button>
                        )}
                        <Button size="sm" variant="outline" disabled={!!allergiesError} onClick={() => openEditMed(med)}>Amend</Button>
                        <Button size="sm" variant="destructive" onClick={() => discontinueMed.mutate(med.id)}>Discontinue</Button>
                      </div>
                    </CardContent>
                  </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="history" className="space-y-3">
            {emarError ? (
              <QueryError what="administration records" error={emarError} onRetry={() => void refetchEmar()} retrying={emarFetching} />
            ) : !emarRecords?.length ? (
              <Card><CardContent className="py-6 text-center text-muted-foreground">No administration records</CardContent></Card>
            ) : (
              <div className="space-y-2">
                {emarRecords.map((rec: any) => (
                  <Card key={rec.id}>
                    <CardContent className="py-3 flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <p className="text-sm font-medium">{rec.medications?.medication_name || "Unknown"} {rec.medications?.dosage || ""}</p>
                        <p className="text-xs text-muted-foreground flex items-center gap-1">
                          <User className="h-3 w-3" />
                          {administeredByName(rec)
                            ? `Recorded by ${administeredByName(rec)}`
                            : "Recorded by — (no staff attribution on this entry)"}
                        </p>
                        {rec.notes && <p className="text-xs text-muted-foreground">{rec.notes}</p>}
                        {rec.allergy_override_ack && (
                          <p className="text-xs text-destructive">
                            Given despite a recorded allergy — prescriber confirmed.
                          </p>
                        )}
                        {rec.refusal_reason && <p className="text-xs text-destructive">Reason: {rec.refusal_reason}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge className={statusBadge[rec.status]}>{rec.status.replace(/_/g, " ")}</Badge>
                        <span className="text-xs text-muted-foreground">{format(new Date(rec.created_at), "dd MMM HH:mm")}</span>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}

      {/* Administration Dialog */}
      <Dialog open={adminOpen} onOpenChange={(o) => { setAdminOpen(o); if (!o) { setAdminAllergyAck(false); setAdminForm({ status: "given", refusal_reason: "", notes: "" }); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Administration</DialogTitle></DialogHeader>
          <div className="space-y-3">
            {selectedMed && (
              <p className="text-sm text-muted-foreground">
                {selectedMed.medication_name}{selectedMed.dosage ? ` · ${selectedMed.dosage}` : ""}
                {selectedMed.route ? ` · ${selectedMed.route}` : ""}
              </p>
            )}

            <AllergyWarning
              conflicts={adminConflicts}
              acknowledged={adminAllergyAck}
              onAcknowledge={setAdminAllergyAck}
              idPrefix="emar-admin"
            />

            <div>
              <Label>Status *</Label>
              <Select value={adminForm.status} onValueChange={v => setAdminForm(p => ({ ...p, status: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{EMAR_STATUSES.map(s => <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {adminForm.status === "refused" && (
              <div><Label>Refusal Reason *</Label><Textarea value={adminForm.refusal_reason} onChange={e => setAdminForm(p => ({ ...p, refusal_reason: e.target.value }))} rows={2} /></div>
            )}
            <div><Label>Notes</Label><Textarea value={adminForm.notes} onChange={e => setAdminForm(p => ({ ...p, notes: e.target.value }))} rows={2} /></div>
            <p className="text-xs text-muted-foreground">
              Recorded against your account{myEmployeeId ? " and your staff record" : ""} — the chart shows who administered each dose.
            </p>
            <Button
              className="w-full"
              onClick={() => recordAdmin.mutate()}
              disabled={recordAdmin.isPending || (adminOverrideNeeded && !adminAllergyAck)}
            >
              {adminOverrideNeeded && !adminAllergyAck ? "Acknowledge the allergy to continue" : "Record"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
