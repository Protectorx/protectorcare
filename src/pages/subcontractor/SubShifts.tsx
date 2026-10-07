import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import {
  GEOFENCE_LABEL, bookingService, invoiceLine, isBookable, nextVisitDate, scopeLabel, shiftHours, todayIso,
  useMirrorClients, useSubClientScopes, useSubContext, useSubInvoices, useSubShifts, useSubVisits, useSubWorkers,
  type MirrorClient, type SubClientScope, type SubShift, type SubWorker,
} from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { AUD, hhmm, shortDate } from "./format";

const DURATIONS = ["1", "1.5", "2", "3", "4"];
const REPEAT_LABEL: Record<string, string> = { weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly" };
const RECURRENCES = [
  ["none", "One-off"],
  ["weekly", "Weekly"],
  ["fortnightly", "Fortnightly"],
  ["monthly", "Monthly"],
] as const;

function addHours(start: string, hours: number): string {
  const [h, m] = start.split(":").map(Number);
  const total = h * 60 + m + Math.round(hours * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

const hm = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false }) : null;

export default function SubShifts() {
  const { tenant } = useAuth();
  const [params, setParams] = useSearchParams();
  // ?book=pick → client picker; ?book=<clientId> → draft booking for that client.
  const book = params.get("book");
  const setBook = (v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set("book", v); else next.delete("book");
    setParams(next, { replace: true });
  };

  const clients = useMirrorClients();
  const ids = useMemo(() => (clients.data ?? []).map((c) => c.id), [clients.data]);
  const shifts = useSubShifts(ids);
  const workers = useSubWorkers();
  const visits = useSubVisits();
  const invoices = useSubInvoices();
  const scopes = useSubClientScopes();
  const scopeFor = useMemo(() => new Map((scopes.data ?? []).map((x) => [x.client_id, x])), [scopes.data]);
  const visitById = useMemo(() => new Map((visits.data ?? []).map((v) => [v.shift_id, v])), [visits.data]);
  const paidInvoices = useMemo(() => new Set((invoices.data ?? []).filter((i) => i.paid_at).map((i) => i.invoice_number)), [invoices.data]);
  const clientById = useMemo(() => new Map((clients.data ?? []).map((c) => [c.id, c])), [clients.data]);
  const workerById = useMemo(() => new Map((workers.data ?? []).map((w) => [w.id, w])), [workers.data]);
  const selected = book && book !== "pick" ? clientById.get(book) ?? null : null;
  const ctx = useSubContext();
  const isSpace = ctx.data?.mode === "space";
  const qc = useQueryClient();
  // BR-1 space: visits are changed through sub_change_shift (own partition, upcoming, not started).
  const cancel = useMutation({
    mutationFn: async (shiftId: string) => {
      const reason = window.prompt("Why is this visit cancelled?")?.trim();
      if (!reason) throw new Error("A reason is needed to cancel");
      const { error } = await dbRpc("sub_change_shift", { _shift_id: shiftId, _cancel: true, _reason: reason });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sub-shifts"] }); toast.success("Visit cancelled"); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <SubcontractorShell
      title="Shifts & schedule"
      description="Book services for your own clients within their approved service scope — a booking rosters a worker and creates the visit; geofence-verified visits convert to invoice lines automatically."
      actions={<Button className="min-h-[42px]" onClick={() => setBook(book ? null : "pick")}>+ Book service</Button>}
    >
      {book === "pick" && (
        <ClientPicker clients={clients.data ?? []} shifts={shifts.data ?? []} scopeFor={scopeFor} onSelect={(id) => setBook(id)} />
      )}
      {selected && (
        <DraftBooking
          key={selected.id}
          client={selected}
          scope={scopeFor.get(selected.id)}
          shifts={shifts.data ?? []}
          workers={workers.data ?? []}
          tenantId={tenant?.id ?? ""}
          space={isSpace}
          onBack={() => setBook("pick")}
          onDone={() => setBook(null)}
        />
      )}

      <SectionState
        loading={clients.isLoading || shifts.isLoading}
        error={clients.error || shifts.error}
        empty={(shifts.data ?? []).length === 0 && !clients.isLoading ? "No visits in the last 60 days or scheduled ahead." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Visit</TableHead>
              <TableHead>Attendance</TableHead>
              <TableHead>Geofence</TableHead>
              <TableHead>Invoice line</TableHead>
              {isSpace && <TableHead />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(shifts.data ?? []).map((s) => {
              const v = visitById.get(s.id);
              const geo = v?.geofence ? GEOFENCE_LABEL[v.geofence] : null;
              const hrs = shiftHours(s.start_time, s.end_time);
              const worker = s.employee_id ? workerById.get(s.employee_id)?.full_name : null;
              const attended = v?.checked_in_at ? `${hm(v.checked_in_at)} – ${hm(v.checked_out_at) ?? "on site"}` : null;
              return (
                <TableRow key={s.id}>
                  <TableCell className="text-[13px]">
                    {clientById.get(s.client_id)?.name ?? "Client"} · {shortDate(s.shift_date)}{hrs != null ? ` · ${hrs} h` : ""}
                    {s.is_recurring && s.recurrence_pattern ? ` (${s.recurrence_pattern})` : ""}
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {attended
                      ?? (s.status === "cancelled" ? "Cancelled"
                        : s.status === "completed" ? `${hhmm(s.start_time)} – ${hhmm(s.end_time)} (no check-in)`
                        : worker ? (s.shift_date >= todayIso() ? `Booked — ${worker}` : `Scheduled — ${worker}`) : "Scheduled — no worker assigned")}
                  </TableCell>
                  <TableCell><Tag tone={geo?.tone ?? "outline"}>{geo?.label ?? "—"}</Tag></TableCell>
                  <TableCell className="text-[13px]">{invoiceLine(s.status, v, !!v?.invoice_number && paidInvoices.has(v.invoice_number), AUD)}</TableCell>
                  {isSpace && (
                    <TableCell className="text-right">
                      {s.shift_date >= todayIso() && !["completed", "cancelled"].includes(s.status) && !v?.checked_in_at && (
                        <Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={cancel.isPending} onClick={() => cancel.mutate(s.id)}>Cancel visit</Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}

function ClientPicker({ clients, shifts, scopeFor, onSelect }: { clients: MirrorClient[]; shifts: SubShift[]; scopeFor: Map<string, SubClientScope>; onSelect: (id: string) => void }) {
  const today = todayIso();
  if (clients.length === 0) {
    return <p className="text-sm text-muted-foreground">No clients to book yet — PRTCAS activates clients engaged to you.</p>;
  }
  return (
    // Compact auto-fill grid (~230px cards) so a long client list still fits on screen.
    <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
      {clients.map((c) => {
        const bookable = isBookable(c);
        const scope = scopeFor.get(c.id);
        const service = bookingService(scope, shifts, c.id);
        const next = shifts.filter((s) => s.client_id === c.id && s.shift_date >= today && s.status === "scheduled")
          .sort((a, b) => a.shift_date.localeCompare(b.shift_date))[0];
        const recurring = shifts.find((s) => s.client_id === c.id && s.is_recurring && s.recurrence_pattern);
        return (
          <WorkspaceCard
            key={c.id}
            compact
            kicker="Choose a client"
            title={`${c.name}${scope ? ` · ${scopeLabel(scope)}` : service ? ` · ${service.service_type ?? service.ndis_support_item_number}` : ""}`}
            meta={bookable
              ? [recurring ? (REPEAT_LABEL[recurring.recurrence_pattern!] ?? recurring.recurrence_pattern) : scope?.schedule ?? null,
                  next ? `next visit ${shortDate(next.shift_date)}` : "no visit scheduled"].filter(Boolean).join(" · ")
              : `Paused${c.status ? ` — ${c.status}` : ""} · booking unavailable until reactivated`}
            tag={bookable ? "Bookable" : "Paused"}
            tone={bookable ? "accent" : "outline"}
            actions={bookable ? <Button className="min-h-[42px]" onClick={() => onSelect(c.id)}>Select</Button> : undefined}
          />
        );
      })}
    </div>
  );
}

interface DraftProps {
  client: MirrorClient;
  scope: SubClientScope | undefined;
  shifts: SubShift[];
  workers: SubWorker[];
  tenantId: string;
  /** BR-1 space: no tenant — the booking goes through sub_book_shift. */
  space?: boolean;
  onBack: () => void;
  onDone: () => void;
}

function DraftBooking({ client, scope, shifts, workers, tenantId, space, onBack, onDone }: DraftProps) {
  const { user, tenant } = useAuth();
  const subCtx = useSubContext();
  const tenantName = subCtx.data?.name ?? tenant?.name ?? "you";
  const qc = useQueryClient();
  const service = bookingService(scope, shifts, client.id);
  const [date, setDate] = useState(() => nextVisitDate(shifts, client.id));
  const [start, setStart] = useState("09:00");
  const [duration, setDuration] = useState(String(service?.hours && DURATIONS.includes(String(service.hours)) ? service.hours : 2));
  // Pre-assign the first worker whose screening is current, as the design's draft does.
  const [workerId, setWorkerId] = useState<string>(() => workers.find((w) => w.screening === "current")?.id ?? "");
  const [recurrence, setRecurrence] = useState<string>("none");
  const cleared = workers.filter((w) => w.screening === "current");
  const end = addHours(start, Number(duration));
  const crossesMidnight = end >= "24:00";

  const confirm = useMutation({
    mutationFn: async () => {
      if (space) {
        const { error } = await dbRpc("sub_book_shift", {
          _client_id: client.id, _employee_id: workerId, _shift_date: date, _start: start, _end: end,
          _service_type: service!.service_type, _support_item: service!.ndis_support_item_number,
          _recurrence: recurrence === "none" ? null : recurrence,
        });
        if (error) throw new Error(error.message);
        return;
      }
      const { data, error } = await dbUntyped.from("client_shifts").insert({
        tenant_id: tenantId,
        client_id: client.id,
        employee_id: workerId,
        shift_date: date,
        start_time: start,
        end_time: end,
        status: "scheduled",
        segment: client.segment,
        service_type: service!.service_type,
        ndis_support_item_number: service!.ndis_support_item_number,
        is_recurring: recurrence !== "none",
        recurrence_pattern: recurrence === "none" ? null : recurrence,
      }).select("id").single();
      if (error) throw new Error(error.message);
      void estimateAndStoreShiftCost({
        tenantId,
        shiftId: data.id,
        userId: user?.id ?? null,
        employeeId: workerId,
        shiftDate: date,
        startTime: start,
        endTime: end,
        unitPrice: null,
        supportItemNumber: service!.ndis_support_item_number,
        serviceType: service!.service_type,
        segment: client.segment,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sub-shifts"] });
      qc.invalidateQueries({ queryKey: ["sub-visits"] });
      const w = workers.find((x) => x.id === workerId);
      toast.success(`Booked — visit scheduled${w ? `, ${w.full_name} notified in the worker app` : ""}`);
      onDone();
    },
    onError: (e: Error) => toast.error(`Booking not saved — ${e.message}`),
  });

  if (!service) {
    return (
      <WorkspaceCard
        kicker="New booking"
        title={client.name}
        meta="No approved service is on record for this client yet, so there is no scope to book within. Ask PRTCAS to confirm the agreement; anything outside it needs a client request approved by the support coordinator."
        tag="Scope unknown"
        tone="outline"
        actions={<Button variant="outline" className="min-h-[42px]" onClick={onBack}>Back</Button>}
      />
    );
  }

  const canConfirm = !!workerId && !!date && !crossesMidnight && !confirm.isPending;
  const assigned = workers.find((w) => w.id === workerId);
  const serviceName = service.service_type ?? service.ndis_support_item_number;

  return (
    <div className="bg-card p-4">
      <WorkspaceCard
        className="p-0"
        kicker="New booking — scope limited to their agreement"
        title={`${client.name} · ${scope ? scopeLabel(scope) : serviceName} · ${date ? shortDate(date) : "choose a date"} · ${duration} h`}
        tag="Draft booking"
        tone="accent"
        meta={`Service and duration are limited to what this client’s agreement with ${tenantName} covers (funded via PRTCAS). ${assigned ? `Assign: ${assigned.full_name} (screening current).` : "Only workers with current screening can be assigned."} Recurring available. On save the visit lands in the worker’s app; anything outside the approved scope needs a client request approved by the support coordinator first.`}
      />
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="space-y-1">
          <Label htmlFor="bk-date">Date</Label>
          <Input id="bk-date" type="date" min={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="bk-start">Start</Label>
          <Input id="bk-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Duration</Label>
          <Select value={duration} onValueChange={setDuration}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{DURATIONS.map((d) => <SelectItem key={d} value={d}>{d} h</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Worker</Label>
          <Select value={workerId} onValueChange={setWorkerId}>
            <SelectTrigger><SelectValue placeholder={cleared.length ? "Assign a worker" : "No cleared workers"} /></SelectTrigger>
            <SelectContent>
              {workers.map((w) => (
                <SelectItem key={w.id} value={w.id} disabled={w.screening !== "current"}>
                  {w.full_name}{w.screening === "current" ? "" : w.screening === "expired" ? " — screening expired" : " — screening not cleared"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Repeats</Label>
          <Select value={recurrence} onValueChange={setRecurrence}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{RECURRENCES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {crossesMidnight ? "A visit can’t run past midnight — choose an earlier start or shorter duration." : `Visit ${start} – ${end}.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2.5">
        <Button className="min-h-[42px]" disabled={!canConfirm} onClick={() => confirm.mutate()}>
          {confirm.isPending ? "Booking…" : "Confirm booking"}
        </Button>
        <Button variant="outline" className="min-h-[42px]" onClick={onBack}>Back</Button>
      </div>
    </div>
  );
}
