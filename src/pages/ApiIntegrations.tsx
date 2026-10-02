// API & integrations console (phase H): OAuth clients (secret shown ONCE),
// webhook endpoints with the redelivery console, and the ADM register with
// its generated APP 1 privacy-policy paragraph (mandatory 10 Dec 2026 —
// every tenant is an APP entity; none can rely on the small-business
// exemption). Tenant UX never surfaces AI; this page is the outward twin.
import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { KeyRound, Webhook, ScrollText, Copy, Plus, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { ModuleHeader } from "@/components/ModuleHeader";
import { webhookUrlError } from "@/lib/webhook-url";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { QueryError } from "@/components/QueryError";
import { PmInboundEmailCard } from "@/components/admin/PmInboundEmailCard";
import { usePrtcasOperator } from "@/hooks/use-prtcas-operator";

const ALL_SCOPES = ["roster:read", "claims:read", "participants:read", "bookings:write", "provider:read"];
const ALL_EVENTS = ["shift.completed", "timesheet.approved", "claim.rejected", "booking.confirmed", "screening.expiring", "incident.reported"];

export default function ApiIntegrations() {
  const { tenant, user } = useAuth();
  const isPrtcas = usePrtcasOperator();
  const qc = useQueryClient();
  const [clientOpen, setClientOpen] = useState(false);
  const [clientForm, setClientForm] = useState({ name: "", scopes: ["roster:read", "claims:read"] as string[], sandbox: true });
  const [freshSecret, setFreshSecret] = useState<{ client_id: string; client_secret: string } | null>(null);
  const [epOpen, setEpOpen] = useState(false);
  const [epForm, setEpForm] = useState({ url: "", events: ["claim.rejected"] as string[] });

  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);
  const { data: clients = [], error: clientsError, refetch: refetchClients } = useQuery({
    queryKey: ["api-clients", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("api_clients")
        .select("id, name, client_id, scopes, is_sandbox, revoked_at, last_used_at, created_at")
        .eq("tenant_id", tenant!.id).order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
  });

  const { data: endpoints = [], error: endpointsError, refetch: refetchEndpoints } = useQuery({
    queryKey: ["webhook-endpoints", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("webhook_endpoints")
        .select("id, url, secret, events, is_active, consecutive_failures, disabled_reason, created_at")
        .eq("tenant_id", tenant!.id).order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
  });

  const { data: deliveries = [] } = useQuery({
    queryKey: ["webhook-deliveries", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("webhook_deliveries")
        .select("id, endpoint_id, event_type, status, attempts, last_status_code, last_error, created_at, delivered_at")
        .eq("tenant_id", tenant!.id).order("created_at", { ascending: false }).limit(30);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
    refetchInterval: 60_000,
  });

  const { data: admRows = [] } = useQuery({
    queryKey: ["adm-register", tenant?.id],
    queryFn: async () => {
      const [defaults, overrides] = await Promise.all([
        dbRpc<Array<{ feature_key: string; feature_label: string; decision_kind: string; personal_information: string; active: boolean }>>("adm_register_defaults"),
        dbUntyped.from("adm_register").select("feature_key, active").eq("tenant_id", tenant!.id),
      ]);
      const over = new Map((overrides.data ?? []).map((o: { feature_key: string; active: boolean }) => [o.feature_key, o.active]));
      return (defaults.data ?? []).map((d) => ({
        ...d,
        active: over.has(d.feature_key) ? Boolean(over.get(d.feature_key)) : d.active,
        overridden: over.has(d.feature_key),
      }));
    },
    enabled: !!tenant,
  });

  const { data: paragraph = "" } = useQuery({
    queryKey: ["adm-paragraph", tenant?.id, admRows],
    queryFn: async () => {
      const { data, error } = await dbRpc<string>("adm_privacy_paragraph", { _tenant: tenant!.id });
      if (error) throw error;
      return data ?? "";
    },
    enabled: !!tenant,
  });

  const createClient = useMutation({
    mutationFn: async () => {
      if (!clientForm.name.trim()) throw new Error("Name the integration");
      const { data, error } = await dbRpc<{ client_id: string; client_secret: string }>("create_api_client", {
        _name: clientForm.name.trim(), _scopes: clientForm.scopes, _sandbox: clientForm.sandbox,
      });
      if (error) throw new Error(error.message);
      return data!;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["api-clients"] });
      setClientOpen(false);
      setFreshSecret(data);
      setClientForm({ name: "", scopes: ["roster:read", "claims:read"], sandbox: true });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const revokeClient = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped.from("api_clients")
        .update({ revoked_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["api-clients"] }); toast.success("Client revoked — existing tokens die within the hour."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const createEndpoint = useMutation({
    mutationFn: async () => {
      const urlErr = webhookUrlError(epForm.url);
      if (urlErr) throw new Error(urlErr);
      if (epForm.events.length === 0) throw new Error("Subscribe to at least one event");
      const { error } = await dbUntyped.from("webhook_endpoints").insert({
        tenant_id: tenant!.id, url: epForm.url.trim(), events: epForm.events,
        is_active: true, created_by: user?.id ?? null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }); setEpOpen(false); toast.success("Endpoint added — the signing secret is in the list below."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const redeliver = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("redeliver_webhook", { _delivery: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["webhook-deliveries"] }); qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }); toast.success("Queued for redelivery (endpoint re-armed if the breaker had tripped)."); },
    onError: (e: Error) => toast.error(e.message),
  });

  // An endpoint must be disable-able the moment its receiver is compromised or
  // retired — waiting for the failure breaker is not a security control.
  const toggleEndpoint = useMutation({
    mutationFn: async (ep: { id: string; is_active: boolean }) => {
      const { error } = await dbUntyped.from("webhook_endpoints").update(
        ep.is_active
          ? { is_active: false, disabled_reason: "disabled by an administrator" }
          : { is_active: true, disabled_reason: null, consecutive_failures: 0 },
      ).eq("id", ep.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, ep) => { qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }); toast.success(ep.is_active ? "Endpoint disabled — no further deliveries." : "Endpoint re-enabled — the failure counter was reset."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleAdm = useMutation({
    mutationFn: async (row: { feature_key: string; feature_label: string; decision_kind: string; personal_information: string; active: boolean }) => {
      const { error } = await dbUntyped.from("adm_register").upsert({
        tenant_id: tenant!.id, feature_key: row.feature_key,
        feature_label: row.feature_label, decision_kind: row.decision_kind,
        personal_information: row.personal_information,
        active: !row.active, updated_by: user?.id ?? null,
      }, { onConflict: "tenant_id,feature_key" });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["adm-register"] }); qc.invalidateQueries({ queryKey: ["adm-paragraph"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const apiBase = useMemo(() => `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/public-api`, []);
  const copy = (text: string, what: string) => {
    navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`));
  };

  return (
    <div className="space-y-4">
      <Helmet><title>API & integrations — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="API & integrations"
        description={<>
          OAuth2 client-credentials at <code className="text-xs">{apiBase}/v1</code> · idempotent
          POSTs · HMAC-signed webhooks · the ADM register behind the privacy policy.
        </>}
      />

      {/* ── API clients ─────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between">
            <span className="flex items-center gap-2"><KeyRound className="h-4 w-4" /> API clients</span>
            <Button size="sm" variant="outline" onClick={() => setClientOpen(true)}><Plus className="h-4 w-4 mr-1" /> Client</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1.5">
          {clientsError && <QueryError compact what="API clients" error={clientsError} onRetry={() => void refetchClients()} />}
          {!clientsError && clients.length === 0 && <p className="text-xs text-muted-foreground">No API clients yet.</p>}
          {clients.map((c: any) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2 border rounded px-2.5 py-1.5 text-sm">
              <span className="font-medium">{c.name}</span>
              <code className="text-xs text-muted-foreground">{c.client_id}</code>
              {c.is_sandbox && <Badge variant="secondary">sandbox</Badge>}
              {c.revoked_at && <Badge variant="destructive">revoked</Badge>}
              <span className="text-[11px] text-muted-foreground">{(c.scopes ?? []).join(" ")}</span>
              <span className="ml-auto text-[11px] text-muted-foreground">
                {c.last_used_at ? `used ${formatDistanceToNow(new Date(c.last_used_at), { addSuffix: true })}` : "never used"}
              </span>
              {!c.revoked_at && (
                <Button size="sm" variant="ghost" className="h-6 text-xs text-destructive" onClick={() => setRevoking({ id: c.id, name: c.name })}>Revoke</Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <ConfirmActionDialog
        open={!!revoking}
        onOpenChange={(o) => { if (!o) setRevoking(null); }}
        title={`Revoke ${revoking?.name ?? "this API client"}?`}
        description={<p>Every integration using this client stops working immediately: new tokens are refused and existing tokens are rejected. This cannot be undone — create a new client to reconnect.</p>}
        confirmLabel="Revoke client"
        destructive
        onConfirm={() => { if (revoking) revokeClient.mutate(revoking.id); setRevoking(null); }}
      />

      {/* ── Webhooks ────────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between">
            <span className="flex items-center gap-2"><Webhook className="h-4 w-4" /> Webhook endpoints</span>
            <Button size="sm" variant="outline" onClick={() => setEpOpen(true)}><Plus className="h-4 w-4 mr-1" /> Endpoint</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {endpointsError && <QueryError compact what="webhook endpoints" error={endpointsError} onRetry={() => void refetchEndpoints()} />}
          {!endpointsError && endpoints.length === 0 && <p className="text-xs text-muted-foreground">No endpoints. Events: {ALL_EVENTS.join(", ")}.</p>}
          {endpoints.map((e: any) => (
            <div key={e.id} className="border rounded px-2.5 py-1.5 text-sm space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <code className="text-xs">{e.url}</code>
                <Badge variant={e.is_active ? "default" : "destructive"}>{e.is_active ? "active" : "disabled"}</Badge>
                <span className="text-[11px] text-muted-foreground">{(e.events ?? []).join(" · ")}</span>
                <span className="ml-auto flex items-center gap-1">
                  <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => copy(e.secret, "Signing secret")}>
                    <Copy className="h-3 w-3 mr-1" /> Secret
                  </Button>
                  <Button size="sm" variant="ghost" className={`h-6 text-xs ${e.is_active ? "text-destructive" : ""}`}
                    disabled={toggleEndpoint.isPending}
                    onClick={() => toggleEndpoint.mutate({ id: e.id, is_active: e.is_active })}>
                    {e.is_active ? "Disable" : "Re-enable"}
                  </Button>
                </span>
              </div>
              {e.disabled_reason && <p className="text-[11px] text-destructive">{e.disabled_reason}</p>}
            </div>
          ))}
          {deliveries.length > 0 && (
            <div className="pt-1">
              <p className="text-xs font-medium mb-1">Recent deliveries</p>
              {deliveries.map((d: any) => (
                <div key={d.id} className="flex items-center gap-2 text-[11px] border-b last:border-0 py-1">
                  <Badge variant={d.status === "delivered" ? "default" : d.status === "pending" ? "secondary" : "destructive"} className="text-[10px]">{d.status}</Badge>
                  <span>{d.event_type}</span>
                  <span className="text-muted-foreground">{d.attempts} attempt(s){d.last_status_code ? ` · ${d.last_status_code}` : ""}{d.last_error ? ` · ${d.last_error}` : ""}</span>
                  <span className="ml-auto text-muted-foreground">{formatDistanceToNow(new Date(d.created_at), { addSuffix: true })}</span>
                  {(d.status === "failed" || d.status === "dead") && (
                    <Button size="sm" variant="ghost" className="h-5 text-[10px]" onClick={() => redeliver.mutate(d.id)}>
                      <RotateCcw className="h-3 w-3 mr-0.5" /> Redeliver
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Deliveries are signed <code>X-Signature: t=&lt;epoch&gt;,n=&lt;nonce&gt;,v1=HMAC-SHA256(secret, "t.n.body")</code> —
            reject anything older than 5 minutes. At-least-once with backoff to 24h; 10 consecutive
            failures trips the breaker.
          </p>
        </CardContent>
      </Card>

      {/* ── ADM register ────────────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2"><ScrollText className="h-4 w-4" /> Automated decision-making register</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Every automated or AI-driven capability, the personal information it uses, and the kind
            of decision it makes. The paragraph below belongs in your privacy policy (APP 1 —
            mandatory from 10 December 2026; every NDIS provider is an APP entity).
          </p>
          <div className="space-y-1">
            {admRows.map((r: any) => (
              <div key={r.feature_key} className="flex items-start gap-2 border rounded px-2.5 py-1.5 text-sm">
                <input type="checkbox" className="mt-1" checked={r.active} onChange={() => toggleAdm.mutate(r)} />
                <div className="min-w-0">
                  <p className="font-medium">{r.feature_label}{r.overridden && <Badge variant="outline" className="ml-2 text-[10px]">customised</Badge>}</p>
                  <p className="text-[11px] text-muted-foreground">{r.decision_kind} · uses: {r.personal_information}</p>
                </div>
              </div>
            ))}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label className="text-xs">Generated privacy-policy paragraph</Label>
              <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => copy(paragraph, "Paragraph")}>
                <Copy className="h-3 w-3 mr-1" /> Copy
              </Button>
            </div>
            <Textarea readOnly rows={8} value={paragraph} className="text-xs font-mono" />
          </div>
        </CardContent>
      </Card>

      {/* dialogs */}
      <Dialog open={clientOpen} onOpenChange={setClientOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New API client</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Integration name *</Label><Input value={clientForm.name} onChange={(e) => setClientForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. Practice-management sync" /></div>
            <div>
              <Label>Scopes</Label>
              <div className="space-y-1 mt-1">
                {ALL_SCOPES.map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={clientForm.scopes.includes(s)}
                      onChange={(e) => setClientForm((p) => ({
                        ...p, scopes: e.target.checked ? [...p.scopes, s] : p.scopes.filter((x) => x !== s),
                      }))} />
                    <code className="text-xs">{s}</code>
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={clientForm.sandbox} onChange={(e) => setClientForm((p) => ({ ...p, sandbox: e.target.checked }))} />
              Sandbox (real reads, simulated writes — nothing is ever created)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClientOpen(false)}>Cancel</Button>
            <Button onClick={() => createClient.mutate()} disabled={createClient.isPending}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!freshSecret} onOpenChange={(o) => { if (!o) setFreshSecret(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Copy the secret NOW</DialogTitle></DialogHeader>
          <p className="text-sm">This is the only time the secret is shown — we store only its hash.</p>
          <div className="space-y-2">
            <div><Label className="text-xs">client_id</Label>
              <div className="flex gap-2"><Input readOnly value={freshSecret?.client_id ?? ""} className="font-mono text-xs" />
                <Button size="sm" variant="outline" onClick={() => copy(freshSecret!.client_id, "client_id")}><Copy className="h-3 w-3" /></Button></div></div>
            <div><Label className="text-xs">client_secret</Label>
              <div className="flex gap-2"><Input readOnly value={freshSecret?.client_secret ?? ""} className="font-mono text-xs" />
                <Button size="sm" variant="outline" onClick={() => copy(freshSecret!.client_secret, "client_secret")}><Copy className="h-3 w-3" /></Button></div></div>
          </div>
          <DialogFooter><Button onClick={() => setFreshSecret(null)}>I've stored it</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={epOpen} onOpenChange={setEpOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New webhook endpoint</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>URL (https) *</Label><Input value={epForm.url} onChange={(e) => setEpForm((p) => ({ ...p, url: e.target.value }))} placeholder="https://example.com/hooks/protectorcare" /></div>
            <div>
              <Label>Events</Label>
              <div className="space-y-1 mt-1">
                {ALL_EVENTS.map((ev) => (
                  <label key={ev} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={epForm.events.includes(ev)}
                      onChange={(e) => setEpForm((p) => ({
                        ...p, events: e.target.checked ? [...p.events, ev] : p.events.filter((x) => x !== ev),
                      }))} />
                    <code className="text-xs">{ev}</code>
                  </label>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEpOpen(false)}>Cancel</Button>
            <Button onClick={() => createEndpoint.mutate()} disabled={createEndpoint.isPending}>Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* ── PRTCAS: plan-manager invoice email intake (platform switch) ───── */}
      {isPrtcas && <PmInboundEmailCard />}
    </div>
  );
}
