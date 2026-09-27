import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Wallet, Download, FileText, Printer, Info, Flag } from "lucide-react";
import { FlagEntryDialog } from "@/components/payroll/PayrollCorrections";
import { toast } from "sonner";

type Payslip = { id: string; period_start: string; period_end: string; gross_pay: number; tax_amount: number; super_amount: number; net_pay: number; total_hours: number; run_status: string; approved_at: string | null };
type Income = {
  fy_year: number; from: string; to: string; gross: number; tax_withheld: number; super: number; net: number; run_count: number;
  salary_sacrifice?: number; taxable_gross?: number; reimbursements?: number;
};
const SUPER_OPTIONS = [0, 5, 10, 20] as const;

const AUD = (n: number | null | undefined) => n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));
const fmt = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fyLabel = (y: number) => `${y}–${String(y + 1).slice(2)}`; // 2026–27
const currentFy = () => { const n = new Date(); return n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1; };

const DISCLAIMER = "Summary only — this is not your official ATO Income Statement. Your official income statement (formerly a payment summary / group certificate) is finalised via Single Touch Payroll and available in myGov / ATO online. Figures here are for your information.";

/** Worker payslips (from finalised payroll entries) + a financial-year income summary.
 *  Payslip PDFs come from the own-employee-gated generate-payslip edge function. */
