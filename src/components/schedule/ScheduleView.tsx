// The Schedule — one calendar for rostering (owner decision 2026-10-27). It replaced Client Management
// → Operations' Shift Alerts, Shifts, Rostering and Vacant Shifts tabs, and is also the Week view of
// /planning and the body of /ops/roster. Rows are staff (with the pinned Vacant Shift row) or clients,
// columns are days; Day / Weekly / Fortnightly / List. Add, edit, move (drag), assign, broadcast,
// approve, complete, cancel and print shifts; templates; award flags and Publish; every open alert.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  Bell, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Filter, ListChecks, MoreVertical, Plus, Search, Users, User as UserIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import { usePrintDocument } from "@/hooks/use-print-document";
import { useSchedule, type OpenAlert } from "@/hooks/use-schedule";
import { flagCounts, flagsByShift, publishError, FLAG_LABEL } from "@/lib/roster";
import {
  activeFilterCount, buildRows, DEFAULT_FILTERS, dropPatch, dropRefusal, filterShifts, moveBlock, PERIOD_LABEL, periodDays, periodLabel,
  periodWeeks, stepAnchor, time12, type ScheduleFilters, type SchedulePeriod, type ScheduleRow, type ScheduleRowMode, type ScheduleShift,
} from "@/lib/schedule";
import { approveShift, moveShift } from "@/lib/schedule-actions";
import { shiftBillingCode } from "@/lib/segment-config";
import { cn } from "@/lib/utils";
import ShiftCompletionWizard from "@/components/compliance/ShiftCompletionWizard";
import CancellationDialog from "@/components/client-management/CancellationDialog";
import RosteringTab from "@/components/client-management/RosteringTab";
import { ScheduleGrid } from "./ScheduleGrid";
import { ScheduleList } from "./ScheduleList";
import { ShiftDetailSheet } from "./ShiftDetailSheet";
import { ShiftFormDialog, type ShiftFormInitial } from "./ShiftFormDialog";
import { BroadcastDialog } from "./BroadcastDialog";
import { ReportAbsenceDialog, SickCallCoverDialog } from "./SickCallDialogs";
import { useOpenSickCalls, type OpenSickCall } from "@/hooks/use-sick-calls";
import { BulkEditBar } from "./BulkEditBar";
import { AlertsSheet } from "./AlertsSheet";

const isoToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const toIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export interface ScheduleInitial {
  period?: SchedulePeriod;
  panel?: "alerts" | "offers" | "templates";
  vacant?: boolean;
  date?: string;
  shiftId?: string;
}

interface Props {
  /** The page's segment (Client Management's selector) — limits the Add Shift client picker. */
  segment?: string | null;
  initial?: ScheduleInitial;
  /** Changes when the page is asked for a new state (a deep link while it is already open). */
  initialKey?: string;
}

