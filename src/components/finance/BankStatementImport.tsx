import { useState, useRef } from "react";
import { Upload, FileSpreadsheet, Loader2, Check } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

interface ParsedRow {
  date: string;
  description: string;
  amount: number;
  reference: string;
  raw: Record<string, string>;
}

interface ColumnMapping {
  date: string;
  description: string;
  debit: string;
  credit: string;
  reference: string;
}

export default function BankStatementImport() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<"idle" | "map" | "preview">("idle");
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [csvRows, setCsvRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>({ date: "", description: "", debit: "", credit: "", reference: "" });
  const [parsed, setParsed] = useState<ParsedRow[]>([]);
  const [accountId, setAccountId] = useState("");
  const [fileName, setFileName] = useState("");

  const { data: accounts = [] } = useQuery({
    queryKey: ["bank_accounts"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("bank_accounts").select("*").eq("tenant_id", tenant!.id).eq("is_active", true);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  const parseCsv = (text: string) => {
    const lines = text.trim().split("\n");
    if (lines.length < 2) { toast.error("CSV must have header + at least 1 row"); return; }
    const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
    const rows = lines.slice(1).map((line) => {
      const vals = line.match(/(".*?"|[^,]+)/g) || [];
      const row: Record<string, string> = {};
      headers.forEach((h, i) => { row[h] = (vals[i] || "").trim().replace(/^"|"$/g, ""); });
      return row;
    });
    setCsvHeaders(headers);
    setCsvRows(rows);

    // Auto-detect common column names
    const lower = headers.map((h) => h.toLowerCase());
    const autoMap: ColumnMapping = { date: "", description: "", debit: "", credit: "", reference: "" };
    headers.forEach((h, i) => {
      const l = lower[i];
      if (!autoMap.date && (l.includes("date") || l.includes("posted"))) autoMap.date = h;
      if (!autoMap.description && (l.includes("desc") || l.includes("narr") || l.includes("memo") || l.includes("particular"))) autoMap.description = h;
      if (!autoMap.debit && (l.includes("debit") || l === "dr")) autoMap.debit = h;
      if (!autoMap.credit && (l.includes("credit") || l === "cr")) autoMap.credit = h;
      if (!autoMap.reference && (l.includes("ref") || l.includes("cheque"))) autoMap.reference = h;
    });
    // If single amount column
    if (!autoMap.debit && !autoMap.credit) {
      const amtCol = headers.find((h) => h.toLowerCase().includes("amount"));
      if (amtCol) { autoMap.debit = amtCol; autoMap.credit = amtCol; }
    }
    setMapping(autoMap);
    setStep("map");
  };

  const parseOfx = (text: string) => {
    const rows: ParsedRow[] = [];
    const txBlocks = text.split(/<STMTTRN>/i).slice(1);
    for (const block of txBlocks) {
      const get = (tag: string) => {
        const m = block.match(new RegExp(`<${tag}>([^<\\n]+)`, "i"));
        return m ? m[1].trim() : "";
      };
      const amt = parseFloat(get("TRNAMT")) || 0;
      const dateRaw = get("DTPOSTED");
      const date = dateRaw.length >= 8 ? `${dateRaw.slice(0, 4)}-${dateRaw.slice(4, 6)}-${dateRaw.slice(6, 8)}` : "";
      rows.push({
        date,
        description: get("NAME") || get("MEMO") || "Unknown",
        amount: amt,
        reference: get("FITID") || get("CHECKNUM") || "",
        raw: { TRNAMT: String(amt), DTPOSTED: dateRaw, NAME: get("NAME"), MEMO: get("MEMO"), FITID: get("FITID") },
      });
    }
    if (rows.length === 0) { toast.error("No transactions found in OFX file"); return; }
    setParsed(rows);
    setStep("preview");
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = ev.target?.result as string;
      if (file.name.toLowerCase().endsWith(".ofx") || file.name.toLowerCase().endsWith(".qfx") || content.includes("<OFX>") || content.includes("<STMTTRN>")) {
        parseOfx(content);
      } else {
        parseCsv(content);
      }
    };
    reader.readAsText(file);
    if (fileRef.current) fileRef.current.value = "";
  };

  const applyMapping = () => {
    if (!mapping.date || !mapping.description) { toast.error("Map at least Date and Description columns"); return; }
    const rows: ParsedRow[] = csvRows.map((row) => {
      const debitVal = parseFloat(row[mapping.debit] || "0") || 0;
      const creditVal = parseFloat(row[mapping.credit] || "0") || 0;
      let amount = 0;
      if (mapping.debit === mapping.credit) {
        amount = debitVal;
      } else {
        amount = creditVal - debitVal;
      }
      return {
        date: row[mapping.date] || "",
        description: row[mapping.description] || "",
        amount,
        reference: row[mapping.reference] || "",
        raw: row,
      };
    }).filter((r) => r.date && r.description);
    setParsed(rows);
    setStep("preview");
  };

  const importMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user || !accountId) throw new Error("Select a bank account");
      const batchId = crypto.randomUUID();
      const rows = parsed.map((r, i) => ({
        tenant_id: tenant.id,
        bank_account_id: accountId,
        transaction_date: new Date(r.date).toISOString().split("T")[0],
        description: r.description.slice(0, 500),
        amount: r.amount,
        direction: r.amount >= 0 ? "credit" : "debit",
        reference: r.reference || null,
        external_id: r.raw.FITID || null,
        import_batch_id: batchId,
        raw_data: r.raw,
      }));

      let imported = 0;
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        try {
          await insertMutation("bank_transactions", chunk);
          imported += chunk.length;
        } catch (chunkErr: any) {
          if (chunkErr?.code === "23505") {
            for (const row of chunk) {
              try {
                await insertMutation("bank_transactions", row);
                imported++;
              } catch { /* skip duplicate */ }
            }
          } else {
            throw chunkErr;
          }
        }
      }

      // Log import
      await insertMutation("bank_import_logs", {
        tenant_id: tenant.id,
        bank_account_id: accountId,
        file_name: fileName,
        row_count: imported,
        imported_by: user.id,
      });

      logAuditAction(tenant.id, user.id, "bank_statement_imported", "bank_account", accountId, null, {
        file_name: fileName,
        row_count: imported,
        batch_id: batchId,
      });

      return imported;
    },
    onSuccess: (imported) => {
      qc.invalidateQueries({ queryKey: ["bank_transactions"] });
      toast.success(`${imported} transactions imported`);
      setStep("idle");
      setParsed([]);
      setCsvRows([]);
    },
    onError: (e) => toast.error(e.message),
  });

  const colOption = (label: string, value: string, setter: (v: string) => void) => (
    <div>
      <Label className="text-xs">{label}</Label>
      <Select value={value} onValueChange={setter}>
        <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select column" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">— None —</SelectItem>
          {csvHeaders.map((h) => <SelectItem key={h} value={h}>{h}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Import Statement</h3>
        <div className="flex gap-2 items-center">
          {accounts.length > 0 && (
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger className="w-48"><SelectValue placeholder="Select account" /></SelectTrigger>
              <SelectContent>
                {accounts.map((a: any) => <SelectItem key={a.id} value={a.id}>{a.account_name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <input ref={fileRef} type="file" accept=".csv,.txt,.ofx,.qfx" className="hidden" onChange={handleFile} />
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload className="h-4 w-4 mr-1" /> Upload CSV / OFX
          </Button>
        </div>
      </div>

      {step === "map" && (
        <Dialog open onOpenChange={() => setStep("idle")}>
          <DialogContent className="max-w-lg">
            <DialogHeader><DialogTitle>Map CSV Columns</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">We detected {csvRows.length} rows. Map columns below:</p>
            <div className="grid grid-cols-2 gap-3">
              {colOption("Date *", mapping.date, (v) => setMapping({ ...mapping, date: v === "__none__" ? "" : v }))}
              {colOption("Description *", mapping.description, (v) => setMapping({ ...mapping, description: v === "__none__" ? "" : v }))}
              {colOption("Debit / Amount", mapping.debit, (v) => setMapping({ ...mapping, debit: v === "__none__" ? "" : v }))}
              {colOption("Credit", mapping.credit, (v) => setMapping({ ...mapping, credit: v === "__none__" ? "" : v }))}
              {colOption("Reference", mapping.reference, (v) => setMapping({ ...mapping, reference: v === "__none__" ? "" : v }))}
            </div>
            <Button onClick={applyMapping} className="w-full">Preview Transactions</Button>
          </DialogContent>
        </Dialog>
      )}

      {step === "preview" && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4" /> Preview — {parsed.length} transactions
              </CardTitle>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setStep("idle")}>Cancel</Button>
                <Button size="sm" onClick={() => importMutation.mutate()} disabled={importMutation.isPending || !accountId}>
                  {importMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}
                  Import {parsed.length} rows
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {!accountId && <p className="text-sm text-destructive mb-2">⚠ Select a bank account first</p>}
            <div className="max-h-72 overflow-auto rounded border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Reference</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parsed.slice(0, 50).map((r, i) => (
                    <TableRow key={i}>
                      <TableCell className="text-xs whitespace-nowrap">{r.date}</TableCell>
                      <TableCell className="text-xs max-w-[200px] truncate">{r.description}</TableCell>
                      <TableCell className={`text-xs text-right font-medium ${r.amount >= 0 ? "text-success" : "text-destructive"}`}>
                        {r.amount >= 0 ? "+" : ""}{r.amount.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-xs">{r.reference}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {parsed.length > 50 && <p className="text-xs text-muted-foreground mt-1">Showing first 50 of {parsed.length}</p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
