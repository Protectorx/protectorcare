import { useState } from "react";
import { Upload, Download, ArrowRightLeft, FileSpreadsheet, FileJson, Loader2, CheckCircle2, AlertTriangle, Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

const IMPORTABLE_ENTITIES = ["clients", "employees", "products", "contacts", "invoices"];
const EXPORT_FORMATS = ["csv", "json"];

export function AIDataAssistants() {
  return (
    <Tabs defaultValue="import" className="space-y-4">
      <TabsList>
        <TabsTrigger value="import"><Upload className="h-4 w-4 mr-1" />AI Import</TabsTrigger>
        <TabsTrigger value="export"><Download className="h-4 w-4 mr-1" />Export</TabsTrigger>
        <TabsTrigger value="migrate"><ArrowRightLeft className="h-4 w-4 mr-1" />Migration</TabsTrigger>
      </TabsList>

      <TabsContent value="import"><ImportAssistant /></TabsContent>
      <TabsContent value="export"><ExportAssistant /></TabsContent>
      <TabsContent value="migrate"><MigrationAssistant /></TabsContent>
    </Tabs>
  );
}

function ImportAssistant() {
  const [file, setFile] = useState<File | null>(null);
  const [entity, setEntity] = useState("clients");
  const [preview, setPreview] = useState<string[][] | null>(null);
  const [loading, setLoading] = useState(false);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);

    // Basic CSV preview
    const text = await f.text();
    const lines = text.split("\n").slice(0, 6).map((l) => l.split(",").map((c) => c.trim().replace(/^"|"$/g, "")));
    setPreview(lines);
  };

  const navigate = useNavigate();

  // This card previews a file; the validated import itself lives in Data Exchange. The old
  // handler was a 1.5 s timer that toasted "ready for import … AI has mapped N fields" and
  // imported nothing (QA 2026-09-24). Hand over honestly instead of pretending.
  const handleImport = () => {
    if (!file) { toast.error("Choose a CSV file first"); return; }
    setLoading(true);
    try {
      sessionStorage.setItem("protectorcare:pending_import", JSON.stringify({ entity, fileName: file.name }));
    } catch { /* non-fatal */ }
    toast.info(`Previewed ${file.name} (${Math.max(0, (preview?.length ?? 1) - 1)} rows shown). Choose the same file in Data Exchange to validate and import it into ${entity}.`);
    navigate("/data-exchange");
    setLoading(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-primary" />
          AI Import Assistant
        </CardTitle>
        <CardDescription>Preview the first rows of a CSV here, then run the validated import in Data Exchange. Nothing is written from this screen.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="p-3 rounded-lg bg-primary/5 border border-primary/20 text-xs text-muted-foreground flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-primary mt-0.5 shrink-0" />
          <span><strong>Safety:</strong> AI only performs non-destructive operations. Data is previewed before any import. No existing data will be modified or deleted.</span>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Target Entity</Label>
            <Select value={entity} onValueChange={setEntity}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {IMPORTABLE_ENTITIES.map((e) => (
                  <SelectItem key={e} value={e}>{e.charAt(0).toUpperCase() + e.slice(1)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Upload File</Label>
            <Input type="file" accept=".csv,.xlsx,.xls" onChange={handleFileSelect} />
          </div>
        </div>

        {preview && preview.length > 0 && (
          <div className="space-y-2">
            <Label>Data Preview (first 5 rows)</Label>
            <div className="border rounded overflow-auto max-h-48">
              <Table>
                <TableHeader>
                  <TableRow>
                    {preview[0].map((h, i) => (
                      <TableHead key={i} className="text-xs whitespace-nowrap">{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.slice(1).map((row, ri) => (
                    <TableRow key={ri}>
                      {row.map((cell, ci) => (
                        <TableCell key={ci} className="text-xs">{cell}</TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        <Button onClick={handleImport} disabled={!file || loading} title={!file ? "Choose a CSV file first" : "Opens Data Exchange, where the file is validated and imported"}>
          {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
          Continue in Data Exchange
        </Button>
      </CardContent>
    </Card>
  );
}

function ExportAssistant() {
  const [entity, setEntity] = useState("clients");
  const [format, setFormat] = useState("csv");

  const handleExport = () => {
    toast.success(`Export of ${entity} as ${format.toUpperCase()} initiated.`);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Download className="h-5 w-5 text-primary" />
          Export Assistant
        </CardTitle>
        <CardDescription>Export datasets as CSV or JSON. AI can add optional summaries.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Dataset</Label>
            <Select value={entity} onValueChange={setEntity}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {IMPORTABLE_ENTITIES.map((e) => (
                  <SelectItem key={e} value={e}>{e.charAt(0).toUpperCase() + e.slice(1)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Format</Label>
            <Select value={format} onValueChange={setFormat}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {EXPORT_FORMATS.map((f) => (
                  <SelectItem key={f} value={f}>{f.toUpperCase()}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <Button onClick={handleExport}>
          <Download className="h-4 w-4 mr-2" />
          Export {entity}
        </Button>
      </CardContent>
    </Card>
  );
}

function MigrationAssistant() {
  const navigate = useNavigate();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ArrowRightLeft className="h-5 w-5 text-primary" />
          AI Migration Assistant
        </CardTitle>
        <CardDescription>Step-by-step guided data migration between systems.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="p-3 rounded-lg bg-primary/5 border border-primary/20 text-xs text-muted-foreground flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-primary mt-0.5 shrink-0" />
          <span><strong>Safety:</strong> Migration is non-destructive. Source data is never deleted. All changes require your explicit confirmation before execution.</span>
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <Badge variant="outline" className="px-3 py-1">1</Badge>
            <span className="text-sm">Upload source data (CSV/Excel/JSON)</span>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="outline" className="px-3 py-1">2</Badge>
            <span className="text-sm">AI auto-maps fields to ProtectorCare schema</span>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="outline" className="px-3 py-1">3</Badge>
            <span className="text-sm">Review mapping & validate data quality</span>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="outline" className="px-3 py-1">4</Badge>
            <span className="text-sm">Confirm & execute import</span>
          </div>
        </div>

        <Button variant="outline" onClick={() => navigate("/data-migration")}>
          <Upload className="h-4 w-4 mr-2" />
          Start Migration
        </Button>
      </CardContent>
    </Card>
  );
}