export default function WorkerPayslipsTab({ employeeId }: { employeeId?: string; tenantId?: string | null }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [fy, setFy] = useState<number>(currentFy());
  const [flagEntryId, setFlagEntryId] = useState<string | null>(null);

  const { data: payslips = [], isLoading, error: payslipsError } = useQuery({
    queryKey: ["my_payslips", employeeId],
    queryFn: async (): Promise<Payslip[]> => { const { data, error } = await dbRpc<Payslip[]>("get_my_payslips"); if (error) throw error; return data ?? []; },
    enabled: !!employeeId,
  });

  const { data: income } = useQuery({
    queryKey: ["income_statement", employeeId, fy],
    queryFn: async (): Promise<Income | null> => { const { data, error } = await dbRpc<Income>("get_income_statement", { _fy_year: fy }); if (error) throw error; return (data ?? null) as Income | null; },
    enabled: !!employeeId,
  });

  const qc = useQueryClient();
  const { data: extraSuper } = useQuery({
    queryKey: ["my_voluntary_super", employeeId],
    enabled: !!employeeId,
    queryFn: async () => { const { data, error } = await dbRpc<{ pct: number; fund: string | null }>("get_my_voluntary_super"); if (error) throw error; return data; },
  });
  const setSuper = useMutation({
    mutationFn: async (pct: number) => { const { error } = await dbRpc("set_my_voluntary_super", { _pct: pct }); if (error) throw new Error(error.message); return pct; },
    onSuccess: (pct) => { qc.invalidateQueries({ queryKey: ["my_voluntary_super"] }); toast.success(pct ? `Extra super set to ${pct}% from your next pay` : "Extra super turned off from your next pay"); },
    onError: () => toast.error("Couldn’t change your extra super — try again."),
  });

  const fyOptions = useMemo(() => { const c = currentFy(); return [c, c - 1, c - 2]; }, []);

  const downloadPayslip = async (id: string) => {
    setBusyId(id);
    try {
      const { data, error } = await supabase.functions.invoke("generate-payslip", { body: { payroll_entry_id: id } });
      if (error || (data as any)?.error) throw new Error((data as any)?.error || error?.message || "Could not generate payslip");
      const w = window.open("", "_blank");
      if (!w) { toast.error("Pop-up blocked — allow pop-ups to download your payslip."); return; }
      w.document.write((data as any).html);
      w.document.close();
    } catch (e: any) {
      toast.error(e?.message || "Could not generate payslip");
    } finally { setBusyId(null); }
  };

  const printIncome = () => {
    if (!income) return;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Income summary ${fyLabel(income.fy_year)}</title>
      <style>body{font-family:Arial,sans-serif;max-width:640px;margin:32px auto;color:#111;padding:0 20px}
      h1{font-size:20px;margin:0 0 4px} .p{color:#555;font-size:13px;margin:0 0 20px}
      table{width:100%;border-collapse:collapse;margin:16px 0} td{padding:8px 4px;border-bottom:1px solid #eee;font-size:15px}
      td.r{text-align:right;font-variant-numeric:tabular-nums} .tot td{font-weight:700;border-top:2px solid #333;border-bottom:none}
      .disc{margin-top:24px;padding:12px;background:#fff8e1;border:1px solid #ffe0a3;border-radius:6px;font-size:12px;color:#6b5300}</style></head>
      <body><h1>Income summary — Financial year ${fyLabel(income.fy_year)}</h1>
      <p class="p">${fmt(income.from)} to ${fmt(income.to)} · ${income.run_count} pay run(s)</p>
      <table>
        <tr><td>Gross income</td><td class="r">${AUD(income.gross)}</td></tr>
        ${Number(income.salary_sacrifice) > 0 ? `<tr><td>Salary sacrificed to super (reportable employer super)</td><td class="r">${AUD(income.salary_sacrifice)}</td></tr>
        <tr><td>Taxable gross</td><td class="r">${AUD(income.taxable_gross)}</td></tr>` : ""}
        <tr><td>PAYG tax withheld</td><td class="r">${AUD(income.tax_withheld)}</td></tr>
        <tr><td>Superannuation (incl. salary sacrifice)</td><td class="r">${AUD(income.super)}</td></tr>
        ${Number(income.reimbursements) > 0 ? `<tr><td>Travel reimbursements (not taxed)</td><td class="r">${AUD(income.reimbursements)}</td></tr>` : ""}
        <tr class="tot"><td>Net paid</td><td class="r">${AUD(income.net)}</td></tr>
      </table>
      <div class="disc">${DISCLAIMER}</div>
      <script>window.onload=function(){window.print()}</script></body></html>`;
    const w = window.open("", "_blank");
    if (!w) { toast.error("Pop-up blocked — allow pop-ups to print."); return; }
    w.document.write(html); w.document.close();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <CardTitle className="text-base flex items-center gap-2"><FileText className="h-4 w-4" /> Income summary</CardTitle>
              <CardDescription>Your year-to-date totals for the financial year.</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Select value={String(fy)} onValueChange={(v) => setFy(Number(v))}>
                <SelectTrigger className="h-8 w-[120px] text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{fyOptions.map((y) => <SelectItem key={y} value={String(y)}>FY {fyLabel(y)}</SelectItem>)}</SelectContent>
              </Select>
              <Button size="sm" variant="outline" className="h-8" onClick={printIncome} disabled={!income}><Printer className="h-4 w-4 mr-1" /> Print</Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[["Gross", income?.gross], ["PAYG withheld", income?.tax_withheld], ["Super", income?.super], ["Net paid", income?.net]].map(([label, val]) => (
              <div key={label as string} className="rounded-md border p-3">
                <div className="text-base font-bold tabular-nums">{AUD(val as number)}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">{label as string}</div>
              </div>
            ))}
          </div>
          {Number(income?.salary_sacrifice) > 0 && (
            <p className="mt-3 text-xs text-muted-foreground">
              Includes {AUD(income!.salary_sacrifice)} salary-sacrificed to super — reported to the ATO as reportable employer super. Taxable gross {AUD(income!.taxable_gross)}.
            </p>
          )}
          <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/15 bg-warning/15 px-3 py-2 text-[11px] text-warning-emphasis">
            <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>{DISCLAIMER}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Extra super</CardTitle>
          <CardDescription>
            Put part of your pay into super before tax (salary sacrifice){extraSuper?.fund ? ` — paid to ${extraSuper.fund}` : ""}. Starts from your next pay run and lowers your take-home pay. Check your concessional cap before choosing a high amount.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div role="radiogroup" aria-label="Extra super" className="grid grid-cols-4 gap-2 max-w-md">
            {SUPER_OPTIONS.map((pct) => (
              <Button key={pct} type="button" role="radio" aria-checked={extraSuper?.pct === pct} variant={extraSuper?.pct === pct ? "default" : "outline"}
                disabled={setSuper.isPending || !extraSuper} onClick={() => setSuper.mutate(pct)}>
                {pct === 0 ? "None" : `+${pct}%`}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Wallet className="h-4 w-4" /> Payslips</CardTitle></CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Period</TableHead><TableHead className="text-right">Hours</TableHead><TableHead className="text-right">Gross</TableHead>
                <TableHead className="text-right">Tax</TableHead><TableHead className="text-right">Super</TableHead><TableHead className="text-right">Net</TableHead><TableHead className="text-right">PDF</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {isLoading ? <TableRow><TableCell colSpan={7} className="text-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground mx-auto" /></TableCell></TableRow>
                : payslipsError ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-destructive">Your payslips could not be loaded: {(payslipsError as Error).message}</TableCell></TableRow>
                : payslips.length === 0 ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No payslips yet — they appear once your pay run is finalised.</TableCell></TableRow>
                : payslips.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="whitespace-nowrap text-sm">{fmt(p.period_start)} – {fmt(p.period_end)}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.total_hours != null ? Number(p.total_hours).toFixed(1) : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{AUD(p.gross_pay)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{AUD(p.tax_amount)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{AUD(p.super_amount)}</TableCell>
                    <TableCell className="text-right tabular-nums font-medium">{AUD(p.net_pay)}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busyId === p.id} onClick={() => downloadPayslip(p.id)}>
                        {busyId === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setFlagEntryId(p.id)} title="Something wrong with this pay? Tell your manager">
                        <Flag className="h-3.5 w-3.5" /><span className="sr-only">Report a pay problem</span>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
      <FlagEntryDialog open={!!flagEntryId} onOpenChange={(o) => { if (!o) setFlagEntryId(null); }} entryId={flagEntryId} />
    </div>
  );
}
