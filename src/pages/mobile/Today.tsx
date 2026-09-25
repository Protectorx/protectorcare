// Worker design → Today: alerts (screening, expiring documents, cancellation pay), today's shifts,
// geofenced check-in and the completion wizard.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Button } from "@/components/ui/button";
import { Loader2, Calendar, MapPin, CheckCircle2, AlertTriangle } from "lucide-react";
import { format } from "date-fns";
import { CompletionWizard } from "@/components/mobile/CompletionWizard";
import { useCheckIn, useMobileAlerts } from "@/hooks/use-worker-mobile";
import { AccentCard, Kicker, Section, Tag, greeting } from "@/components/mobile/kit";

interface ShiftRow {
  id: string;
  shift_date: string;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  status: string | null;
  client_id: string | null;
  client_name: string | null;
  client_address: string | null;
}

const money = (n: number | null) => (n == null ? null : n.toLocaleString("en-AU", { style: "currency", currency: "AUD" }));

export default function Today() {
  const { session } = useWorkerSession();
  const [completing, setCompleting] = useState<string | null>(null);
  const checkIn = useCheckIn();
  const alerts = useMobileAlerts();

  const { data: shifts, isLoading } = useQuery({
    queryKey: ["worker-mobile-shifts-today", session?.employee_id],
    queryFn: async (): Promise<ShiftRow[]> => {
      if (!session) return [];
      const { data, error } = await supabase.rpc("worker_mobile_get_today_shifts", { _session_token: session.token });
      if (error) throw error;
      return (data ?? []) as ShiftRow[];
    },
    enabled: !!session,
  });

  const { data: firstName = null } = useQuery({
    queryKey: ["worker-mobile-self", session?.employee_id, "first-name"],
    enabled: !!session,
    queryFn: async () => {
      const { data } = await supabase.rpc("worker_mobile_get_self", { _session_token: session!.token });
      const name = (Array.isArray(data) ? data[0]?.full_name : null) as string | null;
      return name?.trim().split(/\s+/)[0] ?? null;
    },
  });

  const a = alerts.data;
  const expiring = a?.documents ?? [];
  const cancelPay = (a?.cancellations ?? []).filter((c) => c.status === "pending");
  const list = shifts ?? [];
  const next = list.find((s) => s.status !== "completed" && s.status !== "cancelled") ?? null;
  const rest = list.filter((s) => s !== next);

  const actionFor = (shift: ShiftRow, primary: boolean) =>
    shift.status === "completed" ? (
      <div className="flex items-center gap-1.5 text-sm font-bold text-success"><CheckCircle2 className="h-4 w-4" /> Completed</div>
    ) : shift.status === "in_progress" ? (
      completing === shift.id ? (
        <CompletionWizard shiftId={shift.id} clientName={shift.client_name ?? "the client"}
          onDone={() => setCompleting(null)} onCancel={() => setCompleting(null)} />
      ) : (
        <Button className="w-full justify-start" onClick={() => setCompleting(shift.id)}>Finish shift</Button>
      )
    ) : (
      <Button
        className="w-full justify-start"
        variant={primary ? "default" : "outline"}
        disabled={checkIn.isPending || !!a?.compliance_gap}
        onClick={() => checkIn.mutate(shift.id)}
      >
        {checkIn.isPending ? "Checking location…" : "Check in"}
      </Button>
    );

  return (
    <div className="mx-auto w-full max-w-md px-4 pb-4 pt-5">
      <header className="mb-4">
        <Kicker>{format(new Date(), "EEEE d MMMM")}</Kicker>
        <h1 className="mt-1 text-3xl font-extrabold tracking-tight">{greeting()}{firstName ? `, ${firstName}` : ""}</h1>
      </header>

      <div className="space-y-3">
        {a?.compliance_gap && (
          <AccentCard tone="danger">
            <Kicker accent className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> You can’t start shifts</Kicker>
            <p className="mt-2 text-sm">{a.compliance_gap.replace(/^the worker's /, "your ")}. Contact your coordinator.</p>
          </AccentCard>
        )}

        {expiring.length > 0 && (
          <AccentCard>
            <Kicker accent>
              Document watch · {expiring.some((d) => d.days < 0) ? "expired" : `${Math.max(0, Math.min(...expiring.map((d) => d.days)))}-day reminder`}
            </Kicker>
            <p className="mt-2 text-sm">
              {expiring.slice(0, 3).map((d, i) => (
                <span key={d.name}>{i > 0 && " · "}Your <strong>{d.name}</strong> {d.days < 0 ? "has expired" : `expires in ${d.days} day${d.days === 1 ? "" : "s"}`}</span>
              ))}.
            </p>
            <Button asChild variant="outline" className="mt-3 w-full">
              <Link to="/m/qualifications">Upload renewal</Link>
            </Button>
          </AccentCard>
        )}

        {cancelPay.length > 0 && (
          <AccentCard>
            <Kicker accent>Cancellation pay</Kicker>
            {cancelPay.slice(0, 3).map((c) => (
              <p key={`${c.shift_date}-${c.client}`} className="mt-2 text-sm">
                {format(new Date(`${c.shift_date}T00:00:00`), "EEE d MMM")}{c.client ? ` · ${c.client}` : ""}: {c.hours ?? "—"} h
                {c.amount_estimate != null ? ` (about ${money(c.amount_estimate)})` : ""} — you’ll be paid for this short-notice cancellation.
              </p>
            ))}
          </AccentCard>
        )}

        {isLoading && (
          <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        )}

        {!isLoading && list.length === 0 && (
          <div className="bg-card px-4 py-10 text-center">
            <Calendar className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
            <p className="font-bold">No shifts today.</p>
            <p className="text-sm text-muted-foreground">Check Work for your roster and new offers.</p>
          </div>
        )}

        {next && (
          <AccentCard>
            <div className="flex items-start justify-between gap-3">
              <Kicker accent>{nextLabel(next)}</Kicker>
              {next.status === "in_progress" && <Tag tone="accent">On shift</Tag>}
            </div>
            <h2 className="mt-2 text-xl font-extrabold">{next.client_name ?? "Client"}</h2>
            <p className="text-sm text-muted-foreground">{hm(next.start_time)} – {hm(next.end_time)}</p>
            {next.client_address && (
              <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="h-3.5 w-3.5" />{next.client_address}</p>
            )}
            {next.notes && <p className="mt-2 whitespace-pre-line border-t border-border pt-2 text-sm">{next.notes}</p>}
            <div className="mt-4">{actionFor(next, true)}</div>
          </AccentCard>
        )}
      </div>

      {rest.length > 0 && (
        <Section title="Later today">
          <div className="space-y-2">
            {rest.map((shift) => (
              <div key={shift.id} className="bg-card p-3">
                <div className="flex items-start justify-between gap-3">
                  <Kicker accent>{hm(shift.start_time)} – {hm(shift.end_time)}</Kicker>
                  {shift.status === "completed" && <Tag tone="ok">Completed</Tag>}
                </div>
                <div className="mt-1 text-lg font-extrabold">{shift.client_name ?? "Client"}</div>
                {shift.client_address && <p className="text-xs text-muted-foreground">{shift.client_address}</p>}
                {shift.status !== "completed" && <div className="mt-3">{actionFor(shift, false)}</div>}
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

/** "10:00" → "10:00 AM" */
function hm(t: string | null): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Kicker for the highlighted shift: on shift, starting in N min, or its start time. */
function nextLabel(s: ShiftRow, now = new Date()): string {
  if (s.status === "in_progress") return "On shift now";
  if (!s.start_time) return "Next shift";
  const start = new Date(`${s.shift_date}T${s.start_time}`);
  const mins = Math.round((start.getTime() - now.getTime()) / 60000);
  if (mins <= 0) return "Next shift · starting now";
  if (mins < 60) return `Next shift · in ${mins} min`;
  if (mins < 180) return `Next shift · in ${Math.floor(mins / 60)} h ${mins % 60} min`;
  return `Next shift · ${hm(s.start_time)}`;
}
