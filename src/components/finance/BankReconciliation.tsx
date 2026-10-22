import { useState, useMemo, useCallback } from "react";
import { CheckCircle2, Search, ArrowRight, AlertCircle, RefreshCw, Loader2, Zap, Eye, EyeOff, XCircle } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { updateMutation as updateMut } from "@/lib/migrate-mutation";
import { computeMatches, applyMatch, runAutoMatch, type MatchResult } from "@/lib/reconciliation-engine";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

type FilterType = "unmatched" | "matched" | "reconciled" | "all";

export default function BankReconciliation() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [accountId, setAccountId] = useState("");
  const [filter, setFilter] = useState<FilterType>("unmatched");
  const [search, setSearch] = useState("");
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  const { data: accounts = [] } = useQuery({
    queryKey: ["bank_accounts"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("bank_accounts").select("*").eq("tenant_id", tenant!.id).eq("is_active", true);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant,
  });

  const { data: transactions = [], isLoading: loadingTx } = useQuery({
    queryKey: ["bank_transactions", accountId, filter],
    queryFn: async () => {
      let q = dbUntyped.from("bank_transactions").select("*").order("transaction_date", { ascending: false }).limit(500);
      if (accountId) q = q.eq("bank_account_id", accountId);
      if (filter !== "all") q = q.eq("status", filter);
      const { data, error } = await q;
      if (error) throw error;
      return (data as any[]) || [];
    },
    enabled: !!tenant,
  });

  const { data: invoices = [] } = useQuery({
    // Defense in depth: explicit tenant_id filter on top of RLS. The
    // RLS policy already restricts rows, but a future RLS regression
    // would otherwise leak cross-tenant invoices into the match UI.
    queryKey: ["invoices_for_match", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, invoice_number, total, due_date, status, partner_id, invoice_type, source_type")
        .eq("tenant_id", tenant!.id)
        .is("deleted_at", null)
        .in("status", ["sent", "draft", "overdue"])
        // The tenant's own invoices only. A provider invoice a plan manager received (payable, pm_intake)
        // carries the provider's number — which may equal one of ours — and is never paid into this account.
        .or("invoice_type.neq.payable,source_type.is.null,source_type.neq.pm_intake")
        .order("due_date", { ascending: false })
        .limit(500);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const { data: payments = [] } = useQuery({
    queryKey: ["payments_for_match", tenant?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("payments")
        .select("id, amount, method, paid_at, reference, invoice_id")
        .eq("tenant_id", tenant!.id)
        .order("paid_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant,
  });

  const { data: reconciliations = [] } = useQuery({
    queryKey: ["reconciliations"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("reconciliations").select("*").order("created_at", { ascending: false }).limit(500);
      if (error) throw error;
      return (data as any[]) || [];
    },
    enabled: !!tenant,
  });

  // Compute all match suggestions
  const allSuggestions = useMemo(() => computeMatches(transactions, invoices, payments), [transactions, invoices, payments]);

  const suggestionsForTx = useMemo(() => {
    if (!selectedTxId) return [];
    return allSuggestions.filter((m) => m.bankTransactionId === selectedTxId).slice(0, 10);
  }, [selectedTxId, allSuggestions]);

  const selectedTx = useMemo(() => transactions.find((t: any) => t.id === selectedTxId) || null, [selectedTxId, transactions]);

  // Auto-match mutation
  const autoMatchMutation = useMutation({
    mutationFn: async () => {
      if (!tenant || !user) throw new Error("Not authenticated");
      return runAutoMatch(tenant.id, user.id, transactions, invoices, payments);
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["bank_transactions"] });
      qc.invalidateQueries({ queryKey: ["reconciliations"] });
      qc.invalidateQueries({ queryKey: ["invoices_for_match"] });
      toast.success(`Auto-matched ${result.autoMatched} transactions. ${result.suggested} suggestions pending.`);
    },
    onError: (e) => toast.error(e.message),
  });

  // Manual match mutation
  const matchMutation = useMutation({
    mutationFn: async (match: MatchResult) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await applyMatch(tenant.id, user.id, match, "user");
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank_transactions"] });
      qc.invalidateQueries({ queryKey: ["reconciliations"] });
      setSelectedTxId(null);
      toast.success("Transaction matched");
    },
    onError: (e) => toast.error(e.message),
  });

  // Ignore mutation
  const ignoreMutation = useMutation({
    mutationFn: async (txId: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMut("bank_transactions", txId, { status: "ignored" }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank_transactions"] });
      setSelectedTxId(null);
      toast.success("Transaction marked as ignored");
    },
    onError: (e) => toast.error(e.message),
  });

  // Reconcile all matched
  const reconcileMutation = useMutation({
    mutationFn: async () => {
      if (!user || !tenant) throw new Error("Not authenticated");
      const matchedIds = transactions.filter((t: any) => t.status === "matched").map((t: any) => t.id);
      if (matchedIds.length === 0) { toast.info("No matched transactions to reconcile"); return; }
      // Bulk reconcile via pipeline for each matched transaction
      await Promise.all(matchedIds.map((id: string) =>
        updateMut("bank_transactions", id, {
          status: "reconciled",
          reconciled_at: new Date().toISOString(),
          reconciled_by: user.id,
        }, { tenantId: tenant.id, userId: user.id })
      ));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bank_transactions"] });
      toast.success("All matched transactions reconciled");
    },
    onError: (e) => toast.error(e.message),
  });

  const filtered = useMemo(() => {
    if (!search) return transactions;
    const s = search.toLowerCase();
    return transactions.filter((t: any) => t.description?.toLowerCase().includes(s) || t.reference?.toLowerCase().includes(s));
  }, [transactions, search]);

  const counts = useMemo(() => {
    const all = transactions as any[];
    return {
      unmatched: all.filter((t) => t.status === "unmatched").length,
      matched: all.filter((t) => t.status === "matched").length,
      reconciled: all.filter((t) => t.status === "reconciled").length,
    };
  }, [transactions]);

  // Count pending suggestions (unmatched tx that have >= 50 confidence suggestions)
  const pendingSuggestions = useMemo(() => {
    const txWithSuggestions = new Set(allSuggestions.filter((s) => s.confidence >= 50 && s.confidence < 90).map((s) => s.bankTransactionId));
    return txWithSuggestions.size;
  }, [allSuggestions]);

  const confBadge = (c: number) => {
    if (c >= 90) return <Badge className="bg-success/15 text-success text-xs">High ({c}%)</Badge>;
    if (c >= 60) return <Badge className="bg-warning/15 text-warning-emphasis text-xs">Medium ({c}%)</Badge>;
    return <Badge variant="outline" className="text-xs">Low ({c}%)</Badge>;
  };

  const statusDot = (status: string) => {
    const colors: Record<string, string> = {
      reconciled: "bg-success",
      matched: "bg-primary",
      unmatched: "bg-warning",
      ignored: "bg-muted-foreground",
    };
    return <div className={`h-2 w-2 rounded-full shrink-0 ${colors[status] || "bg-muted"}`} />;
  };

  return (
    <div className="space-y-4">
      {/* Summary KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card><CardContent className="pt-4 pb-3 text-center">
          <p className="text-2xl font-bold text-warning-emphasis">{counts.unmatched}</p>
          <p className="text-xs text-muted-foreground">Unmatched</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4 pb-3 text-center">
          <p className="text-2xl font-bold text-primary">{pendingSuggestions}</p>
          <p className="text-xs text-muted-foreground">Suggested</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4 pb-3 text-center">
          <p className="text-2xl font-bold">{counts.matched}</p>
          <p className="text-xs text-muted-foreground">Pending Confirm</p>
        </CardContent></Card>
        <Card><CardContent className="pt-4 pb-3 text-center">
          <p className="text-2xl font-bold text-success">{counts.reconciled}</p>
          <p className="text-xs text-muted-foreground">Reconciled</p>
        </CardContent></Card>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3">
        <Select value={accountId || "__all__"} onValueChange={(v) => setAccountId(v === "__all__" ? "" : v)}>
          <SelectTrigger className="w-48"><SelectValue placeholder="All accounts" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">All accounts</SelectItem>
            {accounts.map((a: any) => <SelectItem key={a.id} value={a.id}>{a.account_name}</SelectItem>)}
          </SelectContent>
        </Select>

        <div className="flex gap-1">
          {(["unmatched", "matched", "reconciled", "all"] as const).map((f) => (
            <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} onClick={() => setFilter(f)} className="text-xs capitalize">
              {f} {f !== "all" && `(${counts[f as keyof typeof counts] ?? 0})`}
            </Button>
          ))}
        </div>

        <div className="flex-1" />

        <div className="relative">
          <Search className="absolute left-2 top-2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 h-8 w-52" placeholder="Search transactions…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>

        <Button size="sm" variant="outline" onClick={() => autoMatchMutation.mutate()} disabled={autoMatchMutation.isPending || counts.unmatched === 0}>
          {autoMatchMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Zap className="h-4 w-4 mr-1" />}
          Auto-Match
        </Button>

        <Button size="sm" variant="outline" onClick={() => reconcileMutation.mutate()} disabled={reconcileMutation.isPending || counts.matched === 0}>
          {reconcileMutation.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-1" />}
          Reconcile ({counts.matched})
        </Button>
      </div>

      {/* Transaction list */}
      {loadingTx ? (
        <div className="text-center py-8 text-muted-foreground">Loading transactions…</div>
      ) : filtered.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground">
          {transactions.length === 0 ? "No transactions imported yet. Upload a CSV statement above." : "No transactions match this filter."}
        </CardContent></Card>
      ) : (
        <div className="space-y-1">
          {filtered.map((tx: any) => {
            const txSuggestions = allSuggestions.filter((s) => s.bankTransactionId === tx.id);
            const bestMatch = txSuggestions[0];
            return (
              <div
                key={tx.id}
                className="flex items-center gap-3 p-3 rounded-lg border bg-card hover:bg-accent/50 cursor-pointer transition-colors"
                onClick={() => (tx.status === "unmatched" || tx.status === "matched") && setSelectedTxId(tx.id)}
              >
                {statusDot(tx.status)}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">{tx.transaction_date}</span>
                    <span className="text-sm truncate">{tx.description}</span>
                  </div>
                  {tx.reference && <span className="text-xs text-muted-foreground">Ref: {tx.reference}</span>}
                </div>
                {/* Show best suggestion inline */}
                {tx.status === "unmatched" && bestMatch && (
                  <span className="text-xs text-muted-foreground hidden md:inline truncate max-w-[180px]">
                    → {bestMatch.label}
                  </span>
                )}
                {tx.status === "unmatched" && bestMatch && confBadge(bestMatch.confidence)}
                <span className={`text-sm font-semibold whitespace-nowrap ${tx.amount >= 0 ? "text-success" : "text-destructive"}`}>
                  {tx.amount >= 0 ? "+" : ""}${Math.abs(tx.amount).toFixed(2)}
                </span>
                <Badge variant="outline" className="text-xs capitalize shrink-0">{tx.status}</Badge>
                {(tx.status === "unmatched" || tx.status === "matched") && <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />}
              </div>
            );
          })}
        </div>
      )}

      {/* Match dialog */}
      <Dialog open={!!selectedTxId} onOpenChange={(o) => !o && setSelectedTxId(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Match Transaction</DialogTitle></DialogHeader>
          {selectedTx && (
            <div className="space-y-4">
              <Card>
                <CardContent className="p-3 space-y-1">
                  <div className="flex justify-between">
                    <span className="text-sm font-medium">{selectedTx.description}</span>
                    <span className={`font-semibold ${selectedTx.amount >= 0 ? "text-success" : "text-destructive"}`}>
                      {selectedTx.amount >= 0 ? "+" : ""}${Math.abs(selectedTx.amount).toFixed(2)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">{selectedTx.transaction_date} {selectedTx.reference ? `· Ref: ${selectedTx.reference}` : ""}</p>
                </CardContent>
              </Card>

              <div>
                <h4 className="text-sm font-medium mb-2 flex items-center gap-1">
                  <RefreshCw className="h-3.5 w-3.5" /> Suggested Matches
                </h4>
                {suggestionsForTx.length === 0 ? (
                  <div className="text-sm text-muted-foreground flex items-center gap-2 p-3 border rounded">
                    <AlertCircle className="h-4 w-4" /> No matching invoices or payments found
                  </div>
                ) : (
                  <ScrollArea className="max-h-64">
                    <div className="space-y-2">
                      {suggestionsForTx.map((s) => (
                        <div key={`${s.type}-${s.linkedId}`} className="flex items-center gap-3 p-3 rounded border hover:bg-accent/50 cursor-pointer" onClick={() => matchMutation.mutate(s)}>
                          <div className="flex-1">
                            <p className="text-sm">{s.label}</p>
                            <p className="text-xs text-muted-foreground">{s.date} · {s.type} · Rule: {s.rule}</p>
                          </div>
                          {confBadge(s.confidence)}
                          <CheckCircle2 className="h-4 w-4 text-primary" />
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                )}
              </div>

              <div className="flex justify-between pt-2 border-t">
                <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => ignoreMutation.mutate(selectedTx.id)}>
                  <EyeOff className="h-4 w-4 mr-1" /> Mark as Ignored
                </Button>
                <Button variant="outline" size="sm" onClick={() => setSelectedTxId(null)}>Close</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
