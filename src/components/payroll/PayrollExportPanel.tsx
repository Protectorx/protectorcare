import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertTriangle, Download, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { logAuditAction } from "@/lib/audit-log";
import {
  buildPayrollFile, categoriseWorker, defaultMapping, auDate, splitName, unitsText,
  PAY_CATEGORIES, PAY_CATEGORY_ORDER, PAYROLL_FORMATS, EH_COLUMNS,
  type PayCategory, type PayItemMapping, type PayrollFormat, type WorkerLines,
} from "@/lib/payroll-export";
import { loadPayrollExportData, type PayrollExportData } from "@/lib/payroll-export-data";

const FORMATS = Object.keys(PAYROLL_FORMATS) as PayrollFormat[];

/** The Monday-to-Sunday fortnight before the current week, as a default period. */
function lastFortnight(): { start: string; end: string } {
  const d = new Date();
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  const thisMonday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
  const start = new Date(thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - 14);
  const end = new Date(thisMonday.getFullYear(), thisMonday.getMonth(), thisMonday.getDate() - 1);
  const ymd = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  return { start: ymd(start), end: ymd(end) };
}

function download(filename: string, mime: string, content: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Payroll tab: export APPROVED weekly timesheets, split into SCHADS pay categories, as an import file
 * for Employment Hero Payroll or MYOB, or as an entry sheet for Xero (which has no timesheet import).
 * The organisation maps each category to its own pay item once; the mapping is saved in its settings.
 */
export default function PayrollExportPanel() {
  const { tenantId, user } = useAuth();
  const { settings, updateSettings, isLoading: settingsLoading, settingsError } = useTenantSettings();
  const initial = lastFortnight();
  const [periodStart, setPeriodStart] = useState(initial.start);
  const [periodEnd, setPeriodEnd] = useState(initial.end);
  const [format, setFormat] = useState<PayrollFormat>("employment_hero");
  const [data, setData] = useState<PayrollExportData | null>(null);
  const [loadedFor, setLoadedFor] = useState<{ start: string; end: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Partial<Record<PayrollFormat, PayItemMapping>>>({});

  const saved = settings.payroll_export_items ?? {};
  const mapping: PayItemMapping = edits[format] ?? saved[format] ?? defaultMapping(format);
  const info = PAYROLL_FORMATS[format];

  const split = useMemo(() => {
    if (!data) return null;
    const warnings: string[] = [];
    const rows: Array<WorkerLines & { workedHours: number; topUp: number }> = [];
    for (const w of data.workers) {
      const r = categoriseWorker(w, data.ctx);
      warnings.push(...r.warnings);
      rows.push({ worker: w, lines: r.lines, workedHours: r.workedHours, topUp: r.minEngagementTopUpHours });
    }
    return { rows, warnings };
  }, [data]);

  const usedCategories = useMemo(() => {
    const s = new Set<PayCategory>();
    for (const r of split?.rows ?? []) for (const l of r.lines) s.add(l.category);
    return PAY_CATEGORY_ORDER.filter((c) => s.has(c));
  }, [split]);
  const anyCasual = !!split?.rows.some((r) => r.worker.isCasual);

  // The sheet range must cover every line: a week can run past the period end, and a sleepover's
  // last night one day more.
  const allDates = (split?.rows ?? []).flatMap((r) => r.lines.map((l) => l.date)).sort();
  const filePeriod = loadedFor
    ? { start: allDates[0] && allDates[0] < loadedFor.start ? allDates[0] : loadedFor.start,
        end: allDates.length && allDates[allDates.length - 1] > loadedFor.end ? allDates[allDates.length - 1] : loadedFor.end }
    : null;
  const linesAfterPeriod = loadedFor ? allDates.filter((d) => d > loadedFor.end).length : 0;

  const built = useMemo(() => {
    if (!split || !filePeriod) return null;
    return buildPayrollFile(format, split.rows, mapping, filePeriod);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [split, format, mapping, filePeriod?.start, filePeriod?.end]);

  // Reasons there must be no file, beyond the file's own checks. The saved mapping must have loaded:
  // falling back to the defaults would put a casual's hours on the permanent pay item.
  const blockers: string[] = [];
  if (settingsLoading) blockers.push("Your saved pay items are still loading.");
  if (settingsError) blockers.push(`Your saved pay items could not be loaded (${(settingsError as Error).message}). Nothing can be exported until they load.`);
  const stale = !loadedFor || loading || loadedFor.start !== periodStart || loadedFor.end !== periodEnd;
  const file = built && {
    ...built,
    errors: [...blockers, ...built.errors],
    content: blockers.length || stale ? null : built.content,
  };

  const load = async () => {
    if (!tenantId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const d = await loadPayrollExportData(tenantId, periodStart, periodEnd);
      setData(d);
      setLoadedFor({ start: periodStart, end: periodEnd });
    } catch (e) {
      setData(null);
      setLoadedFor(null);
      setLoadError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const setItem = (c: PayCategory, key: "item" | "casualItem", value: string) => {
    const next: PayItemMapping = { ...mapping, [c]: { ...(mapping[c] ?? { item: "" }), [key]: value } };
    setEdits({ ...edits, [format]: next });
  };

  const saveMapping = () => {
    updateSettings.mutate(
      { payroll_export_items: { ...saved, [format]: mapping } },
      { onSuccess: () => { toast.success("Pay item mapping saved for your organisation."); setEdits({ ...edits, [format]: undefined }); } },
    );
  };

  const doDownload = () => {
    if (!file?.content || !loadedFor) return;
    download(file.filename, file.mime, file.content);
    logAuditAction(tenantId, user?.id, "exported", "payroll_export", undefined, null, {
      format, period_start: loadedFor.start, period_end: loadedFor.end,
      workers: file.workerCount, lines: file.lineCount, totals: file.totals,
    });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Export to your payroll system</CardTitle>
          <CardDescription>
            Approved weekly timesheets, split into SCHADS pay categories (ordinary, penalty, loading, overtime,
            allowances) as hours or allowance counts. Your payroll system applies its own rates to them.
            Only approved weeks are included; nothing in ProtectorCare changes when you export.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div>
              <Label htmlFor="pe-start">Weeks starting from</Label>
              <Input id="pe-start" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="pe-end">to</Label>
              <Input id="pe-end" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
            </div>
            <div>
              <Label>Payroll system</Label>
              <Select value={format} onValueChange={(v) => setFormat(v as PayrollFormat)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {FORMATS.map((f) => <SelectItem key={f} value={f}>{PAYROLL_FORMATS[f].label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Button onClick={load} disabled={loading || !tenantId}>
              {loading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null} Load approved timesheets
            </Button>
          </div>
          {loadError && <p className="text-sm text-destructive" role="alert">{loadError}</p>}
          <FormatNotes format={format} />
        </CardContent>
      </Card>

      {data && split && loadedFor && (
        <>
          <Notices data={data} warnings={split.warnings} linesAfterPeriod={linesAfterPeriod} periodEnd={loadedFor.end} />
          {stale && !loading && (
            <p className="text-sm text-destructive" role="alert">The period has changed since the timesheets were loaded. Load them again before downloading.</p>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">What will be exported</CardTitle>
              <CardDescription>
                {split.rows.length} worker{split.rows.length === 1 ? "" : "s"} with approved timesheets for weeks starting {auDate(loadedFor.start)} to {auDate(loadedFor.end)}.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Worker</TableHead>
                    <TableHead>{info.workerIdKind}</TableHead>
                    <TableHead className="text-right">Worked h</TableHead>
                    {usedCategories.map((c) => <TableHead key={c} className="text-right">{PAY_CATEGORIES[c].label}</TableHead>)}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {split.rows.map((r) => {
                    const name = format === "myob_business"
                      ? (() => { const n = splitName(r.worker.fullName); return `${n.last}, ${n.first}`; })()
                      : r.worker.fullName;
                    return (
                      <TableRow key={r.worker.employeeId}>
                        <TableCell>{name}{r.worker.isCasual && <Badge variant="outline" className="ml-2">casual</Badge>}</TableCell>
                        <TableCell>
                          {/* Set and changed on the worker's profile (P13); opens in a new tab so this export stays loaded. */}
                          {r.worker.payrollId?.trim() ? (
                            <Link to={`/hr/employees/${r.worker.employeeId}`} target="_blank" rel="noreferrer" className="underline"
                              aria-label={`${r.worker.payrollId.trim()}: change the payroll ID of ${r.worker.fullName}`}>{r.worker.payrollId.trim()}</Link>
                          ) : (
                            <Link to={`/hr/employees/${r.worker.employeeId}`} target="_blank" rel="noreferrer" className="text-destructive underline"
                              aria-label={`missing: set it (payroll ID of ${r.worker.fullName})`}>missing: set it</Link>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {unitsText(r.workedHours)}
                          {r.topUp > 0 && <span className="block text-xs text-muted-foreground">+{unitsText(r.topUp)} min. engagement</span>}
                        </TableCell>
                        {usedCategories.map((c) => {
                          const u = r.lines.filter((l) => l.category === c).reduce((s, l) => s + l.units, 0);
                          return <TableCell key={c} className="text-right">{u > 0 ? unitsText(u) : ""}</TableCell>;
                        })}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Pay items in {format === "employment_hero" ? "Employment Hero" : format === "myob_business" ? "MYOB" : "Xero"}</CardTitle>
              <CardDescription>
                Enter the {info.itemKind.toLowerCase()} for each category, exactly as it is set up in your payroll system.
                {anyCasual ? " Casual workers can use a separate pay item; leave it blank to use the same one." : ""}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead>Pays</TableHead>
                    <TableHead>{info.itemKind}</TableHead>
                    {anyCasual && <TableHead>For casual workers</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(usedCategories.length ? usedCategories : PAY_CATEGORY_ORDER).map((c) => (
                    <TableRow key={c}>
                      <TableCell className="font-medium">
                        {PAY_CATEGORIES[c].label}
                        {info.manualGroups.includes(PAY_CATEGORIES[c].group) && <Badge variant="outline" className="ml-2">enter in pay run</Badge>}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground max-w-xs">{PAY_CATEGORIES[c].paysAs}</TableCell>
                      <TableCell>
                        <Input aria-label={`${info.itemKind} for ${PAY_CATEGORIES[c].label}`} value={mapping[c]?.item ?? ""}
                          onChange={(e) => setItem(c, "item", e.target.value)} />
                      </TableCell>
                      {anyCasual && (
                        <TableCell>
                          <Input aria-label={`Casual ${info.itemKind} for ${PAY_CATEGORIES[c].label}`} value={mapping[c]?.casualItem ?? ""}
                            onChange={(e) => setItem(c, "casualItem", e.target.value)} />
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="p-3">
                <Button variant="outline" size="sm" onClick={saveMapping} disabled={updateSettings.isPending || !edits[format]}>
                  <Save className="h-4 w-4 mr-1" /> Save this mapping
                </Button>
              </div>
            </CardContent>
          </Card>

          {file && (
            <Card>
              <CardContent className="pt-6 space-y-3">
                {file.errors.length > 0 ? (
                  <div role="alert" className="space-y-1">
                    <p className="text-sm font-medium text-destructive flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> No file yet: fix these first.</p>
                    <ul className="list-disc pl-5 text-sm">{file.errors.map((e) => <li key={e}>{e}</li>)}</ul>
                  </div>
                ) : (
                  <p className="text-sm">{file.lineCount} line{file.lineCount === 1 ? "" : "s"} for {file.workerCount} worker{file.workerCount === 1 ? "" : "s"}.</p>
                )}
                {file.manualItems.length > 0 && (
                  <div>
                    <p className="text-sm font-medium">Not in the file: enter these allowances in the pay run.</p>
                    <ul className="list-disc pl-5 text-sm">
                      {file.manualItems.map((m, i) => <li key={i}>{m.workerName}: {m.item} x {unitsText(m.units)} ({auDate(m.date)})</li>)}
                    </ul>
                  </div>
                )}
                <Button onClick={doDownload} disabled={!file.content}>
                  <Download className="h-4 w-4 mr-1" /> Download {info.isImportFile ? "import file" : "entry sheet"} (.{info.extension})
                </Button>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function FormatNotes({ format }: { format: PayrollFormat }) {
  if (format === "employment_hero") {
    return (
      <div className="text-sm text-muted-foreground space-y-1">
        <p>In Employment Hero Payroll: Import Timesheets, custom file upload, date format Australian. The file has no heading row; assign the columns once, in this order, and save the mapping:</p>
        <ol className="list-decimal pl-5">{EH_COLUMNS.map((c) => <li key={c}>{c}</li>)}</ol>
        <p>Workers need their Employment Hero external ID as their payroll ID in ProtectorCare. Workers linked to an award rule set (Plus plan) have their timesheets re-interpreted by Employment Hero; export only workers who are not.</p>
      </div>
    );
  }
  if (format === "myob_business") {
    return (
      <div className="text-sm text-muted-foreground space-y-1">
        <p>In MYOB Business: Settings, Import and export data, Import, Timesheets. Payroll must use timesheets, and each worker's standard pay hours should be zero, or MYOB adds them on top.</p>
        <p>Workers are matched by surname; the Employee Card ID (the worker's payroll ID here) must be their MYOB employee number. MYOB imports hourly payroll categories only, so allowances are listed for you to enter in the pay run.</p>
      </div>
    );
  }
  return (
    <div className="text-sm text-muted-foreground space-y-1">
      <p className="flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> Xero Payroll (Australia) has no timesheet import file.</p>
      <p>This sheet is laid out like Xero's timesheet screen: one line per worker and earnings rate, with the hours for each day, to enter by hand. Allowances must be "Rate per Unit" earnings rates on the worker's pay template.</p>
    </div>
  );
}

function Notices({ data, warnings, linesAfterPeriod, periodEnd }: {
  data: PayrollExportData; warnings: string[]; linesAfterPeriod: number; periodEnd: string;
}) {
  const items: string[] = [];
  for (const m of data.mismatches) {
    items.push(`${m.employeeName}: the week of ${auDate(m.weekStart)} is NOT in the file. It was approved with ${unitsText(m.approvedHours)}h ` +
      `in ${m.approvedRecords} record(s), but its attendance now holds ${unitsText(m.foundHours)}h in ${m.foundRecords} ` +
      "(changed after approval, or approved at the rostered hours). Pay that week by hand, or have staff correct its attendance to match what was approved and export again.");
  }
  for (const h of data.heldClockTimes ?? []) {
    items.push(`${h.employeeName}: the week of ${auDate(h.weekStart)} is NOT in the file. ${h.records} of its attendance record(s) reached the server ` +
      "more than 10 minutes from the device's time, so their pay is held until a manager decides the times on the shift's \"Clock time differs\" alert. Export again after that.");
  }
  for (const w of data.splitWeeks) {
    items.push(`${w.employeeName}: the week of Monday ${auDate(w.weekOf)} also has ${unitsText(w.hoursElsewhere)}h on another timesheet, ` +
      "so the check for overtime over 38 hours in that week only sees this file's hours. Check that week's overtime by hand.");
  }
  for (const n of data.notApproved) items.push(`${n.employeeName}: the week of ${auDate(n.weekStart)} is ${n.status}, not approved, so it is not in the file.`);
  for (const x of data.excluded) items.push(`${x.employeeName}: left out (${x.reason}).`);
  items.push(...warnings);
  if (linesAfterPeriod > 0) items.push(`${linesAfterPeriod} line(s) fall after ${auDate(periodEnd)} (a week or a sleepover running past the period end). Check they fit your payroll system's pay period.`);
  for (const n of data.noTimesheet) items.push(`${n.employeeName}: ${n.records} attendance record(s), ${unitsText(n.hours)}h, in this period are on no timesheet, so they are not in the file.`);
  for (const c of data.notInFile.cancellationPay) items.push(`${c.employeeName}: ${unitsText(c.hours)}h cancelled-shift pay for ${auDate(c.shiftDate)} is owed and not in the file.`);
  for (const l of data.notInFile.leave) items.push(`${l.employeeName}: approved ${l.type} leave ${auDate(l.startDate)} to ${auDate(l.endDate)} is not in the file; record it in your payroll system.`);
  for (const t of data.notInFile.travel) items.push(`${t.employeeName}: ${t.km} km of travel claims are not in the file.`);
  if (!items.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Check before you import</CardTitle></CardHeader>
      <CardContent>
        <ul className="list-disc pl-5 text-sm space-y-1">{items.map((m, i) => <li key={i}>{m}</li>)}</ul>
      </CardContent>
    </Card>
  );
}
