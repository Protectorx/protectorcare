import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation, migrateMutation } from "@/lib/migrate-mutation";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { QueryError } from "@/components/QueryError";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";
import { Plus, Pencil, Target, DollarSign, Printer } from "lucide-react";
import GoalsTracker from "./GoalsTracker";
import CarePlanSupportsEditor from "./CarePlanSupportsEditor";
import FundsManagement from "./FundsManagement";
import { usePrintDocument } from "@/hooks/use-print-document";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { segmentOf, terminologyFor } from "@/lib/segment-config";
import { billingBlockLabel, type BillingReadiness } from "@/lib/intake-chain";
import { carePlanWriteFields, PLAN_MANAGEMENT_OPTIONS, UNSET_MANAGEMENT } from "@/lib/care-plan-form";

interface CarePlanForm {
  plan_type: string;
  /** NDIS plan management type, or UNSET_MANAGEMENT. Drives the plan's billing classification. */
  management_type: string;
  ndis_number: string;
  plan_start_date: string;
  plan_end_date: string;
  plan_manager: string;
  support_coordinator: string;
  status: string;
  total_budget: string;
  notes: string;
}

const emptyForm: CarePlanForm = {
  plan_type: "ndis",
  management_type: UNSET_MANAGEMENT,
  ndis_number: "",
  plan_start_date: "",
  plan_end_date: "",
  plan_manager: "",
  support_coordinator: "",
  status: "active",
  // Empty, NOT "0". A zero the cursor lands after turns a typed 9179.75 into "09179.75", and a
  // pre-seeded zero also reads as a confirmed zero budget rather than "not entered yet".
  total_budget: "",
  notes: "",
};

const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 2 });

/**
 * Care plans. On /client-management (managers) it lists every plan in the tenant. The coordinator
 * workspace passes `clientId` (one participant) and `coordinatorMode`: the list and the dialog are
 * scoped to that client, the plan's budget is read-only and no funding is initialised (funding
 * buckets stay a manager decision — RLS refuses a coordinator's funding write), and there is no
 * Funding view here (the workspace shows funding read-only).
 */
