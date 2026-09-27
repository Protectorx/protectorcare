import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Shield,
  ShieldAlert,
  ShieldCheck,
  KeyRound,
  RefreshCw,
  PlusCircle,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

// ── Types matching the migration schema ──────────────────────────────

type ProdaEnv = "test" | "prod";
type ProdaStatus = "pending" | "active" | "expired" | "locked" | "revoked";

interface CredRow {
  id: string;
  environment: ProdaEnv;
  org_id: string;
  device_name: string;
  client_id: string;
  status: ProdaStatus;
  key_expiry: string | null;
  device_expiry: string | null;
  key_fingerprint: string | null;
  last_authenticated_at: string | null;
  last_refreshed_at: string | null;
  created_at: string;
}

interface AuditRow {
  id: string;
  credential_id: string | null;
  event_type: string;
  proda_error_code: string | null;
  message: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

// ── Helpers ──────────────────────────────────────────────────────────

function timeUntil(iso: string | null): { label: string; tone: "ok" | "warn" | "bad" } {
  if (!iso) return { label: "—", tone: "bad" };
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return { label: "expired", tone: "bad" };
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const label = days > 0 ? `${days}d ${hours}h` : `${hours}h`;
  if (days < 1) return { label, tone: "bad" };
  if (days < 3) return { label, tone: "warn" };
  return { label, tone: "ok" };
}

const TIME_TONE_CLASS: Record<"ok" | "warn" | "bad", string> = {
  ok:   "text-success",
  warn: "text-warning-emphasis font-medium",
  bad:  "text-destructive font-medium",
};

const DEVICE_TIME_TONE_CLASS: Record<"ok" | "warn" | "bad", string> = {
  ok:   "text-muted-foreground",
  warn: "text-warning-emphasis font-medium",
  bad:  "text-destructive font-medium",
};

function statusBadge(status: ProdaStatus) {
  const map: Record<ProdaStatus, { tone: string; icon: typeof Shield; label: string }> = {
    active:  { tone: "bg-success/10 text-success border-success/20",           icon: ShieldCheck, label: "Active" },
    pending: { tone: "bg-warning/10 text-warning-emphasis border-warning/20",           icon: Clock,       label: "Pending" },
    expired: { tone: "bg-destructive/10 text-destructive border-destructive/20", icon: ShieldAlert, label: "Expired" },
    locked:  { tone: "bg-destructive/10 text-destructive border-destructive/20", icon: ShieldAlert, label: "Locked" },
    revoked: { tone: "bg-muted text-muted-foreground border-border",           icon: Shield,      label: "Revoked" },
  };
  const cfg = map[status];
  const Icon = cfg.icon;
  return (
    <Badge variant="outline" className={cfg.tone}>
      <Icon className="h-3 w-3 mr-1" />
      {cfg.label}
    </Badge>
  );
}

// ── Activate dialog ──────────────────────────────────────────────────

function ActivateDeviceDialog({ tenantId }: { tenantId?: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [environment, setEnvironment] = useState<ProdaEnv>("prod");
  const [orgId, setOrgId] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [clientId, setClientId] = useState("");
  const [dac, setDac] = useState("");

  const reset = () => {
    setEnvironment("prod");
    setOrgId("");
    setDeviceName("");
    setClientId("");
    setDac("");
  };

  const activateMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke(
        "proda-activate-device",
        {
          body: {
            environment,
            org_id: orgId.trim(),
            device_name: deviceName.trim(),
            client_id: clientId.trim(),
            device_activation_code: dac.trim(),
          },
        },
      );
      if (error) throw new Error(error.message);
      // Edge function returns 502 with structured error JSON for PRODA failures.
      if (data && (data as Record<string, unknown>).error) {
        const err = data as { error: string; proda_message?: string; proda_code?: string };
        throw new Error(
          err.proda_message
            ? `${err.proda_code ?? err.error}: ${err.proda_message}`
            : err.error,
        );
      }
      return data;
    },
    onSuccess: () => {
      toast.success("Device activated in PRODA");
      queryClient.invalidateQueries({ queryKey: ["proda-credentials", tenantId] });
      queryClient.invalidateQueries({ queryKey: ["proda-audit-log", tenantId] });
      reset();
      setOpen(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const canSubmit =
    /^\d+$/.test(orgId.trim()) &&
    /^[A-Za-z0-9_-]{1,40}$/.test(deviceName.trim()) &&
    clientId.trim().length > 0 &&
    /^[A-Za-z0-9]{10}$/.test(dac.trim());

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
      <DialogTrigger asChild>
        <Button>
          <PlusCircle className="h-4 w-4 mr-2" />
          Activate device
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Activate a PRODA B2B device</DialogTitle>
          <DialogDescription>
            Register the device in the PRODA web app first to obtain a Device Activation Code (DAC).
            The DAC is single-use and expires in 7 days (prod) / 30 days (test).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div>
            <Label className="text-xs">Environment</Label>
            <Select value={environment} onValueChange={(v) => setEnvironment(v as ProdaEnv)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="prod">Production</SelectItem>
                <SelectItem value="test">Vendor test</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">PRODA Organisation ID (RA)</Label>
            <Input
              placeholder="e.g. 9544531825"
              value={orgId}
              onChange={(e) => setOrgId(e.target.value)}
              inputMode="numeric"
            />
          </div>

          <div>
            <Label className="text-xs">Device name</Label>
            <Input
              placeholder="my-device-01"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Must match the name registered in PRODA exactly. Letters, numbers, dashes, underscores. 1–40 chars.
            </p>
          </div>

          <div>
            <Label className="text-xs">OAuth client_id</Label>
            <Input
              placeholder="issued by Services Australia during onboarding"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>

          <div>
            <Label className="text-xs">Device Activation Code</Label>
            <Input
              placeholder="10-char alphanumeric"
              value={dac}
              onChange={(e) => setDac(e.target.value)}
              maxLength={10}
            />
            <p className="text-xs text-muted-foreground mt-1">
              One-time code from the PRODA "Register New B2B Device" screen.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            onClick={() => activateMutation.mutate()}
            disabled={!canSubmit || activateMutation.isPending}
          >
            {activateMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Activate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Main panel ───────────────────────────────────────────────────────

export function ProdaSetupPanel() {
  const { tenant, hasRole } = useAuth();
  const queryClient = useQueryClient();
  const tenantId = tenant?.id;
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");

  const { data: credentials = [], isLoading } = useQuery({
    queryKey: ["proda-credentials", tenantId],
    queryFn: async () => {
      if (!tenantId) return [] as CredRow[];
      const { data, error } = await supabase
        .from("tenant_proda_credentials" as never)
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as CredRow[];
    },
    enabled: !!tenantId && isAdmin,
  });

  const { data: auditEntries = [] } = useQuery({
    queryKey: ["proda-audit-log", tenantId],
    queryFn: async () => {
      if (!tenantId) return [] as AuditRow[];
      const { data, error } = await supabase
        .from("proda_audit_log" as never)
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (data ?? []) as AuditRow[];
    },
    enabled: !!tenantId && isAdmin,
  });

  const refreshMutation = useMutation({
    mutationFn: async (credentialId: string) => {
      const { data, error } = await supabase.functions.invoke("proda-refresh-key", {
        body: { credential_id: credentialId },
      });
      if (error) throw new Error(error.message);
      const result = data as { ok: boolean; results?: Array<{ ok: boolean; reason?: string; proda_code?: string }> };
      const first = result.results?.[0];
      if (!result.ok || !first?.ok) {
        throw new Error(
          first?.proda_code
            ? `${first.proda_code}: ${first.reason ?? "refresh failed"}`
            : first?.reason ?? "Refresh failed",
        );
      }
      return result;
    },
    onSuccess: () => {
      toast.success("Signing key rotated");
      queryClient.invalidateQueries({ queryKey: ["proda-credentials", tenantId] });
      queryClient.invalidateQueries({ queryKey: ["proda-audit-log", tenantId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const expiringSoon = useMemo(
    () =>
      credentials.filter((c) => {
        if (c.status !== "active" || !c.key_expiry) return false;
        const ms = new Date(c.key_expiry).getTime() - Date.now();
        return ms > 0 && ms < 3 * 86_400_000;
      }),
    [credentials],
  );

  if (!isAdmin) {
    return (
      <Alert>
        <Shield className="h-4 w-4" />
        <AlertTitle>Restricted</AlertTitle>
        <AlertDescription>
          PRODA configuration is available to company admins only.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header + activate button */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Shield className="h-5 w-5" />
            PRODA B2B (Unattended)
          </h2>
          <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
            Configure the credentials we use to authenticate to Services Australia for NDIS claim
            submission. Each device's signing key auto-rotates well before its 11-day TTL; you only
            need to act if a credential goes <span className="font-medium">expired</span> or{" "}
            <span className="font-medium">locked</span>.
          </p>
        </div>
        <ActivateDeviceDialog tenantId={tenantId} />
      </div>

      {/* Expiring-soon warning */}
      {expiringSoon.length > 0 && (
        <Alert variant="default" className="border-warning/30 bg-warning/10">
          <AlertTriangle className="h-4 w-4 text-warning-emphasis" />
          <AlertTitle>Signing key expiring soon</AlertTitle>
          <AlertDescription>
            {expiringSoon.length} credential
            {expiringSoon.length === 1 ? "" : "s"} expire within 3 days. Auto-refresh runs every 6
            hours; if the timestamps don't move, click <span className="font-mono">Rotate now</span>.
          </AlertDescription>
        </Alert>
      )}

      {/* Credentials table */}
      <Card>
        <CardHeader>
          <CardTitle>Configured devices</CardTitle>
          <CardDescription>
            One per environment. Most providers only need a single Production row.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin mr-2" />
              Loading…
            </div>
          ) : credentials.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground">
              <KeyRound className="h-10 w-10 mx-auto mb-3 opacity-40" />
              No PRODA devices yet. Click <span className="font-medium">Activate device</span> to get started.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Environment</TableHead>
                  <TableHead>Org ID / Device</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Key expires in</TableHead>
                  <TableHead>Device expires in</TableHead>
                  <TableHead>Fingerprint</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {credentials.map((c) => {
                  const keyTime = timeUntil(c.key_expiry);
                  const devTime = timeUntil(c.device_expiry);
                  return (
                    <TableRow key={c.id}>
                      <TableCell>
                        <Badge variant={c.environment === "prod" ? "default" : "outline"}>
                          {c.environment}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        <div>{c.org_id}</div>
                        <div className="text-muted-foreground">{c.device_name}</div>
                      </TableCell>
                      <TableCell>{statusBadge(c.status)}</TableCell>
                      <TableCell>
                        <span className={TIME_TONE_CLASS[keyTime.tone]}>
                          {keyTime.label}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className={DEVICE_TIME_TONE_CLASS[devTime.tone]}>
                          {devTime.label}
                        </span>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {c.key_fingerprint ?? "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={c.status !== "active" || refreshMutation.isPending}
                          onClick={() => refreshMutation.mutate(c.id)}
                        >
                          {refreshMutation.isPending && refreshMutation.variables === c.id ? (
                            <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3 mr-1" />
                          )}
                          Rotate now
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Recovery hints — appear only when needed */}
      {credentials.some((c) => c.status === "expired" || c.status === "locked") && (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Manual reactivation required</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>
              When a device is <span className="font-medium">expired</span> or{" "}
              <span className="font-medium">locked</span>, the auto-refresh path can't recover it.
              The authorised PRODA contact for your organisation must:
            </p>
            <ol className="list-decimal ml-5 text-sm space-y-0.5">
              <li>Log in to the PRODA web app and request a new Device Activation Code.</li>
              <li>Come back here and click <span className="font-medium">Activate device</span> using the same device name.</li>
            </ol>
          </AlertDescription>
        </Alert>
      )}

      {/* Recent activity */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4" />
            Recent PRODA activity
          </CardTitle>
          <CardDescription>Last 20 events across all devices</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {auditEntries.length === 0 ? (
            <div className="text-center py-8 text-sm text-muted-foreground">No activity yet.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>PRODA code</TableHead>
                  <TableHead>Detail</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {auditEntries.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="text-xs whitespace-nowrap">
                      {new Date(a.created_at).toLocaleString()}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          a.event_type.endsWith("_succeeded") || a.event_type === "token_reused"
                            ? "bg-success/10 text-success border-success/20"
                            : a.event_type.endsWith("_failed") || a.event_type === "token_failed"
                            ? "bg-destructive/10 text-destructive border-destructive/20"
                            : a.event_type === "expiry_warning"
                            ? "bg-warning/10 text-warning-emphasis border-warning/20"
                            : ""
                        }
                      >
                        {a.event_type === "activate_succeeded" || a.event_type === "refresh_succeeded" ? (
                          <CheckCircle2 className="h-3 w-3 mr-1" />
                        ) : null}
                        {a.event_type.replace(/_/g, " ")}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{a.proda_error_code ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-md truncate">
                      {a.message ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
