import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Plug, ShieldCheck, AlertTriangle, Info } from "lucide-react";
import { QueryError } from "@/components/QueryError";
import { useHelpStatus } from "@/lib/help/use-help-status";
import { HELP_STATUS_ROLES, describeHelpStatus } from "@/lib/help/ai-model";

type Status = {
  connected: boolean; provider?: string; endpoint_url?: string | null; model?: string | null;
  has_key?: boolean; verified_at?: string | null; last_used_at?: string | null; last_error?: string | null;
};

const PROVIDERS = [
  { value: "anthropic",    label: "Anthropic (Claude)",  needsKey: true,  needsUrl: false },
  { value: "openai",       label: "OpenAI (ChatGPT)",    needsKey: true,  needsUrl: false },
  { value: "mcp_endpoint", label: "MCP endpoint",        needsKey: false, needsUrl: true },
  { value: "ollama",       label: "Ollama (self-hosted)",needsKey: false, needsUrl: true },
] as const;

/**
 * Bring your own AI. Points AI-assisted onboarding at the tenant's own Claude, ChatGPT or MCP
 * endpoint, so inference runs on their account.
 *
 * The key is write-only from here: it is encrypted server-side under the same vault key the client-PII
 * columns use, and no client request can read it back — not even as ciphertext. This page can report
 * that a key EXISTS and never what it is.
 */
