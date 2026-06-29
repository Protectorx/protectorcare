import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Shield, Plus, Trash2, Loader2, Building2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";

// SAML Service Provider URLs are derived from the live Supabase project URL so
// they always match the project that actually issues auth — never a hardcoded,
// drift-prone project ref. VITE_SUPABASE_URL is the same value the supabase
// client is built from (e.g. https://<project-ref>.supabase.co).
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? "").replace(/\/$/, "");
const SAML_ACS_URL = `${SUPABASE_URL}/auth/v1/sso/saml/acs`;
const SAML_ENTITY_ID = `${SUPABASE_URL}/auth/v1/sso/saml/metadata`;

interface SSOConfig {
  id: string;
  tenant_id: string;
  provider: string;
  domain: string;
  enabled: boolean;
  saml_entity_id: string | null;
  saml_sso_url: string | null;
  saml_certificate: string | null;
  google_hd: string | null;
  enforce_sso: boolean;
  created_at: string;
  updated_at: string;
}

export function SSOConfigManager() {
  const { tenant } = useAuth();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);

  // Form state
  const [provider, setProvider] = useState<"saml" | "google_workspace">("google_workspace");
  const [domain, setDomain] = useState("");
  const [enforceSso, setEnforceSso] = useState(false);
  const [samlEntityId, setSamlEntityId] = useState("");
  const [samlSsoUrl, setSamlSsoUrl] = useState("");
  const [samlCertificate, setSamlCertificate] = useState("");

  const { data: configs = [], isLoading } = useQuery({
    queryKey: ["sso-configs", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from("sso_configs")
        .select("*")
        .eq("tenant_id", tenant.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as SSOConfig[];
    },
    enabled: !!tenant?.id,
  });

  const resetForm = () => {
    setProvider("google_workspace");
    setDomain("");
    setEnforceSso(false);
    setSamlEntityId("");
    setSamlSsoUrl("");
    setSamlCertificate("");
    setAdding(false);
  };

  const handleSave = async () => {
    if (!tenant?.id || !domain.trim()) {
      toast.error("Domain is required");
      return;
    }

    const domainClean = domain.toLowerCase().trim();
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domainClean)) {
      toast.error("Please enter a valid domain (e.g. acme.com)");
      return;
    }

    if (provider === "saml" && (!samlEntityId.trim() || !samlSsoUrl.trim() || !samlCertificate.trim())) {
      toast.error("All SAML fields are required");
      return;
    }

    setSaving(true);
    try {
      await insertMutation("sso_configs", {
        tenant_id: tenant.id,
        provider,
        domain: domainClean,
        enabled: true,
        enforce_sso: enforceSso,
        google_hd: provider === "google_workspace" ? domainClean : null,
        saml_entity_id: provider === "saml" ? samlEntityId.trim() : null,
        saml_sso_url: provider === "saml" ? samlSsoUrl.trim() : null,
        saml_certificate: provider === "saml" ? samlCertificate.trim() : null,
      });
      toast.success("SSO configuration saved");
      queryClient.invalidateQueries({ queryKey: ["sso-configs"] });
      resetForm();
    } catch (err: any) {
      toast.error(err.message || "Failed to save SSO config");
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (config: SSOConfig) => {
    try {
      await updateMutation("sso_configs", config.id, { enabled: !config.enabled });
      queryClient.invalidateQueries({ queryKey: ["sso-configs"] });
      toast.success(`SSO ${!config.enabled ? "enabled" : "disabled"} for @${config.domain}`);
    } catch {
      toast.error("Failed to update SSO config");
    }
  };

  const handleDelete = async (config: SSOConfig) => {
    try {
      const { error } = await supabase.from("sso_configs").delete().eq("id", config.id);
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["sso-configs"] });
      toast.success(`SSO config for @${config.domain} removed`);
    } catch {
      toast.error("Failed to remove SSO config");
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Shield className="h-4 w-4" /> Single Sign-On (SSO)
          </CardTitle>
          <CardDescription>
            Configure SAML 2.0 or Google Workspace SSO for your organisation. When enforced, users with matching email domains must use SSO to sign in.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-md border p-3 bg-muted/50 text-sm space-y-1">
            <p className="font-medium">Service Provider Details (for your Identity Provider)</p>
            <p><span className="text-muted-foreground">ACS URL:</span> <code className="text-xs">{SAML_ACS_URL}</code></p>
            <p><span className="text-muted-foreground">Entity ID:</span> <code className="text-xs">{SAML_ENTITY_ID}</code></p>
          </div>

          {isLoading ? (
            <div className="flex items-center gap-2 text-muted-foreground py-4">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading SSO configurations...
            </div>
          ) : configs.length === 0 && !adding ? (
            <p className="text-sm text-muted-foreground py-2">No SSO configurations yet.</p>
          ) : (
            <div className="space-y-3">
              {configs.map((cfg) => (
                <div key={cfg.id} className="flex items-center gap-3 rounded-md border p-3">
                  <Building2 className="h-5 w-5 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">@{cfg.domain}</span>
                      <Badge variant={cfg.enabled ? "default" : "secondary"} className="text-xs">
                        {cfg.enabled ? "Active" : "Disabled"}
                      </Badge>
                      <Badge variant="outline" className="text-xs">
                        {cfg.provider === "google_workspace" ? "Google Workspace" : "SAML"}
                      </Badge>
                      {cfg.enforce_sso && (
                        <Badge variant="destructive" className="text-xs">Enforced</Badge>
                      )}
                    </div>
                  </div>
                  <Switch checked={cfg.enabled} onCheckedChange={() => handleToggle(cfg)} />
                  <Button variant="ghost" size="icon" onClick={() => handleDelete(cfg)}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          <Separator />

          {!adding ? (
            <Button variant="outline" onClick={() => setAdding(true)}>
              <Plus className="mr-2 h-4 w-4" /> Add SSO Configuration
            </Button>
          ) : (
            <div className="space-y-4 rounded-md border p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Provider</Label>
                  <Select value={provider} onValueChange={(v) => setProvider(v as any)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="google_workspace">Google Workspace</SelectItem>
                      <SelectItem value="saml">SAML 2.0</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Email Domain</Label>
                  <Input
                    placeholder="acme.com"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                  />
                </div>
              </div>

              {provider === "saml" && (
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label>SAML Entity ID (Issuer)</Label>
                    <Input
                      placeholder="https://idp.example.com/metadata"
                      value={samlEntityId}
                      onChange={(e) => setSamlEntityId(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>SAML SSO URL</Label>
                    <Input
                      placeholder="https://idp.example.com/sso"
                      value={samlSsoUrl}
                      onChange={(e) => setSamlSsoUrl(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>SAML Certificate (X.509)</Label>
                    <Textarea
                      placeholder="Paste the certificate here..."
                      value={samlCertificate}
                      onChange={(e) => setSamlCertificate(e.target.value)}
                      rows={4}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2">
                <Switch checked={enforceSso} onCheckedChange={setEnforceSso} id="enforce-sso" />
                <Label htmlFor="enforce-sso">
                  Enforce SSO (block password login for this domain)
                </Label>
              </div>

              <div className="flex gap-2">
                <Button onClick={handleSave} disabled={saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save Configuration
                </Button>
                <Button variant="ghost" onClick={resetForm}>Cancel</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
