import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { recordAiFeedback } from "@/lib/ai-learning";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { Loader2, Upload, FileText, ShieldCheck, X, Sparkles } from "lucide-react";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";

// Minimal HCP pending-review row shape (admin queue).
interface PendingHcpPrice {
  id: string;
  service_code: string;
  service_name: string;
  service_category: string;
  hcp_level: number;
  unit: string;
  price_per_unit: number;
  government_subsidy_rate: number;
  client_contribution: number;
  effective_from: string | null;
  effective_to: string | null;
  source_document_path: string | null;
  extraction_confidence: number | null;
  created_at: string;
}

// Inline PDF/DOCX → text. Lifted from CarePlanUpload pattern; kept self-contained
// so this component doesn't import care-plan internals.
async function extractPdfText(file: File) {
  const pdfjs: any = await import("pdfjs-dist/build/pdf.mjs");
  if (pdfjs.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    pages.push(tc.items.map((it: any) => it?.str || "").join(" ").replace(/\s+/g, " "));
  }
  await loadingTask.destroy?.();
  return pages.join("\n\n");
}

async function extractDocxText(file: File) {
  const mammoth: any = await import("mammoth/mammoth.browser");
  const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return String(result?.value || "");
}

async function extractCsvText(file: File) {
  return await file.text();
}

async function extractAny(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return extractPdfText(file);
  if (name.endsWith(".docx")) return extractDocxText(file);
  if (name.endsWith(".csv") || name.endsWith(".txt")) return extractCsvText(file);
  throw new Error("Upload a PDF, DOCX, CSV, or TXT file.");
}

/**
 * HCP price schedule uploader for aged-care providers.
 *
 * Flow:
 *   1. Admin uploads provider's price PDF/DOCX/CSV.
 *   2. File is parsed to text + sent to the extract-hcp-prices edge
 *      function with the storage path; the edge function calls
 *      the AI extraction service and writes rows to hcp_price_guide as
 *      review_status='pending_review'.
 *   3. The review section below lists pending rows; admin can
 *      Approve in bulk or Reject (with notes that train the buyer
 *      agent's memory).
 *
 * Once approved, the existing claims engine reads
 * hcp_price_guide WHERE is_active = true AND review_status = 'active'
 * by service_code + hcp_level + effective_from, so claims pick up the
 * new prices without code changes.
 */
