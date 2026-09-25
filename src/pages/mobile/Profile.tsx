import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { Button } from "@/components/ui/button";
import { Link, useNavigate } from "react-router-dom";
import { PaySettingsCard } from "@/components/mobile/PaySettingsCard";
import { LogOut, Loader2, ChevronRight } from "lucide-react";
import { AccentCard, Kicker, ListRow, Section, Tag } from "@/components/mobile/kit";
import { useMobileAlerts } from "@/hooks/use-worker-mobile";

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

  const alerts = useMobileAlerts();
  const [showPayslips, setShowPayslips] = useState(false);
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

  const docs = alerts.data?.documents ?? [];
  const gap = alerts.data?.compliance_gap ?? null;
  const expiringCount = docs.filter((d) => d.days >= 0).length;
  const expiredCount = docs.filter((d) => d.days < 0).length;
  const soonest = [...docs].sort((x, y) => x.days - y.days)[0];

  return (
    <div className="mx-auto w-full max-w-md px-4 pb-4 pt-5">
      {isLoading && (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      )}

      {me && (
        <header className="mb-4">
          <h1 className="text-3xl font-extrabold tracking-tight">{me.full_name ?? "Your profile"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{me.job_position ?? "Support worker"}</p>
          {me.email && <p className="text-xs text-muted-foreground">{me.email}</p>}
        </header>
      )}

      <Link to="/m/qualifications" className="block border-2 border-border">
        <AccentCard tone={gap || expiredCount ? "danger" : "accent"} className="bg-transparent">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <Kicker>My compliance</Kicker>
              <div className="mt-1 font-bold">
                {gap ? "Action needed before your next shift"
                  : expiredCount ? `${expiredCount} expired · ${expiringCount} expiring`
                  : expiringCount ? `${expiringCount} expiring soon`
                  : "All documents current"}
              </div>
              {(gap || soonest) && (
                <div className="mt-0.5 text-xs font-semibold text-primary">
                  {gap ? gap.replace(/^the worker's /, "Your ")
                    : soonest.days < 0 ? `${soonest.name} expired` : `${soonest.name} expires in ${soonest.days} day${soonest.days === 1 ? "" : "s"}`}
                </div>
              )}
            </div>
            <ChevronRight className="h-4 w-4 shrink-0" />
          </div>
        </AccentCard>
      </Link>

      <Section title="Employee file">
        <ListRow to="/m/qualifications" label="Qualifications"
          badge={expiringCount + expiredCount > 0 ? <Tag tone="warn">{expiringCount + expiredCount} {expiredCount ? "need renewal" : "expiring"}</Tag> : undefined} />
        <ListRow onClick={() => setShowPayslips((v) => !v)} label="Pay slips"
          detail={payslips.length ? `${payslips.length} on file` : "None yet"} />
        {showPayslips && (
          <div className="border-b border-border py-2">
            {payslips.length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">No payslips yet. They appear here after each pay run.</p>
            ) : (
              <ul>
                {payslips.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                    <div>
                      <p className="text-sm font-bold">{fmtD(p.period_start)} – {fmtD(p.period_end)}</p>
                      <p className="text-xs capitalize text-muted-foreground">{p.status ?? "—"}{p.paid_at ? ` · paid ${fmtD(p.paid_at)}` : ""}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="text-right">
                        <p className="text-sm font-bold tabular-nums">{money(p.net_salary)}</p>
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
          </div>
        )}
      </Section>

      <Section title="Pay, bank & super">
        <PaySettingsCard name={me?.full_name ?? "Worker"} />
      </Section>

      <Section title="Help">
        <p className="text-sm">Email <a className="font-bold text-primary underline underline-offset-2" href="mailto:hello@prtcas.com.au">hello@prtcas.com.au</a></p>
        <p className="mt-1 text-xs text-muted-foreground">For other changes to your details, contact your manager.</p>
      </Section>

      <Button
        variant="outline"
        className="mt-6 w-full justify-start"
        onClick={() => {
          signOut();
          navigate("/m/login", { replace: true });
        }}
      >
        <LogOut className="mr-2 h-4 w-4" /> Sign out
      </Button>
    </div>
  );
}
