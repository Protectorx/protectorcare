// Create / edit a shift — the Shifts tab's Create Shift form, moved here when the Schedule replaced the
// four Operations tabs. Every gate is unchanged: the client picker is limited to the view's segment,
// billing items come from the client's own segment's price table (resolveShiftBilling refuses a
// cross-segment pick), the commit-at-roster funding gate, the roster-time cost snapshot, the
// availability / leave warning.
// The database re-checks everything on write (overlap, screening, qualifications, subcontractor
// partition, pay lock) and its refusal is shown as the error.
// NDIS shifts also say where the support happens (pre-filled with the participant's address): claims
// made from the shift are priced national / remote / very remote there, and a place that prices above
// the participant's address needs a reason (20261223232400_shift_service_location.sql).
import { orgToday } from "@/lib/org-date";
import { isTelehealthUrl, telehealthPatch } from "@/lib/calendar-feed";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, DollarSign } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { gateShiftFunding, commitShiftFunding } from "@/lib/budget-consumption";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import { shiftHours } from "@/lib/roster";
import { timeLock, type ScheduleShift } from "@/lib/schedule";
import { authorisationResetNote, withdrawOffers, workerClash } from "@/lib/schedule-actions";
import { REGION_LABEL } from "@/lib/ndis-remoteness";
import { plansForShift, planChoiceProblem, planLabel, type PlanOption } from "@/lib/shift-plan-choice";
import {
  defaultServiceLocation, isParticipantAddress, serviceLocationPatch, serviceLocationProblem,
  MAX_LOCALITY_LENGTH, MAX_REASON_LENGTH,
  type LocationCheckState, type ServiceLocationInput, type ShiftLocationCheck,
} from "@/lib/shift-service-location";
import {
  normalizeSegment, segmentOf, segmentConfig, resolveShiftBilling, toBillingItem, shiftBillingCode,
  type Segment, type BillingItem,
} from "@/lib/segment-config";
import RegisterFindingNotice from "@/components/schedule/RegisterFindingNotice";
import { useRegisterFindings } from "@/hooks/use-register-findings";

const VACANT = "__vacant";
const hhmm = (t: string | null | undefined, d: string) => (t ? t.slice(0, 5) : d);

export interface ShiftFormInitial { client_id?: string | null; employee_id?: string | null; shift_date?: string }

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The view's segment (page selector); limits the client picker. */
  segment?: string | null;
  /** Edit this shift; omitted = create. */
  shift?: ScheduleShift | null;
  /** Create: pre-filled from the calendar cell that was clicked. */
  initial?: ShiftFormInitial;
  onSaved?: (shiftId: string) => void;
}

const emptyForm = (i?: ShiftFormInitial, s?: ScheduleShift | null) => ({
  client_id: s?.client_id ?? i?.client_id ?? "",
  employee_id: s ? (s.employee_id ?? VACANT) : (i?.employee_id === null ? VACANT : i?.employee_id ?? ""),
  shift_date: s?.shift_date ?? i?.shift_date ?? "",
  start_time: hhmm(s?.start_time, "09:00"),
  end_time: hhmm(s?.end_time, "17:00"),
  notes: s?.notes ?? "",
  telehealth_url: s?.telehealth_url ?? "",
  // The chosen billing item id — an NDIS support item number OR a Support at Home service code,
  // depending on the client's segment. Mapped to the right client_shifts column at submit.
  billing_item_id: s ? (shiftBillingCode(s) ?? "") : "",
  is_sleepover: !!s?.is_sleepover,
  is_broken_shift: !!s?.is_broken_shift,
  // The plan the shift bills; "" = let billing find the only plan covering the date.
  care_plan_id: s?.care_plan_id ?? "",
});

const NO_LOCATION: ServiceLocationInput = { postcode: "", locality: "", reason: "" };
const AUTO_PLAN = "__auto";

