import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, AlertTriangle, Stethoscope, Loader2, GitCompareArrows, Check } from "lucide-react";
import {
  ALLERGY_SEVERITIES, CLINICAL_SOURCES, CONDITION_STATUSES, EPOA_STATUSES,
  severityRank, sourceLabel, type Allergy, type Condition, type ClinicalConflict,
} from "@/lib/clinical";
import {
  validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess,
  fieldA11y, errorId, type FieldErrors,
} from "@/lib/form-feedback";
import { ClientAlertsCard } from "@/components/client-management/ClientAlertsCard";

/**
 * The clinical baseline: what someone attending this person needs to know.
 *
 * Precedence is enforced in the database, not here — a care-plan extraction cannot overwrite a value
 * that came from a medical summary, and the disagreement surfaces in Conflicts instead. This screen
 * shows where each fact came from so a reviewer can see WHY a value held.
 */
const emptyConditionForm = {
  condition: "",
  status: "active",
  diagnosed_on: "",
  management_notes: "",
};

export default function ClinicalTab() {
  const { tenantId, user, hasRole } = useAuth();
  const qc = useQueryClient();
  const canEdit = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");

  const [clientId, setClientId] = useState("");
  const [allergyOpen, setAllergyOpen] = useState(false);
  const [allergen, setAllergen] = useState("");
  const [reaction, setReaction] = useState("");
  const [severity, setSeverity] = useState("unknown");

  const [conditionOpen, setConditionOpen] = useState(false);
  const [conditionForm, setConditionForm] = useState(emptyConditionForm);
  const [conditionErrors, setConditionErrors] = useState<FieldErrors>({});

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-for-clinical", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients")
        .select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });

  const { data, isLoading } = useQuery({
    queryKey: ["clinical", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const [a, c, k, p] = await Promise.all([
        dbUntyped.from("client_allergies").select("*").eq("client_id", clientId).is("ended_at", null),
        dbUntyped.from("client_conditions").select("*").eq("client_id", clientId).is("resolved_at", null),
        dbUntyped.from("client_clinical_conflicts").select("*").eq("client_id", clientId).is("resolved_at", null),
        dbUntyped.from("client_clinical_profile").select("*").eq("client_id", clientId).maybeSingle(),
      ]);
      return {
        allergies: (a.data ?? []) as Allergy[],
        conditions: (c.data ?? []) as Condition[],
        conflicts: (k.data ?? []) as ClinicalConflict[],
        profile: (p.data ?? null) as Record<string, unknown> | null,
      };
    },
  });

  const addAllergy = useMutation({
    mutationFn: async () => {
      if (!allergen.trim()) throw new Error("Name the allergen.");
      const { error } = await dbRpc("upsert_client_allergy", {
        _client_id: clientId,
        _allergen: allergen.trim(),
        _reaction: reaction.trim() || null,
        _severity: severity,
        _source: "manual",
        _source_document_id: null,
        _notes: null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Allergy recorded");
      qc.invalidateQueries({ queryKey: ["clinical", clientId] });
      setAllergyOpen(false); setAllergen(""); setReaction(""); setSeverity("unknown");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * Conditions had no way in at all — the section could only ever render what an extraction had
   * written, so a coordinator who was TOLD a diagnosis had nowhere to put it.
   *
   * There is no upsert_client_condition RPC (only allergies have one), so this writes the row
   * directly. That is safe because 'manual' is the highest-ranked source in clinical_source_rank():
   * a hand-entered condition cannot be the weaker side of a precedence conflict, so there is nothing
   * for a precedence helper to arbitrate. The partial unique index on (client_id, lower(condition))
   * where resolved_at is null is what stops a duplicate, and reportSaveError turns that into a
   * sentence rather than a Postgres code.
   */
  const addCondition = useMutation({
    mutationFn: async () => {
      if (!tenantId) throw new Error("No tenant");
      const { error } = await dbUntyped.from("client_conditions").insert({
        tenant_id: tenantId,
        client_id: clientId,
        condition: conditionForm.condition.trim(),
        status: conditionForm.status,
        diagnosed_on: conditionForm.diagnosed_on || null,
        management_notes: conditionForm.management_notes.trim() || null,
        source: "manual",
        recorded_by: user?.id ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      reportSaveSuccess("Condition", "recorded");
      qc.invalidateQueries({ queryKey: ["clinical", clientId] });
      setConditionOpen(false);
      setConditionForm(emptyConditionForm);
      setConditionErrors({});
    },
    onError: (e) => reportSaveError(e, { entity: "condition", verb: "record" }),
  });

  const submitCondition = () => {
    const errs = validateRequired(conditionForm, {
      condition: { required: true, label: "Condition" },
      diagnosed_on: { kind: "date", label: "Diagnosed on", past: true },
    });
    setConditionErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    addCondition.mutate();
  };

  const setCondition = (key: keyof typeof emptyConditionForm, value: string) => {
    setConditionForm((f) => ({ ...f, [key]: value }));
    setConditionErrors((e) => { if (!e[key]) return e; const next = { ...e }; delete next[key]; return next; });
  };

  const resolveConflict = useMutation({
    mutationFn: async (v: { id: string; keep: "held" | "proposed" }) => {
      const { error } = await dbUntyped.from("client_clinical_conflicts")
        .update({
          resolved_at: new Date().toISOString(),
          resolution: v.keep === "held" ? "kept the existing value" : "accepted the proposed value",
        })
        .eq("id", v.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Conflict resolved");
      qc.invalidateQueries({ queryKey: ["clinical", clientId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const severeFirst = (data?.allergies ?? [])
    .slice()
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
  const hasSevere = severeFirst.some((a) => a.severity === "severe" || a.severity === "anaphylaxis");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Clinical record</h2>
          <p className="text-sm text-muted-foreground">
            Allergies, conditions and the standing clinical context for this person.
          </p>
        </div>
        <div className="min-w-[16rem]">
          <Label className="text-xs">Person</Label>
          <Select value={clientId} onValueChange={setClientId}>
            <SelectTrigger className="h-9"><SelectValue placeholder="Choose a person…" /></SelectTrigger>
            <SelectContent>
              {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {!clientId ? (
        <Card><CardContent className="py-10 text-sm text-muted-foreground">
          Choose a person to see their clinical record.
        </CardContent></Card>
      ) : isLoading ? (
        <Card><CardContent className="py-10 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </CardContent></Card>
      ) : (
        <>
          {hasSevere && (
            <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
              <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
              <div className="text-sm">
                <p className="font-medium">Severe allergy on record</p>
                <p className="text-muted-foreground">
                  {severeFirst.filter((a) => a.severity === "severe" || a.severity === "anaphylaxis")
                    .map((a) => `${a.allergen}${a.reaction ? ` (${a.reaction})` : ""}`).join(" · ")}
                </p>
              </div>
            </div>
          )}

          {(data?.conflicts?.length ?? 0) > 0 && (
            <Card className="border-warning/40">
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold flex items-center gap-2">
                  <GitCompareArrows className="h-4 w-4" /> Sources disagree
                  <Badge variant="secondary">{data!.conflicts.length}</Badge>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  A weaker source proposed a value that contradicts one already held. Nothing was
                  overwritten — decide which is right.
                </p>
                {data!.conflicts.map((k) => (
                  <div key={k.id} className="rounded-md border p-2.5 text-sm">
                    <p className="font-medium">{k.field_path}</p>
                    <div className="mt-1 grid gap-1 sm:grid-cols-2">
                      <div className="rounded bg-muted/50 p-2">
                        <p className="text-xs text-muted-foreground">
                          Held — from {sourceLabel(k.held_source)}
                        </p>
                        <p>{k.held_value}</p>
                      </div>
                      <div className="rounded bg-muted/50 p-2">
                        <p className="text-xs text-muted-foreground">
                          Proposed — from {sourceLabel(k.proposed_source)}
                        </p>
                        <p>{k.proposed_value}</p>
                      </div>
                    </div>
                    {canEdit && (
                      <div className="mt-2 flex gap-2">
                        <Button size="sm" variant="outline"
                          onClick={() => resolveConflict.mutate({ id: k.id, keep: "held" })}>
                          <Check className="h-3.5 w-3.5 mr-1.5" /> Keep held value
                        </Button>
                        <Button size="sm" variant="outline"
                          onClick={() => resolveConflict.mutate({ id: k.id, keep: "proposed" })}>
                          Accept proposed
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <ClientAlertsCard clientId={clientId} tenantId={tenantId} canEdit={canEdit} />

          <Card>
            <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4" /> Allergies
                <Badge variant="secondary">{data?.allergies.length ?? 0}</Badge>
              </CardTitle>
              {canEdit && (
                <Button size="sm" variant="outline" onClick={() => setAllergyOpen(true)}>
                  <Plus className="h-4 w-4 mr-1.5" /> Add
                </Button>
              )}
            </CardHeader>
            <CardContent>
              {severeFirst.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">
                  No allergies recorded. That is not the same as "no known allergies" — if that has
                  been confirmed, record it so a worker can see it was asked.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Allergen</TableHead><TableHead>Reaction</TableHead>
                      <TableHead>Severity</TableHead><TableHead>Source</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {severeFirst.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="font-medium">{a.allergen}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{a.reaction ?? "—"}</TableCell>
                        <TableCell>
                          <Badge variant={severityRank(a.severity) >= 3 ? "destructive" : "secondary"}>
                            {a.severity}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{sourceLabel(a.source)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Stethoscope className="h-4 w-4" /> Conditions
                <Badge variant="secondary">{data?.conditions.length ?? 0}</Badge>
              </CardTitle>
              {canEdit && (
                <Button size="sm" variant="outline" onClick={() => setConditionOpen(true)}>
                  <Plus className="h-4 w-4 mr-1.5" /> Add
                </Button>
              )}
            </CardHeader>
            <CardContent>
              {(data?.conditions.length ?? 0) === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">No conditions recorded.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Condition</TableHead><TableHead>Status</TableHead>
                      <TableHead>Diagnosed</TableHead><TableHead>Source</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data!.conditions.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="font-medium">{c.condition}</TableCell>
                        <TableCell>
                          <Badge variant={c.status === "suspected" ? "outline" : "secondary"}>
                            {CONDITION_STATUSES.find((s) => s.value === c.status)?.label ?? c.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">{c.diagnosed_on ?? "—"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{sourceLabel(c.source)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog open={allergyOpen} onOpenChange={setAllergyOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record an allergy</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Allergen</Label>
              <Input className="h-9" value={allergen} onChange={(e) => setAllergen(e.target.value)}
                placeholder="e.g. Peanuts" />
            </div>
            <div>
              <Label className="text-xs">Reaction</Label>
              <Input className="h-9" value={reaction} onChange={(e) => setReaction(e.target.value)}
                placeholder="e.g. Airway swelling" />
            </div>
            <div>
              <Label className="text-xs">Severity</Label>
              <Select value={severity} onValueChange={setSeverity}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ALLERGY_SEVERITIES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              Recorded as entered by you, which takes precedence over anything extracted from a
              document. If a document later disagrees, it will be raised as a conflict rather than
              silently replacing this.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAllergyOpen(false)}>Cancel</Button>
            <Button disabled={addAllergy.isPending || !allergen.trim()} onClick={() => addAllergy.mutate()}>
              {addAllergy.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Record
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={conditionOpen}
        onOpenChange={(o) => { setConditionOpen(o); if (!o) { setConditionForm(emptyConditionForm); setConditionErrors({}); } }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Record a condition</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs" htmlFor="clinical-condition">Condition</Label>
              <Input
                className="h-9"
                value={conditionForm.condition}
                onChange={(e) => setCondition("condition", e.target.value)}
                placeholder="e.g. Type 2 diabetes"
                {...fieldA11y(conditionErrors, "condition", "clinical-condition")}
              />
              {conditionErrors.condition && (
                <p id={errorId("clinical-condition")} className="text-xs text-destructive mt-1">{conditionErrors.condition}</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Status</Label>
                <Select value={conditionForm.status} onValueChange={(v) => setCondition("status", v)}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CONDITION_STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs" htmlFor="clinical-diagnosed-on">Diagnosed on</Label>
                <Input
                  className="h-9"
                  type="date"
                  value={conditionForm.diagnosed_on}
                  onChange={(e) => setCondition("diagnosed_on", e.target.value)}
                  {...fieldA11y(conditionErrors, "diagnosed_on", "clinical-diagnosed-on")}
                />
                {conditionErrors.diagnosed_on && (
                  <p id={errorId("clinical-diagnosed-on")} className="text-xs text-destructive mt-1">{conditionErrors.diagnosed_on}</p>
                )}
              </div>
            </div>
            <div>
              <Label className="text-xs" htmlFor="clinical-management-notes">How it is managed</Label>
              <Textarea
                id="clinical-management-notes"
                rows={3}
                value={conditionForm.management_notes}
                onChange={(e) => setCondition("management_notes", e.target.value)}
                placeholder="What a worker attending this person needs to do or watch for."
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Recorded as entered by you, which takes precedence over anything extracted from a
              document. "Self-reported" is the honest status for something the person has told you
              but no clinician has confirmed.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConditionOpen(false)}>Cancel</Button>
            <Button disabled={addCondition.isPending || !conditionForm.condition.trim()} onClick={submitCondition}>
              {addCondition.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Record
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
