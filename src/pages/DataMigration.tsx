import { useState, useRef, useCallback, useMemo } from "react";
import Papa from "papaparse";
import {
  Upload,
  FileSpreadsheet,
  AlertTriangle,
  CheckCircle,
  Download,
  Loader2,
  ArrowRight,
  X,
  Wrench,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { insertMutation } from "@/lib/migrate-mutation";
import { checkPayrollId } from "@/lib/payroll-id";
import { supabase } from "@/integrations/supabase/client";
import {
  downloadSample,
  formatError,
  friendlyDbError,
  validateField,
} from "@/lib/migration-samples";
import { ModuleHeader } from "@/components/ModuleHeader";
import { ShiftsImport } from "@/components/data-migration/ShiftsImport";
import { addImportedInvoiceLine, applyImportedInvoiceStatus, ensureImportedInvoiceLine, importedPaidAt } from "@/lib/invoice-import";

type EntityType = "clients" | "workers" | "shifts" | "invoices";
type DuplicateAction = "skip" | "update";

interface ColumnMapping {
  csvColumn: string;
  dbColumn: string;
}

interface PreviewRow {
  rowIndex: number;
  data: Record<string, string>;
  errors: string[];
  duplicate: { id: string; matchType: "natural" | "external" } | null;
  resolvedClientId?: string | null;
}

const ENTITY_SCHEMAS: Record<EntityType, { label: string; requiredFields: string[]; optionalFields: string[]; dbTable: string }> = {
  clients: {
    label: "Clients / Participants",
    requiredFields: ["name"],
    optionalFields: ["email", "phone", "address", "ndis_number", "plan_manager_name", "status", "external_id"],
    dbTable: "clients",
  },
  workers: {
    label: "Workers / Employees",
    requiredFields: ["full_name"],
    optionalFields: ["email", "phone", "department", "external_id"],
    dbTable: "employees",
  },
  shifts: {
    label: "Shifts",
    requiredFields: ["client_name", "worker_name", "shift_date", "start_time", "end_time"],
    optionalFields: ["status", "notes"],
    dbTable: "client_shifts",
  },
  invoices: {
    label: "Invoices",
    requiredFields: ["invoice_number", "total"],
    optionalFields: ["client_name", "due_date", "status", "notes", "external_id"],
    dbTable: "invoices",
  },
};

// Maps the UI entity to the DB entity name used by the duplicate-detection RPC.
const RPC_ENTITY: Record<Exclude<EntityType, "shifts">, "clients" | "employees" | "invoices"> = {
  clients: "clients",
  workers: "employees",
  invoices: "invoices",
};

export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const parsed = Papa.parse<string[]>(text, {
    skipEmptyLines: "greedy",
    delimiter: "",
    transform: (value) => value.trim(),
  });

  if (parsed.errors.length > 0) {
    console.warn("CSV parse warnings:", parsed.errors);
  }

  const allRows = (parsed.data as string[][]).filter(
    (row) => Array.isArray(row) && row.some((cell) => cell !== "")
  );

  if (allRows.length === 0) return { headers: [], rows: [] };

  const [headerRow, ...dataRows] = allRows;
  const headers = headerRow.map((header) => header.trim().replace(/^\uFEFF/, ""));
  const rows = dataRows.map((values) => {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      record[header] = values[index] ?? "";
    });
    return record;
  });

  return { headers, rows };
}

// Batch RPC calls so we don't fire 10k requests at once.
async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size);
    const results = await Promise.all(batch.map(fn));
    out.push(...results);
  }
  return out;
}

