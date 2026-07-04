import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Receipt, FileText, Settings as SettingsIcon, Send, RefreshCw, ShieldCheck, AlertTriangle, KeyRound, Loader2, Copy } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dbUntyped } from "@/integrations/supabase/db";

type Centre = { id: string; name: string };

type ClaimRow = {
  id: string; centre_id: string; booking_id: string; enrolment_id: string;
  week_start: string; hours_attended: number; hourly_fee_cents: number;
  ccs_percent: number; ccs_subsidy_cents: number; parent_gap_cents: number;
  status: string; submitted_at: string | null; ccs_error_code: string | null;
  ccs_error_message: string | null;
};

type DailyReport = {
  id: string; enrolment_id: string; report_date: string;
  meals: unknown; sleep: unknown; activities: unknown;
  mood: string | null; educator_notes: string | null; signed_off_at: string | null;
};

type Enrolment = {
  id: string; centre_id: string;
  child_first_name: string; child_last_name: string;
};

type CcssCred = {
  id: string; environment: string; software_id: string; client_id: string;
  status: string; key_expiry: string | null; key_fingerprint: string | null;
  last_authenticated_at: string | null;
};

const fmtMoney = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const TODAY = () => new Date().toISOString().slice(0, 10);

/** Mondayise a date for week_start (ISO week, Monday=1). */
function mondayOf(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00Z");
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

export default function ChildcareBilling() {
  const { tenantId } = useAuth();
  const { childcare, isLoading: capLoading } = useTenantCapabilities();

  const centresQ = useQuery({
    queryKey: ["cc_centres", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("childcare_centres")
        .select("id, name")
        .is("deleted_at", null)
        .order("name");
      if (error) throw error;
      return (data ?? []) as unknown as Centre[];
    },
    enabled: !!tenantId && childcare,
  });

  const [centreId, setCentreId] = useState<string | null>(null);
  const activeCentreId = centreId ?? centresQ.data?.[0]?.id ?? null;

  if (capLoading) {
    return <div className="flex h-96 items-center justify-center text-muted-foreground">Loading…</div>;
  }
  if (!childcare) {
    return (
      <div className="container mx-auto p-6">
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Childcare module disabled</AlertTitle>
          <AlertDescription>
            Enable Childcare in Settings → Care Services to access billing & CCS claims.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="container mx-auto space-y-6 p-6">
      <Helmet>
        <title>Childcare Billing & CCS Claims</title>
        <meta name="description" content="Manage childcare daily reports, CCS subsidy claims, and CCS provider credentials." />
      </Helmet>

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Childcare Billing</h1>
          <p className="text-muted-foreground">Daily reports, CCS subsidy claims, and CCS provider setup.</p>
        </div>
        {centresQ.data && centresQ.data.length > 0 && (
          <div className="w-[260px]">
            <Label className="text-xs text-muted-foreground">Centre</Label>
            <Select value={activeCentreId ?? undefined} onValueChange={setCentreId}>
              <SelectTrigger><SelectValue placeholder="Select centre" /></SelectTrigger>
              <SelectContent>
                {centresQ.data.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
      </header>

      <Tabs defaultValue="claims" className="space-y-4">
        <TabsList>
          <TabsTrigger value="claims"><Receipt className="mr-2 h-4 w-4" />CCS Claims</TabsTrigger>
          <TabsTrigger value="reports"><FileText className="mr-2 h-4 w-4" />Daily Reports</TabsTrigger>
          <TabsTrigger value="setup"><SettingsIcon className="mr-2 h-4 w-4" />CCS Setup</TabsTrigger>
        </TabsList>

        <TabsContent value="claims">
          <CcsClaimsPanel centreId={activeCentreId} />
        </TabsContent>
        <TabsContent value="reports">
          <DailyReportsPanel centreId={activeCentreId} />
        </TabsContent>
        <TabsContent value="setup">
          <CcssSetupPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────
// CCS Claims Panel
// ───────────────────────────────────────────────────────────────────

function CcsClaimsPanel({ centreId }: { centreId: string | null }) {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [weekStart, setWeekStart] = useState(mondayOf(TODAY()));

  const ccssBlockedQ = useQuery({
    queryKey: ["ccss_submit_blocked", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("submit-ccs-claims", {
        body: { status_check: true },
      });
      if (!error) return { blocked: false as const };
      const payload = data as { integration_status_key?: string; message?: string } | null;
      if (payload?.integration_status_key) {
        return {
          blocked: true as const,
          integration_status_key: payload.integration_status_key,
          message: payload.message,
        };
      }
      return { blocked: true as const, integration_status_key: "ccss", message: error.message };
    },
    enabled: !!tenantId,
    retry: false,
  });

  const ccssIntegrationQ = useQuery({
    queryKey: ["integration_status", "ccss"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("integration_status")
        .select("integration_key, display_name, status_message, user_action, state")
        .eq("integration_key", "ccss")
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: ccssBlockedQ.data?.blocked === true,
  });

  const submitBlocked = ccssBlockedQ.data?.blocked === true;

  const claimsQ = useQuery({
    queryKey: ["cc_claims", centreId, weekStart],
    queryFn: async () => {
      if (!centreId) return [];
      const { data, error } = await supabase
        .from("childcare_ccs_claim_queue")
        .select("*")
        .eq("centre_id", centreId)
        .eq("week_start", weekStart)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as ClaimRow[];
    },
    enabled: !!centreId,
  });

  const enqueueM = useMutation({
    mutationFn: async () => {
      if (!centreId) throw new Error("No centre selected");
      const { data, error } = await supabase.functions.invoke("enqueue-ccs-claims", {
        body: { centre_id: centreId, week_start: weekStart },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      toast.success(`Enqueued ${data?.enqueued_count ?? 0} claim(s)${data?.skipped_count ? `, skipped ${data.skipped_count}` : ""}`);
      qc.invalidateQueries({ queryKey: ["cc_claims"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to enqueue claims"),
  });

  const submitM = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("submit-ccs-claims", { body: {} });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      // A 200 with an integration_status_key means CCSS live submission isn't
      // active yet — don't claim success.
      if (data?.integration_status_key) {
        toast.warning(data.message ?? "CCSS live submission isn't active yet — see Settings → Integrations.");
        return;
      }
      toast.success(`Submitted ${data?.submitted_count ?? 0}/${data?.claim_count ?? 0} claim(s)`);
      qc.invalidateQueries({ queryKey: ["cc_claims"] });
    },
    onError: (e: any) =>
      toast.error(e?.message ?? "Submission failed — CCSS integration may not be active. See Settings → Integrations."),
  });

  const totals = useMemo(() => {
    const rows = claimsQ.data ?? [];
    return {
      count: rows.length,
      hours: rows.reduce((s, r) => s + Number(r.hours_attended), 0),
      subsidy: rows.reduce((s, r) => s + r.ccs_subsidy_cents, 0),
      gap: rows.reduce((s, r) => s + r.parent_gap_cents, 0),
      pending: rows.filter(r => r.status === "pending").length,
      submitted: rows.filter(r => r.status === "submitted").length,
      errored: rows.filter(r => r.status === "error" || r.ccs_error_code).length,
    };
  }, [claimsQ.data]);

  if (!centreId) {
    return <Card><CardContent className="p-6 text-muted-foreground">Select a centre to view claims.</CardContent></Card>;
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Claim Queue — Week of {weekStart}</CardTitle>
          <CardDescription>
            Real-time: claims auto-enqueue when children are signed out at the kiosk. Use the manual batch
            for back-fills or weekly reconciliation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {submitBlocked && (
            <Alert>
              <ShieldCheck className="h-4 w-4" />
              <AlertTitle>
                CCSS submission unavailable
                {ccssBlockedQ.data?.integration_status_key && (
                  <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">
                    ({ccssBlockedQ.data.integration_status_key})
                  </span>
                )}
              </AlertTitle>
              <AlertDescription className="space-y-1">
                <p>{ccssBlockedQ.data?.message ?? ccssIntegrationQ.data?.status_message ?? "CCSS live submission is not available yet."}</p>
                {ccssIntegrationQ.data?.user_action && (
                  <p className="text-sm">{ccssIntegrationQ.data.user_action}</p>
                )}
                <Link to="/settings/integrations" className="text-sm font-medium underline">
                  View Integrations Status
                </Link>
              </AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor="weekStart" className="text-xs text-muted-foreground">Week starting (Monday)</Label>
              <Input id="weekStart" type="date" value={weekStart} onChange={e => setWeekStart(mondayOf(e.target.value))} className="w-[180px]" />
            </div>
            <Button variant="outline" onClick={() => enqueueM.mutate()} disabled={enqueueM.isPending}>
              <RefreshCw className={`mr-2 h-4 w-4 ${enqueueM.isPending ? "animate-spin" : ""}`} />
              Enqueue Week
            </Button>
            <Button
              onClick={() => submitM.mutate()}
              disabled={submitM.isPending || totals.pending === 0 || submitBlocked}
              title={submitBlocked ? "CCSS submission is not available — see Integrations Status" : undefined}
            >
              <Send className="mr-2 h-4 w-4" />
              Submit {totals.pending} Pending
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Claims" value={totals.count.toString()} />
            <Stat label="Hours" value={totals.hours.toFixed(1)} />
            <Stat label="CCS subsidy" value={fmtMoney(totals.subsidy)} />
            <Stat label="Family gap" value={fmtMoney(totals.gap)} />
            <Stat label="Errors" value={totals.errored.toString()} tone={totals.errored > 0 ? "warn" : "default"} />
          </div>

          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Booking</TableHead>
                  <TableHead className="text-right">Hours</TableHead>
                  <TableHead className="text-right">Hourly fee</TableHead>
                  <TableHead className="text-right">CCS %</TableHead>
                  <TableHead className="text-right">Subsidy</TableHead>
                  <TableHead className="text-right">Family gap</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {claimsQ.isLoading ? (
                  <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">Loading…</TableCell></TableRow>
                ) : (claimsQ.data?.length ?? 0) === 0 ? (
                  <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No claims for this week. Sign out attendees or click Enqueue Week.</TableCell></TableRow>
                ) : claimsQ.data!.map(r => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono text-xs">{r.booking_id.slice(0, 8)}</TableCell>
                    <TableCell className="text-right">{Number(r.hours_attended).toFixed(2)}</TableCell>
                    <TableCell className="text-right">{fmtMoney(r.hourly_fee_cents)}</TableCell>
                    <TableCell className="text-right">{Number(r.ccs_percent).toFixed(0)}%</TableCell>
                    <TableCell className="text-right text-emerald-600">{fmtMoney(r.ccs_subsidy_cents)}</TableCell>
                    <TableCell className="text-right">{fmtMoney(r.parent_gap_cents)}</TableCell>
                    <TableCell>
                      <ClaimStatusBadge row={r} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ClaimStatusBadge({ row }: { row: ClaimRow }) {
  if (row.ccs_error_code) {
    return <Badge variant="destructive" title={row.ccs_error_message ?? row.ccs_error_code}>{row.ccs_error_code}</Badge>;
  }
  if (row.status === "submitted") return <Badge variant="default">Submitted</Badge>;
  if (row.status === "pending") return <Badge variant="secondary">Pending</Badge>;
  return <Badge variant="outline">{row.status}</Badge>;
}

function Stat({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "warn" }) {
  return (
    <div className={`rounded-lg border p-3 ${tone === "warn" ? "border-destructive/50 bg-destructive/5" : ""}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold">{value}</div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────
// Daily Reports Panel
// ───────────────────────────────────────────────────────────────────

function DailyReportsPanel({ centreId }: { centreId: string | null }) {
  const qc = useQueryClient();
  const { tenantId } = useAuth();
  const [date, setDate] = useState(TODAY());
  const [enrolmentId, setEnrolmentId] = useState<string | null>(null);
  const [mood, setMood] = useState("");
  const [notes, setNotes] = useState("");

  const enrolsQ = useQuery({
    queryKey: ["cc_enrols_for_reports", centreId],
    queryFn: async () => {
      if (!centreId) return [];
      const { data, error } = await supabase
        .from("childcare_enrolments")
        .select("id, centre_id, child_first_name, child_last_name")
        .eq("centre_id", centreId)
        .eq("status", "active")
        .order("child_first_name");
      if (error) throw error;
      return (data ?? []) as unknown as Enrolment[];
    },
    enabled: !!centreId,
  });

  const reportsQ = useQuery({
    queryKey: ["cc_reports", centreId, date],
    queryFn: async () => {
      if (!centreId) return [];
      const { data, error } = await supabase
        .from("childcare_daily_reports")
        .select("*")
        .eq("report_date", date)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as DailyReport[];
    },
    enabled: !!centreId,
  });

  const saveM = useMutation({
    mutationFn: async () => {
      if (!enrolmentId) throw new Error("Pick a child");
      if (!tenantId) throw new Error("No tenant");
      const { error } = await dbUntyped.from("childcare_daily_reports").insert({
        tenant_id: tenantId,
        enrolment_id: enrolmentId,
        report_date: date,
        mood: mood || null,
        educator_notes: notes || null,
      } as any);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Daily report saved");
      setMood(""); setNotes("");
      qc.invalidateQueries({ queryKey: ["cc_reports"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  const enrolmentName = (id: string) => {
    const e = enrolsQ.data?.find(x => x.id === id);
    return e ? `${e.child_first_name} ${e.child_last_name}` : id.slice(0, 8);
  };

  if (!centreId) {
    return <Card><CardContent className="p-6 text-muted-foreground">Select a centre to record reports.</CardContent></Card>;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-1">
        <CardHeader>
          <CardTitle>New Report</CardTitle>
          <CardDescription>Quick capture for today's mood + notes.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label>Date</Label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div>
            <Label>Child</Label>
            <Select value={enrolmentId ?? undefined} onValueChange={setEnrolmentId}>
              <SelectTrigger><SelectValue placeholder="Select child" /></SelectTrigger>
              <SelectContent>
                {enrolsQ.data?.map(e => (
                  <SelectItem key={e.id} value={e.id}>{e.child_first_name} {e.child_last_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Mood</Label>
            <Select value={mood} onValueChange={setMood}>
              <SelectTrigger><SelectValue placeholder="Select mood" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="happy">Happy</SelectItem>
                <SelectItem value="settled">Settled</SelectItem>
                <SelectItem value="tired">Tired</SelectItem>
                <SelectItem value="upset">Upset</SelectItem>
                <SelectItem value="unwell">Unwell</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea rows={4} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Activities, meals, sleep, milestones…" />
          </div>
          <Button className="w-full" onClick={() => saveM.mutate()} disabled={saveM.isPending || !enrolmentId}>
            Save Report
          </Button>
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Reports for {date}</CardTitle>
          <CardDescription>{reportsQ.data?.length ?? 0} report(s).</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Child</TableHead>
                  <TableHead>Mood</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead>Signed off</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reportsQ.isLoading ? (
                  <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">Loading…</TableCell></TableRow>
                ) : (reportsQ.data?.length ?? 0) === 0 ? (
                  <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No reports yet for this date.</TableCell></TableRow>
                ) : reportsQ.data!.map(r => (
                  <TableRow key={r.id}>
                    <TableCell>{enrolmentName(r.enrolment_id)}</TableCell>
                    <TableCell>{r.mood ? <Badge variant="secondary">{r.mood}</Badge> : "—"}</TableCell>
                    <TableCell className="max-w-md truncate">{r.educator_notes ?? "—"}</TableCell>
                    <TableCell>{r.signed_off_at ? <Badge>Signed</Badge> : <Badge variant="outline">Draft</Badge>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────
// CCS Setup Panel
// ───────────────────────────────────────────────────────────────────

function CcssSetupPanel() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();

  const credQ = useQuery({
    queryKey: ["ccss_creds", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("tenant_ccss_credentials")
        .select("id, environment, software_id, client_id, status, key_expiry, key_fingerprint, last_authenticated_at")
        .order("environment");
      if (error) throw error;
      return (data ?? []) as unknown as CcssCred[];
    },
    enabled: !!tenantId,
  });

  const [form, setForm] = useState({ environment: "test", software_id: "", client_id: "" });
  const [genResult, setGenResult] = useState<{ jwk: unknown; fingerprint: string } | null>(null);

  // Generate + store the RSA signing key server-side (ccss-set-key edge function).
  // The private key never reaches the browser; we get back the public JWK to
  // register with CCS.
  const genKeyM = useMutation({
    mutationFn: async (credentialId: string) => {
      const { data, error } = await supabase.functions.invoke("ccss-set-key", {
        body: { credential_id: credentialId },
      });
      if (error) throw new Error(error.message);
      if ((data as any)?.error) throw new Error((data as any).error);
      return data as { public_key_jwk: unknown; fingerprint: string };
    },
    onSuccess: (data) => {
      setGenResult({ jwk: data.public_key_jwk, fingerprint: data.fingerprint });
      toast.success("Signing key generated — register the public key with CCS to finish setup.");
      qc.invalidateQueries({ queryKey: ["ccss_creds"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Key generation failed"),
  });

  const createM = useMutation({
    mutationFn: async () => {
      if (!form.software_id || !form.client_id) throw new Error("software_id and client_id required");
      const { error } = await dbUntyped.from("tenant_ccss_credentials").insert({
        environment: form.environment,
        software_id: form.software_id,
        client_id: form.client_id,
        status: "pending",
      } as any);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Credential created (pending key registration)");
      setForm({ environment: "test", software_id: "", client_id: "" });
      qc.invalidateQueries({ queryKey: ["ccss_creds"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Create failed"),
  });

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            CCS Provider Credentials
          </CardTitle>
          <CardDescription>
            One credential per environment (test/prod). Private keys are stored encrypted in Vault.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Environment</TableHead>
                  <TableHead>Software ID</TableHead>
                  <TableHead>Client ID</TableHead>
                  <TableHead>Key fingerprint</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Signing key</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {credQ.isLoading ? (
                  <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">Loading…</TableCell></TableRow>
                ) : (credQ.data?.length ?? 0) === 0 ? (
                  <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No credentials yet. Add one on the right.</TableCell></TableRow>
                ) : credQ.data!.map(c => (
                  <TableRow key={c.id}>
                    <TableCell><Badge variant="outline">{c.environment}</Badge></TableCell>
                    <TableCell className="font-mono text-xs">{c.software_id}</TableCell>
                    <TableCell className="font-mono text-xs">{c.client_id}</TableCell>
                    <TableCell className="font-mono text-xs">{c.key_fingerprint ? `${c.key_fingerprint.slice(0, 16)}…` : "—"}</TableCell>
                    <TableCell>
                      {c.status === "active" ? <Badge>Active</Badge>
                       : c.status === "pending" ? <Badge variant="secondary">Pending key</Badge>
                       : c.status === "expired" ? <Badge variant="destructive">Expired</Badge>
                       : <Badge variant="outline">{c.status}</Badge>}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant={c.status === "active" ? "outline" : "default"}
                        disabled={genKeyM.isPending}
                        onClick={() => genKeyM.mutate(c.id)}
                      >
                        {genKeyM.isPending && genKeyM.variables === c.id
                          ? <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                          : <KeyRound className="h-3 w-3 mr-1" />}
                        {c.status === "active" ? "Rotate key" : "Generate key"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {genResult && (
            <Alert className="mt-4 border-primary/30">
              <KeyRound className="h-4 w-4" />
              <AlertTitle>Register this public key with CCS</AlertTitle>
              <AlertDescription className="space-y-2">
                <p className="text-xs">Fingerprint: <span className="font-mono">{genResult.fingerprint}</span></p>
                <pre className="max-h-48 overflow-auto rounded bg-muted p-2 text-[11px] font-mono">{JSON.stringify(genResult.jwk, null, 2)}</pre>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => { navigator.clipboard.writeText(JSON.stringify(genResult.jwk)); toast.success("Public key JWK copied"); }}
                >
                  <Copy className="h-3 w-3 mr-1" /> Copy JWK
                </Button>
                <p className="text-xs text-muted-foreground">
                  The private key is stored encrypted in Vault and never leaves the server. Complete setup by
                  registering this public key in the CCS provider portal.
                </p>
              </AlertDescription>
            </Alert>
          )}

          <Alert className="mt-4">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Key setup</AlertTitle>
            <AlertDescription>
              Create a credential, then click <span className="font-medium">Generate key</span> to create and store
              the RSA signing key. Register the public key it returns with CCS to activate live submission.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Add Credential</CardTitle>
          <CardDescription>Register a new CCS provider for this tenant.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <Label>Environment</Label>
            <Select value={form.environment} onValueChange={v => setForm(f => ({ ...f, environment: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="test">Test (PEP)</SelectItem>
                <SelectItem value="prod">Production</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Software ID</Label>
            <Input value={form.software_id} onChange={e => setForm(f => ({ ...f, software_id: e.target.value }))} placeholder="e.g. CCS-SW-12345" />
          </div>
          <div>
            <Label>Client ID</Label>
            <Input value={form.client_id} onChange={e => setForm(f => ({ ...f, client_id: e.target.value }))} placeholder="e.g. PROV-AB1234" />
          </div>
          <Button className="w-full" onClick={() => createM.mutate()} disabled={createM.isPending}>
            Create Credential
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
