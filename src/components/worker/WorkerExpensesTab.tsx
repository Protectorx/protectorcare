import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { startApproval } from "@/lib/approval-engine";
import { recordAiFeedback } from "@/lib/ai-learning";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Receipt, Send, Camera, Trash2 } from "lucide-react";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";

const CATEGORIES: { value: string; label: string }[] = [
  { value: "travel", label: "Travel" }, { value: "meals", label: "Meals" }, { value: "supplies", label: "Supplies" },
  { value: "equipment", label: "Equipment" }, { value: "software", label: "Software" }, { value: "training", label: "Training" },
  { value: "phone_data", label: "Phone / data" }, { value: "participant_activity", label: "Participant activity" }, { value: "other", label: "Other" },
];
const CAT_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.value, c.label]));
const AUD = (n: number | null | undefined) => n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));
const fmt = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const today = () => orgToday();
const STATUS: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  draft: { label: "Draft", variant: "outline" }, submitted: { label: "Awaiting approval", variant: "secondary" },
  approved: { label: "Approved", variant: "default" }, rejected: { label: "Rejected", variant: "destructive" }, posted: { label: "Paid", variant: "default" },
};
type Expense = { id: string; category: string; amount: number; expense_date: string; description: string | null; status: string; receipt_path: string | null };

/** Worker expense claims: submit with a receipt photo (own-tenant private storage + optional OCR).
 *  Claims go to managers via the existing approval flow; a worker can never self-approve. */
