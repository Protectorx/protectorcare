// The calendar grid: rows = staff (with the pinned Vacant Shift row) or clients, columns = days.
// Cards open the shift panel; a "+" in a cell adds a shift there; a card that can move is dragged to
// another worker / day (the database re-checks the move and its refusal is shown).
import { useState, type DragEvent } from "react";
import { AlertTriangle, Clock, Loader2, Megaphone, Plus } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { FLAG_LABEL, type RosterFlag } from "@/lib/roster";
import { dayHeading, hoursText, moveBlock, time12, type ScheduleRow, type ScheduleRowMode, type ScheduleShift } from "@/lib/schedule";
import { shiftBillingCode } from "@/lib/segment-config";
import type { OpenAlert } from "@/hooks/use-schedule";
import { AvailabilityPopover } from "./AvailabilityPopover";

/** The penalty-rate day a column is (from the Roster builder's shift tags): public holiday, Saturday, Sunday. */
function rateTag(iso: string, holidays: Set<string>): string | null {
  if (holidays.has(iso)) return "Public holiday rate";
  const dow = new Date(`${iso}T00:00:00`).getDay();
  return dow === 6 ? "Saturday rate" : dow === 0 ? "Sunday rate" : null;
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
const AVATAR_TONES = ["bg-primary text-primary-foreground", "bg-info text-info-foreground", "bg-success text-success-foreground", "bg-warning text-warning-foreground", "bg-foreground text-background"];
const tone = (key: string) => AVATAR_TONES[[...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR_TONES.length];

interface Props {
  rows: ScheduleRow[];
  days: string[];
  mode: ScheduleRowMode;
  today: string;
  holidays: Set<string>;
  flagsByShift: Map<string, RosterFlag[]>;
  alertsByShift: Map<string, OpenAlert[]>;
  /** null = the offers couldn't be loaded (cards say so instead of "Not offered yet"). */
  offersByShift: Map<string, number> | null;
  canManage: boolean;
  selecting: boolean;
  selected: Set<string>;
  movingId: string | null;
  periodStart: string;
  periodEnd: string;
  onToggleSelect: (id: string) => void;
  onOpen: (s: ScheduleShift) => void;
  onAdd: (row: ScheduleRow, date: string) => void;
  onDrop: (s: ScheduleShift, row: ScheduleRow, date: string) => void;
  /** Vacant shifts from today on, across all periods (the old Vacant Shifts board's reach). */
  upcomingVacant: UpcomingVacant;
  onJump: (date: string) => void;
}
export interface UpcomingVacant { count: number; next: string | null; error: boolean }

export function ScheduleGrid(p: Props) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // A week fits beside the app sidebar and Client Management's menu at 1440px+; a fortnight scrolls.
  const dayW = p.days.length === 1 ? "minmax(320px,1fr)" : p.days.length > 7 ? "minmax(112px,1fr)" : "minmax(118px,1fr)";
  const cols = `minmax(176px,220px) repeat(${p.days.length}, ${dayW})`;
  const byId = new Map(p.rows.flatMap((r) => r.shifts.map((s) => [s.id, s] as const)));

  const cellKey = (row: ScheduleRow, date: string) => `${row.key}|${date}`;
  const onDragStart = (e: DragEvent, s: ScheduleShift) => {
    e.dataTransfer.setData("text/plain", s.id);
    e.dataTransfer.effectAllowed = "move";
    setDragId(s.id);
  };
  const drop = (e: DragEvent, row: ScheduleRow, date: string) => {
    e.preventDefault();
    setOver(null);
    const id = e.dataTransfer.getData("text/plain") || dragId;
    setDragId(null);
    const s = id ? byId.get(id) : undefined;
    if (s) p.onDrop(s, row, date);
  };

  return (
    <div className="overflow-x-auto border border-border" role="grid" aria-label="Schedule">
      <div style={{ gridTemplateColumns: cols }} className="grid min-w-max">
        {/* header — role="row" wrappers use display:contents, so the cells stay on the CSS grid */}
        <div role="row" className="contents">
        <div className="sticky left-0 z-20 border-b-2 border-r border-border bg-background" role="columnheader" aria-label={p.mode === "staff" ? "Worker" : "Client"} />
        {p.days.map((d) => {
          const h = dayHeading(d);
          const isToday = d === p.today;
          return (
            <div key={d} role="columnheader" className={cn("border-b-2 border-r border-border px-2 py-2 text-center", p.holidays.has(d) && "bg-warning/10")}>
              <div className={cn("text-[11px] font-semibold tracking-wide", isToday ? "text-foreground" : "text-muted-foreground")}>{h.dow}</div>
              <div className={cn("mx-auto mt-0.5 flex h-7 w-7 items-center justify-center text-sm font-semibold tabular-nums", isToday && "rounded-full bg-foreground text-background")}>{h.date}</div>
              {rateTag(d, p.holidays) && <div className={cn("text-[10px] font-semibold uppercase", p.holidays.has(d) ? "text-warning-emphasis" : "text-muted-foreground")}>{rateTag(d, p.holidays)}</div>}
            </div>
          );
        })}
        </div>

        {p.rows.map((row) => (
          <RowCells key={row.key} {...p} row={row} cellKey={cellKey} over={over} setOver={setOver} dragId={dragId}
            onDragStart={onDragStart} onDragEnd={() => { setDragId(null); setOver(null); }} drop={drop} />
        ))}
      </div>
    </div>
  );
}

function RowHeader({ row, mode, periodStart, periodEnd, upcoming, onJump }: {
  row: ScheduleRow; mode: ScheduleRowMode; periodStart: string; periodEnd: string; upcoming: UpcomingVacant; onJump: (date: string) => void;
}) {
  if (row.kind === "vacant") {
    const n = row.shifts.filter((s) => s.status !== "cancelled").length;
    return (
      <div className="flex items-start gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground">VS</span>
        <div className="min-w-0">
          <div className="text-[13px] font-bold text-primary">Vacant Shift</div>
          <div className="text-[11px] text-muted-foreground">{n === 0 ? "None this period" : `${n} to fill`}</div>
          {upcoming.error ? <div role="alert" className="text-[10px] text-destructive">Couldn't count upcoming vacant shifts</div>
            : upcoming.count > n && upcoming.next && (
              <button type="button" className="text-left text-[10px] font-medium text-primary underline-offset-2 hover:underline" onClick={() => onJump(upcoming.next!)}>
                {upcoming.count} from today · next {upcoming.next.slice(8, 10)}/{upcoming.next.slice(5, 7)}
              </button>
            )}
        </div>
      </div>
    );
  }
  const cap = row.capacity;
  // Day view: the day's hours mean little against a weekly capacity, so the week's own total is shown.
  const dayView = periodStart === periodEnd;
  const shown = dayView && cap ? cap.rostered_hours : row.hours;
  const over = cap && cap.capacity_hours > 0 && shown > cap.capacity_hours;
  return (
    <div className="flex items-start gap-2">
      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold", tone(row.key))}>{initials(row.name)}</span>
      <div className="min-w-0">
        <div className="truncate text-[13px] font-bold" title={row.name}>{row.name}</div>
        {mode === "staff" && row.id && (
          <AvailabilityPopover employeeId={row.id} name={row.name} capacity={cap} hours={shown} weekTotal={dayView} start={periodStart} end={periodEnd} />
        )}
        <div className={cn("flex items-center gap-1 text-[11px] tabular-nums", over ? "font-semibold text-destructive" : "text-muted-foreground")}>
          <Clock className="h-3 w-3" />{hoursText(shown)}{cap ? ` / ${cap.capacity_hours} h` : ""}{dayView && cap ? " this week" : ""}
        </div>
        {cap?.blocked_reason && <div className="truncate text-[10px] font-semibold text-destructive" title={cap.blocked_reason}>{cap.blocked_reason}</div>}
      </div>
    </div>
  );
}

function RowCells(p: Props & {
  row: ScheduleRow; cellKey: (r: ScheduleRow, d: string) => string; over: string | null; setOver: (k: string | null) => void;
  dragId: string | null; onDragStart: (e: DragEvent, s: ScheduleShift) => void; onDragEnd: () => void;
  drop: (e: DragEvent, r: ScheduleRow, d: string) => void;
}) {
  const { row } = p;
  return (
    <div role="row" className="contents">
      <div role="rowheader" className={cn("sticky left-0 z-10 border-b border-r border-border bg-background px-3 py-2", row.kind === "vacant" && "bg-primary/5")}>
        <RowHeader row={row} mode={p.mode} periodStart={p.periodStart} periodEnd={p.periodEnd} upcoming={p.upcomingVacant} onJump={p.onJump} />
      </div>
      {p.days.map((d) => {
        const k = p.cellKey(row, d);
        const list = row.shifts.filter((s) => s.shift_date === d);
        const dropOk = p.canManage && !!p.dragId;
        return (
          <div key={d} role="gridcell"
            onDragOver={dropOk ? (e) => { e.preventDefault(); if (p.over !== k) p.setOver(k); } : undefined}
            onDragLeave={dropOk ? () => p.setOver(null) : undefined}
            onDrop={dropOk ? (e) => p.drop(e, row, d) : undefined}
            className={cn("group relative min-h-[84px] space-y-1 border-b border-r border-border p-1", row.kind === "vacant" && "bg-primary/5",
              p.over === k && "bg-info/15 outline outline-2 -outline-offset-2 outline-info")}>
            {list.map((s) => (
              <ShiftCard key={s.id} s={s} mode={p.mode} flags={p.flagsByShift.get(s.id) ?? []} alerts={p.alertsByShift.get(s.id) ?? []}
                offers={p.offersByShift ? p.offersByShift.get(s.id) ?? 0 : null} canDrag={p.canManage && !p.selecting && !moveBlock(s)} moving={p.movingId === s.id}
                selecting={p.selecting} selected={p.selected.has(s.id)} onToggle={() => p.onToggleSelect(s.id)}
                onOpen={() => p.onOpen(s)} onDragStart={(e) => p.onDragStart(e, s)} onDragEnd={p.onDragEnd} />
            ))}
            {p.canManage && !p.selecting && (
              // Out of the tab order (rows × days stops); the toolbar's Add Shift is the keyboard path.
              <button type="button" tabIndex={-1} onClick={() => p.onAdd(row, d)}
                aria-label={`Add a shift${row.kind === "staff" ? ` for ${row.name}` : row.kind === "client" ? ` for ${row.name}` : " (vacant)"} on ${d}`}
                className="flex w-full items-center justify-center py-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus:opacity-100 group-hover:opacity-100">
                <Plus className="h-4 w-4" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ShiftCard({ s, mode, flags, alerts, offers, canDrag, moving, selecting, selected, onToggle, onOpen, onDragStart, onDragEnd }: {
  s: ScheduleShift; mode: ScheduleRowMode; flags: RosterFlag[]; alerts: OpenAlert[]; offers: number | null; canDrag: boolean; moving: boolean;
  selecting: boolean; selected: boolean; onToggle: () => void; onOpen: () => void;
  onDragStart: (e: DragEvent) => void; onDragEnd: () => void;
}) {
  const block = flags.some((f) => f.severity === "block");
  const cancelled = s.status === "cancelled";
  const vacant = !s.employee_id;
  const who = mode === "staff" ? (s.clients?.name ?? "Client") : (s.employees?.full_name ?? "Vacant");
  const what = s.title || shiftBillingCode(s) || "No billing item";
  const edge = cancelled ? "border-l-muted-foreground" : block ? "border-l-destructive" : flags.length ? "border-l-warning"
    : vacant ? "border-l-primary" : s.compliance_status === "completed" ? "border-l-muted-foreground"
    : s.status === "approved" ? "border-l-success" : "border-l-info";
  const tip = [
    `${time12(s.start_time)} – ${time12(s.end_time)} · ${s.clients?.name ?? "Client"} · ${s.employees?.full_name ?? "Vacant"}`,
    ...flags.map((f) => f.message),
    ...alerts.map((a) => `Alert: ${a.title}`),
    canDrag ? "Drag to move it to another worker or day." : "",
  ].filter(Boolean).join("\n");

  return (
    <div
      draggable={canDrag}
      onDragStart={canDrag ? onDragStart : undefined}
      onDragEnd={canDrag ? onDragEnd : undefined}
      title={tip}
      className={cn("relative border border-l-4 border-border bg-card text-left shadow-sm", edge, cancelled && "opacity-60",
        canDrag && "cursor-grab active:cursor-grabbing", selected && "ring-2 ring-info")}
    >
      {selecting && (
        <span className="absolute right-1 top-1">
          <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select ${who} ${s.shift_date} ${time12(s.start_time)}`} />
        </span>
      )}
      <button type="button" onClick={selecting ? onToggle : onOpen} className="block w-full px-1.5 py-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className={cn("flex items-center gap-1 text-[12px] font-bold tabular-nums", cancelled && "line-through")}>
          {time12(s.start_time)} – {time12(s.end_time)}
          {moving && <Loader2 className="h-3 w-3 animate-spin" />}
          {alerts.length > 0 && <AlertTriangle className="ml-auto h-3.5 w-3.5 text-destructive" aria-label={`${alerts.length} open alert${alerts.length === 1 ? "" : "s"}`} />}
        </div>
        <div className="truncate text-[10px] text-muted-foreground" title={what}>{what}</div>
        <div className="truncate text-[12px] font-semibold" title={who}>{who}</div>
        {vacant && !cancelled && (
          <div className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold text-primary">
            <Megaphone className="h-3 w-3" />{offers === null ? "Offers unknown — couldn't load" : offers > 0 ? `Offered to ${offers}, awaiting` : "Not offered yet"}
          </div>
        )}
        {cancelled && <div className="text-[10px] font-semibold uppercase text-muted-foreground">Cancelled</div>}
        {flags.map((f) => (
          <div key={f.code} className={cn("text-[10px] font-bold uppercase", f.severity === "block" ? "text-destructive" : "text-warning-emphasis")}>
            {FLAG_LABEL[f.code] ?? f.code}
          </div>
        ))}
      </button>
    </div>
  );
}
