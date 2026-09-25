// Single sign-on from the login page. The organisation configures SSO under Admin → SSO (a domain,
// Google Workspace or SAML); here a person enters their work email, the domain is looked up, and they
// are sent to their identity provider. SSO replaces the password for people who already have an
// account (invited as usual) — it does not create accounts.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { emailDomain } from "@/lib/sso";

export function SsoSignIn() {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    const domain = emailDomain(email);
    if (!domain) { setError("Enter your work email address."); return; }
    setBusy(true); setError(null);
    try {
      const { data, error: lookupErr } = await supabase.functions.invoke("sso-lookup", { body: { domain } });
      if (lookupErr) throw new Error("lookup");
      const found = data as { found?: boolean; provider?: string } | null;
      if (!found?.found) { setError("Single sign-on isn’t set up for that email domain. Sign in with your password instead."); return; }
      const redirectTo = `${window.location.origin}/login`;
      if (found.provider === "google_workspace") {
        const { error } = await supabase.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo, queryParams: { hd: domain, login_hint: email.trim() } },
        });
        if (error) throw error;
      } else {
        const { data: sso, error } = await supabase.auth.signInWithSSO({ domain, options: { redirectTo } });
        if (error) throw error;
        if (sso?.url) window.location.assign(sso.url);
      }
    } catch {
      setError("Single sign-on couldn’t start. Ask your administrator to check the SSO setup, or sign in with your password.");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return <Button type="button" variant="outline" className="w-full" onClick={() => setOpen(true)}>Sign in with SSO</Button>;
  }
  return (
    <div className="w-full space-y-2 rounded-md border p-3">
      <Label htmlFor="sso-email">Work email</Label>
      <Input id="sso-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(); } }} />
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <Button type="button" className="w-full" disabled={busy} onClick={go}>{busy ? "Redirecting…" : "Continue with SSO"}</Button>
    </div>
  );
}
