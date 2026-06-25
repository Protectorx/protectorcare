import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, Shield, Building2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { toast } from "sonner";

interface SSOConfig {
  found: boolean;
  provider?: "saml" | "google_workspace";
  enforce_sso?: boolean;
}

interface SSOLoginButtonProps {
  email: string;
  onEnforced?: (enforced: boolean) => void;
}

export function SSOLoginButton({ email, onEnforced }: SSOLoginButtonProps) {
  const [ssoConfig, setSsoConfig] = useState<SSOConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);

  const domain = email.includes("@") ? email.split("@")[1]?.toLowerCase() : "";

  const checkDomain = useCallback(async (d: string) => {
    if (!d || d.length < 3 || !d.includes(".")) {
      setSsoConfig(null);
      onEnforced?.(false);
      return;
    }

    setChecking(true);
    try {
      const res = await supabase.functions.invoke("sso-lookup", {
        body: { domain: d },
      });

      if (res.error) {
        setSsoConfig(null);
        onEnforced?.(false);
        return;
      }

      const data = res.data as SSOConfig;
      setSsoConfig(data);
      onEnforced?.(data.found && !!data.enforce_sso);
    } catch {
      setSsoConfig(null);
      onEnforced?.(false);
    } finally {
      setChecking(false);
    }
  }, [onEnforced]);

  useEffect(() => {
    const timer = setTimeout(() => {
      checkDomain(domain);
    }, 500);
    return () => clearTimeout(timer);
  }, [domain, checkDomain]);

  if (!ssoConfig?.found) return null;

  const handleSSOLogin = async () => {
    setLoading(true);
    try {
      if (ssoConfig.provider === "google_workspace") {
        const result = await lovable.auth.signInWithOAuth("google", {
          redirect_uri: window.location.origin,
          extraParams: { hd: domain },
        });
        if (result.error) {
          toast.error("Google Workspace sign-in failed.");
          console.error("Google Workspace SSO error:", result.error);
        }
        if (result.redirected) return;
      } else if (ssoConfig.provider === "saml") {
        const { error } = await supabase.auth.signInWithSSO({ domain });
        if (error) {
          toast.error("SAML sign-in failed: " + error.message);
          console.error("SAML SSO error:", error);
        }
      }
    } catch (err) {
      toast.error("SSO sign-in failed. Please try again.");
      console.error("SSO error:", err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      {ssoConfig.enforce_sso && (
        <Alert>
          <Shield className="h-4 w-4" />
          <AlertDescription>
            Your organisation requires SSO sign-in. Password login is disabled for <strong>@{domain}</strong>.
          </AlertDescription>
        </Alert>
      )}

      <Button
        type="button"
        variant={ssoConfig.enforce_sso ? "default" : "outline"}
        className="w-full"
        onClick={handleSSOLogin}
        disabled={loading || checking}
      >
        {loading ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <Building2 className="mr-2 h-4 w-4" />
        )}
        {ssoConfig.provider === "google_workspace"
          ? `Sign in with Google Workspace (@${domain})`
          : `Sign in with SSO (@${domain})`}
      </Button>
    </div>
  );
}