export default function AiConnection() {
  const { hasRole } = useAuth();
  const qc = useQueryClient();
  const canManage = hasRole("company_admin") || hasRole("platform_admin");
  const [provider, setProvider] = useState<string>("anthropic");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");

  const { data: status, isLoading, error: statusError, refetch, isFetching } = useQuery({
    queryKey: ["ai-connection-status"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Status>("ai_connection_status");
      if (error) throw new Error(error.message);
      return (data ?? { connected: false }) as Status;
    },
    meta: { errorInline: true },
  });

  const connect = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("set_ai_connection", {
        _provider: provider,
        _endpoint_url: endpointUrl.trim() || null,
        _model: model.trim() || null,
        _api_key: apiKey.trim() || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setApiKey("");
      toast.success("Connection saved — it will be verified on first use");
      qc.invalidateQueries({ queryKey: ["ai-connection-status"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const disconnect = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("clear_ai_connection");
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Disconnected — your credential has been deleted");
      qc.invalidateQueries({ queryKey: ["ai-connection-status"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const p = PROVIDERS.find((x) => x.value === provider)!;
  const canSubmit =
    canManage &&
    (!p.needsUrl || endpointUrl.trim().length > 0) &&
    // On an existing connection an empty key means "keep the current one".
    (!p.needsKey || apiKey.trim().length > 0 || !!status?.has_key);

  return (
    <div className="space-y-4">
      <Helmet><title>AI connection — ProtectorCare</title></Helmet>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Connect your API / MCP</h1>
        <p className="text-sm text-muted-foreground">
          Bring your own AI. Where a feature runs on your connection, the inference happens on your
          account and your key — so there is no allowance to run out of.
        </p>
      </div>

      {/* Naming the features rather than saying "powers AI features". The list is the honest claim:
          if something moves off this connection, this list is what has to change. */}
      <div className="rounded-md border bg-muted/40 p-3 text-sm">
        <p className="font-medium">What runs on your connection</p>
        <p className="text-muted-foreground">
          Every AI feature in ProtectorCare, once connected:
        </p>
        <ul className="mt-1 grid gap-0.5 text-muted-foreground sm:grid-cols-2">
          <li>· The in-app assistant</li>
          <li>· Help assistant AI answers</li>
          <li>· Automation agents</li>
          <li>· Form generation</li>
          <li>· Receipt scanning</li>
          <li>· Provider invoice reading</li>
          <li>· Claim document checks</li>
          <li>· Price schedule reading</li>
          <li>· Voice note translation</li>
          <li>· Support-coordination scoring</li>
          <li>· Sales and lead qualification</li>
        </ul>
        <p className="mt-2 text-muted-foreground">
          If a call on your connection fails we <strong>do not</strong> quietly re-run it on ours —
          you get the error, so a broken key is visible rather than silently absorbed.
        </p>
      </div>

      {isLoading ? (
        <Card><CardContent className="py-10 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking connection…
        </CardContent></Card>
      ) : statusError ? (
        // A failed check is not "No connection": saying so would invite connecting over a working one.
        <QueryError what="your AI connection" error={statusError} onRetry={() => void refetch()} retrying={isFetching} />
      ) : (
        <>
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Plug className="h-4 w-4" /> Status
                {status?.connected
                  ? <Badge variant="secondary" className="gap-1">
                      {status.verified_at ? <ShieldCheck className="h-3 w-3" /> : null}
                      {status.verified_at ? "connected & verified" : "connected, not yet verified"}
                    </Badge>
                  : <Badge variant="outline">not connected</Badge>}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {status?.connected ? (
                <>
                  <p className="text-muted-foreground">
                    Provider <strong>{status.provider}</strong>
                    {status.model ? <> · model <strong>{status.model}</strong></> : null}
                    {status.endpoint_url ? <> · endpoint <code className="text-xs">{status.endpoint_url}</code></> : null}
                    {status.has_key ? " · key stored" : " · no key stored"}
                  </p>
                  <HelpAssistantOnConnection />
                  {!status.verified_at && (
                    <p className="text-muted-foreground">
                      Not verified yet. A connection is only marked verified once a real call through it
                      succeeds — saving it here does not prove it works.
                    </p>
                  )}
                  {status.last_error && (
                    <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2.5">
                      <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
                      <p className="text-muted-foreground">Last attempt failed: {status.last_error}</p>
                    </div>
                  )}
                  {canManage && (
                    <Button size="sm" variant="outline" className="mt-1"
                      disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
                      {disconnect.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                      Disconnect and delete credential
                    </Button>
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">
                  No connection. AI-assisted onboarding uses your monthly fair-use allowance, and once
                  that is used, onboarding runs the full manual flow — it never stops working.
                </p>
              )}
            </CardContent>
          </Card>

          {canManage && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">
                  {status?.connected ? "Update connection" : "Connect"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Provider</Label>
                    <Select value={provider} onValueChange={setProvider}>
                      <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {PROVIDERS.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Model (optional)</Label>
                    <Input className="h-8 text-sm" value={model} onChange={(e) => setModel(e.target.value)}
                      placeholder="claude-opus-5" />
                  </div>
                  {p.needsUrl && (
                    <div className="sm:col-span-2">
                      <Label className="text-xs">Endpoint URL (https)</Label>
                      <Input className="h-8 text-sm" value={endpointUrl}
                        onChange={(e) => setEndpointUrl(e.target.value)} placeholder="https://mcp.example.com" />
                    </div>
                  )}
                  {p.needsKey && (
                    <div className="sm:col-span-2">
                      <Label className="text-xs">
                        API key {status?.has_key ? "(leave blank to keep the stored key)" : ""}
                      </Label>
                      <Input className="h-8 text-sm font-mono" type="password" autoComplete="off"
                        value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" />
                    </div>
                  )}
                </div>

                <div className="flex gap-2 rounded-md border bg-muted/40 p-2.5">
                  <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <p className="text-xs text-muted-foreground">
                    Your key is encrypted before it is stored and cannot be read back by anyone using
                    this application — including us through the normal interface. Only the server-side
                    onboarding job can decrypt it, and only to make the call you asked for. Endpoints
                    must be https. All AI-suggested fields remain human-confirmed, and clinical fields
                    always require confirmation regardless of which connection is used.
                  </p>
                </div>

                <Button size="sm" disabled={!canSubmit || connect.isPending} onClick={() => connect.mutate()}>
                  {connect.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                  {status?.connected ? "Save changes" : "Connect"}
                </Button>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Whether the help assistant runs on this connection, as ai-assistant's help_status reports it (the same
 * code path its calls use) — never inferred here. A failed check says so.
 */
function HelpAssistantOnConnection() {
  const { roles } = useAuth();
  const applies = roles.some((r) => HELP_STATUS_ROLES.includes(r));
  const help = useHelpStatus(applies);
  if (!applies) return null;
  if (help.isLoading) {
    return <p className="inline-flex items-center gap-2 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking what the help assistant runs on…</p>;
  }
  if (help.isError || !help.data) {
    return <p role="alert" className="text-destructive">Couldn't check what the help assistant runs on: {(help.error as Error | null)?.message ?? "no answer"}.</p>;
  }
  const h = help.data;
  const view = describeHelpStatus(h);
  if (h.provider === "tenant" && h.configured) {
    return <p className="text-muted-foreground">Help assistant AI answers use this connection · model <strong>{view.model}</strong></p>;
  }
  if (h.provider === "tenant") {
    return (
      <p className="text-muted-foreground">
        The help assistant can't use this connection right now, so it isn't asking any AI — it does not switch to ProtectorCare's AI instead.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground">
      The help assistant doesn't run on this connection
      {h.provider ? <> — it uses {view.ai} · model <strong>{view.model}</strong>.</> : ", and no other AI is set up, so it isn't asking any AI."}
    </p>
  );
}
