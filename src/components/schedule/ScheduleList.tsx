// List view — the old Shifts table over the period shown, with the Schedule's filters. A row opens
// the same shift panel as a calendar card.
import { AlertTriangle, Lock, Shield } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { FLAG_LABEL, shiftHours, type RosterFlag } from "@/lib/roster";
import { STATUS_LABEL, time12, type ScheduleShift } from "@/lib/schedule";
import { shiftBillingCode } from "@/lib/segment-config";
import type { OpenAlert } from "@/hooks/use-schedule";
import { cn } from "@/lib/utils";

const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

export function ScheduleList({ shifts, flagsByShift, alertsByShift, selecting, selected, onToggleSelect, onOpen }: {
  shifts: ScheduleShift[]; flagsByShift: Map<string, RosterFlag[]>; alertsByShift: Map<string, OpenAlert[]>;
  selecting: boolean; selected: Set<string>; onToggleSelect: (id: string) => void; onOpen: (s: ScheduleShift) => void;
}) {
  return (
    <div className="max-h-[70vh] overflow-auto border border-border">
      <Table>
        <TableHeader className="sticky top-0 z-10 bg-background">
          <TableRow>
            {selecting && <TableHead className="w-8" />}
            <TableHead>Date</TableHead>
            <TableHead>Time</TableHead>
            <TableHead>Worker</TableHead>
            <TableHead>Client</TableHead>
            <TableHead>Billing item</TableHead>
            <TableHead className="text-right">Rate</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Compliance</TableHead>
            <TableHead>Checks</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shifts.map((s) => {
            const fl = flagsByShift.get(s.id) ?? [];
            const al = alertsByShift.get(s.id) ?? [];
            const hours = shiftHours(s.start_time, s.end_time);
            const rate = Number(s.unit_price) || 0;
            return (
              <TableRow key={s.id} className={cn("cursor-pointer", s.status === "cancelled" && "opacity-60")} onClick={() => (selecting ? onToggleSelect(s.id) : onOpen(s))}>
                {selecting && (
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={selected.has(s.id)} onCheckedChange={() => onToggleSelect(s.id)} aria-label={`Select shift on ${s.shift_date}`} />
                  </TableCell>
                )}
                <TableCell className="whitespace-nowrap font-medium">
                  {/* The row is clickable for the mouse; this button is the keyboard / screen-reader way in. */}
                  <button type="button" className="text-left underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Open shift: ${s.clients?.name ?? "client"}, ${day(s.shift_date)} ${time12(s.start_time)}`}
                    onClick={(e) => { e.stopPropagation(); onOpen(s); }}>
                    {day(s.shift_date)}
                  </button>
                  {s.regulatory_override && <Badge variant="outline" className="ml-2 gap-1 border-warning text-[10px] text-warning-emphasis"><Shield className="h-3 w-3" />Override</Badge>}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{time12(s.start_time)} – {time12(s.end_time)}</TableCell>
                <TableCell>{s.employee_id ? (s.employees?.full_name ?? "—") : <Badge variant="outline" className="border-primary text-xs text-primary">Vacant</Badge>}</TableCell>
                <TableCell>{s.clients?.name ?? "—"}</TableCell>
                <TableCell className="font-mono text-xs">{shiftBillingCode(s) || "—"}</TableCell>
                <TableCell className="whitespace-nowrap text-right text-sm tabular-nums">{rate > 0 ? `$${rate.toFixed(2)} × ${hours}h = $${(rate * hours).toFixed(2)}` : "—"}</TableCell>
                <TableCell><Badge variant={s.status === "cancelled" ? "destructive" : "secondary"}>{STATUS_LABEL[s.status] ?? s.status}</Badge></TableCell>
                <TableCell>
                  <Badge variant={s.compliance_status === "escalated" ? "destructive" : "secondary"} className="gap-1 text-[10px]">
                    {s.compliance_status === "completed" ? <><Shield className="h-3 w-3" /> Done</> : s.compliance_status === "escalated" ? <><Lock className="h-3 w-3" /> Escalated</> : <><Lock className="h-3 w-3" /> Pending</>}
                  </Badge>
                </TableCell>
                <TableCell className="text-[10px] font-bold uppercase">
                  {fl.map((f) => <div key={f.code} className={f.severity === "block" ? "text-destructive" : "text-warning-emphasis"}>{FLAG_LABEL[f.code] ?? f.code}</div>)}
                  {al.length > 0 && <div className="flex items-center gap-1 text-destructive"><AlertTriangle className="h-3 w-3" />{al.length} alert{al.length === 1 ? "" : "s"}</div>}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
