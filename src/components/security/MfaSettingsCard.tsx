import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { QueryError } from "@/components/QueryError";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  TENANT_MFA_POLICIES, TENANT_MFA_POLICY_LABELS, mfaToggleErrorText, normaliseTenantMfaPolicy, orgRequiresMfa,
  type TenantMfaPolicy,
} from "@/lib/mfa";

type Factor = { id: string; friendly_name?: string | null; status: string; created_at: string };

const qrSrcFor = (qr: string) => (qr.startsWith("data:") ? qr : `data:image/svg+xml;utf8,${encodeURIComponent(qr)}`);

/**
 * Settings → Security → Two-factor authentication. MFA is the person's own choice: they turn it on
 * (TOTP authenticator app) or off here, and that choice is stored server-side (user_mfa_settings via
 * set_my_mfa_enabled). An enrolled authenticator alone does NOT mean "on" — people who were made to
 * enrol before MFA became optional see "An authenticator is set up but MFA is off" and are not asked
 * for a code at sign-in until they turn it on. Turning it off is blocked only when the organisation's
 * policy requires MFA of them.
 */
export function MfaSettingsCard() {
  const { user, roles, tenant, refreshMfa, mfaOptIn } = useAuth();
  const qc = useQueryClient();
  const policy = normaliseTenantMfaPolicy(tenant?.mfa_policy);
  const mustKeep = orgRequiresMfa({ roles, tenantPolicy: policy, optIn: mfaOptIn });

  const factors = useQuery({
    queryKey: ["mfa-factors", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) throw error;
      return ((data?.totp ?? []) as Factor[]);
    },
  });
  const verified = (factors.data ?? []).filter((f) => f.status === "verified");
  const hasFactor = verified.length > 0;
  // The person's explicit choice; when it can't be read, fall back to "an authenticator exists".
  const isOn = (mfaOptIn ? mfaOptIn.enabled : hasFactor) && hasFactor;
  const dormant = hasFactor && !isOn; // set up earlier (e.g. when MFA was forced) but not chosen

  const [enrol, setEnrol] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Re-authentication dialog: turn ON with an existing authenticator, or turn OFF / remove.
  const [confirmMode, setConfirmMode] = useState<"on" | "off" | null>(null);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["mfa-factors", user?.id] });
    await refreshMfa();
  };

  const setOptIn = async (enabled: boolean) => {
    const { error: e } = await dbRpc("set_my_mfa_enabled", { _enabled: enabled });
    if (e) throw new Error(mfaToggleErrorText(e.message));
  };

  const start = async () => {
    setBusy(true); setError(null); setCode("");
    try {
      // Clear abandoned set-ups so enroll() returns a fresh QR code.
      for (const f of (factors.data ?? []).filter((x) => x.status !== "verified")) {
        const { error: ue } = await supabase.auth.mfa.unenroll({ factorId: f.id });
        if (ue) throw ue;
      }
      const { data, error: ee } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `Authenticator ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
      });
      if (ee || !data) throw ee ?? new Error("Couldn't start two-factor set-up.");
      setEnrol({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    } catch (e) {
      setError((e as Error)?.message || "Couldn't start two-factor set-up.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!enrol) return;
    setBusy(true); setError(null);
    const { error: ue } = await supabase.auth.mfa.unenroll({ factorId: enrol.id });
    setBusy(false);
    if (ue) { setError(`Couldn't cancel the set-up: ${ue.message}`); return; }
    setEnrol(null); setCode("");
    await refresh();
  };

  const confirm = async () => {
    if (!enrol || code.length < 6) return;
    setBusy(true); setError(null);
    try {
      const { error: ve } = await supabase.auth.mfa.challengeAndVerify({ factorId: enrol.id, code: code.trim() });
      if (ve) { setError("That code didn't match. Check the time on your phone and enter the newest 6-digit code."); return; }
      const wasOn = isOn;
      setEnrol(null); setCode("");
      // The session is AAL2 now, so the opt-in can be recorded. A backup device doesn't change it.
      if (!wasOn) {
        try { await setOptIn(true); } catch (e) {
          setError(`The authenticator was added, but MFA could not be switched on: ${(e as Error).message}`);
          await refresh();
          return;
        }
      }
      await refresh();
      toast.success(wasOn ? "Backup authenticator added." : "Two-factor authentication is on. You'll be asked for a code when you sign in.");
    } finally {
      setBusy(false);
    }
  };

  // Both directions are re-authenticated with a CURRENT code from one of the person's authenticators,
  // even on a session that is already AAL2: turning on proves the (older) authenticator still works;
  // turning off means an unattended, signed-in browser is not enough to strip the second factor.
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const closeConfirm = () => { setConfirmMode(null); setConfirmCode(""); setConfirmError(null); };

  const proveWithCode = async (entered: string): Promise<string | null> => {
    // The code may come from any of the person's verified authenticators (a backup device has its
    // own secret), so try each until one accepts it.
    for (const f of verified) {
      const { error: ve } = await supabase.auth.mfa.challengeAndVerify({ factorId: f.id, code: entered });
      if (!ve) return f.id;
    }
    return null;
  };

  const turnOnExisting = async () => {
    const entered = confirmCode.trim();
    if (entered.length < 6 || busy) return;
    setBusy(true); setConfirmError(null); setError(null);
    try {
      if (!(await proveWithCode(entered))) {
        setConfirmError("That code didn't match any of your authenticators. Enter the newest 6-digit code from your app.");
        return;
      }
      await setOptIn(true);
      closeConfirm();
      await refresh();
      toast.success("Two-factor authentication is on. You'll be asked for a code when you sign in.");
    } catch (e) {
      closeConfirm();
      setError(`Couldn't turn two-factor authentication on: ${(e as Error)?.message || "unknown error"}`);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    const entered = confirmCode.trim();
    if (entered.length < 6 || busy) return;
    setBusy(true); setConfirmError(null); setError(null);
    try {
      const provedWith = await proveWithCode(entered);
      if (!provedWith) {
        setConfirmError("That code didn't match any of your authenticators. Enter the newest 6-digit code from your app.");
        return;
      }
      // Record the choice first (needs this AAL2 session); if it is refused nothing is removed.
      if (isOn) await setOptIn(false);
      // Remove unverified set-ups and other devices first, the factor just used last.
      const all = factors.data ?? [];
      const ordered = [...all.filter((f) => f.id !== provedWith), ...all.filter((f) => f.id === provedWith)];
      for (const f of ordered) {
        const { error: ue } = await supabase.auth.mfa.unenroll({ factorId: f.id });
        if (ue) throw ue;
      }
      closeConfirm();
      await refresh();
      toast.success(isOn ? "Two-factor authentication is off." : "Authenticator removed.");
    } catch (e) {
      const msg = (e as Error)?.message || "";
      closeConfirm();
      // Supabase only lets an AAL2 session remove a verified factor.
      setError(/aal2|AAL2|assurance/i.test(msg)
        ? "To turn MFA off, sign out and sign back in with your authenticator code first, then try again."
        : `Couldn't turn two-factor authentication off: ${msg || "unknown error"}. Some authenticators may already have been removed — check the list above.`);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const badge = !factors.isSuccess ? null
    : mustKeep ? <Badge className="ml-1">Required by your organisation</Badge>
    : isOn ? <Badge className="ml-1">On</Badge>
    : <Badge variant="outline" className="ml-1">Off</Badge>;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" /> Two-factor authentication (MFA)
          {badge}
        </CardTitle>
        <CardDescription>
          Optional extra protection: after your password, you also enter a 6-digit code from an authenticator app on your phone.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {factors.isLoading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : factors.isError ? (
          <QueryError what="your two-factor settings" error={factors.error} onRetry={() => factors.refetch()} retrying={factors.isFetching} />
        ) : (
          <>
            {hasFactor && (
              <ul className="space-y-1.5" aria-label="Your authenticators">
                {verified.map((f) => (
                  <li key={f.id} className="flex items-center gap-2 text-sm">
                    <Smartphone className="h-4 w-4 text-muted-foreground" />
                    <span>{f.friendly_name || "Authenticator app"}</span>
                    <span className="text-xs text-muted-foreground">added {new Date(f.created_at).toLocaleDateString()}</span>
                  </li>
                ))}
              </ul>
            )}
            {dormant && !mustKeep && (
              <p className="text-sm text-muted-foreground">
                An authenticator is set up on your account, but MFA is off: you are not asked for a code when you sign in. Turn it on to use
                it, or remove it.
              </p>
            )}
            {mustKeep && (
              <p className="text-xs text-muted-foreground">
                Your organisation requires two-factor authentication for your account, so it can't be turned off here.
              </p>
            )}

            {enrol ? (
              <div className="space-y-3 rounded-md border border-border p-3">
                <p className="text-sm">
                  1. Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…) and scan this code.
                </p>
                <div className="flex justify-center rounded-md border border-border bg-white p-3">
                  <img src={qrSrcFor(enrol.qr)} alt="QR code to add ProtectorCare to your authenticator app" className="h-44 w-44" />
                </div>
                <p className="text-center text-xs text-muted-foreground">
                  Can't scan? Enter this setup key instead:<br /><span className="font-mono break-all text-foreground">{enrol.secret}</span>
                </p>
                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
                  <Label htmlFor="mfa-enrol-code">2. Enter the 6-digit code the app shows</Label>
                  <Input id="mfa-enrol-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6}
                    placeholder="123456" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
                  <div className="flex gap-2">
                    <Button type="submit" disabled={busy || code.length < 6}>{busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}{isOn ? "Verify and add" : "Verify and turn on"}</Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => void cancel()}>Cancel</Button>
                  </div>
                </form>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {!hasFactor && <Button onClick={() => void start()} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <ShieldCheck className="h-4 w-4 mr-2" />}Turn on two-factor authentication</Button>}
                {dormant && (
                  <Button onClick={() => setConfirmMode("on")} disabled={busy}><ShieldCheck className="h-4 w-4 mr-2" />Turn on two-factor authentication</Button>
                )}
                {(isOn || mustKeep) && hasFactor && <Button variant="outline" onClick={() => void start()} disabled={busy}><Smartphone className="h-4 w-4 mr-2" />Add a backup authenticator</Button>}
                {hasFactor && !mustKeep && (
                  <Button variant="outline" className="text-destructive" onClick={() => setConfirmMode("off")} disabled={busy}>
                    <ShieldOff className="h-4 w-4 mr-2" />{isOn ? "Turn off" : "Remove authenticator"}
                  </Button>
                )}
              </div>
            )}

            {error && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}

            <div className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground space-y-1">
              <p className="font-medium text-foreground">If you lose your phone</p>
              <p>Authenticator codes are not sent by SMS or email and there are no printed backup codes. Before you need it:</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>add a second device with <strong>Add a backup authenticator</strong>, or</li>
                <li>keep the setup key in a password manager, so you can add it to a new phone.</li>
              </ul>
              <p>If every device is lost, ask your organisation's administrator to contact ProtectorCare support — the authenticator has to be removed by support after your identity is checked.</p>
            </div>
          </>
        )}
      </CardContent>
      <Dialog open={confirmMode !== null} onOpenChange={(o) => { if (busy) return; if (!o) closeConfirm(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {confirmMode === "on" ? "Turn on two-factor authentication?" : isOn ? "Turn off two-factor authentication?" : "Remove your authenticator?"}
            </DialogTitle>
            <DialogDescription>
              {confirmMode === "on"
                ? "You'll be asked for a code from your authenticator app each time you sign in. To confirm the authenticator still works, enter its current 6-digit code."
                : "You'll sign in with just your password. Every authenticator on your account is removed. To confirm it's you, enter the current 6-digit code from your authenticator app."}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void (confirmMode === "on" ? turnOnExisting() : turnOff()); }}>
            <Label htmlFor="mfa-confirm-code">Current authenticator code</Label>
            <Input id="mfa-confirm-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} placeholder="123456"
              value={confirmCode} onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, ""))} autoFocus />
            {confirmError && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{confirmError}</p>}
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" disabled={busy} onClick={closeConfirm}>Cancel</Button>
              {confirmMode === "on" ? (
                <Button type="submit" disabled={busy || confirmCode.length < 6}>
                  {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Turn on MFA
                </Button>
              ) : (
                <Button type="submit" variant="destructive" disabled={busy || confirmCode.length < 6}>
                  {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}{isOn ? "Turn off MFA" : "Remove authenticator"}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** Settings → Security (company admins): whether the organisation requires MFA. Default off. */
export function TenantMfaPolicyCard() {
  const { tenant, aal, retryUserData } = useAuth();
  const current = normaliseTenantMfaPolicy(tenant?.mfa_policy);
  const [value, setValue] = useState<TenantMfaPolicy>(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verifiedSession = aal?.current === "aal2";

  const save = async () => {
    setBusy(true); setError(null);
    const { error: e } = await dbRpc("set_tenant_mfa_policy", { _policy: value });
    setBusy(false);
    if (e) {
      setError(/mfa_required/.test(e.message)
        ? "Changing this needs your own two-factor authentication: turn it on above (or sign in again with your code) first."
        : /forbidden|42501/.test(e.message) ? "Only a company admin can change this." : `Couldn't save: ${e.message}`);
      return;
    }
    toast.success(`Organisation MFA policy: ${TENANT_MFA_POLICY_LABELS[value]}.`);
    retryUserData();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Organisation MFA policy</CardTitle>
        <CardDescription>
          Off by default — each person decides. Choose to require two-factor authentication for your company admins, or for everyone in your
          organisation. People it applies to are asked to set it up the next time they open the app.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="tenant-mfa-policy">Policy</Label>
          <Select value={value} onValueChange={(v) => setValue(normaliseTenantMfaPolicy(v))}>
            <SelectTrigger id="tenant-mfa-policy" className="w-full sm:w-96"><SelectValue /></SelectTrigger>
            <SelectContent>
              {TENANT_MFA_POLICIES.map((p) => <SelectItem key={p} value={p}>{TENANT_MFA_POLICY_LABELS[p]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {!verifiedSession && <p className="text-xs text-muted-foreground">To change this policy, your own session must be verified with two-factor authentication.</p>}
        {error && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
        <Button onClick={() => void save()} disabled={busy || value === current || !verifiedSession}>
          {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save policy
        </Button>
      </CardContent>
    </Card>
  );
}
