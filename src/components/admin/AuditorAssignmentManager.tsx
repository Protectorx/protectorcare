import { useState, useEffect } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, Trash2, ShieldCheck, Loader2, Copy, KeyRound, Check } from "lucide-react";
import { AuditorTierCard } from "@/components/auditor/AuditorTierCard";
import { useAuditorSeatSummary } from "@/hooks/use-auditor-seat-summary";

type Assignment = {
  id: string; auditor_user_id: string; auditor_email: string | null; auditor_name: string | null;
  tenant_id: string; tenant_name: string | null; status: string; result: string | null;
  result_notes: string | null; assigned_at: string; result_submitted_at: string | null; result_confirmed_at: string | null;
};
type TenantRow = { id: string; name: string };

const statusColors: Record<string, string> = {
  active: "bg-success/10 text-success border-success/20",
  result_submitted: "bg-warning/10 text-warning-emphasis border-warning/20",
  completed: "bg-info/10 text-info border-info/20",
  revoked: "bg-destructive/10 text-destructive border-destructive/20",
  expired: "bg-muted text-muted-foreground",
  requested: "bg-muted text-muted-foreground",
};
const statusLabel: Record<string, string> = {
  active: "Active", result_submitted: "Result submitted", completed: "Completed",
  revoked: "Revoked", expired: "Expired", requested: "Legacy request",
};