export default function HcpPriceUploader() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [defaultFrom, setDefaultFrom] = useState(() => orgToday());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [rejectionNotes, setRejectionNotes] = useState("");

  const { data: pending = [], isLoading } = useQuery({
    queryKey: ["hcp_pending_review", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("hcp_price_guide")
        .select("*")
        .eq("tenant_id", tenant!.id)
        .eq("review_status", "pending_review")
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as PendingHcpPrice[];
    },
    enabled: !!tenant,
  });

  const upload = useMutation({
    mutationFn: async (chosen: File) => {
      if (!tenant) throw new Error("No tenant");
      setUploading(true);
      try {
        const path = `${tenant.id}/hcp-prices/${Date.now()}-${chosen.name}`;
        const { error: storageErr } = await supabase.storage
          .from("files")
          .upload(path, chosen);
        if (storageErr) throw storageErr;

        const text = await extractAny(chosen);
        if (!text || text.length < 32) throw new Error("Could not read text from the file.");

        setExtracting(true);
        const { data, error } = await supabase.functions.invoke("extract-hcp-prices", {
          body: {
            document_text: text.slice(0, 20_000),
            document_path: path,
            segment_label: "hcp",
            default_effective_from: defaultFrom,
          },
        });
        // supabase-js hides the function's { error, detail } body behind a generic message.
        if (error) throw new Error(await edgeFunctionMessage(error, data, "The price schedule could not be extracted"));
        if (!data?.inserted) throw new Error("AI returned no usable rows. Try a clearer schedule or use manual entry.");
        return data;
      } finally {
        setUploading(false);
        setExtracting(false);
      }
    },
    onSuccess: (res) => {
      toast.success(`Extracted ${res.inserted} price rows`, {
        description: "Review below and approve to activate.",
      });
      qc.invalidateQueries({ queryKey: ["hcp_pending_review"] });
      setFile(null);
      setOpen(false);
    },
    onError: (e: Error) => toast.error("Upload failed", { description: e.message }),
  });

  const approve = useMutation({
    mutationFn: async (ids: string[]) => {
      const { data, error } = await dbRpc<number>("approve_pending_hcp_prices", { _ids: ids });
      if (error) throw new Error(error.message);
      // Learning signal: approved price rows are a positive example for the extraction flow.
      await recordAiFeedback("hcp_price_extraction", "approved", { notes: `batch of ${ids.length}` });
      return (data ?? 0) as number;
    },
    onSuccess: (n) => {
      toast.success(`Approved ${n ?? 0} prices.`);
      setSelectedIds(new Set());
      qc.invalidateQueries({ queryKey: ["hcp_pending_review"] });
    },
    onError: (e: Error) => toast.error("Approve failed", { description: e.message }),
  });

  const reject = useMutation({
    mutationFn: async ({ ids, notes }: { ids: string[]; notes: string }) => {
      const { data, error } = await dbRpc<number>("reject_pending_hcp_prices", { _ids: ids, _notes: notes });
      if (error) throw new Error(error.message);
      // Learning signal: rejection notes become corrections fed back into future extractions.
      await recordAiFeedback("hcp_price_extraction", "rejected", { notes });
      return (data ?? 0) as number;
    },
    onSuccess: (n) => {
      toast.success(`Rejected ${n ?? 0} prices — feedback saved for next extraction.`);
      setSelectedIds(new Set());
      setRejectionNotes("");
      qc.invalidateQueries({ queryKey: ["hcp_pending_review"] });
    },
    onError: (e: Error) => toast.error("Reject failed", { description: e.message }),
  });

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => setSelectedIds(new Set(pending.map((r) => r.id)));
  const clearAll = () => setSelectedIds(new Set());

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              HCP price schedule
            </CardTitle>
            <CardDescription>
              Upload your Home Care Package price PDF/DOCX/CSV. AI extracts service
              codes, levels, and unit prices into <code>pending_review</code> rows
              for you to approve before they apply to claims.
            </CardDescription>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="sm">
                <Upload className="h-4 w-4 mr-1" /> Upload schedule
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Upload HCP price schedule</DialogTitle>
                <DialogDescription>
                  PDF, DOCX, CSV, or TXT. Rows will land as pending-review and won't
                  affect claims until you approve.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 py-2">
                <div>
                  <label className="text-sm font-medium">Default effective-from date</label>
                  <Input
                    type="date"
                    value={defaultFrom}
                    onChange={(e) => setDefaultFrom(e.target.value)}
                  />
                </div>
                <Input
                  type="file"
                  accept=".pdf,.docx,.csv,.txt"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                {file && (
                  <p className="text-sm flex items-center gap-1">
                    <FileText className="h-4 w-4" /> {file.name}
                  </p>
                )}
                {(uploading || extracting) && (
                  <p className="text-sm text-muted-foreground flex items-center gap-1">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {extracting ? "Asking the AI to extract structured rows…" : "Uploading…"}
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                <Button
                  onClick={() => file && upload.mutate(file)}
                  disabled={!file || upload.isPending}
                >
                  {upload.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Upload className="h-4 w-4 mr-1" />}
                  Extract
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </CardHeader>
      </Card>

      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Pending review ({pending.length})</h3>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={selectAll} disabled={!pending.length}>
            Select all
          </Button>
          <Button variant="ghost" size="sm" onClick={clearAll} disabled={!selectedIds.size}>
            Clear
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="py-8 text-center">
          <Loader2 className="h-6 w-6 mx-auto animate-spin text-muted-foreground" />
        </div>
      ) : pending.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            No HCP prices awaiting review.
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="bg-muted text-xs uppercase">
                <tr>
                  <th className="px-3 py-2 text-left w-8"></th>
                  <th className="px-3 py-2 text-left">Code</th>
                  <th className="px-3 py-2 text-left">Service</th>
                  <th className="px-3 py-2 text-left">Cat</th>
                  <th className="px-3 py-2 text-left">Lvl</th>
                  <th className="px-3 py-2 text-right">Price</th>
                  <th className="px-3 py-2 text-left">Unit</th>
                  <th className="px-3 py-2 text-left">From</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((row) => (
                  <tr
                    key={row.id}
                    className={
                      "border-t hover:bg-muted/40 cursor-pointer " +
                      (selectedIds.has(row.id) ? "bg-primary/5" : "")
                    }
                    onClick={() => toggle(row.id)}
                  >
                    <td className="px-3 py-1.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(row.id)}
                        onChange={() => toggle(row.id)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </td>
                    <td className="px-3 py-1.5 font-mono text-xs">{row.service_code}</td>
                    <td className="px-3 py-1.5">{row.service_name}</td>
                    <td className="px-3 py-1.5">
                      <Badge variant="outline">{row.service_category}</Badge>
                    </td>
                    <td className="px-3 py-1.5">L{row.hcp_level}</td>
                    <td className="px-3 py-1.5 text-right font-medium">
                      ${row.price_per_unit.toFixed(2)}
                    </td>
                    <td className="px-3 py-1.5">{row.unit}</td>
                    <td className="px-3 py-1.5">{row.effective_from ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {selectedIds.size > 0 && (
        <Card className="border-primary/30">
          <CardContent className="py-4 flex flex-col sm:flex-row gap-3 items-start sm:items-center">
            <div className="flex-1">
              <p className="text-sm">
                <strong>{selectedIds.size}</strong> row{selectedIds.size === 1 ? "" : "s"} selected.
                Approve to activate them for claims, or reject with notes — the AI uses the
                notes to extract better next time.
              </p>
            </div>
            <Textarea
              value={rejectionNotes}
              onChange={(e) => setRejectionNotes(e.target.value)}
              placeholder="Rejection notes (required to reject)"
              rows={2}
              className="max-w-sm"
            />
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  reject.mutate({ ids: Array.from(selectedIds), notes: rejectionNotes })
                }
                disabled={reject.isPending || rejectionNotes.trim().length < 3}
              >
                <X className="h-4 w-4 mr-1" /> Reject
              </Button>
              <Button
                onClick={() => approve.mutate(Array.from(selectedIds))}
                disabled={approve.isPending}
              >
                <ShieldCheck className="h-4 w-4 mr-1" /> Approve & activate
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
