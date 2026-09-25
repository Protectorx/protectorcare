import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Link, useNavigate } from "react-router-dom";
import { PaySettingsCard } from "@/components/mobile/PaySettingsCard";
import { LogOut, Loader2, FileCheck, ChevronRight, Receipt } from "lucide-react";

interface SelfRow {
  employee_id: string;
  full_name: string | null;
  email: string | null;
  job_position: string | null;
}
interface PayslipRow {
  id: string; period_start: string; period_end: string;
  gross_salary: number | null; net_salary: number | null; status: string | null; paid_at: string | null;
  /** "entry" = a pay-run payslip that can be opened in full; "manual" = a figures-only record. */
  kind?: "entry" | "manual";
}
const money = (n: number | null) => n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));
const fmtD = (d: string | null) => { if (!d) return "—"; const dt = new Date(d); return isNaN(dt.getTime()) ? d : dt.toLocaleDateString("en-AU", { day: "numeric", month: "short" }); };

export default function Profile() {
  const { session, signOut } = useWorkerSession();
  const navigate = useNavigate();

  const { data: me, isLoading } = useQuery({
    queryKey: ["worker-mobile-self", session?.employee_id],
    queryFn: async (): Promise<SelfRow | null> => {
      if (!session) return null;
      const { data, error } = await supabase.rpc("worker_mobile_get_self", {
        _session_token: session.token,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : null;
      return (row as SelfRow) ?? null;
    },
    enabled: !!session,
  });

  const [opening, setOpening] = useState<string | null>(null);
  // Open the full payslip (the same one the web portal prints). The window is opened first, inside
  // the tap, so the phone's pop-up blocker allows it.
  const viewPayslip = async (id: string) => {
    if (!session) return;
    const w = window.open("", "_blank");
    setOpening(id);
    try {
      const { data, error } = await supabase.functions.invoke("generate-payslip", {
        body: { payroll_entry_id: id, worker_session_token: session.token },
      });
      const html = (data as { html?: string } | null)?.html;
      if (error || !html) throw new Error("unavailable");
      if (!w) { toast.error("Allow pop-ups to view your payslip."); return; }
      w.document.write(html);
      w.document.close();
    } catch {
      w?.close();
      toast.error("Couldn’t open that payslip — try again.");
    } finally {
      setOpening(null);
    }
  };

  const { data: payslips = [] } = useQuery({
    queryKey: ["worker-mobile-payslips", session?.employee_id],
    queryFn: async (): Promise<PayslipRow[]> => {
      if (!session) return [];
      // Cast: worker_mobile_get_payslips post-dates the generated Supabase types.
      const { data, error } = await (supabase.rpc as unknown as (
        fn: string, a: Record<string, unknown>,
      ) => Promise<{ data: PayslipRow[] | null; error: unknown }>)(
        "worker_mobile_get_payslips", { _session_token: session.token });
      if (error) throw error;
      return (data ?? []) as PayslipRow[];
    },
    enabled: !!session,
  });

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2">
        <h1 className="text-2xl font-semibold">Profile</h1>
      </header>

      {isLoading && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {me && (
        <Card>
          <CardContent className="pt-4 space-y-4">
            <Field label="Name" value={me.full_name ?? "—"} />
            <Field label="Email" value={me.email ?? "—"} />
            <Field label="Role" value={me.job_position ?? "Support worker"} />
          </CardContent>
        </Card>
      )}

      <PaySettingsCard name={me?.full_name ?? "Worker"} />

      <Card className="mt-3">
        <Link to="/m/qualifications" className="flex items-center justify-between p-4 hover:bg-muted/30 rounded-lg">
          <div className="flex items-center gap-3">
            <FileCheck className="h-5 w-5 text-muted-foreground" />
            <span className="font-medium">My qualifications</span>
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
        </Link>
      </Card>

      <Card className="mt-3">
        <CardContent className="pt-4">
          <div className="flex items-center gap-2 mb-2 font-medium"><Receipt className="h-5 w-5 text-muted-foreground" /> Payslips</div>
          {payslips.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payslips yet. They appear here after each pay run — SCHADS-calculated and verified.</p>
          ) : (
            <ul className="space-y-2">
              {payslips.map((p) => (
                <li key={p.id} className="flex items-center justify-between border-b border-border pb-2 last:border-0 last:pb-0">
                  <div>
                    <p className="text-sm font-medium">{fmtD(p.period_start)} – {fmtD(p.period_end)}</p>
                    <p className="text-xs text-muted-foreground capitalize">{p.status ?? "—"}{p.paid_at ? ` · paid ${fmtD(p.paid_at)}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="text-right">
                      <p className="text-sm font-semibold">{money(p.net_salary)}</p>
                      <p className="text-[10px] text-muted-foreground">net · gross {money(p.gross_salary)}</p>
                    </div>
                    {p.kind === "entry" && (
                      <Button size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={opening === p.id} onClick={() => viewPayslip(p.id)}>
                        {opening === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "View"}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="mt-3">
        <CardContent className="pt-4 text-sm space-y-1">
          <p>
            Need help? Email{" "}
            <a className="underline" href="mailto:hello@prtcas.com.au">hello@prtcas.com.au</a>
          </p>
          <p className="text-muted-foreground text-xs">
            For other changes to your details, contact your manager.
          </p>
        </CardContent>
      </Card>

      <Button
        variant="destructive"
        size="lg"
        className="w-full mt-6"
        onClick={() => {
          signOut();
          navigate("/m/login", { replace: true });
        }}
      >
        <LogOut className="h-4 w-4 mr-2" /> Sign out
      </Button>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  );
}