export function AuditorAssignmentManager() {
  const { hasRole } = useAuth();
  const isPlatform = hasRole("platform_admin");
  // Every main tenant's company_admin can manage auditors for their OWN organisation; platform_admin
  // (PRTCAS) manages across all tenants. Server RPCs + the create-auditor fn enforce the tenant scoping.
  const canManage = isPlatform || hasRole("company_admin");
  const queryClient = useQueryClient();
  // A tenant admin issues auditor logins for their own organisation only while the Auditor Portal module
  // (which requires Compliance Docs) is on. The DB trigger on auditor_assignments enforces the same rule.
  const { data: seats } = useAuditorSeatSummary(canManage && !isPlatform);
  const moduleBlocked = !isPlatform && seats?.module_enabled === false;

  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [minted, setMinted] = useState<{ email: string; password: string; tenant: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const { data: assignments = [], isLoading, error } = useQuery({
    queryKey: ["prtcas_auditor_assignments"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Assignment[]>("prtcas_list_auditor_assignments");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: canManage,
  });

  const { data: tenants = [], error: tenantsError } = useQuery({
    queryKey: ["prtcas_auditable_tenants"],
    queryFn: async () => {
      const { data, error } = await dbRpc<TenantRow[]>("prtcas_list_auditable_tenants");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: canManage && open,
  });

  // A company_admin can only audit their own org, so the picker returns exactly one tenant — pre-select it.
  useEffect(() => {
    if (open && !tenantId && tenants.length === 1) setTenantId(tenants[0].id);
  }, [open, tenants, tenantId]);

  const mintMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("create-auditor", {
        body: { email: email.trim().toLowerCase(), full_name: fullName.trim(), tenant_id: tenantId },
      });
      if (error) throw new Error(error.message);
      if ((data as any)?.error) throw new Error((data as any).error);
      return data as { credentials: { email: string; password: string }; tenant_name: string };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["prtcas_auditor_assignments"] });
      queryClient.invalidateQueries({ queryKey: ["auditor_seat_summary"] });
      setMinted({ email: data.credentials.email, password: data.credentials.password, tenant: data.tenant_name });
      setEmail(""); setFullName(""); setTenantId("");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const confirmMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("prtcas_confirm_audit_result", { _assignment_id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["prtcas_auditor_assignments"] });
      queryClient.invalidateQueries({ queryKey: ["auditor_seat_summary"] });
      toast.success("Result confirmed — auditor access ended");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("prtcas_revoke_auditor", { _assignment_id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["prtcas_auditor_assignments"] });
      queryClient.invalidateQueries({ queryKey: ["auditor_seat_summary"] });
      toast.success("Auditor access revoked");
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (!canManage) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" /> External audits
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Your organisation's admin can issue an external auditor a dedicated login. Auditor findings
            appear in <span className="font-medium">Audit Reports</span> for your team to action.
          </p>
        </CardContent>
      </Card>
    );
  }

  const active = assignments.filter((a) => a.status === "active");
  const submitted = assignments.filter((a) => a.status === "result_submitted");
  const past = assignments.filter((a) => !["active", "result_submitted"].includes(a.status));

  const copyCreds = () => {
    if (!minted) return;
    navigator.clipboard.writeText(`Auditor login for ${minted.tenant}\nURL: ${window.location.origin}/login\nEmail: ${minted.email}\nPassword: ${minted.password}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const renderTable = (items: Assignment[], kind: "active" | "submitted" | "past") => (
    items.length === 0 ? (
      <p className="text-center text-sm text-muted-foreground py-8">None.</p>
    ) : (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Auditor</TableHead>
            <TableHead>Auditing</TableHead>
            <TableHead>Status</TableHead>
            {kind !== "active" && <TableHead>Result</TableHead>}
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((a) => (
            <TableRow key={a.id}>
              <TableCell>
                <div className="font-medium">{a.auditor_name || a.auditor_email?.split("@")[0] || "Auditor"}</div>
                <div className="text-xs text-muted-foreground">{a.auditor_email}</div>
              </TableCell>
              <TableCell className="text-sm">{a.tenant_name || a.tenant_id.slice(0, 8)}</TableCell>
              <TableCell>
                <Badge variant="outline" className={statusColors[a.status] || ""}>{statusLabel[a.status] || a.status}</Badge>
              </TableCell>
              {kind !== "active" && (
                <TableCell>
                  {a.result
                    ? <Badge variant={a.result === "pass" ? "default" : "destructive"}>{a.result === "pass" ? "✓ PASS" : "✗ FAIL"}</Badge>
                    : <span className="text-xs text-muted-foreground">—</span>}
                </TableCell>
              )}
              <TableCell>
                <div className="flex items-center gap-1">
                  {a.status === "result_submitted" && (
                    <Button variant="ghost" size="sm" className="text-info hover:text-info"
                      onClick={() => confirmMutation.mutate(a.id)} disabled={confirmMutation.isPending}
                      title="Confirm the auditor's result and end their access">
                      <Check className="h-3.5 w-3.5 mr-1" /> Confirm {a.result?.toUpperCase()} & end access
                    </Button>
                  )}
                  {["active", "result_submitted"].includes(a.status) && (
                    <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive"
                      onClick={() => revokeMutation.mutate(a.id)} disabled={revokeMutation.isPending}>
                      <Trash2 className="h-3.5 w-3.5 mr-1" /> Revoke
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    )
  );

  return (
    <div className="space-y-4">
    {!isPlatform && <AuditorTierCard />}
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" /> External auditor logins
          </CardTitle>
          <Button size="sm" className="gap-1.5" onClick={() => { setMinted(null); setOpen(true); }}
            disabled={moduleBlocked}
            title={moduleBlocked ? "Switch on the Auditor Portal module (requires Compliance Docs) in Apps & modules first" : undefined}>
            <Plus className="h-3.5 w-3.5" /> Create auditor login
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <p className="text-center text-sm text-destructive py-8">Couldn't load auditor logins. Refresh to retry.</p>
        ) : (
          <Tabs defaultValue={submitted.length > 0 ? "submitted" : "active"}>
            <TabsList>
              <TabsTrigger value="active">Active ({active.length})</TabsTrigger>
              <TabsTrigger value="submitted">Awaiting confirmation ({submitted.length})</TabsTrigger>
              <TabsTrigger value="past">Completed / revoked ({past.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="active">{renderTable(active, "active")}</TabsContent>
            <TabsContent value="submitted">{renderTable(submitted, "submitted")}</TabsContent>
            <TabsContent value="past">{renderTable(past, "past")}</TabsContent>
          </Tabs>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setMinted(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><KeyRound className="h-4 w-4" /> Create auditor login</DialogTitle>
          </DialogHeader>
          {minted ? (
            <div className="space-y-4 pt-2">
              <p className="text-sm text-muted-foreground">
                Login created for the audit of <span className="font-medium text-foreground">{minted.tenant}</span>.
                Hand these credentials to the auditor now — the password is shown once and can't be retrieved later.
              </p>
              <div className="rounded-md border bg-muted/40 p-3 text-sm font-mono space-y-1">
                <div><span className="text-muted-foreground">URL:&nbsp;&nbsp;&nbsp;</span>{window.location.origin}/login</div>
                <div><span className="text-muted-foreground">Email: </span>{minted.email}</div>
                <div><span className="text-muted-foreground">Pass:&nbsp;&nbsp;</span>{minted.password}</div>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={copyCreds}>
                  {copied ? <><Check className="h-4 w-4 mr-1" /> Copied</> : <><Copy className="h-4 w-4 mr-1" /> Copy handover text</>}
                </Button>
                <Button className="flex-1" onClick={() => { setOpen(false); setMinted(null); }}>Done</Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4 pt-2">
              <div className="space-y-2">
                <Label htmlFor="auditor-tenant">Provider to audit</Label>
                {tenantsError && <QueryError compact what="providers you can audit" error={tenantsError} />}
                <Select value={tenantId} onValueChange={setTenantId}>
                  <SelectTrigger id="auditor-tenant"><SelectValue placeholder="Choose the provider…" /></SelectTrigger>
                  <SelectContent>
                    {tenants.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="auditor-email">Auditor email</Label>
                <Input id="auditor-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="auditor@auditfirm.com.au" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="auditor-name">Auditor name (optional)</Label>
                <Input id="auditor-name" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Jane Auditor" />
              </div>
              <p className="text-xs text-muted-foreground">
                A dedicated read-only login is created and scoped to this provider. Access ends when you confirm the
                auditor's pass/fail result — there is no time limit. A strong password is generated for you to hand over.
              </p>
              <Button className="w-full" onClick={() => mintMutation.mutate()}
                disabled={!email || !tenantId || mintMutation.isPending}>
                {mintMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Create login
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
    </div>
  );
}