export default function WorkerExpensesTab({ employeeId, tenantId }: { employeeId?: string; tenantId?: string | null }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [category, setCategory] = useState("travel");
  const [amount, setAmount] = useState("");
  const [expenseDate, setExpenseDate] = useState(today());
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [scanning, setScanning] = useState(false);
  const [ocrNote, setOcrNote] = useState<string | null>(null);
  // What the receipt scan pre-filled (null when the form was filled manually) — for the AI learning loop.
  const [extracted, setExtracted] = useState<{ amount?: number; date?: string; merchant?: string; category?: string; confidence: number | null } | null>(null);

  const { data: expenses = [], isLoading } = useQuery({
    queryKey: ["my_expenses", employeeId],
    queryFn: async (): Promise<Expense[]> => {
      const { data, error } = await dbUntyped.from("expenses")
        .select("id, category, amount, expense_date, description, status, receipt_path")
        .eq("employee_id", employeeId!).order("expense_date", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Expense[];
    },
    enabled: !!employeeId,
  });

  const onReceiptSelect = async (file: File | null) => {
    setReceiptFile(file); setOcrNote(null); setExtracted(null);
    if (!file) return;
    setScanning(true);
    try {
      const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(file); });
      const { data } = await supabase.functions.invoke("extract-receipt", { body: { image_base64: b64, mime: file.type || "image/jpeg" } });
      if ((data as any)?.available === false) { setOcrNote("Receipt scan isn't enabled here — fill the fields manually (receipt still attaches)."); return; }
      const ex = (data as any)?.extracted;
      if (!ex) { setOcrNote("Couldn't read the receipt — fill the fields in manually."); return; }
      if (ex.amount != null) setAmount(String(ex.amount));
      if (ex.date) setExpenseDate(ex.date);
      if (ex.merchant) setDescription(String(ex.merchant));
      if (ex.category && CAT_LABEL[ex.category]) setCategory(ex.category);
      setExtracted({
        amount: ex.amount != null ? Number(ex.amount) : undefined,
        date: ex.date || undefined,
        merchant: ex.merchant ? String(ex.merchant) : undefined,
        category: ex.category && CAT_LABEL[ex.category] ? ex.category : undefined,
        confidence: typeof ex.confidence === "number" ? ex.confidence : null,
      });
      setOcrNote(`Pre-filled from receipt${ex.confidence != null ? ` (${Math.round(ex.confidence * 100)}% confidence)` : ""} — please check.`);
    } catch { setOcrNote("Receipt scan failed — fill the fields in manually."); }
    finally { setScanning(false); }
  };

  const submit = useMutation({
    mutationFn: async () => {
      if (!employeeId || !tenantId || !user) throw new Error("Missing account details");
      const amt = Number(amount);
      if (!(amt > 0)) throw new Error("Enter a valid amount");
      let receipt_path: string | null = null;
      if (receiptFile) {
        const path = `${tenantId}/receipts/${Date.now()}-${receiptFile.name.replace(/[^\w.-]/g, "_")}`;
        const { error: upErr } = await supabase.storage.from("files").upload(path, receiptFile);
        if (upErr) throw new Error("Couldn't upload the receipt — try again."); else receipt_path = path;
      }
      const tier = amt <= 250 ? "coordinator" : "finance";
      const { data, error } = await dbUntyped.from("expenses").insert({
        tenant_id: tenantId, employee_id: employeeId, created_by: user.id,
        category, amount: amt, expense_date: expenseDate, description: description.trim() || null,
        status: "submitted", approval_tier: tier, receipt_path,
      }).select("id").single();
      if (error) throw error;
      try { await startApproval("expense", (data as any).id, `Expense ${AUD(amt)} — ${description || CAT_LABEL[category]} (${tier})`, amt); } catch { /* non-fatal */ }
      // AI learning loop: record whether the receipt-scan pre-fill was accepted as-is or corrected.
      if (extracted) {
        const changes: string[] = [];
        if (extracted.amount != null && amt !== extracted.amount) changes.push(`amount: ${extracted.amount} -> ${amt}`);
        if (extracted.date && expenseDate !== extracted.date) changes.push(`date: ${extracted.date} -> ${expenseDate}`);
        if (extracted.merchant && description.trim() !== extracted.merchant) changes.push(`merchant: ${extracted.merchant} -> ${description.trim()}`);
        if (extracted.category && category !== extracted.category) changes.push(`category: ${extracted.category} -> ${category}`);
        recordAiFeedback("receipt_extraction", changes.length ? "corrected" : "approved", {
          confidence: extracted.confidence,
          notes: changes.length ? changes.join("; ") : null,
          refId: (data as any)?.id ?? null,
        }).catch(() => { /* non-fatal */ });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_expenses", employeeId] });
      reportSaveSuccess("Expense claim", "submitted", { description: "Awaiting approval." });
      setAmount(""); setDescription(""); setReceiptFile(null); setOcrNote(null); setExtracted(null); setExpenseDate(today()); setErrors({});
    },
    onError: (e) => reportSaveError(e, { entity: "expense claim", verb: "submit" }),
  });

  const submitClaim = () => {
    const errs = validateRequired({ amount, expenseDate, description }, {
      amount: { required: true, kind: "number", min: 0.01, label: "Amount" },
      expenseDate: { required: true, kind: "date", past: true, label: "Date" },
      description: { maxLength: 200 },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    submit.mutate();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><Receipt className="h-4 w-4" /> New expense claim</CardTitle>
          <CardDescription>Attach a receipt photo — it's scanned to pre-fill the details, and stored privately.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Category</Label>
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger className="h-8 w-[180px] text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label htmlFor="claim-amount" className="text-xs">Amount (AUD) *</Label><Input type="number" min="0" step="0.01" className="h-8 w-[130px] text-sm" value={amount} onChange={(e) => { setAmount(e.target.value); setErrors({}); }} placeholder="0.00" {...fieldA11y(errors, "amount", "claim-amount")} />{errors.amount && <p id={errorId("claim-amount")} className="text-xs text-destructive">{errors.amount}</p>}</div>
            <div className="space-y-1"><Label htmlFor="claim-date" className="text-xs">Date *</Label><Input type="date" className="h-8 w-[150px] text-sm" value={expenseDate} max={today()} onChange={(e) => { setExpenseDate(e.target.value); setErrors({}); }} {...fieldA11y(errors, "expenseDate", "claim-date")} />{errors.expenseDate && <p id={errorId("claim-date")} className="text-xs text-destructive">{errors.expenseDate}</p>}</div>
            <div className="space-y-1 flex-1 min-w-[160px]"><Label htmlFor="claim-description" className="text-xs">Description</Label><Input className="h-8 text-sm" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. fuel, client supplies" {...fieldA11y(errors, "description", "claim-description")} />{errors.description && <p id={errorId("claim-description")} className="text-xs text-destructive">{errors.description}</p>}</div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 h-8 px-3 rounded-md border text-sm cursor-pointer hover:bg-accent">
              <Camera className="h-4 w-4" /> {receiptFile ? "Change receipt" : "Add receipt"}
              <input type="file" accept="image/*,application/pdf" capture="environment" className="hidden" onChange={(e) => onReceiptSelect(e.target.files?.[0] ?? null)} />
            </label>
            {scanning && <span className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Scanning…</span>}
            {receiptFile && !scanning && <span className="text-xs text-muted-foreground truncate max-w-[180px]">{receiptFile.name}</span>}
            {receiptFile && <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground" onClick={() => onReceiptSelect(null)} aria-label="Remove receipt"><Trash2 className="h-4 w-4" /></Button>}
            <Button size="sm" className="h-8 ml-auto" disabled={submit.isPending || scanning} onClick={submitClaim}>
              {submit.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />} Submit claim
            </Button>
          </div>
          {ocrNote && <p className="text-[11px] text-muted-foreground">{ocrNote}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">My expenses</CardTitle></CardHeader>
        <CardContent className="p-0 divide-y">
          {isLoading ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : expenses.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No expense claims yet.</p>
          : expenses.map((e) => {
            const st = STATUS[e.status] ?? STATUS.submitted;
            return (
              <div key={e.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{AUD(e.amount)} <span className="text-muted-foreground font-normal">· {CAT_LABEL[e.category] ?? e.category}</span></p>
                  <p className="text-[11px] text-muted-foreground truncate">{fmt(e.expense_date)}{e.description ? ` · ${e.description}` : ""}{e.receipt_path ? " · 📎 receipt" : ""}</p>
                </div>
                <Badge variant={st.variant}>{st.label}</Badge>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