export function ShiftFormDialog({ open, onOpenChange, segment, shift, initial, onSaved }: Props) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const editing = !!shift;
  const [form, setForm] = useState(() => emptyForm(initial, shift));
  // Where the support happens. "touched" = the scheduler changed it; until then it follows the
  // participant (create) or what the shift has stored (edit), and an edit doesn't rewrite it.
  const [location, setLocation] = useState<ServiceLocationInput>(NO_LOCATION);
  const [locationTouched, setLocationTouched] = useState(false);
  useEffect(() => {
    if (open) { setForm(emptyForm(initial, shift)); setLocation(NO_LOCATION); setLocationTouched(false); }
  }, [open, shift, initial]);

  const viewSegment: Segment | null = normalizeSegment(segment);
  const workerId = form.employee_id && form.employee_id !== VACANT ? form.employee_id : "";
  // Q22: why a worker with a banning order in force is refused (the database refuses them too), or a warning.
  const registerFindings = useRegisterFindings();
  const registerBlocks = !!workerId && (registerFindings.get(workerId) ?? []).some((f) => f.blocks);
  // A priced shift already holds a budget commitment; its billing item is not changed here (the
  // commitment would not follow). Template-generated shifts have none yet — set it here.
  const billingLocked = editing && !!shiftBillingCode(shift!) && Number(shift!.unit_price) > 0;
  // …and for the same reason its day and hours stay put (the item is for that day type and time band).
  const timeLocked = editing ? timeLock(shift!) : null;

  // General availability / leave conflict for the selected worker (warn + override, doesn't block).
  const { data: rosterConflict, error: rosterConflictError } = useQuery({
    queryKey: ["roster_conflict", workerId, form.shift_date, form.start_time, form.end_time],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ unavailable: boolean; on_leave: boolean }>("worker_roster_conflicts", {
        _employee_id: workerId, _date: form.shift_date, _start: form.start_time || null, _end: form.end_time || null,
      });
      if (error) throw error;
      return (data ?? null) as { unavailable: boolean; on_leave: boolean } | null;
    },
    enabled: open && !!workerId && !!form.shift_date,
  });
  const conflictLabel = rosterConflict?.on_leave ? "on approved leave" : rosterConflict?.unavailable ? "marked unavailable" : null;

  // Same worker, new date: re-screened for that day (the database refuses it too; this says why first).
  const dateMoved = editing && !!workerId && workerId === shift!.employee_id && form.shift_date !== shift!.shift_date;
  const screening = useQuery({
    queryKey: ["roster_compliance_gap", workerId, form.shift_date],
    queryFn: async () => {
      const { data, error } = await dbRpc<string | null>("roster_compliance_gap", { _employee: workerId, _on: form.shift_date });
      if (error) throw error;
      return data ?? null;
    },
    enabled: open && dateMoved && !!form.shift_date,
  });
  const screeningBlock = dateMoved
    ? screening.error ? `Couldn't check the worker's screening for that date: ${(screening.error as Error).message}`
      : screening.data ? `Cannot roster this worker on that date: ${screening.data}.` : null
    : null;

  const { data: clients = [] } = useQuery({
    // Own cache key: other screens cache ["clients", tenantId] without the address columns.
    queryKey: ["clients", tenantId, "shift-form"],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name, segment, zip_code, city").order("name");
      if (error) throw error;
      return data;
    },
    enabled: open && !!tenantId,
  });
  // Only clients filed under the view's segment: a client's OWN segment is what the money chain bills
  // by, so rostering an aged-care client from the NDIS view (or vice versa) is refused.
  const rosterableClients = useMemo(
    () => (viewSegment ? clients.filter((c) => segmentOf(c) === viewSegment) : clients),
    [clients, viewSegment],
  );
  const hiddenClientCount = clients.length - rosterableClients.length;
  const selectedClient = useMemo(() => clients.find((c) => c.id === form.client_id) ?? null, [clients, form.client_id]);
  const clientSegment: Segment = selectedClient ? segmentOf(selectedClient) : editing ? segmentOf(shift!) : (viewSegment ?? "ndis");
  const cfg = segmentConfig(clientSegment);
  const billingSource = cfg.billing;
  const isNdis = clientSegment === "ndis";

  // The client's plans: when more than one of this programme covers the date, the shift says which
  // one it bills (billing would otherwise refuse to guess).
  const plans = useQuery({
    queryKey: ["shift-form-plans", form.client_id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("care_plans")
        .select("id, plan_type, segment, management_type, plan_start_date, plan_end_date, status, review_status")
        .eq("client_id", form.client_id).order("plan_start_date");
      if (error) throw error;
      return (data ?? []) as PlanOption[];
    },
    enabled: open && !!form.client_id,
  });
  // Billing and the database go by the shift's own segment (an existing shift keeps its own). The plans
  // billing can count are offered: approved, not cancelled, and active (an expired or under-review plan only for
  // a past date: it bills the dates before it stopped), with the status in the label when it isn't active.
  const planSegment = editing ? segmentOf(shift!) : clientSegment;
  const planCandidates = useMemo(
    () => plansForShift(plans.data ?? [], planSegment, form.shift_date, orgToday()),
    [plans.data, planSegment, form.shift_date],
  );
  // On an edit the choice only blocks saving when the plan, date or participant is being changed: an
  // edit that touches none of them (a new worker, notes) never reaches the plan check.
  const planTouched = !editing || (form.care_plan_id || "") !== (shift!.care_plan_id ?? "") || form.shift_date !== shift!.shift_date;
  const planProblem = !form.client_id || !form.shift_date ? null
    : plans.isPending ? (editing ? null : "Loading the participant's plans...")
    : plans.isSuccess ? planChoiceProblem(planCandidates, form.care_plan_id || null) : null;
  const planBlocks = planTouched ? planProblem : null;


  // The shift's stored service location (edit). Read here rather than in the Schedule's list query.
  const storedLocation = useQuery({
    queryKey: ["shift_service_location", shift?.id ?? null],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_shifts")
        .select("service_postcode, service_locality, service_location_reason").eq("id", shift!.id).maybeSingle();
      if (error) throw error;
      return (data ?? null) as { service_postcode: string | null; service_locality: string | null; service_location_reason: string | null } | null;
    },
    enabled: open && editing && isNdis,
  });
  // Until the scheduler changes it: the stored location, else the participant's address.
  useEffect(() => {
    if (!open || !isNdis || locationTouched) return;
    const stored = storedLocation.data;
    if (stored?.service_postcode) {
      setLocation({ postcode: stored.service_postcode, locality: stored.service_locality ?? "", reason: stored.service_location_reason ?? "" });
    } else if (selectedClient) {
      setLocation(defaultServiceLocation(selectedClient));
    }
  }, [open, isNdis, locationTouched, storedLocation.data, selectedClient]);
  // Editing: the boxes stay locked until the stored location has loaded, so a quick edit can't
  // write the participant's address over a stored place it never saw.
  const locationLoading = editing && isNdis && !storedLocation.isSuccess;
  const setLoc = (key: keyof ServiceLocationInput, val: string) => {
    setLocationTouched(true);
    setLocation((l) => ({ ...l, [key]: key === "postcode" ? val.replace(/\D/g, "").slice(0, 4) : val }));
  };
  const atHome = isParticipantAddress(location, selectedClient);
  // The place as typed, settled for 300 ms, so the check doesn't run on every keystroke.
  const placeKey = `${location.postcode}|${location.locality.trim()}`;
  const [settledPlace, setSettledPlace] = useState(placeKey);
  useEffect(() => {
    const t = setTimeout(() => setSettledPlace(placeKey), 300);
    return () => clearTimeout(t);
  }, [placeKey]);
  const [checkPostcode, checkLocality] = settledPlace.split("|");
  const locationCheck = useQuery({
    queryKey: ["shift_location_check", form.client_id, checkPostcode, checkLocality, form.shift_date],
    queryFn: async () => {
      const { data, error } = await dbRpc<ShiftLocationCheck>("ndis_shift_location_check", {
        _client_id: form.client_id, _postcode: checkPostcode, _locality: checkLocality || null, _on: form.shift_date,
      });
      if (error) throw error;
      return (data ?? null) as ShiftLocationCheck | null;
    },
    enabled: open && isNdis && !!form.client_id && !!form.shift_date && /^\d{4}$/.test(checkPostcode) && !atHome,
  });
  // The check only counts for the place now in the boxes; until it has answered for it, it is "loading".
  const checkState: LocationCheckState = settledPlace !== placeKey || locationCheck.isFetching ? "loading"
    : locationCheck.isError ? "error" : "ok";
  const locationProblem = isNdis && (!editing || locationTouched)
    ? serviceLocationProblem(location, selectedClient, locationCheck.data, checkState)
    : null;

  const { data: employees = [] } = useQuery({
    queryKey: ["employees_active", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true).order("full_name");
      if (error) throw error;
      return data;
    },
    enabled: open && !!tenantId,
  });

  // Billing pick list — from the segment's OWN price table (ndis_price_guide / sah_price_guide).
  const today = orgToday();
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
      const seen = new Set<string>();
      const items: BillingItem[] = [];
      for (const row of (data || []) as Record<string, unknown>[]) {
        const item = toBillingItem(billingSource.segment, row);
        if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); }
      }
      return items;
    },
    enabled: open && !!tenantId,
  });

  // Resolve + guard the billing columns in BOTH directions; re-checked at submit.
  const billing = useMemo(
    () => resolveShiftBilling({ segment: clientSegment, itemId: form.billing_item_id, items: billingItems, viewSegment: editing ? null : viewSegment }),
    [clientSegment, form.billing_item_id, billingItems, viewSegment, editing],
  );
  const selectedItem = billing.ok ? billing.item : null;

  // The worker's other shifts at these hours — refused at save (a worker can't be on two shifts at once;
  // group activities billed as group items on both shifts excepted), so said here first.
  const candidateBilling = billingLocked || !form.billing_item_id || !billing.ok
    ? { item: shift?.ndis_support_item_number ?? null, serviceType: shift?.service_type ?? null }
    : { item: billing.patch.ndis_support_item_number, serviceType: billing.patch.service_type };
  const clash = useQuery({
    queryKey: ["worker_clash", workerId, form.shift_date, form.start_time, form.end_time, shift?.id ?? null, candidateBilling.item, candidateBilling.serviceType],
    queryFn: () => workerClash(workerId, form.shift_date, form.start_time || null, form.end_time || null, shift?.id ?? null, candidateBilling),
    enabled: open && !!workerId && !!form.shift_date && !!form.start_time && !!form.end_time,
  });
  const billingBlocked = !billingLocked && !!form.client_id && !billing.ok;
  const hours = shiftHours(form.start_time, form.end_time);

  /** Commit-at-roster funding gate: hard-block a shift that would overspend a TRACKED budget. */
  const gate = async (unitPrice: number | null, patch: { segment: string; ndis_support_item_number: string | null }) => {
    const { t } = cfg;
    const g = await gateShiftFunding({
      clientId: form.client_id, segment: patch.segment, itemNumber: patch.ndis_support_item_number,
      supportCategory: patch.segment === "ndis" ? (selectedItem?.name ?? null) : null, unitPrice, hours,
    });
    if (!g.allowed) {
      throw new Error(g.reason === "unresolved_category"
        ? `This ${t.billingItem} can't be matched to a funding category. Check the ${t.billingItemCode}, or record the ${t.person}'s ${t.budget} first.`
        : `Insufficient funding: this shift ($${g.cost.toFixed(2)}) exceeds the ${t.person}'s remaining ${t.budget} for this category.`);
    }
    return g;
  };

  const invalidate = () => {
    for (const k of ["client_shifts", "shift_service_location", "roster_week_flags", "worker_capacity_week", "roster_week_shifts", "open-shifts", "shift_cost_estimate", "shift-offers-monitor"]) {
      qc.invalidateQueries({ queryKey: [k] });
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      const employeeId = workerId || null;
      if (!editing) {
        if (billing.ok === false) throw new Error(billing.message);
        const { patch } = billing;
        const g = await gate(patch.unit_price, patch);
        const shiftId = crypto.randomUUID();
        await insertMutation("client_shifts", {
          id: shiftId, tenant_id: tenantId!, client_id: form.client_id, employee_id: employeeId,
          shift_date: form.shift_date, start_time: form.start_time, end_time: form.end_time, notes: form.notes,
          telehealth_url: form.telehealth_url.trim() || null,
          is_sleepover: form.is_sleepover, is_broken_shift: form.is_broken_shift,
          // Where the support happens (NDIS). At the participant's address nothing is sent at all,
          // so creating shifts keeps working even before the columns exist.
          ...(isNdis && !atHome ? serviceLocationPatch(location, selectedClient) : {}),
          // The plan it bills, when the participant has several covering the date.
          ...(form.care_plan_id ? { care_plan_id: form.care_plan_id } : {}),
          // segment + ndis_support_item_number + service_type + unit_price from the resolved patch: the
          // CLIENT's segment, with the other segment's column explicitly null.
          ...patch, created_by: user?.id,
        }, { tenantId: tenantId!, userId: user?.id });
        if (g.bucketId && !(await commitShiftFunding(g.bucketId, g.cost, tenantId!, user?.id ?? "", shiftId))) {
          toast.warning(`Created, but the budget hold of $${g.cost.toFixed(2)} wasn't recorded — the ${cfg.t.budget} still shows it as available.`);
        }
        await estimateAndStoreShiftCost({
          tenantId: tenantId!, shiftId, userId: user?.id, employeeId, shiftDate: form.shift_date,
          startTime: form.start_time, endTime: form.end_time, unitPrice: patch.unit_price,
          supportItemNumber: patch.ndis_support_item_number, serviceType: patch.service_type, segment: patch.segment,
          isSleepover: form.is_sleepover, isBrokenShift: form.is_broken_shift,
        });
        return shiftId;
      }

      const s = shift!;
      const update: Record<string, unknown> = {
        employee_id: employeeId, notes: form.notes, is_sleepover: form.is_sleepover, is_broken_shift: form.is_broken_shift,
        ...telehealthPatch(s, form.telehealth_url),
        updated_at: new Date().toISOString(),
        ...(timeLocked ? {} : { shift_date: form.shift_date, start_time: form.start_time, end_time: form.end_time }),
        // Only when the scheduler changed it, so an unrelated edit never rewrites the location.
        ...(isNdis && locationTouched ? serviceLocationPatch(location, selectedClient) : {}),
        ...((form.care_plan_id || null) !== (s.care_plan_id ?? null) ? { care_plan_id: form.care_plan_id || null } : {}),
      };
      let unitPrice = Number(s.unit_price) || null;
      let itemNumber = s.ndis_support_item_number;
      let serviceType = s.service_type;
      let commit: { bucketId: string | null; cost: number } | null = null;
      if (!billingLocked && form.billing_item_id) {
        if (billing.ok === false) throw new Error(billing.message);
        Object.assign(update, billing.patch);
        unitPrice = billing.patch.unit_price;
        itemNumber = billing.patch.ndis_support_item_number;
        serviceType = billing.patch.service_type;
        commit = await gate(unitPrice, billing.patch);
      }
      await updateMutation("client_shifts", s.id, update, { tenantId: tenantId!, userId: user?.id });
      const reset = await authorisationResetNote(s);
      if (reset) toast.warning(reset);
      if (commit?.bucketId && !(await commitShiftFunding(commit.bucketId, commit.cost, tenantId!, user?.id ?? "", s.id))) {
        toast.warning(`Saved, but the budget hold of $${commit.cost.toFixed(2)} wasn't recorded — the ${cfg.t.budget} still shows it as available.`);
      }
      // A filled shift, or one now on another day or at other hours, can't keep its old offers.
      const moved = form.shift_date !== s.shift_date || form.start_time !== s.start_time?.slice(0, 5) || form.end_time !== s.end_time?.slice(0, 5);
      if (!s.employee_id && (employeeId || moved)) {
        const problem = await withdrawOffers(s.id);
        if (problem) toast.warning(problem);
      }
      await estimateAndStoreShiftCost({
        tenantId: tenantId!, shiftId: s.id, userId: user?.id, employeeId, shiftDate: form.shift_date,
        startTime: form.start_time, endTime: form.end_time, unitPrice, supportItemNumber: itemNumber,
        serviceType, segment: s.segment, isSleepover: form.is_sleepover, isBrokenShift: form.is_broken_shift,
      });
      return s.id;
    },
    onSuccess: (id) => {
      invalidate();
      toast.success(editing ? "Shift updated" : "Shift created");
      onOpenChange(false);
      onSaved?.(id);
    },
    onError: (e: Error) => toast.error(e?.message ?? "Failed to save the shift"),
  });

  const set = (key: string, val: string) => setForm((f) => ({ ...f, [key]: val }));
  const missing = !form.client_id ? `Choose the ${cfg.t.person}.` : !form.employee_id ? "Choose a worker, or Vacant to offer it later."
    : !form.shift_date ? "Pick the date."
    : form.start_time && form.start_time === form.end_time ? "Start and end time can't be the same."
    : form.telehealth_url.trim() && !isTelehealthUrl(form.telehealth_url.trim()) ? "The telehealth link must be an https:// web address."
    : locationProblem ?? planBlocks;
  // The database checks a double-booking only when something is booked: a new shift, or a change of
  // worker, day, hours or billing item. An edit that books nothing (notes, flags) on a shift that already
  // overlaps another is allowed, so it isn't blocked here either.
  const rebooking = !editing || workerId !== (shift!.employee_id ?? "") || form.shift_date !== shift!.shift_date
    || form.start_time !== (shift!.start_time ?? "").slice(0, 5) || form.end_time !== (shift!.end_time ?? "").slice(0, 5)
    || (!billingLocked && !!form.billing_item_id);
  const clashBlocks = !!clash.data && rebooking;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit shift" : "Add shift"}</DialogTitle>
          <DialogDescription>
            {editing ? `${shift!.clients?.name ?? "Client"} — the client can't be changed; cancel and re-roster to move it to someone else.` : "Every roster check runs when you save."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {/* Changing the client can change the segment → the billing list; clear the pick. The service
              location goes back to the new participant's address. */}
          <Select value={form.client_id} disabled={editing} onValueChange={(v) => { setForm((f) => ({ ...f, client_id: v, billing_item_id: "", care_plan_id: "" })); setLocationTouched(false); }}>
            <SelectTrigger aria-label={`${cfg.t.person}`}><SelectValue placeholder={`Select ${cfg.t.person}`} /></SelectTrigger>
            <SelectContent>
              {(editing ? clients.filter((c) => c.id === form.client_id) : rosterableClients).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {!editing && hiddenClientCount > 0 && (
            <p className="text-xs text-muted-foreground">
              {hiddenClientCount} client{hiddenClientCount === 1 ? " is" : "s are"} filed under the other segment and not listed —
              shifts bill by the client's segment, so switch views or correct it under Clients first.
            </p>
          )}
          <Select value={form.employee_id} onValueChange={(v) => set("employee_id", v)}>
            <SelectTrigger aria-label="Worker"><SelectValue placeholder="Select worker" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={VACANT}>Vacant — offer it to workers later</SelectItem>
              {employees.map((e) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
            </SelectContent>
          </Select>
          {workerId && <RegisterFindingNotice findings={registerFindings.get(workerId) ?? []} />}

          <div>
            <Label className="mb-1 block text-xs text-muted-foreground">
              {billingSource.label} <span className="font-mono">[{cfg.t.segmentName}]</span>
            </Label>
            {billingLocked ? (
              <p className="text-xs text-muted-foreground">
                <span className="font-mono">{shiftBillingCode(shift!)}</span> at ${Number(shift!.unit_price).toFixed(2)} — this shift's budget is already committed at that rate,
                so its {cfg.t.billingItem} isn't changed here. Cancel and re-roster it to bill a different item.
              </p>
            ) : (
              <Select value={form.billing_item_id} onValueChange={(v) => set("billing_item_id", v)}>
                <SelectTrigger aria-label={billingSource.label}><SelectValue placeholder={billingSource.placeholder} /></SelectTrigger>
                <SelectContent className="max-h-[250px]">
                  {billingItems.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">{billingSource.emptyMessage}</div>}
                  {billingItems.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <span className="mr-2 font-mono text-xs">{p.id}</span>
                      <span className="truncate">{p.name}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {!billingLocked && selectedItem && (
              <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                <DollarSign className="h-3 w-3" />
                Rate: ${selectedItem.price.toFixed(2)}/{selectedItem.unit} · claims to {cfg.claim.routeLabel}
              </div>
            )}
            {billingBlocked && billing.ok === false && (
              <div className="mt-2 flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{billing.message}</span>
              </div>
            )}
          </div>

          <Input type="date" aria-label="Date" value={form.shift_date} disabled={!!timeLocked} onChange={(e) => set("shift_date", e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input type="time" aria-label="Start time" value={form.start_time} disabled={!!timeLocked} onChange={(e) => set("start_time", e.target.value)} />
            <Input type="time" aria-label="End time" value={form.end_time} disabled={!!timeLocked} onChange={(e) => set("end_time", e.target.value)} />
          </div>
          {timeLocked && <p className="text-xs text-muted-foreground">{timeLocked}</p>}
          <Input placeholder="Notes (optional)" value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          <Input type="url" inputMode="url" aria-label="Telehealth link" placeholder="Telehealth link, https://... (optional)"
                 value={form.telehealth_url} onChange={(e) => set("telehealth_url", e.target.value)} />
          {form.telehealth_url.trim() && !isTelehealthUrl(form.telehealth_url.trim()) && (
            <p className="text-xs text-destructive">A telehealth link must be an https:// web address.</p>
          )}
          {!!form.client_id && !!form.shift_date && plans.isSuccess && (
            planCandidates.length > 1 || (form.care_plan_id && !planCandidates.some((p) => p.id === form.care_plan_id)) ? (
              <div>
                <Label className="mb-1 block text-xs text-muted-foreground">Plan this shift bills</Label>
                {(
                  <Select value={form.care_plan_id || AUTO_PLAN} onValueChange={(v) => set("care_plan_id", v === AUTO_PLAN ? "" : v)}>
                    <SelectTrigger aria-label="Plan this shift bills"><SelectValue placeholder="Choose the plan" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={AUTO_PLAN}>Not chosen (billing needs one when several plans cover the date)</SelectItem>
                      {planCandidates.map((p) => <SelectItem key={p.id} value={p.id}>{planLabel(p)}</SelectItem>)}
                      {form.care_plan_id && !planCandidates.some((p) => p.id === form.care_plan_id) && (
                        <SelectItem value={form.care_plan_id}>The plan now chosen (no longer covers this date)</SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                )}
                {planProblem && (
                  <p role={planBlocks ? "alert" : undefined} className={planBlocks ? "mt-1 text-xs text-destructive" : "mt-1 text-xs text-warning-emphasis"}>{planProblem}</p>
                )}
              </div>
            ) : planCandidates.length === 1 ? (
              <p className="text-xs text-muted-foreground">Bills to: {planLabel(planCandidates[0])}</p>
            ) : (
              <p className="text-xs text-warning-emphasis">
                No {cfg.t.segmentName} plan covers this date: the shift can be rostered, but it won't bill until one does.
              </p>
            )
          )}
          {plans.isError && (
            <p role="alert" className="text-xs text-destructive">Couldn't load this {cfg.t.person}'s plans: {(plans.error as Error).message}</p>
          )}
          {isNdis && !!form.client_id && (
            <fieldset className="grid gap-2 border border-border px-3 py-2">
              <legend className="px-1 text-xs text-muted-foreground">Where the support happens</legend>
              {storedLocation.isError && (
                <p role="alert" className="text-xs text-destructive">
                  Couldn't load this shift's service location: {(storedLocation.error as Error).message}. It can't be changed until it loads.
                </p>
              )}
              <div className="grid grid-cols-3 gap-2">
                <Input aria-label="Service postcode" placeholder="Postcode" inputMode="numeric" value={location.postcode}
                  disabled={locationLoading} onChange={(e) => setLoc("postcode", e.target.value)} />
                <Input aria-label="Service suburb" placeholder="Suburb or town" className="col-span-2" value={location.locality}
                  maxLength={MAX_LOCALITY_LENGTH} disabled={locationLoading || !location.postcode} onChange={(e) => setLoc("locality", e.target.value)} />
              </div>
              <p className="text-xs text-muted-foreground">
                {atHome
                  ? "The participant's address. Change it if the support happens somewhere else: the price limit for claims from this shift (national, remote or very remote) follows where it happens."
                  : checkState === "ok" && locationCheck.data?.region
                    ? `Claims from this shift can be charged up to the ${REGION_LABEL[locationCheck.data.region] ?? locationCheck.data.region} price limit here` +
                      (locationCheck.data.home_region ? ` (the participant's address is ${REGION_LABEL[locationCheck.data.home_region] ?? locationCheck.data.home_region}).` : ".") +
                      " The shift's rate above is the national price."
                    : "The price limit for claims from this shift follows where it happens."}
              </p>
              {locationCheck.data?.ambiguous && !atHome && (
                <p className="text-xs text-warning-emphasis">This place spans more than one price region, so the lowest applies. Add the suburb to price it exactly.</p>
              )}
              {locationCheck.error && (
                <p role="alert" className="text-xs text-destructive">Couldn't check the price region: {(locationCheck.error as Error).message}</p>
              )}
              {!atHome && (
                <Input aria-label="Reason for the service location"
                  placeholder={checkState === "ok" && locationCheck.data && !locationCheck.data.reason_required
                    ? "Why the support happens there (optional)"
                    : "Why the support happens there (at least 10 characters)"}
                  maxLength={MAX_REASON_LENGTH} disabled={locationLoading} value={location.reason} onChange={(e) => setLoc("reason", e.target.value)} />
              )}
              {editing && locationTouched && (
                <p className="text-xs text-muted-foreground">Claims already made from this shift keep the location they were priced at.</p>
              )}
              {locationProblem && <p role="alert" className="text-xs text-destructive">{locationProblem}</p>}
            </fieldset>
          )}
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="h-4 w-4" checked={form.is_sleepover} onChange={(e) => setForm((f) => ({ ...f, is_sleepover: e.target.checked }))} />
              Sleepover shift <span className="text-xs text-muted-foreground">(SCHADS allowance)</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="h-4 w-4" checked={form.is_broken_shift} onChange={(e) => setForm((f) => ({ ...f, is_broken_shift: e.target.checked }))} />
              Broken shift <span className="text-xs text-muted-foreground">(SCHADS allowance)</span>
            </label>
          </div>
          {screeningBlock && (
            <div role="alert" className="flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{screeningBlock}</span>
            </div>
          )}
          {clash.data && (clashBlocks ? (
            <div role="alert" className="flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{clash.data}</span>
            </div>
          ) : (
            <div className="flex items-start gap-2 border border-warning/15 bg-warning/15 px-3 py-2 text-xs text-warning-emphasis">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{clash.data} This edit doesn't change the booking, so it can be saved — but the worker, day or hours can't change until the overlap is fixed.</span>
            </div>
          ))}
          {(clash.error || rosterConflictError) && (
            <p role="alert" className="text-xs text-destructive">
              Couldn't check this worker's {clash.error ? "other shifts" : "leave and availability"}: {((clash.error ?? rosterConflictError) as Error).message}
            </p>
          )}
          {conflictLabel && (
            <div className="flex items-start gap-2 rounded-md border border-warning/15 bg-warning/15 px-3 py-2 text-xs text-warning-emphasis">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>This worker is <b>{conflictLabel}</b> for this shift. You can still assign them — check first.</span>
            </div>
          )}
          {/* A disabled button swallows hover, so the reason lives on the wrapper. */}
          <span title={missing ?? (billingBlocked ? "Fix the billing item above." : screeningBlock ?? (registerBlocks ? "A banning order is in force against this worker." : (clashBlocks ? clash.data : undefined)))} className="inline-flex">
            <Button className="w-full" onClick={() => save.mutate()}
              disabled={!!missing || save.isPending || billingBlocked || !!screeningBlock || registerBlocks || clashBlocks || (dateMoved && screening.isLoading)}>
              {save.isPending ? "Saving…" : editing ? "Save changes" : "Create Shift"}
            </Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
