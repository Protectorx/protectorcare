import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Plus, Check, X, Shield, Lock, DollarSign, Printer, AlertTriangle } from "lucide-react";
import { usePrintDocument } from "@/hooks/use-print-document";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import ShiftCompletionWizard from "@/components/compliance/ShiftCompletionWizard";
import CancellationDialog from "@/components/client-management/CancellationDialog";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { useCanRosterEducator } from "@/hooks/use-can-roster-educator";
import { RosteringBlockAlert } from "@/components/childcare/RosteringBlockAlert";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { gateShiftFunding, commitShiftFunding } from "@/lib/budget-consumption";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import {
  normalizeSegment, segmentOf, segmentConfig, resolveShiftBilling, toBillingItem, shiftBillingCode,
  type Segment, type BillingItem,
} from "@/lib/segment-config";

function calcHours(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  return Math.round((diff / 60) * 100) / 100;
}

const EMPTY_FORM = {
  client_id: "", employee_id: "", shift_date: "", start_time: "09:00", end_time: "17:00", notes: "",
  // The chosen billing item id — an NDIS support item number OR a Support at Home service code,
  // depending on the client's segment. Mapped to the right client_shifts column at submit.
  billing_item_id: "", is_sleepover: false, is_broken_shift: false,
};

export default function ShiftsTab({ segment }: { segment?: string }) {
  const { tenantId, user, roles } = useAuth();
  const qc = useQueryClient();
  const { print, isPrinting } = usePrintDocument();
  const [open, setOpen] = useState(false);
  const [filterClient, setFilterClient] = useState("");
  const [completionShiftId, setCompletionShiftId] = useState<string | null>(null);
  const [cancellingShiftId, setCancellingShiftId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  // The view's segment (from the page's segment selector); null when mounted without one.
  const viewSegment: Segment | null = normalizeSegment(segment);

  const isManager = roles.includes("platform_admin") || roles.includes("company_admin") || roles.includes("manager");
  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin");
  const { childcare } = useTenantCapabilities();

  // Compose ISO start from shift_date + start_time for the rostering check.
  const shiftStartIso = useMemo(() => {
    if (!form.shift_date || !form.start_time) return "";
    return `${form.shift_date}T${form.start_time}:00`;
  }, [form.shift_date, form.start_time]);

  const rosterCheck = useCanRosterEducator({
    employeeId: form.employee_id,
    shiftStart: shiftStartIso,
    enabled: childcare && !!form.employee_id && !!shiftStartIso,
  });

  const isBlocked = !!(childcare && rosterCheck.data && !rosterCheck.data.ok);

  // General availability/leave conflict for the selected worker (warn + override, doesn't block).
  const { data: rosterConflict } = useQuery({
    queryKey: ["roster_conflict", form.employee_id, form.shift_date, form.start_time, form.end_time],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ unavailable: boolean; on_leave: boolean }>("worker_roster_conflicts", {
        _employee_id: form.employee_id, _date: form.shift_date, _start: form.start_time || null, _end: form.end_time || null,
      });
      if (error) throw error;
      return (data ?? null) as { unavailable: boolean; on_leave: boolean } | null;
    },
    enabled: !!form.employee_id && !!form.shift_date,
  });
  const conflictLabel = rosterConflict?.on_leave ? "on approved leave" : rosterConflict?.unavailable ? "marked unavailable" : null;

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name, segment").order("name");
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  // Create Shift picker: only clients filed under the view's segment. A client's OWN segment is
  // what the money chain bills by, so rostering an aged-care client from the NDIS view (or vice
  // versa) is refused rather than silently filed under the wrong funder.
  const rosterableClients = useMemo(
    () => (viewSegment ? clients.filter((c) => segmentOf(c) === viewSegment) : clients),
    [clients, viewSegment],
  );
  const hiddenClientCount = clients.length - rosterableClients.length;
  const selectedClient = useMemo(() => clients.find((c) => c.id === form.client_id) ?? null, [clients, form.client_id]);
  const clientSegment: Segment = selectedClient ? segmentOf(selectedClient) : (viewSegment ?? "ndis");
  const cfg = segmentConfig(clientSegment);
  const billingSource = cfg.billing;

  const { data: employees = [] } = useQuery({
    queryKey: ["employees_active", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  // Billing pick list — loaded from the segment's OWN price table, never the other's:
  //   ndis      → ndis_price_guide (support_item_number / price_national)
  //   aged_care → sah_price_guide  (service_code / price_cap; tenant-scoped, active, effective today —
  //               the same filter resolveAgedCareRate applies when the shift is billed)
  const today = new Date().toISOString().slice(0, 10);
  const { data: billingItems = [] } = useQuery<BillingItem[]>({
    queryKey: ["shift-billing-items", billingSource.table, tenantId, today],
    queryFn: async () => {
      const f = billingSource.filters;
      let q = dbUntyped.from(billingSource.table).select(billingSource.selectColumns);
      if (f.tenantScoped) q = q.eq("tenant_id", tenantId);
      if (f.activeFlagColumn) q = q.eq(f.activeFlagColumn, true);
      if (f.effectiveFromColumn) q = q.lte(f.effectiveFromColumn, today);
      if (f.effectiveToColumn) q = q.or(`${f.effectiveToColumn}.is.null,${f.effectiveToColumn}.gte.${today}`);
      q = q.order(billingSource.idColumn);
      if (f.effectiveFromColumn) q = q.order(f.effectiveFromColumn, { ascending: false });
      const { data, error } = await q;
      if (error) throw error;
      // One entry per code — the latest-effective row wins (order above).
      const seen = new Set<string>();
      const items: BillingItem[] = [];
      for (const row of (data || []) as Record<string, unknown>[]) {
        const item = toBillingItem(billingSource.segment, row);
        if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); }
      }
      return items;
    },
    enabled: !!tenantId,
  });

  const { data: shifts = [] } = useQuery({
    queryKey: ["client_shifts", tenantId, filterClient],
    queryFn: async () => {
      let q = supabase.from("client_shifts")
        .select("*, employees(full_name)")
        .order("shift_date", { ascending: false }).limit(50);
      if (filterClient && filterClient !== "all") q = q.eq("client_id", filterClient);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  // Resolve + guard the billing columns in BOTH directions (no NDIS item on an aged-care shift,
  // no SaH service on an NDIS shift, client segment must match the view). Recomputed as the form
  // changes so the inline message tracks the selection; re-checked at submit.
  const billing = useMemo(
    () => resolveShiftBilling({ segment: clientSegment, itemId: form.billing_item_id, items: billingItems, viewSegment }),
    [clientSegment, form.billing_item_id, billingItems, viewSegment],
  );
  const selectedItem = billing.ok ? billing.item : null;
  const billingBlocked = !!form.client_id && !billing.ok;

  const create = useMutation({
    mutationFn: async () => {
      // Submit-time guard: a cross-segment billing item never reaches the row, even if the UI was bypassed.
      if (billing.ok === false) throw new Error(billing.message);
      const { patch } = billing;
      const unitPrice = patch.unit_price;
      // Funding gate (commit-at-roster): hard-block a shift that would overspend a TRACKED budget.
      // Untracked clients (no funding bucket) pass through unchanged — the gate only bites where a
      // budget is being tracked. Reuses the shared funding engine, not a re-implementation.
      // NDIS: the item number resolves the Core/Capacity/... bucket. Aged care: SaH buckets are
      // 'sah_service' / 'sah_care_management' (not NDIS categories), so no item/category hint is
      // passed and the gate checks the client's active aged-care bucket, as it did before.
      const { t } = cfg;
      const gate = await gateShiftFunding({
        clientId: form.client_id,
        segment: patch.segment,
        itemNumber: patch.ndis_support_item_number,
        supportCategory: patch.segment === "ndis" ? (selectedItem?.name ?? null) : null,
        unitPrice,
        hours: calcHours(form.start_time, form.end_time),
      });
      if (!gate.allowed) {
        throw new Error(gate.reason === "unresolved_category"
          ? `This ${t.billingItem} can't be matched to a funding category. Check the ${t.billingItemCode}, or record the ${t.person}'s ${t.budget} first.`
          : `Insufficient funding: this shift ($${gate.cost.toFixed(2)}) exceeds the ${t.person}'s remaining ${t.budget} for this category.`);
      }
      const shiftId = crypto.randomUUID();
      const { billing_item_id: _pick, ...shiftFields } = form;
      await insertMutation("client_shifts", {
        id: shiftId,
        tenant_id: tenantId!, ...shiftFields,
        // segment + ndis_support_item_number + service_type + unit_price come from the resolved
        // patch: the CLIENT's segment (not the view's — previously the DB default filed every
        // shift from this form as 'ndis'), with the other segment's column explicitly null.
        ...patch,
        created_by: user?.id,
      }, { tenantId: tenantId!, userId: user?.id });
      // Reserve the committed cost against the resolved bucket (only when a bucket was matched).
      if (gate.bucketId) await commitShiftFunding(gate.bucketId, gate.cost, tenantId!, user?.id ?? "", shiftId);
      // Persist the roster-time margin snapshot (award interpretation + est
      // cost/revenue). Fire-and-forget — an estimate never blocks rostering.
      void estimateAndStoreShiftCost({
        tenantId: tenantId!, shiftId, userId: user?.id,
        employeeId: form.employee_id || null,
        shiftDate: form.shift_date,
        startTime: form.start_time, endTime: form.end_time,
        unitPrice, supportItemNumber: patch.ndis_support_item_number,
        isSleepover: form.is_sleepover, isBrokenShift: form.is_broken_shift,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_shifts"] });
      toast.success("Shift created");
      setOpen(false);
      setForm({ ...EMPTY_FORM });
    },
    onError: (e: any) => {
      // DB-level regulatory hard-block surfaces here when the UI fail-open
      // missed it (RPC error, race condition, non-UI write path).
      const msg = e?.message ?? "Failed to create shift";
      if (typeof msg === "string" && msg.includes("Regulatory hard-block")) {
        toast.error("Regulatory hard-block: this educator's qualifications are insufficient for this shift. Use the Override flow if you have authority and a documented reason.");
        return;
      }
      toast.error(msg);
    },
  });

  const createWithOverride = useMutation({
    mutationFn: async ({ justification }: { justification: string }) => {
      if (!rosterCheck.data || rosterCheck.data.ok) {
        throw new Error("Override called but no block detected");
      }
      if (billing.ok === false) throw new Error(billing.message);
      const { patch } = billing;

      const { data, error } = await dbUntyped.rpc("create_shift_with_override", {
        _shift: {
          tenant_id: tenantId,
          client_id: form.client_id,
          employee_id: form.employee_id,
          shift_date: form.shift_date,
          start_time: form.start_time,
          end_time: form.end_time,
          notes: form.notes,
          // segment / ndis_support_item_number / service_type / unit_price. NOTE: the RPC
          // (migration 20260718130000) persists segment + ndis_support_item_number + unit_price but
          // not service_type yet — an aged-care override shift lands without its service code
          // until the RPC gains that column.
          ...patch,
        },
        _justification: justification,
        _blocked_reasons: rosterCheck.data.reasons,
      });

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_shifts"] });
      qc.invalidateQueries({ queryKey: ["can-roster-educator"] });
      toast.success("Shift created with regulatory override (logged)");
      setOpen(false);
      setForm({ ...EMPTY_FORM });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      await updateMutation("client_shifts", id, {
        status, approved_by: status === "approved" ? user?.id : null, updated_at: new Date().toISOString(),
      }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_shifts"] });
      toast.success("Shift updated");
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const clientName = (id: string) => clients.find((c: any) => c.id === id)?.name || "Unknown";
  const set = (key: string, val: string) => setForm(f => ({ ...f, [key]: val }));

  const statusColor = (s: string) => {
    if (s === "approved") return "default";
    if (s === "completed") return "default";
    if (s === "cancelled") return "destructive";
    return "secondary";
  };

  const complianceColor = (s: string) => {
    if (s === "completed") return "default";
    if (s === "escalated") return "destructive";
    return "secondary";
  };

  /**
   * Why this shift cannot be approved, or null when it can. Approving is what makes a shift
   * claimable and payable, and it was a bare status flip: a row with no worker, no billing item and
   * a $0 rate could be approved in one click, and the first person to find out was whoever tried to
   * claim it. Three facts, checked against the row already loaded — no extra round-trip.
   *
   * Compliance status is deliberately NOT one of them: 'pending' is the normal state of a shift that
   * has not happened yet, and approving is how it gets rostered. The completion wizard is the gate
   * for compliance, not this button.
   */
  const approvalBlock = (s: any): string | null => {
    if (!s.employee_id) return "No worker is assigned to this shift — assign one before approving.";
    // NDIS rows carry ndis_support_item_number, aged-care rows a SaH service_type. shiftBillingCode
    // picks the right one for the row's own segment.
    if (!shiftBillingCode(s)) {
      const { t } = segmentConfig(segmentOf(s));
      return `This shift has no ${t.billingItem} — without a ${t.billingItemCode} it cannot be claimed. Set one before approving.`;
    }
    if (!(Number(s.unit_price) > 0)) {
      return "This shift has no rate ($0.00) — approving it would send a claim worth nothing. Set the rate first.";
    }
    return null;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={filterClient} onValueChange={setFilterClient}>
          <SelectTrigger className="w-[200px]"><SelectValue placeholder="Filter by client" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Clients</SelectItem>
            {clients.map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {isManager && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Shift</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Create Shift</DialogTitle></DialogHeader>
              <div className="grid gap-3">
                {/* Changing the client can change the segment → the billing list; clear the pick. */}
                <Select value={form.client_id} onValueChange={v => setForm(f => ({ ...f, client_id: v, billing_item_id: "" }))}>
                  <SelectTrigger><SelectValue placeholder={`Select ${cfg.t.person}`} /></SelectTrigger>
                  <SelectContent>{rosterableClients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
                {hiddenClientCount > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {hiddenClientCount} client{hiddenClientCount === 1 ? " is" : "s are"} filed under the other segment and not listed —
                    shifts bill by the client's segment, so switch views or correct it under Clients first.
                  </p>
                )}
                <Select value={form.employee_id} onValueChange={v => set("employee_id", v)}>
                  <SelectTrigger><SelectValue placeholder="Select worker" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}</SelectContent>
                </Select>

                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">
                    {billingSource.label} <span className="font-mono">[{cfg.t.segmentName}]</span>
                  </Label>
                  <Select value={form.billing_item_id} onValueChange={v => set("billing_item_id", v)}>
                    <SelectTrigger><SelectValue placeholder={billingSource.placeholder} /></SelectTrigger>
                    <SelectContent className="max-h-[250px]">
                      {billingItems.length === 0 && (
                        <div className="px-2 py-1.5 text-xs text-muted-foreground">{billingSource.emptyMessage}</div>
                      )}
                      {billingItems.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          <span className="font-mono text-xs mr-2">{p.id}</span>
                          <span className="truncate">{p.name}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedItem && (
                    <div className="flex items-center gap-1 mt-1 text-xs text-muted-foreground">
                      <DollarSign className="h-3 w-3" />
                      Rate: ${selectedItem.price.toFixed(2)}/{selectedItem.unit} · claims to {cfg.claim.routeLabel}
                    </div>
                  )}
                  {billingBlocked && billing.ok === false && (
                    <div className="flex items-start gap-2 mt-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{billing.message}</span>
                    </div>
                  )}
                </div>

                <Input type="date" value={form.shift_date} onChange={e => set("shift_date", e.target.value)} />
                <div className="grid grid-cols-2 gap-3">
                  <Input type="time" value={form.start_time} onChange={e => set("start_time", e.target.value)} />
                  <Input type="time" value={form.end_time} onChange={e => set("end_time", e.target.value)} />
                </div>
                <Input placeholder="Notes (optional)" value={form.notes} onChange={e => set("notes", e.target.value)} />
                <div className="flex flex-wrap gap-4 text-sm">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" className="h-4 w-4" checked={form.is_sleepover} onChange={e => setForm(f => ({ ...f, is_sleepover: e.target.checked }))} />
                    Sleepover shift <span className="text-xs text-muted-foreground">(SCHADS allowance)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" className="h-4 w-4" checked={form.is_broken_shift} onChange={e => setForm(f => ({ ...f, is_broken_shift: e.target.checked }))} />
                    Broken shift <span className="text-xs text-muted-foreground">(SCHADS allowance)</span>
                  </label>
                </div>
                {isBlocked && rosterCheck.data && (
                  <RosteringBlockAlert
                    reasons={rosterCheck.data.reasons}
                    canOverride={isAdmin}
                    onOverride={async (justification) => {
                      await createWithOverride.mutateAsync({ justification });
                    }}
                    isOverriding={createWithOverride.isPending}
                  />
                )}
                {conflictLabel && (
                  <div className="flex items-start gap-2 rounded-md border border-warning/15 bg-warning/15 px-3 py-2 text-xs text-warning-emphasis">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>This worker is <b>{conflictLabel}</b> for this shift. You can still assign them — check first.</span>
                  </div>
                )}
                <Button
                  onClick={() => create.mutate()}
                  disabled={
                    !form.client_id || !form.employee_id || !form.shift_date ||
                    create.isPending || isBlocked || billingBlocked
                  }
                >
                  Create Shift
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Worker</TableHead>
              <TableHead>Client</TableHead>
              <TableHead>Time</TableHead>
              <TableHead>Billing item</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Compliance</TableHead>
              <TableHead className="w-[140px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shifts.length === 0 ? (
              <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">No shifts scheduled</TableCell></TableRow>
            ) : shifts.map((s: any) => {
              const hours = calcHours(s.start_time, s.end_time);
              const rate = Number(s.unit_price) || 0;
              return (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">
                    <div className="flex items-center gap-2">
                      <span>{s.shift_date}</span>
                      {s.regulatory_override && (
                        <Badge variant="outline" className="text-warning-emphasis border-warning text-[10px] gap-1">
                          <Shield className="h-3 w-3" />
                          Override
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>{s.employee_id ? ((s as any).employees?.full_name || "—") : <Badge variant="outline" className="text-xs">Unassigned</Badge>}</TableCell>
                  <TableCell>{clientName(s.client_id)}</TableCell>
                  <TableCell className="text-sm">{s.start_time} – {s.end_time}</TableCell>
                  {/* NDIS rows show the support item; aged-care rows their SaH service code. */}
                  <TableCell className="font-mono text-xs">{shiftBillingCode(s) || "—"}</TableCell>
                  <TableCell className="text-right text-sm">
                    {rate > 0 ? (
                      <span className="text-primary font-medium">${rate.toFixed(2)} × {hours}h = ${(rate * hours).toFixed(2)}</span>
                    ) : "—"}
                  </TableCell>
                  <TableCell><Badge variant={statusColor(s.status)}>{s.status}</Badge></TableCell>
                  <TableCell>
                    <Badge variant={complianceColor(s.compliance_status)} className="text-[10px] gap-1">
                      {s.compliance_status === "completed" ? (
                        <><Shield className="h-3 w-3" /> Done</>
                      ) : s.compliance_status === "escalated" ? (
                        <><Lock className="h-3 w-3" /> Escalated</>
                      ) : (
                        <><Lock className="h-3 w-3" /> Pending</>
                      )}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {s.compliance_status === "completed" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="gap-1 text-xs"
                          disabled={isPrinting}
                          title="Print shift report with attendance + 7-step checklist (signed copy, logs to print_jobs)"
                          onClick={() => print("shift_report", s.id)}
                        >
                          <Printer className="h-3.5 w-3.5" />
                          Print
                        </Button>
                      )}
                      {(s.status === "approved" || s.status === "scheduled") && s.compliance_status !== "completed" && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1 text-xs"
                          onClick={() => setCompletionShiftId(s.id)}
                        >
                          <Shield className="h-3.5 w-3.5" />
                          Complete
                        </Button>
                      )}
                      {isManager && s.status === "scheduled" && (() => {
                        const blocked = approvalBlock(s);
                        return (
                        <>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Approve shift for ${clientName(s.client_id)} on ${s.shift_date}`}
                            title={blocked ?? `Approve this shift for ${clientName(s.client_id)} on ${s.shift_date}`}
                            onClick={() => {
                              // Refuse, and say which of the three is missing — a disabled icon with
                              // no explanation just looks broken.
                              if (blocked) { toast.error(blocked); return; }
                              updateStatus.mutate({ id: s.id, status: "approved" });
                            }}
                          >
                            <Check className="h-4 w-4 text-primary" />
                          </Button>
                          {/* Cancellation goes through the two-rule-set dialog —
                              never a bare status flip (addendum §5). */}
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Cancel shift for ${clientName(s.client_id)} on ${s.shift_date}`}
                            title={`Cancel this shift for ${clientName(s.client_id)} on ${s.shift_date} — opens the cancellation dialog`}
                            onClick={() => setCancellingShiftId(s.id)}
                          >
                            <X className="h-4 w-4 text-destructive" />
                          </Button>
                        </>
                        );
                      })()}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent></Card>

      {completionShiftId && (
        <ShiftCompletionWizard
          shiftId={completionShiftId}
          open={!!completionShiftId}
          onOpenChange={(o) => { if (!o) setCompletionShiftId(null); }}
        />
      )}

      {cancellingShiftId && (
        <CancellationDialog
          shiftId={cancellingShiftId}
          open={!!cancellingShiftId}
          onOpenChange={(o) => { if (!o) setCancellingShiftId(null); }}
          onCancelled={() => qc.invalidateQueries({ queryKey: ["shifts"] })}
        />
      )}
    </div>
  );
}
