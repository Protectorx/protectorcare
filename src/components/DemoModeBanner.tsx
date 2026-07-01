import { useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { toast } from "@/hooks/use-toast";

export function DemoModeBanner() {
  const { profile } = useAuth();
  const [counts, setCounts] = useState<{ clients: number; shifts: number; invoices: number } | null>(null);
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem("demo_banner_dismissed") === "1");
  const [clearing, setClearing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!profile?.tenant_id) return;
    let cancelled = false;
    (async () => {
      const [c, s, i] = await Promise.all([
        supabase.from("clients").select("id", { count: "exact", head: true }).eq("is_demo_data", true),
        supabase.from("client_shifts").select("id", { count: "exact", head: true }).eq("is_demo_data", true),
        supabase.from("invoices").select("id", { count: "exact", head: true }).eq("is_demo_data", true),
      ]);
      if (!cancelled) setCounts({ clients: c.count ?? 0, shifts: s.count ?? 0, invoices: i.count ?? 0 });
    })();
    return () => { cancelled = true; };
  }, [profile?.tenant_id]);

  const total = (counts?.clients ?? 0) + (counts?.shifts ?? 0) + (counts?.invoices ?? 0);
  if (dismissed || total === 0) return null;

  const handleClear = async () => {
    setClearing(true);
    const { data, error } = await supabase.functions.invoke("seed-demo-data", { body: { action: "clear" } });
    setClearing(false);
    if (error) {
      toast({ title: "Failed to clear demo data", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Demo data cleared", description: "Reloading workspace…" });
    setTimeout(() => window.location.reload(), 800);
  };

  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2 bg-purple-500/10 border-b border-purple-500/30 text-xs">
      <div className="flex items-center gap-2 text-purple-700 dark:text-purple-300 min-w-0">
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">
          <strong>Demo mode active</strong> — {counts?.clients ?? 0} clients · {counts?.shifts ?? 0} shifts · {counts?.invoices ?? 0} invoices are sample data and tagged <code className="px-1 py-0.5 rounded bg-purple-500/20 font-mono">DEMO</code>. Safe to delete anytime.
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setConfirmOpen(true)} disabled={clearing}>
          {clearing ? "Clearing…" : "Clear demo data"}
        </Button>
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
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
        </AlertDialog>
        <button
          onClick={() => { sessionStorage.setItem("demo_banner_dismissed", "1"); setDismissed(true); }}
          className="text-purple-600 hover:text-purple-800 dark:text-purple-400"
          aria-label="Dismiss"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
