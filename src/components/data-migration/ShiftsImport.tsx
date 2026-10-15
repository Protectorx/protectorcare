// Data Migration → Shifts (G15): upload → map columns → server dry run with per-row errors → commit
// (all rows in one transaction, or nothing).
import { useMemo, useRef, useState } from "react";
import { Upload, FileSpreadsheet, Loader2, ArrowRight, X, Download, CheckCircle, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { downloadSample } from "@/lib/migration-samples";
import {
  SHIFT_FIELDS, autoMapShiftColumns, missingRequired, shiftErrorsCsv, shiftImportError, toShiftImportRows,
  type ShiftField, type ShiftImportResult, type ShiftImportRow, type ShiftMapping,
} from "@/lib/shift-import";

type Parsed = { headers: string[]; rows: Record<string, string>[] };

async function runImport(rows: ShiftImportRow[], commit: boolean): Promise<ShiftImportResult> {
  const { data, error } = await dbRpc<ShiftImportResult>("migration_import_shifts", { _rows: rows, _commit: commit });
  if (error) throw new Error(shiftImportError(error.message));
  if (!data) throw new Error("The server returned no result.");
  return data;
}

export function ShiftsImport({ parseCsv }: { parseCsv: (text: string) => Parsed }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [csv, setCsv] = useState<Parsed | null>(null);
  const [mapping, setMapping] = useState<ShiftMapping>({});
  const [checking, setChecking] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [preview, setPreview] = useState<{ input: ShiftImportRow[]; result: ShiftImportResult } | null>(null);
  const [done, setDone] = useState<ShiftImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setCsv(null); setMapping({}); setPreview(null); setDone(null); setError(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const parsed = parseCsv(String(ev.target?.result ?? ""));
      if (parsed.headers.length === 0) { toast.error("Could not read that CSV"); return; }
      setCsv(parsed); setMapping(autoMapShiftColumns(parsed.headers)); setPreview(null); setDone(null); setError(null);
    };
    reader.onerror = () => toast.error("Could not read that file");
    reader.readAsText(file);
  };

  const missing = missingRequired(mapping);

  const check = async () => {
    if (!csv) return;
    setChecking(true); setError(null);
    try {
      const input = toShiftImportRows(csv.rows, mapping);
      setPreview({ input, result: await runImport(input, false) });
    } catch (e) {
      setError((e as Error).message);
    } finally { setChecking(false); }
  };

  const commit = async (onlyValid: boolean) => {
    if (!preview) return;
    const okRows = new Set(preview.result.rows.filter((r) => r.errors.length === 0).map((r) => r.row));
    const input = onlyValid ? preview.input.filter((r) => okRows.has(r.row)) : preview.input;
    setCommitting(true); setError(null);
    try {
      const result = await runImport(input, true);
      if (result.committed) {
        setDone(result); setPreview(null);
        toast.success(`Imported ${result.created} shift${result.created === 1 ? "" : "s"}`);
      } else {
        // Something changed since the preview (e.g. a shift was rostered meanwhile): nothing was written.
        setPreview({ input, result });
        toast.error("Nothing was imported — some rows no longer pass. Review the errors below.");
      }
    } catch (e) {
      setError((e as Error).message);
      toast.error("Nothing was imported");
    } finally { setCommitting(false); }
  };

  const downloadErrors = () => {
    if (!preview) return;
    const blob = new Blob([shiftErrorsCsv(preview.result.rows, preview.input)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "shift-import-errors.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const sample = useMemo(() => csv?.rows[0] ?? {}, [csv]);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={() => downloadSample("shifts")}><Download className="mr-2 h-4 w-4" /> Download sample CSV</Button>
      </div>

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Import not completed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!csv && !done && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Upload CSV</CardTitle>
            <CardDescription>Future rostered shifts (or cancelled ones). Clients and workers must already be in ProtectorCare.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-lg border-2 border-dashed p-8 text-center">
              <FileSpreadsheet className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
              <p className="mb-3 text-sm text-muted-foreground">Required: <span className="font-medium text-foreground">client, worker, date, start time, end time</span></p>
              <p className="mb-4 text-xs text-muted-foreground">Optional: status, programme, notes. Completed / past shifts can&apos;t be imported yet.</p>
              <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onFile} className="hidden" aria-label="Shifts CSV file" />
              <Button onClick={() => fileRef.current?.click()}><Upload className="mr-2 h-4 w-4" /> Select CSV File</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {csv && !preview && !done && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              Column mapping
              <Button variant="ghost" size="sm" onClick={reset} aria-label="Start again"><X className="h-4 w-4" /></Button>
            </CardTitle>
            <CardDescription>{csv.rows.length} rows detected. Match each field to a column in your file.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table>
              <TableHeader><TableRow><TableHead>Field</TableHead><TableHead>Column in your file</TableHead><TableHead>First row</TableHead></TableRow></TableHeader>
              <TableBody>
                {SHIFT_FIELDS.map((f) => (
                  <TableRow key={f.field}>
                    <TableCell>
                      <div className="font-medium">{f.label}{f.required ? " *" : ""}</div>
                      <div className="text-xs text-muted-foreground">{f.hint}</div>
                    </TableCell>
                    <TableCell>
                      <Select value={mapping[f.field] ?? "__none__"} onValueChange={(v) => setMapping((m) => ({ ...m, [f.field as ShiftField]: v === "__none__" ? undefined : v }))}>
                        <SelectTrigger className="w-[200px]" aria-label={`Column for ${f.label}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">— Not in file —</SelectItem>
                          {csv.headers.map((h) => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="max-w-[180px] truncate text-xs text-muted-foreground">{mapping[f.field] ? sample[mapping[f.field]!] || "—" : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {missing.length > 0 && <p className="text-xs text-destructive">Map the required fields: {missing.map((m) => SHIFT_FIELDS.find((f) => f.field === m)!.label).join(", ")}.</p>}
            <div className="flex justify-end">
              <Button onClick={check} disabled={checking || missing.length > 0}>
                {checking ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-2 h-4 w-4" />}
                Check every row
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {preview && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Dry run — nothing has been imported yet</CardTitle>
            <CardDescription>Every row was checked against your clients, workers, existing roster and screening rules.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-md border p-3"><div className="text-2xl font-semibold text-success">{preview.result.valid}</div><div className="text-xs text-muted-foreground">Ready to import</div></div>
              <div className="rounded-md border p-3"><div className="text-2xl font-semibold text-destructive">{preview.result.invalid}</div><div className="text-xs text-muted-foreground">Have errors</div></div>
              <div className="rounded-md border p-3"><div className="text-2xl font-semibold">{preview.result.total}</div><div className="text-xs text-muted-foreground">Total rows</div></div>
            </div>
            <div className="max-h-[360px] overflow-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead className="w-[60px]">Row</TableHead><TableHead>Status</TableHead><TableHead>Client</TableHead><TableHead>Worker</TableHead><TableHead>When</TableHead><TableHead>Errors</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {preview.result.rows.map((r) => {
                    const src = preview.input.find((x) => x.row === r.row);
                    return (
                      <TableRow key={r.row}>
                        <TableCell>{r.row}</TableCell>
                        <TableCell>{r.errors.length ? <Badge variant="destructive" className="text-xs">Error</Badge> : <Badge className="text-xs">Ready</Badge>}</TableCell>
                        <TableCell className="text-sm">{r.client_name ?? src?.client ?? "—"}</TableCell>
                        <TableCell className="text-sm">{r.worker_name ?? src?.worker ?? "—"}</TableCell>
                        <TableCell className="text-sm">{r.shift_date ?? src?.shift_date} {r.start_time ?? src?.start_time}–{r.end_time ?? src?.end_time}{r.status === "cancelled" ? " (cancelled)" : ""}</TableCell>
                        <TableCell className="text-xs text-destructive">{r.errors.join(" ")}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setPreview(null)}>Back to mapping</Button>
                {preview.result.invalid > 0 && <Button variant="outline" onClick={downloadErrors}><Download className="mr-2 h-4 w-4" />Error report</Button>}
              </div>
              {preview.result.invalid === 0 ? (
                <Button onClick={() => commit(false)} disabled={committing}>
                  {committing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}Import {preview.result.valid} shifts
                </Button>
              ) : preview.result.valid > 0 ? (
                <Button onClick={() => commit(true)} disabled={committing}>
                  {committing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}Import the {preview.result.valid} ready rows, skip {preview.result.invalid}
                </Button>
              ) : <p className="text-sm text-muted-foreground">Fix the errors in your file and upload it again.</p>}
            </div>
          </CardContent>
        </Card>
      )}

      {done && (
        <Card>
          <CardHeader><CardTitle className="text-base">Import complete</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <p className="flex items-center gap-2 text-sm"><CheckCircle className="h-4 w-4 text-success" /> {done.created} shifts added to the roster. The import is recorded in the audit log.</p>
            <Button size="sm" onClick={reset}>Import more</Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