export function ScheduleView({ segment, initial, initialKey }: Props) {
  const { tenantId, user, roles, isReadOnly } = useAuth();
  const qc = useQueryClient();
  const { print, isPrinting } = usePrintDocument();
  // Staff roles run the award checks and capacity (the server returns nothing to anyone else).
  const isStaff = roles.includes("platform_admin") || roles.includes("company_admin") || roles.includes("manager");
  const canManage = !isReadOnly && isStaff;
  const today = isoToday();

  const [anchor, setAnchor] = useState(initial?.date ?? today);
  const [period, setPeriod] = useState<SchedulePeriod>(initial?.period ?? "week");
  const [mode, setMode] = useState<ScheduleRowMode>("staff");
  const [filters, setFilters] = useState<ScheduleFilters>({ ...DEFAULT_FILTERS, onlyVacant: !!initial?.vacant });
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(initial?.shiftId ?? null);
  const [form, setForm] = useState<{ open: boolean; shift?: ScheduleShift | null; initial?: ShiftFormInitial }>({ open: false });
  const [broadcast, setBroadcast] = useState<ScheduleShift | null>(null);
  const [absenceFor, setAbsenceFor] = useState<ScheduleShift | null>(null);
  const [coverFor, setCoverFor] = useState<OpenSickCall | null>(null);
  const [completeId, setCompleteId] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [alertsOpen, setAlertsOpen] = useState(initial?.panel === "alerts" || initial?.panel === "offers");
  const [alertsTab, setAlertsTab] = useState<"alerts" | "offers">(initial?.panel === "offers" ? "offers" : "alerts");
  const [templatesOpen, setTemplatesOpen] = useState(initial?.panel === "templates" && canManage);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);

  // A deep link while the page is already open (help assistant, notification, alert link). Each link
  // applies once (the mount's link is already in the state above) and says the whole state: anything
  // it doesn't ask for goes back to the default, so one link's drawer or filter doesn't leak into the next.
  const appliedKey = useRef(initialKey);
  useEffect(() => {
    if (!initialKey || initialKey === appliedKey.current || !initial) return;
    appliedKey.current = initialKey;
    setPeriod(initial.period ?? "week");
    if (initial.date) setAnchor(initial.date);
    setFilters((f) => ({ ...f, onlyVacant: !!initial.vacant }));
    setOpenId(initial.shiftId ?? null);
    if (initial.panel === "alerts" || initial.panel === "offers") setAlertsTab(initial.panel);
    setAlertsOpen(initial.panel === "alerts" || initial.panel === "offers");
    setTemplatesOpen(initial.panel === "templates" && canManage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialKey]);

  // A selection belongs to the shifts on screen: a new period starts a new one.
  useEffect(() => { setSelected(new Set()); }, [anchor, period]);

  const days = useMemo(() => periodDays(anchor, period), [anchor, period]);
  const weeks = useMemo(() => periodWeeks(anchor, period), [anchor, period]);
  const data = useSchedule(days, weeks);
  const all = useMemo(() => data.shifts.data ?? [], [data.shifts.data]);

  const byShift = useMemo(() => flagsByShift(data.flags), [data.flags]);
  const flagged = useMemo(() => new Set(byShift.keys()), [byShift]);
  const alertsByShift = useMemo(() => {
    const m = new Map<string, OpenAlert[]>();
    for (const a of data.alerts.data ?? []) if (a.shift_id) m.set(a.shift_id, [...(m.get(a.shift_id) ?? []), a]);
    return m;
  }, [data.alerts.data]);
  const offersByShift = data.offers.error ? null : data.offers.data ?? new Map<string, number>();
  const visible = useMemo(() => filterShifts(all, filters, flagged), [all, filters, flagged]);
  const rows = useMemo(() => buildRows(visible, mode, data.capacity.data ?? [], filters), [visible, mode, data.capacity.data, filters]);
  const openShift = openId ? all.find((s) => s.id === openId) ?? null : null;
  // Only what is on screen: a ticked shift hidden by a search or filter is not acted on.
  const selectedShifts = visible.filter((s) => selected.has(s.id));
  const counts = flagCounts(data.flags);
  // Live (not cancelled) shifts per roster week — publishing an empty week is refused.
  const weekShiftCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const s of all) if (s.status !== "cancelled") {
      const w = periodWeeks(s.shift_date, "day")[0];
      m[w] = (m[w] ?? 0) + 1;
    }
    return m;
  }, [all]);
  const openAlerts = data.alerts.data?.length ?? 0;
  const alertsLabel = data.alerts.isLoading ? "" : data.alerts.error ? " (?)" : ` (${openAlerts}${openAlerts >= 1000 ? "+" : ""})`;
  const loading = data.shifts.isLoading || data.capacity.isLoading;
  const loadError = (data.shifts.error ?? data.capacity.error) as Error | null;

  const toggle = (id: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const refresh = () => {
    for (const k of ["client_shifts", "roster_week_flags", "worker_capacity_week", "roster_week_shifts", "open-shifts", "shift_alerts", "shift_cost_estimate", "shift-offers-monitor"]) {
      qc.invalidateQueries({ queryKey: [k] });
    }
  };
  const ctx = { tenantId: tenantId!, userId: user?.id };
  const sickCalls = useOpenSickCalls(canManage ? tenantId : null);
  const sickByShift = useMemo(() => new Map((sickCalls.data ?? []).map((c) => [c.shift_id, c])), [sickCalls.data]);

  const onAdd = (row: ScheduleRow, date: string) => {
    const init: ShiftFormInitial = { shift_date: date };
    if (row.kind === "vacant") init.employee_id = null;
    else if (row.kind === "staff") init.employee_id = row.id;
    else init.client_id = row.id;
    setForm({ open: true, initial: init });
  };

  const onDrop = async (s: ScheduleShift, row: ScheduleRow, date: string) => {
    const refused = dropRefusal(s, { row, date }, mode);
    if (refused) { toast.error(`Not moved: ${refused}`); return; }
    const patch = dropPatch(s, { row, date }, mode);
    if (!patch) return;
    const why = moveBlock(s);
    if (why) { toast.error(why); return; }
    setMovingId(s.id);
    const r = await moveShift(s, patch, ctx);
    setMovingId(null);
    refresh();
    if (r.ok) {
      const to = patch.employee_id === null ? "Vacant" : patch.employee_id ? row.name : s.employees?.full_name ?? "the same worker";
      toast.success(`Moved to ${to}${patch.shift_date ? ` on ${format(new Date(`${patch.shift_date}T00:00:00`), "EEE d MMM")}` : ""}.`);
      if (r.warning) toast.warning(r.warning);
    } else {
      toast.error(`Not moved: ${r.reason}`);
    }
  };

  const onApprove = async (s: ScheduleShift) => {
    setApprovingId(s.id);
    const r = await approveShift(s, ctx);
    setApprovingId(null);
    refresh();
    if (r.ok) toast.success("Shift approved"); else toast.error(r.reason);
  };

  const showShift = (shiftId: string, date: string) => {
    setAnchor(date);
    if (period === "list") setPeriod("week");
    setAlertsOpen(false);
    setOpenId(shiftId);
  };

  const exportCsv = () => {
    const cols = ["date", "start", "end", "worker", "client", "billing_item", "rate", "status", "compliance", "flags"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [cols.join(",")].concat(visible.map((s) => [
      s.shift_date, s.start_time?.slice(0, 5), s.end_time?.slice(0, 5), s.employees?.full_name ?? "Vacant", s.clients?.name,
      shiftBillingCode(s), s.unit_price, s.status, s.compliance_status, (byShift.get(s.id) ?? []).map((f) => FLAG_LABEL[f.code] ?? f.code).join("; "),
    ].map(esc).join(",")));
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `schedule-${days[0]}-to-${days[days.length - 1]}.csv`; a.click();
    URL.revokeObjectURL(url);
    // A read-only (auditor) download is re-issued through the logged export guard, which can still refuse it.
    if (!isReadOnly) toast.success(`Exported ${visible.length} shift${visible.length === 1 ? "" : "s"}.`);
  };

  return (
    <div className="space-y-3" data-testid="schedule">
      {/* ── toolbar ── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex border border-border" role="group" aria-label="Rows">
          <Button size="sm" variant={mode === "staff" ? "default" : "ghost"} className="rounded-none" aria-pressed={mode === "staff"} onClick={() => setMode("staff")}><UserIcon className="mr-1 h-4 w-4" />Staff</Button>
          <Button size="sm" variant={mode === "client" ? "default" : "ghost"} className="rounded-none" aria-pressed={mode === "client"} onClick={() => setMode("client")}><Users className="mr-1 h-4 w-4" />Client</Button>
        </div>
        <FiltersPopover filters={filters} onChange={setFilters} />
        <Button size="sm" variant="outline" onClick={() => setAnchor(today)}>Today</Button>
        <Popover>
          <PopoverTrigger asChild><Button size="icon" variant="outline" aria-label="Pick a date"><CalendarDays className="h-4 w-4" /></Button></PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar mode="single" weekStartsOn={1} selected={new Date(`${anchor}T00:00:00`)} onSelect={(d) => d && setAnchor(toIso(d))} initialFocus />
          </PopoverContent>
        </Popover>
        <Button size="icon" variant="outline" aria-label={`Previous ${period === "day" ? "day" : period === "fortnight" ? "fortnight" : "week"}`} onClick={() => setAnchor(stepAnchor(anchor, period, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <Button size="icon" variant="outline" aria-label={`Next ${period === "day" ? "day" : period === "fortnight" ? "fortnight" : "week"}`} onClick={() => setAnchor(stepAnchor(anchor, period, 1))}><ChevronRight className="h-4 w-4" /></Button>
        <h2 className="min-w-[190px] text-lg font-bold tabular-nums" aria-live="polite">{periodLabel(anchor, period)}</h2>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => { setAlertsTab("alerts"); setAlertsOpen(true); }}
            className={cn(openAlerts > 0 && "border-destructive text-destructive")}>
            <Bell className="mr-1 h-4 w-4" />Alerts{alertsLabel}
          </Button>
          {/* Day view only holds one day, so "nothing rostered that week" is left to the server there. */}
          <PublishControl weeks={data.weekFlags} publications={data.publications} canPublish={canManage} weekShiftCounts={period === "day" ? null : weekShiftCounts} />
          <Select value={period} onValueChange={(v) => setPeriod(v as SchedulePeriod)}>
            <SelectTrigger className="h-9 w-[140px]" aria-label="Period"><SelectValue /></SelectTrigger>
            <SelectContent>{(["day", "week", "fortnight", "list"] as const).map((p) => <SelectItem key={p} value={p}>{PERIOD_LABEL[p]}</SelectItem>)}</SelectContent>
          </Select>
          {canManage && (
            <div className="inline-flex">
              <Button size="sm" className="rounded-r-none" onClick={() => setForm({ open: true, initial: { shift_date: period === "day" ? anchor : undefined } })}>
                <Plus className="mr-1 h-4 w-4" />Add Shift
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="sm" className="rounded-l-none border-l border-primary-foreground/30 px-2" aria-label="More ways to add shifts"><ChevronDown className="h-4 w-4" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setForm({ open: true, initial: { employee_id: null } })}>Add a vacant shift</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTemplatesOpen(true)}>Templates — generate the week of {weeks[0]}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          {canManage && (
            <Button size="sm" variant={selecting ? "default" : "outline"} aria-pressed={selecting} onClick={() => { setSelecting((v) => !v); setSelected(new Set()); }}>
              <ListChecks className="mr-1 h-4 w-4" />Bulk edit
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="icon" variant="outline" aria-label="More"><MoreVertical className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={exportCsv} disabled={visible.length === 0}>Export shifts (CSV)</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => window.print()}>Print this view</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => { setAlertsTab("offers"); setAlertsOpen(true); }}>Recent offers</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={filters.search} onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} placeholder="Search by worker, client or item" className="h-9 pl-8" aria-label="Search the schedule" />
        </div>
        <span className="text-xs text-muted-foreground">
          {visible.length} shift{visible.length === 1 ? "" : "s"}
          {!isStaff ? " · award checks are run by managers"
            : data.flagsError ? " · award checks didn't run"
            : data.flagsLoading ? " · checking awards…" : ` · ${counts.block} blocking · ${counts.warn} warning${counts.warn === 1 ? "" : "s"}`}
          {canManage && period !== "list" && " · drag a scheduled shift to move it"}
        </span>
      </div>

      {selecting && <BulkEditBar shifts={selectedShifts} onClear={() => { setSelected(new Set()); setSelecting(false); }} />}
      {data.flagsError && <p role="alert" className="text-xs text-destructive">Couldn't run the award checks: {data.flagsError.message}. Flags below may be missing.</p>}
      {data.holidays.error && <p role="alert" className="text-xs text-destructive">{(data.holidays.error as Error).message} Public-holiday marks may be missing.</p>}
      {data.alerts.error && <p role="alert" className="text-xs text-destructive">Couldn't load shift alerts: {(data.alerts.error as Error).message}</p>}
      {data.offers.error && <p role="alert" className="text-xs text-destructive">Couldn't load the offers sent for vacant shifts: {(data.offers.error as Error).message}</p>}
      {data.publications.some((p) => p.error) && <p role="alert" className="text-xs text-destructive">Couldn't check whether this period is published: {data.publications.find((p) => p.error)!.error!.message}</p>}

      {/* ── body ── */}
      {loading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the schedule">
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-20 w-full" />)}
        </div>
      ) : loadError ? (
        <div role="alert" className="border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-semibold text-destructive">Couldn't load the schedule: {loadError.message}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => { data.shifts.refetch(); data.capacity.refetch(); }}>Retry</Button>
        </div>
      ) : period === "list" ? (
        visible.length === 0 ? (
          <EmptyState filtered={all.length > 0} canManage={canManage} onAdd={() => setForm({ open: true, initial: {} })} onClear={() => setFilters(DEFAULT_FILTERS)} />
        ) : (
          <ScheduleList shifts={visible} flagsByShift={byShift} alertsByShift={alertsByShift} selecting={selecting} selected={selected}
            onToggleSelect={toggle} onOpen={(s) => setOpenId(s.id)} />
        )
      ) : rows.length === 0 ? (
        <EmptyState filtered={all.length > 0} canManage={canManage} onAdd={() => setForm({ open: true, initial: {} })} onClear={() => setFilters(DEFAULT_FILTERS)} />
      ) : (
        <ScheduleGrid rows={rows} days={days} mode={mode} today={today} holidays={data.holidays.data ?? new Set()} flagsByShift={byShift}
          alertsByShift={alertsByShift} offersByShift={offersByShift} canManage={canManage} selecting={selecting} selected={selected}
          movingId={movingId} periodStart={days[0]} periodEnd={days[days.length - 1]} onToggleSelect={toggle}
          onOpen={(s) => setOpenId(s.id)} onAdd={onAdd} onDrop={onDrop}
          upcomingVacant={{ count: data.upcomingVacant.data?.count ?? 0, next: data.upcomingVacant.data?.next ?? null, error: !!data.upcomingVacant.error }}
          onJump={(d) => setAnchor(d)} />
      )}

      {data.flags.length > 0 && (
        <details className="border border-border" open={counts.block > 0}>
          <summary className="cursor-pointer px-3 py-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
            Award checks — {counts.block} blocking, {counts.warn} warning{counts.warn === 1 ? "" : "s"}
          </summary>
          <ul className="divide-y text-sm">
            {data.flags.map((f, i) => {
              const s = all.find((x) => x.id === f.shift_id);
              return (
                <li key={`${f.shift_id}-${f.code}-${i}`} className="flex flex-wrap items-baseline gap-2 px-3 py-2">
                  <span className={cn("text-[10px] font-bold uppercase", f.severity === "block" ? "text-destructive" : "text-warning-emphasis")}>{f.severity === "block" ? "Blocks publish" : "Warning"}</span>
                  <span className="font-medium">{format(new Date(`${f.shift_date}T00:00:00`), "EEE d MMM")}</span>
                  {s && <button type="button" className="underline" onClick={() => setOpenId(s.id)}>{s.employees?.full_name ?? "Vacant"} · {s.clients?.name} {time12(s.start_time)}</button>}
                  <span className="text-muted-foreground">{f.message}</span>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {/* ── panels & dialogs ── */}
      <ShiftDetailSheet
        shift={openShift}
        onOpenChange={(o) => { if (!o) setOpenId(null); }}
        flags={openShift ? byShift.get(openShift.id) ?? [] : []}
        alerts={openShift ? alertsByShift.get(openShift.id) ?? [] : []}
        pendingOffers={openShift ? offersByShift.get(openShift.id) ?? 0 : 0}
        canManage={canManage}
        approving={!!openShift && approvingId === openShift.id}
        isPrinting={isPrinting}
        onEdit={() => openShift && setForm({ open: true, shift: openShift })}
        onBroadcast={() => openShift && setBroadcast(openShift)}
        onApprove={() => openShift && onApprove(openShift)}
        onComplete={() => openShift && setCompleteId(openShift.id)}
        onCancel={() => openShift && setCancelId(openShift.id)}
        onPrint={() => openShift && print("shift_report", openShift.id)}
        onShowAlerts={() => { setAlertsTab("alerts"); setAlertsOpen(true); }}
        sickCall={openShift ? sickByShift.get(openShift.id) ?? null : null}
        onReportAbsence={() => openShift && setAbsenceFor(openShift)}
        onApproveCover={() => { const c = openShift ? sickByShift.get(openShift.id) : null; if (c) setCoverFor(c); }}
      />
      {openId && !data.shifts.isLoading && !data.shifts.error && !openShift && (
        <OutOfRangeNotice onClose={() => setOpenId(null)} />
      )}
      <ShiftFormDialog open={form.open} onOpenChange={(o) => setForm((f) => ({ ...f, open: o }))} segment={segment} shift={form.shift} initial={form.initial}
        onSaved={(id) => { if (form.shift) setOpenId(id); }} />
      {broadcast && tenantId && <BroadcastDialog shift={broadcast} tenantId={tenantId} onClose={() => setBroadcast(null)} />}
      {absenceFor && (
        <ReportAbsenceDialog
          shift={{ id: absenceFor.id, shift_date: absenceFor.shift_date, start_time: absenceFor.start_time, end_time: absenceFor.end_time,
                   worker: absenceFor.employees?.full_name ?? null, client: absenceFor.clients?.name ?? null }}
          onClose={() => setAbsenceFor(null)}
          onReported={() => refresh()}
        />
      )}
      {coverFor && tenantId && <SickCallCoverDialog sickCall={coverFor} tenantId={tenantId} onClose={() => { setCoverFor(null); refresh(); }} />}
      {completeId && (
        <ShiftCompletionWizard shiftId={completeId} open={!!completeId} onOpenChange={(o) => { if (!o) { setCompleteId(null); refresh(); } }} />
      )}
      {cancelId && (
        <CancellationDialog shiftId={cancelId} open={!!cancelId} onOpenChange={(o) => { if (!o) setCancelId(null); }} onCancelled={refresh} />
      )}
      <AlertsSheet open={alertsOpen} tab={alertsTab} onTab={setAlertsTab} onOpenChange={setAlertsOpen} onShowShift={showShift} readOnly={!canManage} />
      <Dialog open={templatesOpen && canManage} onOpenChange={setTemplatesOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Roster templates</DialogTitle>
            <DialogDescription>A repeating pattern of shifts. Generate fills the week of {weeks[0]} (the week on screen) with the template's shifts.</DialogDescription>
          </DialogHeader>
          <RosteringTab segment={segment ?? undefined} weekStart={weeks[0]} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OutOfRangeNotice({ onClose }: { onClose: () => void }) {
  useEffect(() => { toast.info("That shift isn't in the period on screen — pick its date to see it."); onClose(); }, [onClose]);
  return null;
}

function EmptyState({ filtered, canManage, onAdd, onClear }: { filtered: boolean; canManage: boolean; onAdd: () => void; onClear: () => void }) {
  return (
    <div className="border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
      {filtered ? (
        <>No shifts match these filters. <Button size="sm" variant="link" onClick={onClear}>Clear filters</Button></>
      ) : (
        <>No shifts in this period.{canManage && <> <Button size="sm" variant="link" onClick={onAdd}>Add a shift</Button></>}</>
      )}
    </div>
  );
}

function FiltersPopover({ filters, onChange }: { filters: ScheduleFilters; onChange: (f: ScheduleFilters) => void }) {
  const n = activeFilterCount(filters);
  const set = <K extends keyof ScheduleFilters>(k: K, v: ScheduleFilters[K]) => onChange({ ...filters, [k]: v });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline"><Filter className="mr-1 h-4 w-4" />Filters{n ? ` (${n})` : ""}<ChevronDown className="ml-1 h-3 w-3" /></Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3">
        <div className="space-y-1">
          <Label className="text-xs">Program</Label>
          <Select value={filters.segment} onValueChange={(v) => set("segment", v as ScheduleFilters["segment"])}>
            <SelectTrigger className="h-8" aria-label="Program"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All programs</SelectItem><SelectItem value="ndis">NDIS</SelectItem><SelectItem value="aged_care">Aged care</SelectItem></SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Shifts</Label>
          <Select value={filters.status} onValueChange={(v) => set("status", v as ScheduleFilters["status"])}>
            <SelectTrigger className="h-8" aria-label="Cancelled shifts"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="active">Hide cancelled</SelectItem><SelectItem value="all">All, including cancelled</SelectItem><SelectItem value="cancelled">Cancelled only</SelectItem></SelectContent>
          </Select>
        </div>
        {([["onlyVacant", "Vacant shifts only"], ["onlyFlagged", "Only shifts with award flags"], ["onlyWithShifts", "Hide staff with nothing rostered"]] as const).map(([k, l]) => (
          <div key={k} className="flex items-center justify-between">
            <Label htmlFor={`f-${k}`} className="text-sm font-normal">{l}</Label>
            <Switch id={`f-${k}`} checked={filters[k]} onCheckedChange={(v) => set(k, v)} />
          </div>
        ))}
        <Button size="sm" variant="ghost" className="w-full" disabled={n === 0} onClick={() => onChange({ ...DEFAULT_FILTERS, search: filters.search })}>Clear filters</Button>
      </PopoverContent>
    </Popover>
  );
}

function PublishControl({ weeks, publications, canPublish, weekShiftCounts }: {
  weeks: { week: string; flags: { severity: string }[]; loading: boolean }[];
  publications: { week: string; data: { published_at: string } | null; loading: boolean; error: Error | null }[];
  /** null = not known for whole weeks (Day view) — the server refuses an empty week itself. */
  canPublish: boolean; weekShiftCounts: Record<string, number> | null;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const publish = async (week: string) => {
    setBusy(week);
    const { data, error } = await dbRpc<{ shifts: number; warnings: number; workers_notified: number }>("publish_roster_week", { _week_start: week, _notes: null });
    setBusy(null);
    if (error) { toast.error(publishError(error.message)); return; }
    for (const k of ["roster_publication", "roster_week_flags", "provider_nav_counts"]) qc.invalidateQueries({ queryKey: [k] });
    const r = data!;
    toast.success(`Roster published — ${r.shifts} shifts, ${r.workers_notified} worker${r.workers_notified === 1 ? "" : "s"} notified${r.warnings ? `, ${r.warnings} warning${r.warnings === 1 ? "" : "s"} noted` : ""}.`);
  };
  const info = weeks.map((w, i) => {
    const block = w.flags.filter((f) => f.severity === "block").length;
    const pub = publications[i]?.data;
    const why = w.loading ? "Running the award checks…"
      : publications[i]?.error ? "Couldn't check whether it's already published"
      : block > 0 ? `Fix the ${block} blocking flag${block === 1 ? "" : "s"} first`
      : weekShiftCounts && !weekShiftCounts[w.week] ? "Nothing rostered that week" : null;
    return { week: w.week, block, pub, why };
  });
  const label = (i: typeof info[number]) => `${i.pub ? "Re-publish" : "Publish"} week of ${format(new Date(`${i.week}T00:00:00`), "d MMM")}`;

  if (!canPublish) {
    const p = info[0]?.pub;
    return p ? <span className="text-xs text-muted-foreground">Published {format(new Date(p.published_at), "d MMM, h:mm a")}</span> : null;
  }
  if (info.length === 1) {
    const i = info[0];
    return (
      <span className="inline-flex items-center gap-2">
        {i.pub && <span className="hidden text-xs text-muted-foreground xl:inline">Published {format(new Date(i.pub.published_at), "d MMM, h:mm a")}</span>}
        <span title={i.why ?? "Notify every rostered worker of this week's roster"} className="inline-flex">
          <Button size="sm" variant="outline" disabled={!!i.why || busy !== null} onClick={() => publish(i.week)}>{i.pub ? "Re-publish" : "Publish week"}</Button>
        </span>
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="sm" variant="outline" disabled={busy !== null}>Publish<ChevronDown className="ml-1 h-3 w-3" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Publish a week</DropdownMenuLabel>
        {info.map((i) => (
          <DropdownMenuItem key={i.week} disabled={!!i.why} onSelect={() => publish(i.week)}>
            {label(i)}{i.why ? ` — ${i.why}` : i.pub ? ` (published ${format(new Date(i.pub.published_at), "d MMM")})` : ""}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
