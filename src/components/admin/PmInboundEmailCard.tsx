// PRTCAS-only: plan-manager invoice email intake (G4). Reads get_platform_inbound_email, changes it with
// set_platform_inbound_email, and checks the receiving side through pm-invoice-email-inbound's
// config_status (secrets set — never their values — and the domain's MX). The inbound domain is an open
// owner decision, so the card starts empty and intake off.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { QueryError } from "@/components/QueryError";
import { CheckCircle2, CircleDashed, XCircle, Inbox, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { inboundEmailError, normaliseInboundDomain, type InboundEmailState, type InboundStatus } from "@/lib/pm-inbound-email";

function Tick({ state }: { state: "ok" | "bad" | "unknown" }) {
  if (state === "ok") return <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="done" />;
  if (state === "bad") return <XCircle className="h-4 w-4 shrink-0 text-destructive" aria-label="not done" />;
  return <CircleDashed className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="not checked" />;
}

export function PmInboundEmailCard() {
  const qc = useQueryClient();
  const stateQ = useQuery({
    queryKey: ["platform_inbound_email"],
    queryFn: async () => {
      const { data, error } = await dbRpc<InboundEmailState>("get_platform_inbound_email");
      if (error) throw new Error(inboundEmailError(error.message));
      return data as InboundEmailState;
    },
    meta: { errorInline: true },
  });
  const [domain, setDomain] = useState("");
  const [confirmOn, setConfirmOn] = useState(false);
  useEffect(() => { if (stateQ.data) setDomain(stateQ.data.domain ?? ""); }, [stateQ.data]);

  const normalised = normaliseInboundDomain(domain);
  const checkDomain = normalised.ok ? normalised.domain : stateQ.data?.domain ?? null;

  const statusQ = useQuery({
    queryKey: ["pm_inbound_status", checkDomain],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("pm-invoice-email-inbound", {
        body: { action: "config_status", domain: checkDomain ?? undefined },
      });
      if (error || (data as { error?: string } | null)?.error) {
        throw new Error(await edgeFunctionMessage(error, data, "Couldn't check the receiving side"));
      }
      return data as InboundStatus;
    },
    enabled: stateQ.isSuccess,
    meta: { errorInline: true },
  });

  const save = useMutation({
    mutationFn: async (v: { domain: string | null; enabled: boolean }) => {
      const { error } = await dbRpc("set_platform_inbound_email", { _domain: v.domain, _enabled: v.enabled });
      if (error) throw new Error(inboundEmailError(error.message));
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["platform_inbound_email"] });
      toast.success(v.enabled ? `Email intake is on for ${v.domain}` : "Email intake is off");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const s = stateQ.data;
  const st = statusQ.data;
  const dirty = !!s && (normalised.ok ? normalised.domain : null) !== (s.domain ?? null);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between text-sm">
          <span className="flex items-center gap-2"><Inbox className="h-4 w-4" /> Plan-manager invoice email intake</span>
          {s && <Badge variant={s.enabled ? "default" : "secondary"}>{s.enabled ? `On · ${s.domain}` : "Off"}</Badge>}
        </CardTitle>
        <CardDescription>
          PRTCAS only. When on, every plan-management firm gets its own address (pm-xxxxxxxxxxxx@domain) and emailed
          invoices land in its intake queue. While off, firms are told email intake is unavailable.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {stateQ.isError ? <QueryError compact what="the email intake setting" error={stateQ.error} onRetry={() => stateQ.refetch()} retrying={stateQ.isFetching} />
          : !s ? <p className="text-sm text-muted-foreground">Loading…</p>
          : (
            <>
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="pm-inbound-domain">Inbound domain</Label>
                  <Input id="pm-inbound-domain" placeholder="Not chosen yet (owner decision)" value={domain} onChange={(e) => setDomain(e.target.value)} disabled={s.enabled} />
                  {domain && "error" in normalised && <p className="text-xs text-destructive">{normalised.error}</p>}
                  {s.enabled && <p className="text-xs text-muted-foreground">Turn intake off to change the domain.</p>}
                </div>
                <Button variant="outline" disabled={!dirty || s.enabled || (!normalised.ok && domain.trim() !== "") || save.isPending}
                  onClick={() => save.mutate({ domain: normalised.ok ? normalised.domain : null, enabled: false })}>
                  Save domain
                </Button>
              </div>

              <div className="flex items-center justify-between rounded-md border p-3">
                <div>
                  <p className="text-sm font-medium">Accept invoices by email</p>
                  <p className="text-xs text-muted-foreground">
                    {s.updated_at ? `Last changed ${new Date(s.updated_at).toLocaleString("en-AU")}${s.updated_by_name ? ` by ${s.updated_by_name}` : ""}` : "Never switched on"}
                    {` · ${s.firm_mailboxes} firm address${s.firm_mailboxes === 1 ? "" : "es"} issued`}
                  </p>
                </div>
                <Switch
                  aria-label="Accept invoices by email"
                  checked={s.enabled}
                  disabled={save.isPending || (!s.enabled && (!s.domain || dirty))}
                  onCheckedChange={(on) => { if (on) setConfirmOn(true); else save.mutate({ domain: s.domain, enabled: false }); }}
                />
              </div>
              {!s.enabled && !s.domain && <p className="text-xs text-muted-foreground">Save a domain first — intake can&apos;t be switched on without one.</p>}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Setup checklist</p>
                  <Button size="sm" variant="ghost" onClick={() => statusQ.refetch()} disabled={statusQ.isFetching}>
                    <RefreshCw className={`mr-1 h-3.5 w-3.5 ${statusQ.isFetching ? "animate-spin" : ""}`} />Check again
                  </Button>
                </div>
                {statusQ.isError && <QueryError compact what="the receiving-side check" error={statusQ.error} onRetry={() => statusQ.refetch()} retrying={statusQ.isFetching} />}
                <ul className="space-y-1.5 text-sm">
                  <li className="flex items-start gap-2">
                    <Tick state={!st?.mx ? "unknown" : st.mx.points_to_ses ? "ok" : st.mx.checked ? "bad" : "unknown"} />
                    <span>
                      MX record for {checkDomain ?? "the domain"} → <code className="text-xs">inbound-smtp.{st?.region ?? "<region>"}.amazonaws.com</code>
                      {st?.mx?.checked && <span className="block text-xs text-muted-foreground">{st.mx.records.length ? `Found: ${st.mx.records.join(", ")}` : "No MX record found."}</span>}
                      {st?.mx?.error && <span className="block text-xs text-muted-foreground">{st.mx.error}</span>}
                      {!checkDomain && <span className="block text-xs text-muted-foreground">Enter a domain to check.</span>}
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Tick state="unknown" />
                    <span>
                      SES receipt rule for the domain: S3 action into the bucket below, publishing to the SNS topic below, with this
                      function&apos;s URL subscribed over HTTPS
                      <span className="block text-xs text-muted-foreground">Check in the AWS console — not visible from here.</span>
                    </span>
                  </li>
                  {(st?.secrets ?? []).map((sec) => (
                    <li key={sec.name} className="flex items-start gap-2">
                      <Tick state={sec.set ? "ok" : sec.required ? "bad" : "unknown"} />
                      <span><code className="text-xs">{sec.name}</code>{!sec.required && " (optional)"} <span className="text-xs text-muted-foreground">— {sec.purpose}</span></span>
                    </li>
                  ))}
                  {statusQ.isLoading && <li className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Checking secrets…</li>}
                </ul>
              </div>
            </>
          )}
      </CardContent>
      <ConfirmActionDialog
        open={confirmOn}
        onOpenChange={setConfirmOn}
        title={`Turn on email intake for ${s?.domain ?? ""}?`}
        confirmLabel="Turn on"
        description={<>
          <p>Every plan-management firm will be shown its own intake address on this domain.</p>
          {st && !st.secrets_ok && <p className="text-destructive">Some required secrets are not set — mail sent now would be refused.</p>}
          {st?.mx && !st.mx.points_to_ses && <p className="text-destructive">The domain&apos;s MX does not point at SES inbound yet — mail would bounce.</p>}
          {!st && <p>The receiving side couldn&apos;t be checked.</p>}
        </>}
        onConfirm={() => { setConfirmOn(false); if (s?.domain) save.mutate({ domain: s.domain, enabled: true }); }}
      />
    </Card>
  );
}