export default function CarePlansTab({ segment, clientId, coordinatorMode = false }: { segment?: string; clientId?: string; coordinatorMode?: boolean } = {}) {
  const { tenantId, user } = useAuth();
  // The programme this tab is opened in drives the labels and the default plan type.
  // A plan being EDITED keeps the type stored on the row.
  const viewSegment = segmentOf(segment ?? null);
  const t = terminologyFor(viewSegment);
  const qc = useQueryClient();
  // Server-rendered print: writes a print_jobs audit row, escapes HTML,
  // tenant-guarded — preferable to a client-only render for documents
  // that end up in a compliance file.
  const { print, isPrinting } = usePrintDocument();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<CarePlanForm>({ ...emptyForm, plan_type: viewSegment });
  // Labels follow the plan TYPE being edited, not the tab, so an aged-care plan
  // opened from the NDIS view still reads "Care Manager", never "Plan Manager".
  const ft = terminologyFor(segmentOf(form.plan_type));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "goals" | "funds">("list");
  const [filterClient, setFilterClient] = useState("");

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId, clientId ?? "all"],
    queryFn: async () => {
      let q = (dbUntyped
        .from("clients"))
        .select("id, name")
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null);
      if (clientId) q = q.eq("id", clientId);
      const { data, error } = await q.order("name");
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const [selectedClientId, setSelectedClientId] = useState<string>(clientId ?? "");

  const { data: plans = [], isLoading, error: plansError, refetch: refetchPlans, isFetching: plansFetching } = useQuery({
    queryKey: ["care_plans", tenantId, clientId ?? "all"],
    meta: { errorInline: true },
    queryFn: async () => {
      let q = supabase
        .from("care_plans")
        .select("*")
        .eq("tenant_id", tenantId!);
      if (clientId) q = q.eq("client_id", clientId);
      const { data, error } = await q.order("created_at", { ascending: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId,
  });

  // Can each live plan's shifts be invoiced? (care_plan_billing_readiness: the plan's engagement
  // classification, and if it is missing, what to fill in.) A failed lookup is shown, never hidden.
  const livePlanIds = plans.filter((p: any) => p.review_status === "active").map((p: any) => p.id as string);
  const readiness = useQuery({
    queryKey: ["care_plan_billing_readiness", tenantId, livePlanIds.join(",")],
    queryFn: async () => {
      const { data, error } = await dbRpc<BillingReadiness[]>("care_plan_billing_readiness", { _care_plan_ids: livePlanIds });
      if (error) throw new Error(error.message);
      return new Map((data ?? []).map((r) => [r.care_plan_id, r]));
    },
    enabled: !!tenantId && livePlanIds.length > 0,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!selectedClientId) throw new Error("Please select a client");
      const payload: Record<string, unknown> = {
        client_id: selectedClientId,
        // plan_type + segment (+ management_type for NDIS) together: the plan's billing
        // classification is recorded from them, and a plan whose two programme columns disagree
        // can't be invoiced.
        ...carePlanWriteFields(form.plan_type, form.management_type),
        ndis_number: form.ndis_number || null,
        plan_start_date: form.plan_start_date,
        plan_end_date: form.plan_end_date,
        plan_manager: form.plan_manager || null,
        support_coordinator: form.support_coordinator || null,
        status: form.status,
        total_budget: parseFloat(form.total_budget) || 0,
        notes: form.notes || null,
        tenant_id: tenantId!,
        created_by: user?.id,
        updated_at: new Date().toISOString(),
      };
      // A coordinator amends the plan, not its money: the budget stays as the manager set it.
      if (coordinatorMode) {
        delete payload.total_budget;
        if (editId) delete payload.created_by;
      }
      if (editId) {
        // RLS refuses an edit by matching zero rows, not with an error (care plans are written by
        // managers, company admins and the client's assigned support coordinator) — never report
        // that as "updated".
        const updated = await migrateMutation<Array<{ id: string }>>("care_plans", "update", payload, {
          id: editId, select: "id", tenantId: tenantId!, userId: user?.id,
        });
        if (!updated || updated.length === 0) {
          throw new Error("The care plan was not updated — you don't have permission to change this client's plan.");
        }
      } else {
        const created = await insertMutation<{ id: string }>("care_plans", payload, {
          tenantId: tenantId!, userId: user?.id, select: "id", single: true,
        });
        // Audit fix: a manually-created plan initialised NO funding buckets, so every budget
        // gate downstream passed vacuously and nothing could ever be committed or debited
        // against the plan. Same default category split the funding engine defines.
        const budget = parseFloat(form.total_budget) || 0;
        if (coordinatorMode && created?.id) {
          return { fundingWarning: "Plan saved. A manager sets up this plan's budget and funding." };
        }
        if (created?.id && budget > 0) {
          const { initializeFundingFromCarePlan } = await import("@/lib/funding-engine");
          try {
            await initializeFundingFromCarePlan(
              tenantId!, user?.id ?? "", created.id, selectedClientId,
              form.plan_type === "ndis" ? "ndis" : "aged_care", budget,
            );
          } catch (e) {
            // The plan itself saved; say so rather than failing the dialog (a retry would duplicate it).
            return { fundingWarning: `${e instanceof Error ? e.message : String(e)} — a manager or company admin needs to set up this plan's funding.` };
          }
        }
      }
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["care_plans"] });
      qc.invalidateQueries({ queryKey: ["coordinator-caseload"] });
      qc.invalidateQueries({ queryKey: ["care_plan_billing_readiness"] });
      reportSaveSuccess("Care plan", editId ? "updated" : "created");
      if (result?.fundingWarning) (coordinatorMode ? toast.info : toast.warning)(result.fundingWarning);
      setOpen(false);
      setEditId(null);
      setForm({ ...emptyForm, plan_type: viewSegment });
      setErrors({});
      setSelectedClientId(clientId ?? "");
    },
    onError: (e) => reportSaveError(e, { entity: "care plan", verb: editId ? "update" : "create" }),
  });

  const openEdit = async (p: any) => {
    setEditId(p.id);
    setSelectedClientId(p.client_id);
    // NDIS number is encrypted at rest — decrypt (staff-gated, audit-logged) to pre-fill so a save
    // can't silently blank it.
    const ndis = (await dbRpc<string | null>("decrypt_care_plan_ndis", { _care_plan_id: p.id })).data;
    setForm({
      // A plan filed under a programme its plan_type disagrees with opens on the plan_type, so saving
      // it makes the two agree (the billing readiness message asks for exactly that).
      plan_type: p.plan_type,
      management_type: p.management_type || UNSET_MANAGEMENT,
      ndis_number: ndis || "",
      plan_start_date: p.plan_start_date,
      plan_end_date: p.plan_end_date,
      plan_manager: p.plan_manager || "",
      support_coordinator: p.support_coordinator || "",
      status: p.status,
      total_budget: Number(p.total_budget) ? String(p.total_budget) : "",
      notes: p.notes || "",
    });
    setOpen(true);
  };

  const getClientName = (clientId: string) =>
    clients.find((c: any) => c.id === clientId)?.name || "Unknown";

  const filtered = plans.filter((p: any) =>
    !filterClient || getClientName(p.client_id).toLowerCase().includes(filterClient.toLowerCase())
  );

  const clearError = (key: string) =>
    setErrors((e) => { if (!e[key]) return e; const next = { ...e }; delete next[key]; return next; });
  const set = (key: keyof CarePlanForm, val: string) => { setForm((f) => ({ ...f, [key]: val })); clearError(key); };

  const submit = () => {
    const errs = validateRequired({ ...form, client_id: selectedClientId }, {
      client_id: { required: true, label: "Client" },
      plan_start_date: { required: true, kind: "date", label: "Start date" },
      plan_end_date: { required: true, kind: "date", label: "End date", notBefore: "plan_start_date" },
      ndis_number: form.plan_type === "ndis" ? { kind: "ndis" } : undefined,
      total_budget: { kind: "number", label: "Total budget" },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    save.mutate();
  };

  if (view === "goals" && selectedPlanId) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" onClick={() => { setView("list"); setSelectedPlanId(null); }}>
          ← Back to Care Plans
        </Button>
        <GoalsTracker carePlanId={selectedPlanId} />
        <CarePlanSupportsEditor carePlanId={selectedPlanId} />
      </div>
    );
  }

  if (view === "funds" && selectedPlanId) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" onClick={() => { setView("list"); setSelectedPlanId(null); }}>
          ← Back to Care Plans
        </Button>
        <FundsManagement carePlanId={selectedPlanId} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        {clientId ? <span /> : (
          <Input
            placeholder="Filter by client…"
            value={filterClient}
            onChange={(e) => setFilterClient(e.target.value)}
            className="max-w-sm"
          />
        )}
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditId(null); setForm({ ...emptyForm, plan_type: viewSegment }); setErrors({}); setSelectedClientId(clientId ?? ""); } }}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-2" />New Care Plan</Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editId ? "Edit Care Plan" : "New Care Plan"}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-3">
              <div>
                <Select value={selectedClientId} disabled={!!clientId} onValueChange={(v) => { setSelectedClientId(v); clearError("client_id"); }}>
                  <SelectTrigger {...fieldA11y(errors, "client_id", "care-plan-client")}><SelectValue placeholder="Select client *" /></SelectTrigger>
                  <SelectContent emptyText="No clients yet — add a client in the Clients tab first">
                    {clients.map((c: any) => (
                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.client_id && <p id={errorId("care-plan-client")} className="text-xs text-destructive mt-1">{errors.client_id}</p>}
              </div>
              <Select value={form.plan_type} onValueChange={(v) => set("plan_type", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ndis">NDIS</SelectItem>
                  <SelectItem value="aged_care">Aged Care</SelectItem>
                  <SelectItem value="private">Private</SelectItem>
                </SelectContent>
              </Select>
              {form.plan_type === "ndis" && (
                <div>
                  <label htmlFor="care-plan-management" className="text-sm text-muted-foreground">Plan management</label>
                  <Select value={form.management_type} onValueChange={(v) => set("management_type", v)}>
                    <SelectTrigger id="care-plan-management"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={UNSET_MANAGEMENT}>Not set — shifts can’t be invoiced</SelectItem>
                      {PLAN_MANAGEMENT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">As stated on the participant’s NDIS plan. It decides who is invoiced or claimed for this plan’s shifts.</p>
                </div>
              )}
              {form.plan_type === "ndis" && (
                <div>
                  <Input placeholder="NDIS Number (9 digits, starts with 43)" inputMode="numeric" maxLength={9} value={form.ndis_number} onChange={(e) => set("ndis_number", e.target.value)} {...fieldA11y(errors, "ndis_number", "care-plan-ndis")} />
                  {errors.ndis_number && <p id={errorId("care-plan-ndis")} className="text-xs text-destructive mt-1">{errors.ndis_number}</p>}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="care-plan-start" className="text-sm text-muted-foreground">Start Date *</label>
                  <Input type="date" value={form.plan_start_date} onChange={(e) => set("plan_start_date", e.target.value)} {...fieldA11y(errors, "plan_start_date", "care-plan-start")} />
                  {errors.plan_start_date && <p id={errorId("care-plan-start")} className="text-xs text-destructive mt-1">{errors.plan_start_date}</p>}
                </div>
                <div>
                  <label htmlFor="care-plan-end" className="text-sm text-muted-foreground">End Date *</label>
                  <Input type="date" value={form.plan_end_date} onChange={(e) => set("plan_end_date", e.target.value)} {...fieldA11y(errors, "plan_end_date", "care-plan-end")} />
                  {errors.plan_end_date && <p id={errorId("care-plan-end")} className="text-xs text-destructive mt-1">{errors.plan_end_date}</p>}
                </div>
              </div>
              {/* care_plans.plan_manager / .support_coordinator are shared columns — the
                  aged-care programme calls the same two contacts care manager / care partner. */}
              <Input placeholder={ft.fundingManagerTitle} value={form.plan_manager} onChange={(e) => set("plan_manager", e.target.value)} />
              <Input placeholder={ft.coordinatorTitle} value={form.support_coordinator} onChange={(e) => set("support_coordinator", e.target.value)} />
              <div>
                <label htmlFor="care-plan-budget" className="text-sm text-muted-foreground">Total Budget ($)</label>
                <Input
                  placeholder="0.00"
                  type="number"
                  disabled={coordinatorMode}
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={form.total_budget}
                  // Select on focus so typing REPLACES the value instead of appending to it.
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => set("total_budget", e.target.value)}
                  {...fieldA11y(errors, "total_budget", "care-plan-budget")}
                />
                {coordinatorMode
                  ? <p className="text-xs text-muted-foreground mt-1">A manager sets up the plan's budget and funding.</p>
                  : errors.total_budget
                  ? <p id={errorId("care-plan-budget")} className="text-xs text-destructive mt-1">{errors.total_budget}</p>
                  : <p className="text-xs text-muted-foreground mt-1">
                      {Number(form.total_budget) > 0
                        ? AUD.format(Number(form.total_budget))
                        : "Leave blank if the plan does not state a budget."}
                    </p>}
              </div>
              <Select value={form.status} onValueChange={(v) => set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="expired">Expired</SelectItem>
                  <SelectItem value="under_review">Under Review</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
              <Textarea placeholder="Notes" value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={3} />
              <Button
                onClick={submit}
                disabled={save.isPending}
                className="w-full"
              >
                {save.isPending ? "Saving…" : editId ? "Update" : "Create"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>{t.identifierShort}</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Budget</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[140px]">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plansError ? (
                <TableRow><TableCell colSpan={7}><QueryError what="care plans" error={plansError} onRetry={() => void refetchPlans()} retrying={plansFetching} /></TableCell></TableRow>
              ) : isLoading ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
              ) : filtered.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No care plans yet.</TableCell></TableRow>
              ) : filtered.map((p: any) => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">{getClientName(p.client_id)}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="capitalize">{p.plan_type.replace("_", " ")}</Badge>
                  </TableCell>
                  {/* care_plans carries an NDIS number only. An aged-care package has no
                      equivalent on the plan — the My Aged Care ID lives on the client record. */}
                  <TableCell className="text-sm"
                    title={segmentOf({ plan_type: p.plan_type, segment: p.segment }) === "aged_care"
                      ? "My Aged Care ID is held on the client record"
                      : terminologyFor("ndis").identifier}>
                    {p.ndis_number_mask || "—"}
                  </TableCell>
                  <TableCell className="text-sm">
                    {new Date(p.plan_start_date).toLocaleDateString()} – {new Date(p.plan_end_date).toLocaleDateString()}
                  </TableCell>
                  <TableCell className="font-medium">${Number(p.total_budget).toLocaleString()}</TableCell>
                  <TableCell>
                    <Badge variant={p.status === "active" ? "default" : "secondary"} className="capitalize">
                      {p.status.replace("_", " ")}
                    </Badge>
                    {p.review_status === "pending_review" && (
                      <Badge variant="outline" className="ml-1 whitespace-nowrap">Awaiting manager approval</Badge>
                    )}
                    {p.review_status === "active" && (() => {
                      if (readiness.error) {
                        return <Badge variant="outline" className="ml-1 whitespace-nowrap" title={(readiness.error as Error).message}>Billing status unavailable</Badge>;
                      }
                      const r = readiness.data?.get(p.id);
                      const label = billingBlockLabel(r);
                      return label ? (
                        <>
                          <Badge variant="outline" className="ml-1 whitespace-nowrap border-destructive/40 text-destructive">{label}</Badge>
                          {r?.message && <p className="mt-1 max-w-[280px] text-xs text-destructive">{r.message}</p>}
                        </>
                      ) : null;
                    })()}
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button variant="ghost" size="icon" title="Goals & supports" aria-label="Goals & supports" onClick={() => { setSelectedPlanId(p.id); setView("goals"); }}>
                        <Target className="h-4 w-4" />
                      </Button>
                      {!coordinatorMode && (
                        <Button variant="ghost" size="icon" title="Funding" onClick={() => { setSelectedPlanId(p.id); setView("funds"); }}>
                          <DollarSign className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={isPrinting}
                        title="Print signed copy (logs a print_jobs audit row)"
                        onClick={() => print("care_plan", p.id)}
                      >
                        <Printer className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" title="Edit plan" aria-label="Edit plan" onClick={() => openEdit(p)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