export default function DataMigration() {
  const { tenant, user } = useAuth();
  const [entityType, setEntityType] = useState<EntityType>("clients");
  const [csvData, setCsvData] = useState<{ headers: string[]; rows: Record<string, string>[] } | null>(null);
  const [mappings, setMappings] = useState<ColumnMapping[]>([]);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [building, setBuilding] = useState(false);
  const [duplicateAction, setDuplicateAction] = useState<DuplicateAction>("skip");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    successful: number;
    updated: number;
    skipped: number;
    failed: number;
    errors: { row: number; reason: string }[];
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const schema = ENTITY_SCHEMAS[entityType];
  const allDbFields = useMemo(
    () => [...schema.requiredFields, ...schema.optionalFields],
    [schema]
  );

  const reset = useCallback(() => {
    setCsvData(null);
    setMappings([]);
    setPreview(null);
    setPreviewProgress(0);
    setImportResult(null);
    setDuplicateAction("skip");
    if (fileRef.current) fileRef.current.value = "";
  }, []);

  const handleFileUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const parsed = parseCsv(text);
      if (parsed.headers.length === 0) {
        toast.error("Could not parse CSV");
        return;
      }

      setCsvData(parsed);
      setImportResult(null);
      setPreview(null);

      const autoMappings: ColumnMapping[] = [];
      parsed.headers.forEach((header) => {
        const normalized = header.toLowerCase().replace(/[^a-z0-9]/g, "_");
        const match = allDbFields.find((field) => {
          const normalizedField = field.toLowerCase().replace(/[^a-z0-9]/g, "_");
          return normalizedField === normalized || normalized.includes(normalizedField) || normalizedField.includes(normalized);
        });
        if (match) autoMappings.push({ csvColumn: header, dbColumn: match });
      });
      setMappings(autoMappings);
    };
    reader.readAsText(file);
  }, [allDbFields]);

  const updateMapping = (csvCol: string, dbCol: string) => {
    setMappings((prev) => {
      const existing = prev.find((m) => m.csvColumn === csvCol);
      if (dbCol === "__unmapped__") return prev.filter((m) => m.csvColumn !== csvCol);
      if (existing) return prev.map((m) => m.csvColumn === csvCol ? { ...m, dbColumn: dbCol } : m);
      return [...prev, { csvColumn: csvCol, dbColumn: dbCol }];
    });
  };

  const buildPreview = async () => {
    if (!csvData || !tenant || entityType === "shifts") return;
    setBuilding(true);
    setPreviewProgress(0);

    // 1. Map + validate ALL rows
    const rows: PreviewRow[] = csvData.rows.map((row, idx) => {
      const mapped: Record<string, string> = {};
      mappings.forEach((m) => { mapped[m.dbColumn] = row[m.csvColumn] || ""; });
      const errors: string[] = [];
      schema.requiredFields.forEach((f) => {
        if (!mapped[f]?.trim()) errors.push(formatError(f, "required"));
      });
      Object.entries(mapped).forEach(([k, v]) => {
        const err = validateField(k, v);
        if (err) errors.push(err);
      });
      // A worker's payroll ID gets the worker profile's check (the payroll export refuses the same values).
      if (entityType === "workers" && "external_id" in mapped) {
        const pid = checkPayrollId(mapped.external_id);
        if (pid.error) errors.push(`Payroll ID (external_id): ${pid.error}`);
        mapped.external_id = pid.value ?? "";
      }
      return { rowIndex: idx + 2, data: mapped, errors, duplicate: null };
    });

    // 2. Duplicate detection (batched, only for valid rows)
    const rpcEntity = RPC_ENTITY[entityType];
    const validRows = rows.filter((r) => r.errors.length === 0);
    let processed = 0;
    await inBatches(validRows, 50, async (row) => {
      const { data, error } = await supabase.rpc("migration_find_duplicate", {
        _tenant_id: tenant.id,
        _entity: rpcEntity,
        _candidate: row.data,
      });
      if (!error && data && data.length > 0) {
        row.duplicate = {
          id: data[0].match_id,
          matchType: data[0].match_type as "natural" | "external",
        };
      }
      processed++;
      setPreviewProgress(Math.round((processed / Math.max(validRows.length, 1)) * 100));
    });

    // 3. FK resolution for invoices (client_name -> client_id)
    if (entityType === "invoices") {
      await inBatches(rows.filter((r) => r.errors.length === 0 && r.data.client_name), 50, async (row) => {
        const { data, error } = await supabase.rpc("migration_resolve_client", {
          _tenant_id: tenant.id,
          _client_name: row.data.client_name,
        });
        if (error || !data || data.length === 0) {
          row.errors.push(`Client "${row.data.client_name}" not found — create it first or fix the name.`);
          return;
        }
        const { client_id, match_count } = data[0];
        if (match_count === 0) {
          row.errors.push(`Client "${row.data.client_name}" not found — create it first or fix the name.`);
        } else if (match_count > 1) {
          row.errors.push(`Multiple clients named "${row.data.client_name}" — please rename them or use a unique identifier.`);
        } else {
          row.resolvedClientId = client_id;
        }
      });
    }

    setPreview(rows);
    setBuilding(false);
  };

  const handleImport = async () => {
    // Shifts have their own importer (ShiftsImport → migration_import_shifts).
    if (!tenant || !user || !preview || entityType === "shifts") return;

    setImporting(true);
    let successful = 0;
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    const errors: { row: number; reason: string }[] = [];

    const rpcEntity = RPC_ENTITY[entityType];

    for (const row of preview) {
      if (row.errors.length > 0) {
        failed++;
        errors.push({ row: row.rowIndex, reason: row.errors.join("; ") });
        continue;
      }
      if (row.duplicate && duplicateAction === "skip") {
        skipped++;
        continue;
      }

      try {
        const record: Record<string, unknown> = {};
        let importedStatus = "draft";
        Object.entries(row.data).forEach(([k, v]) => {
          if (!v) return;
          if (entityType === "invoices" && k === "client_name") return;
          record[k] = entityType === "invoices" && k === "total" ? parseFloat(v) || 0 : v;
        });

        if (entityType === "clients") {
          record.status = record.status || "active";
        } else if (entityType === "workers") {
          record.is_active = true;
          record.department = record.department || "Care";
        } else if (entityType === "invoices") {
          record.subtotal = record.total || 0;
          record.tax_amount = 0;
          // Created as a draft; a sent or paid status is applied after (issued, then a recorded payment).
          importedStatus = String(record.status || "draft");
          delete record.status;
          if (row.resolvedClientId) record.client_id = row.resolvedClientId;
        }

        // An existing invoice keeps its status and its amounts (its lines decide them; an issued one's are
        // fixed), so only its other details are updated; a manual draft still without a line gets the file's.
        let invoiceId: string | undefined;
        if (row.duplicate && duplicateAction === "update") {
          const fileTotal = Number(record.total) || 0;
          if (entityType === "invoices") { delete record.subtotal; delete record.tax_amount; delete record.total; }
          const { error } = await supabase
            .from(rpcEntity)
            .update(record)
            .eq("id", row.duplicate.id)
            .eq("tenant_id", tenant.id);
          if (error) throw error;
          invoiceId = row.duplicate.id;
          updated++;
          // An earlier run may have stopped before the invoice got its line: a draft needs one to be issued.
          if (entityType === "invoices") {
            const lineNote = await ensureImportedInvoiceLine(tenant.id, invoiceId, fileTotal);
            if (lineNote) errors.push({ row: row.rowIndex, reason: `Invoice ${String(record.invoice_number ?? "")}: ${lineNote}` });
          }
        } else {
          record.tenant_id = tenant.id;
          if (entityType === "invoices") { record.status = "draft"; record.source_type = "manual"; }
          const created = await insertMutation<{ id: string }>(rpcEntity, record, { select: "id", single: true });
          invoiceId = created?.id;
          if (entityType === "invoices" && invoiceId) await addImportedInvoiceLine(tenant.id, invoiceId, Number(record.total) || 0, 0);
          successful++;
        }
        if (entityType === "invoices" && importedStatus !== "draft" && invoiceId) {
          const note = await applyImportedInvoiceStatus(invoiceId, importedStatus, importedPaidAt(record));
          if (note) errors.push({ row: row.rowIndex, reason: `Invoice ${String(record.invoice_number ?? "")} ${note}` });
        }
      } catch (e) {
        failed++;
        errors.push({ row: row.rowIndex, reason: friendlyDbError(e) });
      }
    }

    logAuditAction(tenant.id, user.id, "data_import", entityType, undefined, null, {
      entity_type: entityType,
      total: preview.length,
      successful,
      updated,
      skipped,
      failed,
      duplicate_action: duplicateAction,
    });

    setImportResult({ successful, updated, skipped, failed, errors });
    setImporting(false);
    if (successful > 0) toast.success(`Imported ${successful} new ${schema.label}`);
    if (updated > 0) toast.success(`Updated ${updated} existing records`);
    if (failed > 0) toast.warning(`${failed} rows failed`);
  };

  const downloadErrors = () => {
    if (!importResult?.errors.length) return;
    const csv = "Row,Reason\n" + importResult.errors.map((e) => `${e.row},"${e.reason.replace(/"/g, '""')}"`).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `import-errors-${entityType}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const summary = useMemo(() => {
    if (!preview) return null;
    const errorCount = preview.filter((r) => r.errors.length > 0).length;
    const duplicateCount = preview.filter((r) => r.duplicate && r.errors.length === 0).length;
    const newCount = preview.length - errorCount - duplicateCount;
    return { errorCount, duplicateCount, newCount, total: preview.length };
  }, [preview]);

  return (
    <div className="space-y-6">
      <ModuleHeader moduleId="data-migration" title="Data Migration" description="Import clients, workers, shifts, and invoices from CSV files" />

      <Alert>
        <Wrench className="h-4 w-4" />
        <AlertTitle>Beta importer — please verify after import</AlertTitle>
        <AlertDescription>
          <p>The bulk importer is in beta. A few things to know before you upload:</p>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>Validate your data after import — open a few records to confirm fields landed correctly.</li>
            <li>Re-uploads now detect existing records — you&apos;ll be asked whether to skip or update them in the preview step.</li>
            <li>Shifts are checked row by row on the server (clients, workers, overlaps, screening) and imported all together or not at all.</li>
            <li>
              Need help with a complex migration? Email{" "}
              <a href="mailto:hello@prtcas.com.au" className="underline underline-offset-2">
                hello@prtcas.com.au
              </a>{" "}
              and we&apos;ll do it for you within 24 hours.
            </li>
          </ul>
        </AlertDescription>
      </Alert>

      <Tabs
        value={entityType}
        onValueChange={(value) => {
          setEntityType(value as EntityType);
          reset();
        }}
      >
        <TabsList>
          {Object.entries(ENTITY_SCHEMAS).map(([key, val]) => (
            <TabsTrigger key={key} value={key}>{val.label}</TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="shifts" className="mt-4">
          <ShiftsImport parseCsv={parseCsv} />
        </TabsContent>

        {entityType !== "shifts" ? (
          <TabsContent value={entityType} className="space-y-4 mt-4">
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => downloadSample(entityType)}>
                <Download className="mr-2 h-4 w-4" /> Download sample CSV
              </Button>
            </div>

            {!csvData && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Upload CSV</CardTitle>
                  <CardDescription>Select a CSV file containing your {schema.label.toLowerCase()} data</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="rounded-lg border-2 border-dashed p-8 text-center">
                    <FileSpreadsheet className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
                    <p className="mb-3 text-sm text-muted-foreground">
                      Required fields: <span className="font-medium text-foreground">{schema.requiredFields.join(", ")}</span>
                    </p>
                    <p className="mb-4 text-xs text-muted-foreground">
                      Optional: {schema.optionalFields.join(", ")}
                    </p>
                    <input ref={fileRef} type="file" accept=".csv" onChange={handleFileUpload} className="hidden" />
                    <Button onClick={() => fileRef.current?.click()}>
                      <Upload className="mr-2 h-4 w-4" /> Select CSV File
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {csvData && !preview && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between text-base">
                    Column Mapping
                    <Button variant="ghost" size="sm" onClick={reset}><X className="h-4 w-4" /></Button>
                  </CardTitle>
                  <CardDescription>{csvData.rows.length} rows detected. Map CSV columns to database fields.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>CSV Column</TableHead>
                        <TableHead>Sample Data</TableHead>
                        <TableHead>Maps To</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {csvData.headers.map((h) => (
                        <TableRow key={h}>
                          <TableCell className="font-medium">{h}</TableCell>
                          <TableCell className="max-w-[150px] truncate text-xs text-muted-foreground">
                            {csvData.rows[0]?.[h] || "—"}
                          </TableCell>
                          <TableCell>
                            <Select
                              value={mappings.find((m) => m.csvColumn === h)?.dbColumn || "__unmapped__"}
                              onValueChange={(v) => updateMapping(h, v)}
                            >
                              <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="__unmapped__">— Skip —</SelectItem>
                                {allDbFields.map((f) => (
                                  <SelectItem key={f} value={f}>
                                    {f} {schema.requiredFields.includes(f) ? "*" : ""}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {building && (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground">Checking for duplicates… {previewProgress}%</p>
                      <Progress value={previewProgress} />
                    </div>
                  )}
                  <div className="flex justify-end">
                    <Button onClick={buildPreview} disabled={building}>
                      {building ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-2 h-4 w-4" />}
                      Validate &amp; preview
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {preview && summary && !importResult && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Import preview</CardTitle>
                  <CardDescription>Review what will happen before committing.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <div className="rounded-md border p-3">
                      <div className="text-2xl font-semibold text-success">{summary.newCount}</div>
                      <div className="text-xs text-muted-foreground">New records</div>
                    </div>
                    <div className="rounded-md border p-3">
                      <div className="text-2xl font-semibold">{summary.duplicateCount}</div>
                      <div className="text-xs text-muted-foreground">Already exist</div>
                    </div>
                    <div className="rounded-md border p-3">
                      <div className="text-2xl font-semibold text-destructive">{summary.errorCount}</div>
                      <div className="text-xs text-muted-foreground">Have errors</div>
                    </div>
                    <div className="rounded-md border p-3">
                      <div className="text-2xl font-semibold">{summary.total}</div>
                      <div className="text-xs text-muted-foreground">Total rows</div>
                    </div>
                  </div>

                  {summary.duplicateCount > 0 && (
                    <Alert>
                      <AlertTitle>What should we do with the {summary.duplicateCount} existing records?</AlertTitle>
                      <AlertDescription>
                        <RadioGroup
                          value={duplicateAction}
                          onValueChange={(v) => setDuplicateAction(v as DuplicateAction)}
                          className="mt-3 space-y-2"
                        >
                          <div className="flex items-start gap-2">
                            <RadioGroupItem value="skip" id="skip" className="mt-1" />
                            <Label htmlFor="skip" className="font-normal">
                              <span className="font-medium">Skip duplicates</span>
                              <p className="text-xs text-muted-foreground">Only create new records. Existing ones won&apos;t be touched.</p>
                            </Label>
                          </div>
                          <div className="flex items-start gap-2">
                            <RadioGroupItem value="update" id="update" className="mt-1" />
                            <Label htmlFor="update" className="font-normal">
                              <span className="font-medium">Update existing records</span>
                              <p className="text-xs text-muted-foreground">Overwrite fields with values from the CSV. Fields not in the CSV stay as they are.</p>
                            </Label>
                          </div>
                        </RadioGroup>
                      </AlertDescription>
                    </Alert>
                  )}

                  <div className="max-h-[300px] overflow-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-[60px]">Row</TableHead>
                          <TableHead className="w-[80px]">Status</TableHead>
                          {schema.requiredFields.map((f) => <TableHead key={f}>{f}</TableHead>)}
                          <TableHead>Notes</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {preview.slice(0, 20).map((row) => (
                          <TableRow key={row.rowIndex}>
                            <TableCell>{row.rowIndex}</TableCell>
                            <TableCell>
                              {row.errors.length > 0 ? (
                                <Badge variant="destructive" className="text-xs">Error</Badge>
                              ) : row.duplicate ? (
                                <Badge variant="secondary" className="text-xs">
                                  Exists ({row.duplicate.matchType})
                                </Badge>
                              ) : (
                                <Badge variant="default" className="text-xs">New</Badge>
                              )}
                            </TableCell>
                            {schema.requiredFields.map((f) => (
                              <TableCell key={f} className="max-w-[120px] truncate text-sm">{row.data[f] || "—"}</TableCell>
                            ))}
                            <TableCell className="text-xs text-destructive">{row.errors.join("; ")}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    {preview.length > 20 && (
                      <p className="mt-2 text-xs text-muted-foreground">Showing first 20 of {preview.length} rows. All rows were validated.</p>
                    )}
                  </div>

                  <div className="flex justify-between">
                    <Button variant="outline" onClick={() => setPreview(null)}>Back to mapping</Button>
                    <Button onClick={handleImport} disabled={importing}>
                      {importing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                      Import
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {importResult && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Import complete</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1 text-sm">
                    <p className="flex items-center gap-2"><CheckCircle className="h-4 w-4 text-success" /> {importResult.successful} new records added</p>
                    {importResult.updated > 0 && <p>{importResult.updated} existing records updated</p>}
                    {importResult.skipped > 0 && <p>{importResult.skipped} duplicates skipped</p>}
                    {importResult.failed > 0 && (
                      <p className="flex items-center gap-2 text-destructive">
                        <AlertTriangle className="h-4 w-4" /> {importResult.failed} rows failed — download error report below
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {importResult.errors.length > 0 && (
                      <Button variant="outline" size="sm" onClick={downloadErrors}>
                        <Download className="mr-2 h-4 w-4" /> Download Error Report
                      </Button>
                    )}
                    <Button size="sm" onClick={reset}>Import More</Button>
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
