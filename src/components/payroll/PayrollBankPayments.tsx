import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import {
  Landmark, Lock, ExternalLink, CheckCircle, Clock, Loader2,
  CreditCard, Trash2, Shield, ArrowRight, Banknote, RefreshCw,
} from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

// Australian bank directory
const AUSTRALIAN_BANKS = [
  { code: "cba", name: "Commonwealth Bank", color: "bg-[#FFCC00] text-black", url: "https://www.commbank.com.au/business/online-banking/log-on.html", logo: "🏦" },
  { code: "nab", name: "NAB Business", color: "bg-[#C20000]", url: "https://ib.nab.com.au/nabib/index.jsp", logo: "🔴" },
  { code: "anz", name: "ANZ Business", color: "bg-[#007DBA]", url: "https://www.anz.com.au/internet-banking/", logo: "🔵" },
  { code: "wbc", name: "Westpac Business", color: "bg-[#D5002B]", url: "https://banking.westpac.com.au/wbc/banking/handler", logo: "🟥" },
  { code: "bendigo", name: "Bendigo Bank", color: "bg-[#A6093D]", url: "https://www.bendigobank.com.au/online-banking/", logo: "🟢" },
  { code: "bom", name: "Bank of Melbourne", color: "bg-[#00447C]", url: "https://ibanking.bankofmelbourne.com.au/ibank/loginPage.action", logo: "🟣" },
  { code: "stgeorge", name: "St.George Business", color: "bg-[#78BE20] text-black", url: "https://ibanking.stgeorge.com.au/ibank/loginPage.action", logo: "🐉" },
  { code: "macquarie", name: "Macquarie Business", color: "bg-[#0F1B2A]", url: "https://personal.macquarie.com.au/", logo: "🏛️" },
  { code: "suncorp", name: "Suncorp Bank", color: "bg-[#FFC72C] text-black", url: "https://internetbanking.suncorpbank.com.au/", logo: "☀️" },
  { code: "bankwest", name: "Bankwest Business", color: "bg-[#FF6600]", url: "https://www.bankwest.com.au/personal/online-banking", logo: "🧡" },
  { code: "beyond", name: "Beyond Bank", color: "bg-[#00747A]", url: "https://ib.beyondbank.com.au/", logo: "💚" },
  { code: "other", name: "Other Bank", color: "bg-muted", url: "", logo: "🏧" },
];

const batchStatusColors: Record<string, string> = {
  pending: "bg-warning/15 text-warning-emphasis",
  processing: "bg-primary/15 text-primary",
  completed: "bg-success/15 text-success",
  failed: "bg-destructive/15 text-destructive",
};

