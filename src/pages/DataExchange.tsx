import { useState, useRef } from "react";
import { Link } from "react-router-dom";
import { AIDataAssistants } from "@/components/admin/AIDataAssistants";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { EXCHANGE_MODULES, type ExchangeModule, type ExportFormat, exportData, triggerDownload, parseImportFile, importData } from "@/lib/data-exchange";
import { EXPORT_MAX_ROWS } from "@/lib/paged-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, Upload, FileSpreadsheet, FileJson, FileCode, FileText, Loader2, CheckCircle2, AlertTriangle, ArrowRightLeft } from "lucide-react";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";

const FORMAT_OPTIONS: { value: ExportFormat; label: string; icon: typeof FileText }[] = [
  { value: "csv", label: "CSV", icon: FileText },
  { value: "xlsx", label: "Excel (.xls)", icon: FileSpreadsheet },
  { value: "json", label: "JSON", icon: FileJson },
  { value: "xml", label: "XML", icon: FileCode },
];

export default function DataExchange() {
  const { tenant, roles } = useAuth();
  const { isModuleEnabled } = useTenantModules();
  const [selectedModule, setSelectedModule] = useState<string>(EXCHANGE_MODULES[0].id);
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  // Parsed rows live in state, not on `window` — the import button's enabled state has to react
  // to them (QA 2026-09-24: the global left the button's reason invisible and stale).
  const [importRecords, setImportRecords] = useState<Record<string, unknown>[]>([]);
  const [importPreview, setImportPreview] = useState<Record<string, unknown>[] | null>(null);
  const [importResult, setImportResult] = useState<{ inserted: number; errors: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const mod = EXCHANGE_MODULES.find((m) => m.id === selectedModule)!;

  // "Start Migration" (inside the AI assistants above) opens /data-migration — an Enterprise
  // add-on gated to company/platform admins. Say so here rather than letting the click bounce
  // off a route guard.
  const isAdmin = roles.includes("company_admin") || roles.includes("platform_admin");
  const migrationLocked = !isAdmin || !isModuleEnabled("data-migration");
  const migrationLockReason = !isAdmin
    ? "it is limited to company administrators"
    : "the Data Migration add-on isn't switched on for your organisation";

  const handleExport = async () => {
    if (!tenant?.id) {
      toast.error("No organisation loaded", { description: "Reload the page or sign in again before exporting." });
      return;
    }
    setExporting(true);
    try {
      const { content, filename, mimeType, rows, truncated } = await exportData(mod, tenant.id, format);
      triggerDownload(content, filename, mimeType);
      if (truncated) {
        toast.warning(`Exported the first ${rows.toLocaleString("en-AU")} ${mod.label} records`, {
          description: `One export holds at most ${EXPORT_MAX_ROWS.toLocaleString("en-AU")} records. Ask us for a full copy of your data if you need more.`,
        });
      } else {
        toast.success(`Exported ${rows.toLocaleString("en-AU")} ${mod.label} records as ${format.toUpperCase()}`);
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setExporting(false);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportResult(null);

    const ext = file.name.split(".").pop()?.toLowerCase();
    let detectedFormat: ExportFormat = "csv";
    if (ext === "json") detectedFormat = "json";
    else if (ext === "xml") detectedFormat = "xml";
    else if (ext === "xlsx" || ext === "xls") detectedFormat = "xlsx";

    try {
      const text = await file.text();
      const records = parseImportFile(text, detectedFormat);
      setImportRecords(records);
      setImportPreview(records.slice(0, 10));
      setFormat(detectedFormat);
      toast.info(`Parsed ${records.length} records from ${file.name}. Review preview then confirm import.`);
    } catch (err: any) {
      toast.error(`Parse error: ${err.message}`);
      setImportRecords([]);
      setImportPreview(null);
    }

    if (fileRef.current) fileRef.current.value = "";
  };

  const handleImport = async () => {
    if (!tenant?.id) {
      toast.error("No organisation loaded", { description: "Reload the page or sign in again before importing." });
      return;
    }
    if (importRecords.length === 0) {
      toast.error("Nothing to import", { description: "Choose a file first — its rows are previewed before anything is written." });
      return;
    }

    setImporting(true);
    try {
      const result = await importData(mod, tenant.id, importRecords);
      setImportResult(result);
      if (result.errors.length === 0) {
        toast.success(`Successfully imported ${result.inserted} records into ${mod.label}`);
      } else {
        toast.warning(`Imported ${result.inserted} records with ${result.errors.length} errors`);
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setImporting(false);
      setImportRecords([]);
      setImportPreview(null);
    }
  };

  const previewColumns = importPreview?.length ? Object.keys(importPreview[0]) : [];

  return (
    <div className="space-y-6">
      <ModuleHeader
        icon={ArrowRightLeft}
        title="Data Exchange"
        description="Import and export data in CSV, Excel, JSON, or XML — compatible with any ERP system"
      />

      {/* AI Data Assistants */}
      <AIDataAssistants />

      {migrationLocked && (
        <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong className="text-foreground">Guided migration is locked.</strong>{" "}
            “Start Migration” (Migration tab above) opens the Data Migration module, but {migrationLockReason}.
            {isAdmin && (
              <> Switch it on in the <Link to="/app-store" className="underline underline-offset-2">App Store</Link>, or check your plan under{" "}
                <Link to="/settings/subscription" className="underline underline-offset-2">Settings → Subscription</Link>.</>
            )}{" "}
            The import and export below work without it.
          </span>
        </div>
      )}

      {/* Module & Format Selection */}
      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Module</label>
          <Select value={selectedModule} onValueChange={setSelectedModule}>
            <SelectTrigger className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXCHANGE_MODULES.map((m) => (
                <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Format</label>
          <Select value={format} onValueChange={(v) => setFormat(v as ExportFormat)}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FORMAT_OPTIONS.map((f) => (
                <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Tabs defaultValue="export" className="space-y-4">
        <TabsList>
          <TabsTrigger value="export" className="gap-1.5"><Download className="h-4 w-4" /> Export</TabsTrigger>
          <TabsTrigger value="import" className="gap-1.5"><Upload className="h-4 w-4" /> Import</TabsTrigger>
        </TabsList>

        <TabsContent value="export">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Export {mod.label}</CardTitle>
              <CardDescription>
                Download all {mod.label.toLowerCase()} records as {format.toUpperCase()}.
                Compatible with SAP, Oracle, Xero, MYOB, QuickBooks, Odoo, and any ERP that accepts {format.toUpperCase()} imports.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="text-sm font-medium mb-2">Columns included:</p>
                <div className="flex flex-wrap gap-1.5">
                  {mod.columns.map((c) => (
                    <Badge key={c} variant="secondary" className="text-xs">{c}</Badge>
                  ))}
                </div>
              </div>
              <span title={!tenant ? "Still loading your organisation — try again in a moment." : `Download every ${mod.label.toLowerCase()} record as ${format.toUpperCase()}`} className="inline-flex">
                <Button onClick={handleExport} disabled={exporting || !tenant}>
                  {exporting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Download className="h-4 w-4 mr-2" />}
                  Export {format.toUpperCase()}
                </Button>
              </span>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="import">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Import into {mod.label}</CardTitle>
              <CardDescription>
                Upload a CSV, JSON, XML, or Excel file exported from another ERP.
                Column headers must match: {mod.columns.slice(0, 5).join(", ")}{mod.columns.length > 5 ? "…" : ""}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center gap-3">
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,.json,.xml,.xls,.xlsx,.tsv"
                  className="hidden"
                  onChange={handleFileSelect}
                />
                <Button variant="outline" onClick={() => fileRef.current?.click()}>
                  <Upload className="h-4 w-4 mr-2" /> Select File
                </Button>
                {importPreview ? (
                  <Badge variant="secondary">{importRecords.length} records parsed</Badge>
                ) : (
                  <span className="text-xs text-muted-foreground">No file chosen yet — nothing is written until you confirm.</span>
                )}
              </div>

              {/* Preview Table */}
              {importPreview && importPreview.length > 0 && (
                <div className="border rounded-md overflow-auto max-h-64">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {previewColumns.map((c) => (
                          <TableHead key={c} className="text-xs whitespace-nowrap">{c}</TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {importPreview.map((row, i) => (
                        <TableRow key={i}>
                          {previewColumns.map((c) => (
                            <TableCell key={c} className="text-xs truncate max-w-[200px]">
                              {String(row[c] ?? "")}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {importRecords.length > 10 && (
                    <p className="text-xs text-muted-foreground p-2">
                      Showing 10 of {importRecords.length} records
                    </p>
                  )}
                </div>
              )}

              {/* Always rendered: a button that only appears once a file is chosen leaves the user
                  hunting for the step. Disabled + a reason is clearer than a hidden control. */}
              <div className="space-y-1.5">
                <span
                  title={importRecords.length === 0
                    ? "Choose a file first — Select File above parses it and previews the rows."
                    : `Write ${importRecords.length} record${importRecords.length === 1 ? "" : "s"} into ${mod.label}`}
                  className="inline-flex"
                >
                  <Button onClick={handleImport} disabled={importing || importRecords.length === 0}>
                    {importing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Upload className="h-4 w-4 mr-2" />}
                    Confirm Import
                  </Button>
                </span>
                {importRecords.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    Select a file above to preview its rows before importing.
                  </p>
                )}
              </div>

              {/* Results */}
              {importResult && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center gap-2 text-sm">
                    <CheckCircle2 className="h-4 w-4 text-success" />
                    <span>{importResult.inserted} records imported successfully</span>
                  </div>
                  {importResult.errors.map((err, i) => (
                    <div key={i} className="flex items-start gap-2 text-sm text-destructive">
                      <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                      <span>{err}</span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
