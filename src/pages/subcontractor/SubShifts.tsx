import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, WorkspaceCard, type TagTone } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { estimateAndStoreShiftCost } from "@/lib/shift-cost-estimate";
import {
  agreedService, isBookable, shiftHours, todayIso,
  useMirrorClients, useSubShifts, useSubWorkers,
  type MirrorClient, type SubShift, type SubWorker,
} from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { hhmm, shortDate } from "./format";

const DURATIONS = ["1", "1.5", "2", "3", "4"];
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

function visitState(s: SubShift): { label: string; tone: TagTone; invoice: string } {
  if (s.status === "completed") return { label: "Completed", tone: "neutral", invoice: "Staged to PRTCAS" };
  if (s.status === "cancelled") return { label: "Cancelled", tone: "neutral", invoice: "—" };
  if (s.status === "scheduled") return { label: "Scheduled", tone: "outline", invoice: "Will bill on completion" };
  return { label: s.status.replace(/_/g, " "), tone: "outline", invoice: "Pending visit" };
}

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
  const clientById = useMemo(() => new Map((clients.data ?? []).map((c) => [c.id, c])), [clients.data]);
  const workerById = useMemo(() => new Map((workers.data ?? []).map((w) => [w.id, w])), [workers.data]);
  const selected = book && book !== "pick" ? clientById.get(book) ?? null : null;

  return (
    <SubcontractorShell
      title="Shifts & schedule"
      description="Book services for your own clients within their approved service scope — a booking rosters a worker and creates the visit; completed visits are staged to PRTCAS for billing automatically."
      actions={<Button className="min-h-[42px]" onClick={() => setBook(book ? null : "pick")}>+ Book service</Button>}
    >
      {book === "pick" && (
        <ClientPicker clients={clients.data ?? []} shifts={shifts.data ?? []} onSelect={(id) => setBook(id)} />
      )}
      {selected && (
        <DraftBooking
          key={selected.id}
          client={selected}
          shifts={shifts.data ?? []}
          workers={workers.data ?? []}
          tenantId={tenant!.id}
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
              <TableHead>Status</TableHead>
              <TableHead>Invoice line</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(shifts.data ?? []).map((s) => {
              const st = visitState(s);
              const hrs = shiftHours(s.start_time, s.end_time);
              const worker = s.employee_id ? workerById.get(s.employee_id)?.full_name : null;
              return (
                <TableRow key={s.id}>
                  <TableCell className="text-[13px]">
                    {clientById.get(s.client_id)?.name ?? "Client"} · {shortDate(s.shift_date)}{hrs != null ? ` · ${hrs} h` : ""}
                    {s.is_recurring && s.recurrence_pattern ? ` (${s.recurrence_pattern})` : ""}
                  </TableCell>
                  <TableCell className="text-[13px]">
                    {s.status === "completed" ? `${hhmm(s.start_time)} – ${hhmm(s.end_time)}` : worker ? `Booked — ${worker}` : "Unassigned"}
                  </TableCell>
                  <TableCell><Tag tone={st.tone}>{st.label}</Tag></TableCell>
                  <TableCell className="text-[13px]">{st.invoice}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}

function ClientPicker({ clients, shifts, onSelect }: { clients: MirrorClient[]; shifts: SubShift[]; onSelect: (id: string) => void }) {
  const today = todayIso();
  if (clients.length === 0) {
    return <p className="text-sm text-muted-foreground">No clients to book yet — PRTCAS activates clients engaged to you.</p>;
  }
  return (
    // Compact auto-fill grid (~230px cards) so a long client list still fits on screen.
    <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
      {clients.map((c) => {
        const bookable = isBookable(c);
        const service = agreedService(shifts, c.id);
        const next = shifts.filter((s) => s.client_id === c.id && s.shift_date >= today && s.status === "scheduled")
          .sort((a, b) => a.shift_date.localeCompare(b.shift_date))[0];
        return (
          <WorkspaceCard
            key={c.id}
            compact
            kicker="Choose a client"
            title={`${c.name}${service ? ` · ${service.service_type ?? service.ndis_support_item_number}` : ""}`}
            meta={bookable
              ? (next ? `Next visit ${shortDate(next.shift_date)}` : "No visit scheduled")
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
  shifts: SubShift[];
  workers: SubWorker[];
  tenantId: string;
  onBack: () => void;
  onDone: () => void;
}

function DraftBooking({ client, shifts, workers, tenantId, onBack, onDone }: DraftProps) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const service = agreedService(shifts, client.id);
  const [date, setDate] = useState(todayIso());
  const [start, setStart] = useState("09:00");
  const [duration, setDuration] = useState(String(service?.hours && DURATIONS.includes(String(service.hours)) ? service.hours : 2));
  const [workerId, setWorkerId] = useState<string>("");
  const [recurrence, setRecurrence] = useState<string>("none");
  const cleared = workers.filter((w) => w.screening === "current");
  const end = addHours(start, Number(duration));
  const crossesMidnight = end >= "24:00";

  const confirm = useMutation({
    mutationFn: async () => {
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

  return (
    <div className="bg-card p-4">
      <WorkspaceCard
        className="p-0"
        kicker="New booking — scope limited to their agreement"
        title={`${client.name} · ${service.service_type ?? service.ndis_support_item_number}`}
        tag="Draft booking"
        tone="accent"
        meta="Service is limited to what this client’s agreement covers (funded via PRTCAS). Only workers with current screening can be assigned. On save the visit lands in the worker’s app; anything outside the approved scope needs a client request approved by the support coordinator first."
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