export default function PayrollBankPayments() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [selectedBank, setSelectedBank] = useState<typeof AUSTRALIAN_BANKS[0] | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginForm, setLoginForm] = useState({ username: "", label: "" });
  const [otherUrl, setOtherUrl] = useState(""); // custom URL when bank === "other"
  const [bankPortalOpen, setBankPortalOpen] = useState(false);
  const [activeSession, setActiveSession] = useState<any>(null);

  // Fetch saved sessions
  const { data: sessions = [], isLoading: sessionsLoading } = useQuery({
    queryKey: ["payroll_bank_sessions", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_bank_sessions")
        .select("*")
        .eq("tenant_id", tenantId!)
        .eq("is_active", true)
        .order("last_used_at", { ascending: false, nullsFirst: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId,
  });

  // Fetch payment batches
  const { data: batches = [] } = useQuery({
    queryKey: ["payroll_payment_batches", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_payment_batches")
        .select("*, payroll_bank_sessions(bank_name, bank_code)")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId,
  });

  // Fetch pending payroll runs (approved but not paid)
  const { data: pendingPayroll = [] } = useQuery({
    queryKey: ["pending_payroll_for_banking", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("payroll_runs")
        .select("*")
        .eq("tenant_id", tenantId!)
        .in("status", ["approved", "processed"])
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId,
  });

  // Fetch pending expenses
  const { data: pendingExpenses = [] } = useQuery({
    queryKey: ["pending_expenses_for_banking", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select("*")
        .eq("tenant_id", tenantId!)
        .eq("status", "approved")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // Save bank session
  const saveSesstion = useMutation({
    mutationFn: async () => {
      if (!tenantId || !user || !selectedBank) throw new Error("Missing data");
      await insertMutation("payroll_bank_sessions", {
        tenant_id: tenantId,
        bank_code: selectedBank.code,
        bank_name: selectedBank.name,
        display_label: loginForm.label || `${selectedBank.name} - ${loginForm.username}`,
        login_username: loginForm.username,
        created_by: user.id,
        last_used_at: new Date().toISOString(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payroll_bank_sessions"] });
      setLoginOpen(false);
      setLoginForm({ username: "", label: "" });
      toast.success("Bank session saved — you can now quickly access it for future payments");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Delete session
  const deleteSession = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped.from("payroll_bank_sessions")
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq("id", id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payroll_bank_sessions"] });
      toast.success("Bank session removed");
    },
  });

  // Record a payment batch
  const recordBatch = useMutation({
    mutationFn: async ({ sessionId, type, amount, count, reference }: { sessionId: string; type: string; amount: number; count: number; reference: string }) => {
      if (!tenantId || !user) throw new Error("Not authenticated");
      // Update last_used_at
      await dbUntyped.from("payroll_bank_sessions")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", sessionId);
      await insertMutation("payroll_payment_batches", {
        tenant_id: tenantId,
        bank_session_id: sessionId,
        batch_type: type,
        batch_reference: reference,
        total_amount: amount,
        item_count: count,
        status: "completed",
        processed_at: new Date().toISOString(),
        processed_by: user.id,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["payroll_payment_batches"] });
      qc.invalidateQueries({ queryKey: ["payroll_bank_sessions"] });
      toast.success("Payment batch recorded");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Open bank portal for a saved session
  const openBankPortal = (session: any) => {
    const bank = AUSTRALIAN_BANKS.find((b) => b.code === session.bank_code);
    if (bank?.url) {
      window.open(bank.url, "_blank", "noopener,noreferrer");
    }
    setActiveSession(session);
    setBankPortalOpen(true);
    // Update last_used_at
    dbUntyped.from("payroll_bank_sessions")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", session.id);
  };

  // Start new bank login
  const handleBankSelect = (bank: typeof AUSTRALIAN_BANKS[0]) => {
    setSelectedBank(bank);
    // Check if we already have a saved session for this bank
    const existing = sessions.find((s: any) => s.bank_code === bank.code);
    if (existing) {
      openBankPortal(existing);
    } else {
      setLoginOpen(true);
    }
  };

  const totalPendingPayroll = pendingPayroll.reduce((s: number, r: any) => s + Number(r.total_net || 0), 0);
  const totalPendingExpenses = pendingExpenses.reduce((s: number, r: any) => s + Number(r.amount || 0), 0);

  return (
    <div className="space-y-6">
      {/* Security notice */}
      <Card className="border-primary/30 bg-primary/5">
        <CardContent className="p-4 flex items-start gap-3">
          <Shield className="h-5 w-5 text-primary mt-0.5 shrink-0" />
          <div>
            <p className="font-medium text-sm">Secure Bank Payment Portal</p>
            <p className="text-xs text-muted-foreground mt-1">
              Bank logins open directly in your bank's official website. ProtectorCare never stores your banking password — 
              we only save your username and bank preference for quick access. All payments are processed through 
              your bank's own secure platform.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Payment Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <Banknote className="h-4 w-4 text-primary" />
              Pending Payroll
            </div>
            <p className="text-xl font-bold text-primary">A${totalPendingPayroll.toFixed(2)}</p>
            <p className="text-xs text-muted-foreground">{pendingPayroll.length} run(s) awaiting payment</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <CreditCard className="h-4 w-4 text-warning-emphasis" />
              Pending Expenses
            </div>
            <p className="text-xl font-bold text-warning-emphasis">A${totalPendingExpenses.toFixed(2)}</p>
            <p className="text-xs text-muted-foreground">{pendingExpenses.length} expense(s) approved</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground mb-1">
              <Landmark className="h-4 w-4 text-success" />
              Saved Banks
            </div>
            <p className="text-xl font-bold text-success">{sessions.length}</p>
            <p className="text-xs text-muted-foreground">Quick-access bank sessions</p>
          </CardContent>
        </Card>
      </div>

      {/* Saved Bank Sessions — Quick Access */}
      {sessions.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Lock className="h-4 w-4 text-primary" />
              Your Saved Banks — Quick Access
            </CardTitle>
            <CardDescription>Click to open your bank's portal and process pending payments</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {sessions.map((session: any) => {
                const bank = AUSTRALIAN_BANKS.find((b) => b.code === session.bank_code);
                return (
                  <Card
                    key={session.id}
                    className="cursor-pointer hover:border-primary/50 hover:shadow-md transition-all group"
                    onClick={() => openBankPortal(session)}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between">
                        <div className="flex items-center gap-3">
                          <div className={`w-10 h-10 rounded-lg ${bank?.color || "bg-muted"} flex items-center justify-center text-white text-lg`}>
                            {bank?.logo || "🏦"}
                          </div>
                          <div>
                            <p className="font-medium text-sm">{session.display_label || session.bank_name}</p>
                            <p className="text-xs text-muted-foreground">{session.login_username}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity text-destructive"
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteSession.mutate(session.id);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                          <ExternalLink className="h-4 w-4 text-muted-foreground group-hover:text-primary transition-colors" />
                        </div>
                      </div>
                      {session.last_used_at && (
                        <p className="text-[10px] text-muted-foreground mt-2">
                          Last used: {new Date(session.last_used_at).toLocaleDateString("en-AU")}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Bank Directory */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Landmark className="h-4 w-4" />
            {sessions.length > 0 ? "Add Another Bank" : "Select Your Business Bank"}
          </CardTitle>
          <CardDescription>Choose your bank to open their secure login portal</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {AUSTRALIAN_BANKS.map((bank) => {
              const hasSaved = sessions.some((s: any) => s.bank_code === bank.code);
              return (
                <button
                  key={bank.code}
                  onClick={() => handleBankSelect(bank)}
                  className="flex flex-col items-center gap-2 p-4 rounded-lg border border-border hover:border-primary/50 hover:bg-accent/50 transition-all text-center group relative"
                >
                  <div className={`w-12 h-12 rounded-xl ${bank.color} flex items-center justify-center text-white text-xl shadow-sm group-hover:scale-105 transition-transform`}>
                    {bank.logo}
                  </div>
                  <span className="text-xs font-medium leading-tight">{bank.name}</span>
                  {hasSaved && (
                    <Badge variant="outline" className="text-[9px] px-1 py-0 absolute top-1 right-1">
                      <CheckCircle className="h-2.5 w-2.5 mr-0.5" />
                      Saved
                    </Badge>
                  )}
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Pending Payments Detail */}
      {(pendingPayroll.length > 0 || pendingExpenses.length > 0) && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Clock className="h-4 w-4 text-warning-emphasis" />
              Pending Payments
            </CardTitle>
            <CardDescription>Payroll runs and expenses awaiting bank payment</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead>Period / Date</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingPayroll.map((run: any) => (
                  <TableRow key={run.id}>
                    <TableCell><Badge variant="outline" className="text-xs">Payroll</Badge></TableCell>
                    <TableCell className="font-medium">{run.run_number}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{run.period_start} → {run.period_end}</TableCell>
                    <TableCell className="text-right font-semibold">A${Number(run.total_net).toFixed(2)}</TableCell>
                    <TableCell><Badge className="bg-warning/15 text-warning-emphasis text-xs">{run.status}</Badge></TableCell>
                    <TableCell>
                      {sessions.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => {
                            openBankPortal(sessions[0]);
                          }}
                        >
                          <ArrowRight className="h-3 w-3 mr-1" />
                          Pay via Bank
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {pendingExpenses.map((exp: any) => (
                  <TableRow key={exp.id}>
                    <TableCell><Badge variant="secondary" className="text-xs">Expense</Badge></TableCell>
                    <TableCell className="font-medium">{exp.description || "Expense"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{new Date(exp.expense_date).toLocaleDateString("en-AU")}</TableCell>
                    <TableCell className="text-right font-semibold">A${Number(exp.amount).toFixed(2)}</TableCell>
                    <TableCell><Badge className="bg-primary/15 text-primary text-xs">approved</Badge></TableCell>
                    <TableCell>
                      {sessions.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => openBankPortal(sessions[0])}
                        >
                          <ArrowRight className="h-3 w-3 mr-1" />
                          Pay via Bank
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {pendingPayroll.length === 0 && pendingExpenses.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      No pending payments
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Payment History */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <RefreshCw className="h-4 w-4" />
            Payment History
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead>Bank</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Items</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {batches.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                    No payment batches recorded yet. Process payments through your bank to see history here.
                  </TableCell>
                </TableRow>
              ) : (
                batches.map((batch: any) => (
                  <TableRow key={batch.id}>
                    <TableCell className="font-medium">{batch.batch_reference}</TableCell>
                    <TableCell>{batch.payroll_bank_sessions?.bank_name || "—"}</TableCell>
                    <TableCell><Badge variant="outline" className="text-xs capitalize">{batch.batch_type}</Badge></TableCell>
                    <TableCell>{batch.item_count}</TableCell>
                    <TableCell className="text-right font-semibold">A${Number(batch.total_amount).toFixed(2)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {batch.processed_at ? new Date(batch.processed_at).toLocaleDateString("en-AU") : "—"}
                    </TableCell>
                    <TableCell>
                      <Badge className={batchStatusColors[batch.status] || ""}>{batch.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Bank Login / Save Session Dialog */}
      <Dialog open={loginOpen} onOpenChange={setLoginOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock className="h-5 w-5 text-primary" />
              Save Bank for Quick Access
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {selectedBank && (
              <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                <div className={`w-10 h-10 rounded-lg ${selectedBank.color} flex items-center justify-center text-white text-lg`}>
                  {selectedBank.logo}
                </div>
                <div>
                  <p className="font-medium">{selectedBank.name}</p>
                  <p className="text-xs text-muted-foreground">Business Banking Portal</p>
                </div>
              </div>
            )}

            <div className="p-3 rounded-lg bg-primary/5 border border-primary/20">
              <p className="text-xs text-muted-foreground">
                <Shield className="h-3 w-3 inline mr-1" />
                Your banking password is <strong>never stored</strong>. We only save your username 
                and bank preference so you can quickly access your bank portal for future payments.
              </p>
            </div>

            <div className="space-y-2">
              <Label>Login Username / Customer ID</Label>
              <Input
                placeholder="e.g. business_admin_01"
                value={loginForm.username}
                onChange={(e) => setLoginForm((f) => ({ ...f, username: e.target.value }))}
              />
            </div>

            <div className="space-y-2">
              <Label>Display Label (optional)</Label>
              <Input
                placeholder={`e.g. ${selectedBank?.name || "Bank"} — Operations Account`}
                value={loginForm.label}
                onChange={(e) => setLoginForm((f) => ({ ...f, label: e.target.value }))}
              />
            </div>

            <div className="flex gap-2">
              <Button
                className="flex-1"
                onClick={() => {
                  saveSesstion.mutate();
                  const url = selectedBank?.code === "other" ? otherUrl.trim() : selectedBank?.url;
                  if (url) {
                    window.open(url, "_blank", "noopener,noreferrer");
                  }
                }}
                disabled={!loginForm.username || (selectedBank?.code === "other" && !otherUrl.trim()) || saveSesstion.isPending}
              >
                {saveSesstion.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <ExternalLink className="h-4 w-4 mr-2" />
                )}
                Save & Open Bank Portal
              </Button>
            </div>

            {selectedBank?.code === "other" && (
              <div className="space-y-2">
                <Label>Bank Portal URL</Label>
                <Input placeholder="https://your-bank.com.au/login" value={otherUrl} onChange={(e) => setOtherUrl(e.target.value)} />
                <p className="text-xs text-muted-foreground">Enter the URL for your bank's business banking login</p>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Post-Banking Confirmation Dialog */}
      <Dialog open={bankPortalOpen} onOpenChange={setBankPortalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle className="h-5 w-5 text-success" />
              Record Payment Completion
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              After completing payments in your bank portal, record the batch here so ProtectorCare can track it.
            </p>

            {activeSession && (
              <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                <Landmark className="h-5 w-5 text-primary" />
                <div>
                  <p className="font-medium text-sm">{activeSession.display_label || activeSession.bank_name}</p>
                  <p className="text-xs text-muted-foreground">{activeSession.login_username}</p>
                </div>
              </div>
            )}

            {totalPendingPayroll > 0 && (
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => {
                  if (!activeSession) return;
                  recordBatch.mutate({
                    sessionId: activeSession.id,
                    type: "payroll",
                    amount: totalPendingPayroll,
                    count: pendingPayroll.length,
                    reference: `PAY-${new Date().toISOString().slice(0, 10)}-${pendingPayroll.length}`,
                  });
                  setBankPortalOpen(false);
                }}
              >
                <span className="flex items-center gap-2">
                  <Banknote className="h-4 w-4" />
                  Mark Payroll as Paid
                </span>
                <span className="font-semibold">A${totalPendingPayroll.toFixed(2)}</span>
              </Button>
            )}

            {totalPendingExpenses > 0 && (
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => {
                  if (!activeSession) return;
                  recordBatch.mutate({
                    sessionId: activeSession.id,
                    type: "expenses",
                    amount: totalPendingExpenses,
                    count: pendingExpenses.length,
                    reference: `EXP-${new Date().toISOString().slice(0, 10)}-${pendingExpenses.length}`,
                  });
                  setBankPortalOpen(false);
                }}
              >
                <span className="flex items-center gap-2">
                  <CreditCard className="h-4 w-4" />
                  Mark Expenses as Paid
                </span>
                <span className="font-semibold">A${totalPendingExpenses.toFixed(2)}</span>
              </Button>
            )}

            <Button
              variant="ghost"
              className="w-full"
              onClick={() => setBankPortalOpen(false)}
            >
              Close — I'll record later
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
