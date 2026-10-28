import { useEffect, useState } from "react";
import { AlertTriangle, Sparkles, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toast } from "@/hooks/use-toast";
import { demoActionFailure, demoBannerState, readDemoSeedRecord, type DemoCounts, type DemoSeedRecord } from "@/lib/demo-seed-status";

export function DemoModeBanner() {
  const { profile, hasRole } = useAuth();
  // seed-demo-data clears only for a company / platform admin; anyone else would get a dead button.
  const canClear = hasRole("company_admin") || hasRole("platform_admin");
  const [counts, setCounts] = useState<DemoCounts | null>(null);
  const [countsError, setCountsError] = useState<string | null>(null);
  const [seed, setSeed] = useState<DemoSeedRecord | null>(null);
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem("demo_banner_dismissed") === "1"; } catch { return false; }
  });
  const [clearing, setClearing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!profile?.tenant_id) return;
    let cancelled = false;
    (async () => {
      const [c, s, i, ts] = await Promise.all([
        supabase.from("clients").select("id", { count: "exact", head: true }).eq("is_demo_data", true),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).eq("is_demo_data", true),
        supabase.from("invoices").select("id", { count: "exact", head: true }).eq("is_demo_data", true),
        supabase.from("tenant_settings").select("settings").eq("tenant_id", profile.tenant_id).maybeSingle(),
      ]);
      if (cancelled) return;
      // A failed count is reported as such, never as "0 shifts".
      const err = c.error ?? s.error ?? i.error;
      setCountsError(err ? err.message : null);
      setCounts(err ? null : { clients: c.count ?? 0, shifts: s.count ?? 0, invoices: i.count ?? 0 });
      // The seed's recorded outcome (atomic-onboard / seed-demo-data). Unreadable = not shown.
      setSeed(ts.error ? null : readDemoSeedRecord((ts.data as { settings?: unknown } | null)?.settings));
    })();
    return () => { cancelled = true; };
  }, [profile?.tenant_id]);

  const view = demoBannerState(counts, countsError, seed);
  if (dismissed || !view.show) return null;

  const handleClear = async () => {
    setClearing(true);
    const { data, error } = await supabase.functions.invoke("seed-demo-data", { body: { action: "clear" } });
    // A refused clear removes nothing and says why (e.g. a real record linked to demo data).
    const failure = await demoActionFailure(error, data);
    setClearing(false);
    if (failure) {
      toast({ title: "Demo data wasn't cleared", description: failure, variant: "destructive" });
      return;
    }
    toast({ title: "Demo data cleared", description: "Reloading workspace…" });
    setTimeout(() => window.location.reload(), 800);
  };

  const warning = view.tone === "warning";
  return (
    <div className={`flex items-center justify-between gap-3 px-4 py-2 border-b text-xs ${warning ? "bg-warning/15 border-warning/30" : "bg-primary/15 border-primary/15"}`}>
      <div className={`flex items-center gap-2 min-w-0 ${warning ? "text-warning-emphasis" : "text-primary"}`}>
        {warning ? <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> : <Sparkles className="h-3.5 w-3.5 shrink-0" />}
        <span className={warning ? "" : "truncate"}>
          <strong>{view.title}</strong> — {view.text}
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {canClear ? (
          <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setConfirmOpen(true)} disabled={clearing}>
            {clearing ? "Clearing…" : "Clear demo data"}
          </Button>
        ) : (
          <span className="opacity-80">A company admin can clear it.</span>
        )}
        {canClear && <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Clear demo data?</AlertDialogTitle>
              <AlertDialogDescription>Remove all demo data from your workspace? Real data is not affected.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleClear}>Clear demo data</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
        <button
          onClick={() => { try { sessionStorage.setItem("demo_banner_dismissed", "1"); } catch { /* storage blocked */ } setDismissed(true); }}
          className={warning ? "text-warning-emphasis" : "text-primary hover:text-primary"}
          aria-label="Dismiss"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
