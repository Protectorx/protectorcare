import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";

/**
 * #3 SCHADS verification. Runs the deterministic check (verify_payroll_schads: actual
 * gross_pay vs the SCHADS-correct sum of shift_pay for the period) — which also records a
 * schads_underpayment fault for any underpaid subcontractor (feeding the two-strike hold) —
 * then produces a plain-language AI attestation via ai-assistant (Ollama).
 */
interface Row {
  employee_id: string; employee_name: string | null;
  expected: number; actual: number; shortfall: number; compliant: boolean; is_subcontractor: boolean;
}
const money = (n: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

export function SchadsVerify({ runId }: { runId: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [attestation, setAttestation] = useState("");
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true); setAttestation("");
    try {
      const { data, error } = await (supabase.rpc as unknown as (
        fn: string, a: Record<string, unknown>,
      ) => Promise<{ data: Row[] | null; error: unknown }>)("verify_payroll_schads", { _run_id: runId });
      if (error) throw error;
      const result = (data ?? []) as Row[];
      setRows(result);
      const underpaid = result.filter((r) => !r.compliant);
      if (underpaid.length === 0) toast.success("All workers meet the SCHADS minimum");
      else toast.warning(`${underpaid.length} worker(s) below SCHADS minimum — flagged`);

      // AI attestation (Ollama) — plain-language compliance statement.
      try {
        const summary = result.map((r) => `${r.employee_name ?? r.employee_id}: paid ${money(r.actual)} vs SCHADS min ${money(r.expected)}${r.compliant ? " (OK)" : ` (SHORT ${money(r.shortfall)}${r.is_subcontractor ? ", subcontractor" : ""})`}`).join("\n");
        const { data: ai } = await supabase.functions.invoke("ai-assistant", {
          body: { mode: "chat", message: "You are a payroll compliance checker. Given the SCHADS check results below, write a 2-3 sentence attestation: state whether the run is SCHADS-compliant, name any underpaid workers and the shortfall, and note that underpaid subcontractors have been flagged. Plain text.", context: summary },
        });
        setAttestation(String(ai?.reply || "").trim());
      } catch { /* attestation optional */ }
    } catch {
      toast.error("SCHADS verification failed — check permissions.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      <Button size="sm" variant="outline" onClick={run} disabled={loading}>
        {loading ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 mr-1" />}
        Verify SCHADS
      </Button>

      {rows && (
        <div className="rounded-md border border-border overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground border-b">
                <th className="p-2">Worker</th><th className="p-2 text-right">Paid</th>
                <th className="p-2 text-right">SCHADS min</th><th className="p-2 text-right">Shortfall</th><th className="p-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employee_id} className="border-b last:border-0">
                  <td className="p-2 font-medium">{r.employee_name ?? "—"}{r.is_subcontractor && <span className="ml-1 text-[10px] text-muted-foreground">(sub)</span>}</td>
                  <td className="p-2 text-right tabular-nums">{money(r.actual)}</td>
                  <td className="p-2 text-right tabular-nums">{money(r.expected)}</td>
                  <td className={`p-2 text-right tabular-nums ${r.shortfall > 0 ? "text-destructive font-semibold" : ""}`}>{r.shortfall > 0 ? money(r.shortfall) : "—"}</td>
                  <td className="p-2">{r.compliant ? <span className="text-emerald-600">✓ OK</span> : <span className="text-destructive font-semibold">Underpaid</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {attestation && (
        <p className="flex items-start gap-2 rounded-md border border-border bg-secondary/40 p-2.5 text-xs text-muted-foreground">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary mt-0.5" /> <span>{attestation}</span>
        </p>
      )}
    </div>
  );
}
