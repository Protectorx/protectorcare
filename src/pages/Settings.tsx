import { useState, useRef, useEffect } from "react";
import { useTenantSubscription } from "@/hooks/use-plan-switch";
import { DeleteOrganisationWizard } from "@/components/admin/DeleteOrganisationWizard";
import { SSOConfigManager } from "@/components/admin/SSOConfigManager";
import { MfaSettingsCard, TenantMfaPolicyCard } from "@/components/security/MfaSettingsCard";
import { HelpAssistantAiCard } from "@/components/help/HelpAssistantAiCard";
import { LayaSettingsCard } from "@/components/laya/LayaSettingsCard";
import { KeyRound, Save, Loader2, Camera, Building2, UserPlus, Mail, Sliders, Eye, EyeOff, Bell, Globe, CreditCard, Package, Receipt, TrendingUp, Shield, Check } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { useI18n, SUPPORTED_LOCALES } from "@/lib/i18n";
import { NotificationPreferences } from "@/components/NotificationPreferences";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { isValidAbn } from "@/lib/form-feedback";
import { toast } from "sonner";
import { toStorageRef } from "@/lib/storage-refs";
import { useSubscriptionPlans } from "@/hooks/use-subscription-plans";
import { planDisplay } from "@/lib/plan-display";
import { QueryError } from "@/components/QueryError";
import { StoredImage } from "@/components/StoredImage";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import type { Database } from "@/integrations/supabase/types";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { demoActionFailure } from "@/lib/demo-seed-status";

type AppRole = Database["public"]["Enums"]["app_role"];
const ALL_ROLES: AppRole[] = ["company_admin", "manager", "employee", "viewer"];

const roleColors: Record<string, string> = {
  platform_admin: "bg-destructive/10 text-destructive border-destructive/20",
  company_admin: "bg-primary/10 text-primary border-primary/20",
  manager: "bg-info/10 text-info border-info/20",
  employee: "bg-muted text-muted-foreground",
  viewer: "bg-muted text-muted-foreground",
};

export default function SettingsPage() {
  const { user, profile, tenant, hasRole } = useAuth();
  // Deep-link support: /settings?tab=danger (e.g. from the org-deletion banner).
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") || "profile";
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  const fileRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const { settings, updateSettings, settingsError } = useTenantSettings();

  const [fullName, setFullName] = useState(profile?.full_name || "");
  const [saving, setSaving] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPw, setChangingPw] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url || "");
  const [darkMode, setDarkMode] = useState(document.documentElement.classList.contains("dark"));

  // Tenant settings
  const [tenantName, setTenantName] = useState(tenant?.name || "");
  // Employer legal name + ABN — printed on every payslip (Fair Work Regulations 3.46).
  const [legalName, setLegalName] = useState("");
  const [abn, setAbn] = useState("");
  const { data: employer } = useQuery({
    queryKey: ["tenant-employer", tenant?.id],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("tenants").select("legal_name, abn").eq("id", tenant!.id).maybeSingle();
      if (error) throw error;
      return (data ?? null) as { legal_name: string | null; abn: string | null } | null;
    },
  });
  useEffect(() => { if (employer) { setLegalName(employer.legal_name ?? ""); setAbn(employer.abn ?? ""); } }, [employer]);
  const abnInvalid = abn.trim() !== "" && !isValidAbn(abn);
  const [savingTenant, setSavingTenant] = useState(false);

  // Invite
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<AppRole>("employee");
  const [inviting, setInviting] = useState(false);

  // Team members
  const { data: members = [] } = useQuery({
    queryKey: ["settings-members", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data: profiles, error: profilesError } = await supabase.from("profiles").select("*").eq("tenant_id", tenant.id);
      if (profilesError) throw profilesError;
      if (!profiles) return [];
      const ids = profiles.map((p) => p.id);
      const { data: roles, error: rolesError } = await supabase.from("user_roles").select("*").in("user_id", ids);
      if (rolesError) throw rolesError;
      return profiles.map((p) => ({
        ...p,
        roles: (roles || []).filter((r) => r.user_id === p.id).map((r) => r.role),
      }));
    },
    enabled: !!tenant?.id,
  });

  const handleSaveProfile = async () => {
    if (!user) return;
    setSaving(true);
    try {
      await updateMutation("profiles", user.id, { full_name: fullName, updated_at: new Date().toISOString() });
      toast.success("Profile updated");
    } catch { toast.error("Failed to update profile"); }
    setSaving(false);
  };

  const handleSaveTenant = async () => {
    if (!tenant) return;
    setSavingTenant(true);
    try {
      if (abnInvalid) { toast.error("That ABN isn't valid — check the 11 digits."); setSavingTenant(false); return; }
      await updateMutation("tenants", tenant.id, {
        name: tenantName, legal_name: legalName.trim() || null, abn: abn.replace(/\s+/g, "") || null,
        updated_at: new Date().toISOString(),
      });
      toast.success("Company details updated");
    } catch { toast.error("Failed to update company"); }
    setSavingTenant(false);
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    const allowedTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
    if (!allowedTypes.includes(file.type)) { toast.error("Only JPEG, PNG, GIF and WebP images are allowed"); return; }
    if (file.size > 5 * 1024 * 1024) { toast.error("File size must be under 5MB"); return; }
    setUploading(true);
    const ext = file.name.split(".").pop();
    const path = `${user.id}/avatar.${ext}`;
    const { error: uploadError } = await supabase.storage.from("avatars").upload(path, file, { upsert: true });
    if (uploadError) { toast.error("Upload failed"); setUploading(false); return; }
    // The avatars bucket is private: store the object reference and sign it when rendering
    // (a getPublicUrl() link answers 400 on a private bucket).
    const url = toStorageRef("avatars", path);
    try {
      await updateMutation("profiles", user.id, { avatar_url: url });
    } catch (err: any) {
      toast.error(err?.message || "Failed to save avatar");
      setUploading(false);
      return;
    }
    setAvatarUrl(url);
    queryClient.invalidateQueries({ queryKey: ["storage-url", url] });
    setUploading(false);
    toast.success("Avatar updated");
  };

  const handleChangePassword = async () => {
    if (newPassword !== confirmPassword) { toast.error("Passwords don't match"); return; }
    if (newPassword.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (!/[A-Z]/.test(newPassword) || !/[0-9]/.test(newPassword)) { toast.error("Password must contain at least one uppercase letter and one number"); return; }
    setChangingPw(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setChangingPw(false);
    if (error) toast.error(error.message);
    else { toast.success("Password updated"); setNewPassword(""); setConfirmPassword(""); }
  };

  const handleInvite = async () => {
    if (!inviteEmail || !tenant) return;
    setInviting(true);
    // Email invites are not enabled yet — there is no edge function sending them.
    // Be honest that nothing was emailed: the admin must share the signup link
    // manually. Use an informational toast, not a success toast.
    toast.warning("Email invites aren't enabled yet", {
      description: `No email was sent to ${inviteEmail}. To add them as ${inviteRole}, send them your signup link manually — they'll join your organization after they sign up.`,
    });
    setInviteEmail("");
    setInviting(false);
  };

  const toggleTheme = (checked: boolean) => {
    setDarkMode(checked);
    if (checked) { document.documentElement.classList.add("dark"); localStorage.setItem("theme", "dark"); }
    else { document.documentElement.classList.remove("dark"); localStorage.setItem("theme", "light"); }
  };

  const initials = fullName ? fullName.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2) : "??";

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="module-header">
        <div>
          <h1 className="text-2xl font-bold">Settings</h1>
          <p className="text-muted-foreground text-sm mt-1">Manage your account, team, and preferences</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setSearchParams((p) => { p.set("tab", v); return p; }, { replace: true })}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          {isAdmin && <TabsTrigger value="company">Company</TabsTrigger>}
          {isAdmin && <TabsTrigger value="customize">Customize</TabsTrigger>}
          {isAdmin && <TabsTrigger value="team">Team</TabsTrigger>}
          {isAdmin && <TabsTrigger value="sso"><Shield className="h-3 w-3 mr-1" />SSO</TabsTrigger>}
          <TabsTrigger value="billing">Subscription & Billing</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          {isAdmin && <TabsTrigger value="danger" className="text-destructive">Danger Zone</TabsTrigger>}
        </TabsList>

        {/* Profile Tab */}
        <TabsContent value="profile" className="mt-4 space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Profile Information</CardTitle><CardDescription>Update your name and avatar</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center gap-4 mb-4">
                <div className="relative group">
                  <StoredImage
                    value={avatarUrl}
                    alt="Avatar"
                    className="h-16 w-16 rounded-full object-cover"
                    fallback={<div className="h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center text-xl font-bold text-primary">{initials}</div>}
                  />
                  <button onClick={() => fileRef.current?.click()} className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    {uploading ? <Loader2 className="h-5 w-5 text-white animate-spin" /> : <Camera className="h-5 w-5 text-white" />}
                  </button>
                  <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarUpload} />
                </div>
                <div>
                  <p className="font-medium">{fullName || "Unnamed"}</p>
                  <p className="text-sm text-muted-foreground">{user?.email}</p>
                </div>
              </div>
              <div className="space-y-2"><Label>Full Name</Label><Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your full name" /></div>
              <div className="space-y-2"><Label>Email</Label><Input value={user?.email || ""} disabled className="bg-muted" /><p className="text-xs text-muted-foreground">Email cannot be changed</p></div>
              <Button onClick={handleSaveProfile} disabled={saving}>
                {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}Save Changes
              </Button>
            </CardContent>
          </Card>
          {tenant && <HelpAssistantAiCard canManageAi={hasRole("company_admin") || hasRole("platform_admin")} />}
        </TabsContent>

        {/* Security Tab */}
        <TabsContent value="security" className="mt-4 space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Change Password</CardTitle><CardDescription>Update your account password</CardDescription></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2"><Label>New Password</Label><Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="••••••••" /></div>
              <div className="space-y-2"><Label>Confirm New Password</Label><Input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="••••••••" /></div>
              <Button onClick={handleChangePassword} disabled={changingPw || !newPassword}>
                {changingPw ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <KeyRound className="h-4 w-4 mr-2" />}Update Password
              </Button>
              </CardContent>
            </Card>
            <MfaSettingsCard />
            {(hasRole("company_admin") || hasRole("platform_admin")) && tenant && <TenantMfaPolicyCard />}
            {/* seed-demo-data refuses to LOAD in production (404), so the card stays out of production;
                there, an admin clears demo data from the demo banner (shown while demo clients, shifts
                or invoices exist). */}
            {!import.meta.env.PROD && <DemoDataCard />}
          </TabsContent>

        {/* Company Tab */}
        {isAdmin && (
          <TabsContent value="company" className="mt-4 space-y-4">
            <Card>
              <CardHeader><CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4" /> Company Settings</CardTitle><CardDescription>Manage your organization details</CardDescription></CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2"><Label>Company Name</Label><Input value={tenantName} onChange={(e) => setTenantName(e.target.value)} /></div>
                <div className="space-y-2">
                  <Label htmlFor="legal-name">Legal entity name</Label>
                  <Input id="legal-name" value={legalName} onChange={(e) => setLegalName(e.target.value)} placeholder="As registered with the ABR, if different" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="abn">ABN</Label>
                  <Input id="abn" inputMode="numeric" value={abn} onChange={(e) => setAbn(e.target.value)} placeholder="11 digits" aria-invalid={abnInvalid} />
                  {abnInvalid ? <p className="text-xs text-destructive">That ABN fails the ATO check — look at the digits again.</p>
                    : <p className="text-xs text-muted-foreground">Printed on payslips, which must show the employer’s name and ABN.</p>}
                </div>
                <div className="space-y-2"><Label>Slug</Label><Input value={tenant?.slug || ""} disabled className="bg-muted" /><p className="text-xs text-muted-foreground">Slug cannot be changed after creation</p></div>
                <div className="space-y-2">
                  <Label>Plan</Label>
                  <div><Badge variant="outline" className="capitalize">{tenant?.plan || "free"}</Badge></div>
                </div>
                <Button onClick={handleSaveTenant} disabled={savingTenant}>
                  {savingTenant ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}Save
                </Button>
              </CardContent>
            </Card>
            {tenant && <LayaSettingsCard />}
          </TabsContent>
        )}

        {/* Customize Tab */}
        {isAdmin && (
          <TabsContent value="customize" className="mt-4 space-y-4">
            {settingsError && <QueryError compact what="your workspace settings (changes are blocked until they load)" error={settingsError} />}
            {/* Number Format & Prefixes */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2"><Sliders className="h-4 w-4" /> Number Formats & Prefixes</CardTitle>
                <CardDescription>Customize invoice/order numbering, currency, and date formats</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Invoice Prefix</Label>
                    <Input
                      defaultValue={settings.invoice_prefix}
                      placeholder="INV"
                      onBlur={(e) => updateSettings.mutate({ invoice_prefix: e.target.value || "INV" })}
                    />
                    <p className="text-xs text-muted-foreground">e.g. INV → INV-0001, BILL → BILL-0001</p>
                  </div>
                  <div className="space-y-2">
                    <Label>Order Prefix</Label>
                    <Input
                      defaultValue={settings.order_prefix}
                      placeholder="SO"
                      onBlur={(e) => updateSettings.mutate({ order_prefix: e.target.value || "SO" })}
                    />
                    <p className="text-xs text-muted-foreground">e.g. SO → SO-0001, ORD → ORD-0001</p>
                  </div>
                </div>

                <Separator />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label>Currency</Label>
                    <Select
                      defaultValue={settings.currency}
                      onValueChange={(v) => {
                        const symbols: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CAD: "CA$", AUD: "A$", CHF: "CHF", INR: "₹", BRL: "R$", ZAR: "R" };
                        updateSettings.mutate({ currency: v, currency_symbol: symbols[v] || v });
                      }}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {["USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "INR", "BRL", "ZAR"].map((c) => (
                          <SelectItem key={c} value={c}>{c}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Date Format</Label>
                    <Select
                      defaultValue={settings.date_format}
                      onValueChange={(v) => updateSettings.mutate({ date_format: v })}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="MM/DD/YYYY">MM/DD/YYYY</SelectItem>
                        <SelectItem value="DD/MM/YYYY">DD/MM/YYYY</SelectItem>
                        <SelectItem value="YYYY-MM-DD">YYYY-MM-DD</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Payment Terms (days)</Label>
                    <Input
                      type="number"
                      min="0"
                      defaultValue={settings.default_payment_terms_days}
                      onBlur={(e) => updateSettings.mutate({ default_payment_terms_days: Number(e.target.value) || 30 })}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Default Tax Rate (%)</Label>
                  <Input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    defaultValue={settings.default_tax_rate}
                    onBlur={(e) => updateSettings.mutate({ default_tax_rate: Number(e.target.value) || 0 })}
                  />
                  <p className="text-xs text-muted-foreground">Auto-applied when creating new invoices</p>
                </div>
              </CardContent>
            </Card>

            {/* Qualification expiry reminders — run_qualification_expiry_reminders (daily). */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Qualification Expiry Reminders</CardTitle>
                <CardDescription>
                  Every day, workers get an in-app reminder 90, 30 and 7 days before a qualification expires and on the day; managers are
                  told in-app from 30 days. Switch on to also email the worker.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="expiry-emails">Email workers too</Label>
                    <p className="text-xs text-muted-foreground">
                      Emails go through the platform email queue — check <Link to="/settings/integrations" className="underline">Integrations status</Link> that outbound email is live.
                    </p>
                  </div>
                  <Switch
                    id="expiry-emails"
                    disabled={!!settingsError || updateSettings.isPending}
                    checked={Boolean(settings.expiry_reminders_enabled)}
                    onCheckedChange={(v) => updateSettings.mutate({ expiry_reminders_enabled: v }, { onSuccess: () => toast.success(v ? "Expiry emails on" : "Expiry emails off") })}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Approval SLA — _approval_sla_hours() / escalate-overdue-approvals */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Approval response time</CardTitle>
                <CardDescription>
                  Requests on the Approvals and Requests pages get a due time this many hours after they are raised; overdue ones are
                  escalated and the people who can approve them are reminded. Applies to requests raised after you change it.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-2">
                  <Input
                    type="number" min={1} max={9999} className="w-28" aria-label="Approval SLA in hours"
                    defaultValue={settings.approval_sla_hours ?? 48}
                    key={`sla-${settings.approval_sla_hours ?? 48}`}
                    disabled={!!settingsError}
                    onBlur={(e) => {
                      const h = Math.floor(Number(e.target.value));
                      if (!Number.isFinite(h) || h < 1 || h > 9999) { toast.error("Enter between 1 and 9,999 hours."); return; }
                      if (h !== (settings.approval_sla_hours ?? 48)) updateSettings.mutate({ approval_sla_hours: h }, { onSuccess: () => toast.success(`Approvals escalate after ${h} h`) });
                    }}
                  />
                  <span className="text-sm text-muted-foreground">hours (default 48)</span>
                </div>
              </CardContent>
            </Card>

            {/* Missed check-in alerts — sweep_missed_checkins() (every five minutes) */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Late and missed check-in alerts</CardTitle>
                <CardDescription>
                  When a rostered worker hasn't checked in this many minutes after the shift starts, managers get an alert and the
                  worker a reminder. When the worker then checks in, the alert closes and records how late they were.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="missed-checkin-alerts">Alert on missed check-ins</Label>
                  <Switch
                    id="missed-checkin-alerts"
                    disabled={!!settingsError || updateSettings.isPending}
                    checked={settings.missed_checkin_alerts_enabled !== false}
                    onCheckedChange={(v) => updateSettings.mutate({ missed_checkin_alerts_enabled: v }, { onSuccess: () => toast.success(v ? "Missed check-in alerts on" : "Missed check-in alerts off") })}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    type="number" min={1} max={240} className="w-28" aria-label="Grace period in minutes"
                    defaultValue={settings.missed_checkin_grace_minutes ?? 15}
                    key={`grace-${settings.missed_checkin_grace_minutes ?? 15}`}
                    disabled={!!settingsError || settings.missed_checkin_alerts_enabled === false}
                    onBlur={(e) => {
                      const m = Math.floor(Number(e.target.value));
                      if (!Number.isFinite(m) || m < 1 || m > 240) { toast.error("Enter between 1 and 240 minutes."); return; }
                      if (m !== (settings.missed_checkin_grace_minutes ?? 15)) updateSettings.mutate({ missed_checkin_grace_minutes: m }, { onSuccess: () => toast.success(`Alerts after ${m} minutes`) });
                    }}
                  />
                  <span className="text-sm text-muted-foreground">minutes after the start (default 15)</span>
                </div>
              </CardContent>
            </Card>

            {/* Field Visibility */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2"><Eye className="h-4 w-4" /> Field Visibility</CardTitle>
                <CardDescription>Choose which fields to show or hide in each module</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {[
                  { module: "finance", label: "Finance", fields: ["tax_amount", "notes", "due_date"] },
                  { module: "sales", label: "Sales", fields: ["notes", "order_date"] },
                  { module: "hr", label: "HR", fields: ["salary", "phone", "department"] },
                  { module: "inventory", label: "Inventory", fields: ["sku", "cost", "category"] },
                  { module: "crm", label: "CRM", fields: ["probability", "company", "phone"] },
                ].map((mod) => (
                  <div key={mod.module}>
                    <p className="text-sm font-medium mb-2">{mod.label}</p>
                    <div className="flex flex-wrap gap-2">
                      {mod.fields.map((field) => {
                        const hidden = settings.hidden_fields[mod.module]?.includes(field);
                        return (
                          <Button
                            key={field}
                            variant={hidden ? "outline" : "secondary"}
                            size="sm"
                            className={`text-xs ${hidden ? "opacity-50 line-through" : ""}`}
                            onClick={() => {
                              const current = { ...settings.hidden_fields };
                              const moduleFields = current[mod.module] || [];
                              if (hidden) {
                                current[mod.module] = moduleFields.filter((f) => f !== field);
                              } else {
                                current[mod.module] = [...moduleFields, field];
                              }
                              updateSettings.mutate({ hidden_fields: current });
                              toast.success(hidden ? `${field} is now visible` : `${field} is now hidden`);
                            }}
                          >
                            {hidden ? <EyeOff className="h-3 w-3 mr-1" /> : <Eye className="h-3 w-3 mr-1" />}
                            {field.replace("_", " ")}
                          </Button>
                        );
                      })}
                    </div>
                    {mod.module !== "crm" && <Separator className="mt-3" />}
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Module Defaults */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Module Defaults</CardTitle>
                <CardDescription>Set default values used across modules</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label>Default Deal Stage</Label>
                    <Select defaultValue={settings.default_deal_stage} onValueChange={(v) => updateSettings.mutate({ default_deal_stage: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {["new", "qualified", "proposal", "negotiation"].map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Default Project Status</Label>
                    <Select defaultValue={settings.default_project_status} onValueChange={(v) => updateSettings.mutate({ default_project_status: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {["planning", "active", "on_hold"].map((s) => <SelectItem key={s} value={s} className="capitalize">{s.replace("_", " ")}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Default Task Priority</Label>
                    <Select defaultValue={settings.default_task_priority} onValueChange={(v) => updateSettings.mutate({ default_task_priority: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {["low", "medium", "high", "urgent"].map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>

            {updateSettings.isPending && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Saving...
              </div>
            )}
          </TabsContent>
        )}

        {/* Team Tab */}
        {isAdmin && (
          <TabsContent value="team" className="mt-4 space-y-4">
            <Card>
              <CardHeader><CardTitle className="text-base flex items-center gap-2"><UserPlus className="h-4 w-4" /> Invite Team Member</CardTitle><CardDescription>Add people to your organization</CardDescription></CardHeader>
              <CardContent>
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input placeholder="colleague@company.com" type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className="flex-1" />
                  <Select value={inviteRole} onValueChange={(v) => setInviteRole(v as AppRole)}>
                    <SelectTrigger className="w-full sm:w-36"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {ALL_ROLES.map((r) => <SelectItem key={r} value={r} className="capitalize">{r.replace("_", " ")}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button onClick={handleInvite} disabled={inviting || !inviteEmail}>
                    {inviting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Mail className="h-4 w-4 mr-2" />}Invite
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">Team Members ({members.length})</CardTitle></CardHeader>
              <CardContent>
                <div className="divide-y">
                  {members.map((m) => (
                    <div key={m.id} className="flex items-center justify-between py-3">
                      <div className="flex items-center gap-3">
                        <StoredImage
                          value={m.avatar_url}
                          className="h-8 w-8 rounded-full object-cover"
                          fallback={
                            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                              {(m.full_name || "?").charAt(0).toUpperCase()}
                            </div>
                          }
                        />
                        <div>
                          <p className="text-sm font-medium">{m.full_name || "Unnamed"}</p>
                          <p className="text-xs text-muted-foreground">Joined {new Date(m.created_at).toLocaleDateString()}</p>
                        </div>
                      </div>
                      <div className="flex gap-1 flex-wrap">
                        {m.roles.length > 0 ? m.roles.map((r: string) => (
                          <Badge key={r} variant="outline" className={`text-[10px] capitalize ${roleColors[r] || ""}`}>{r.replace("_", " ")}</Badge>
                        )) : (
                          <Badge variant="outline" className="text-[10px]">No role</Badge>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        )}

        {/* Notifications Tab */}
        <TabsContent value="notifications" className="mt-4 space-y-4">
          <NotificationPreferences />
        </TabsContent>

        {/* Subscription & Billing Tab */}
        <TabsContent value="billing" className="mt-4 space-y-4">
          <SubscriptionBillingTab />
        </TabsContent>

        {/* Appearance Tab */}
        <TabsContent value="appearance" className="mt-4 space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Theme</CardTitle><CardDescription>Choose your preferred appearance</CardDescription></CardHeader>
            <CardContent>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Dark Mode</p>
                  <p className="text-xs text-muted-foreground">Switch between light and dark themes</p>
                </div>
                <Switch checked={darkMode} onCheckedChange={toggleTheme} />
              </div>
            </CardContent>
          </Card>
          <LanguageCurrencyCard />
        </TabsContent>

        {isAdmin && (
          <TabsContent value="sso" className="mt-4 space-y-4">
            <SSOConfigManager />
          </TabsContent>
        )}

        {isAdmin && (
          <TabsContent value="danger" className="mt-4 space-y-4">
            <DeleteOrganisationWizard />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

// ─── Subscription & Billing Tab ───
function SubscriptionBillingTab() {
  const { tenant, tenantId, roles } = useAuth();
  // AI usage is manager/admin data (my_ai_billing_status refuses anyone else): don't ask for it on
  // an employee's behalf and then show them a red "couldn't load" for a permission that is by design.
  const canSeeAiUsage = roles.some((r) => r === "manager" || r === "company_admin" || r === "platform_admin");
  const navigate = useNavigate();
  const { isModuleEnabled, tenantPlan } = useTenantModules();
  // AI/agents ship with Enterprise (and any tenant where the ai module is on).
  const aiIncluded = isModuleEnabled("ai");

  // The tenant's own PRTCAS plan — not its customer contracts, which share the subscriptions table
  // (this used to show whichever row was newest, often a customer's contract).
  const { data: subscription } = useTenantSubscription();

  const { data: installedModules = [] } = useQuery({
    queryKey: ["billing-modules", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("tenant_modules")
        .select("module_id, created_at")
        .eq("tenant_id", tenantId!);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  // AI usage for this billing cycle via the caller-scoped wrapper (check_billing_limit itself is
  // service-role only, so calling it from the browser always failed and the card silently vanished).
  const { data: usageSummary, error: usageError, refetch: refetchUsage } = useQuery({
    queryKey: ["billing-usage", tenantId],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<{ current_usage: number; monthly_limit: number; usage_percent: number; status: string }>("my_ai_billing_status", {});
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId && canSeeAiUsage,
  });
  const { data: plans, error: plansError, refetch: refetchPlans } = useSubscriptionPlans();

  const { data: recentInvoices = [] } = useQuery({
    queryKey: ["billing-invoices", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, invoice_number, total, status, created_at, due_date")
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const plan = tenant?.plan || "free";
  // Name and features from the live plan table (the same source as the pricing page), so a
  // Business tenant sees Business — not the free tier's list.
  const display = planDisplay(plan, plans);
  const planLabel = display.name;

  return (
    <div className="space-y-4">
      {/* Current Plan */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Package className="h-4 w-4" /> Current Plan
          </CardTitle>
          <CardDescription>Your organisation's active subscription</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-start justify-between">
            <div>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl font-bold">{planLabel}</span>
                <Badge variant={plan === "enterprise" ? "default" : plan === "professional" ? "secondary" : "outline"}>
                  {plan === "free" ? "Free Tier" : "Active"}
                </Badge>
              </div>
              {plansError && plan !== "free" && (
                <div className="mb-2"><QueryError compact what="your plan's features" error={plansError} onRetry={() => void refetchPlans()} /></div>
              )}
              <ul className="text-sm text-muted-foreground space-y-1">
                {display.features.map((f) => (
                  <li key={f} className="flex items-center gap-1.5">
                    <span className="text-primary">✓</span> {f}
                  </li>
                ))}
              </ul>
            </div>
            <Button variant="outline" size="sm" onClick={() => navigate("/settings/subscription")}>
              <TrendingUp className="h-3.5 w-3.5 mr-1.5" /> {plan === "enterprise" ? "Manage plan" : "Upgrade Plan"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Usage & Limits */}
      {usageError && (
        <QueryError compact what="AI usage and limits" error={usageError} onRetry={() => void refetchUsage()} />
      )}
      {usageSummary && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <CreditCard className="h-4 w-4" /> Usage & Limits
            </CardTitle>
            <CardDescription>AI automation usage for this billing cycle</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between text-sm">
              <span>Current Usage</span>
              <span className="font-medium">${Number(usageSummary.current_usage || 0).toFixed(2)} / ${Number(usageSummary.monthly_limit || 0).toFixed(2)}</span>
            </div>
            <div className="w-full bg-muted rounded-full h-2.5">
              <div
                className={`h-2.5 rounded-full transition-all ${
                  (usageSummary.usage_percent || 0) > 80 ? "bg-destructive" : "bg-primary"
                }`}
                style={{ width: `${Math.min(usageSummary.usage_percent || 0, 100)}%` }}
              />
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{Number(usageSummary.usage_percent || 0).toFixed(1)}% used</span>
              <Badge variant={usageSummary.status === "blocked" ? "destructive" : usageSummary.status === "warning" ? "secondary" : "outline"} className="text-xs">
                {usageSummary.status === "blocked" ? "Limit Reached" : usageSummary.status === "warning" ? "Approaching Limit" : "Healthy"}
              </Badge>
            </div>
          </CardContent>
        </Card>
      )}

      {/* AI & agents availability — comes from the tenant's real entitlements (no invented prices). */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <TrendingUp className="h-4 w-4" /> AI &amp; agents
          </CardTitle>
          <CardDescription>AI agents and automation are included with Enterprise; fair usage applies.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {aiIncluded ? (
            <Button size="sm" variant="secondary" disabled className="gap-1.5">
              <Check className="h-4 w-4" /> AI &amp; agents included in your {display.name} plan
            </Button>
          ) : (
            <Button size="sm" onClick={() => navigate("/settings/subscription")}>
              Upgrade to add AI &amp; agents
            </Button>
          )}
        </CardContent>
      </Card>

      {/* Installed Modules */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Package className="h-4 w-4" /> Installed Modules
          </CardTitle>
          <CardDescription>{installedModules.length} module(s) active on your account</CardDescription>
        </CardHeader>
        <CardContent>
          {installedModules.length === 0 ? (
            <p className="text-sm text-muted-foreground">No modules installed yet. Visit the <a href="/app-store" className="text-primary underline">App Store</a> to get started.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {installedModules.map((m) => (
                <Badge key={m.module_id} variant="secondary" className="text-xs">
                  {m.module_id.replace(/-/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}
                </Badge>
              ))}
            </div>
          )}
          <div className="mt-3">
            <Button variant="outline" size="sm" onClick={() => window.location.href = "/app-store"}>
              Manage Modules
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Recent Invoices */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Receipt className="h-4 w-4" /> Recent Invoices
          </CardTitle>
          <CardDescription>Your latest billing documents</CardDescription>
        </CardHeader>
        <CardContent>
          {recentInvoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">No invoices yet.</p>
          ) : (
            <div className="space-y-2">
              {recentInvoices.map((inv: any) => (
                <div key={inv.id} className="flex items-center justify-between py-2 border-b last:border-0">
                  <div>
                    <p className="text-sm font-medium">{inv.invoice_number}</p>
                    <p className="text-xs text-muted-foreground">{new Date(inv.created_at).toLocaleDateString()}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">${Number(inv.total || 0).toFixed(2)}</span>
                    <Badge variant={inv.status === "paid" ? "default" : inv.status === "overdue" ? "destructive" : "outline"} className="text-xs">
                      {inv.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-3">
            <Button variant="outline" size="sm" onClick={() => window.location.href = "/finance"}>
              View All Invoices
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Subscription Details */}
      {subscription && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <CreditCard className="h-4 w-4" /> Subscription Details
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-muted-foreground">Plan</p>
                <p className="font-medium capitalize">{subscription.plan_code === "professional" ? "Growth" : subscription.plan_code || "Free"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Status</p>
                <Badge variant={subscription.status === "active" ? "default" : "secondary"}>{subscription.status}</Badge>
              </div>
              <div>
                <p className="text-muted-foreground">Billing cycle</p>
                <p className="font-medium capitalize">{subscription.billing_cycle || "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Next invoice</p>
                <p className="font-medium">{subscription.current_period_end ? new Date(subscription.current_period_end).toLocaleDateString("en-AU") : "—"}</p>
              </div>
            </div>
            <Button size="sm" variant="outline" className="mt-4" onClick={() => navigate("/settings/subscription")}>Manage subscription</Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Language & Currency Card ───
function LanguageCurrencyCard() {
  const { locale, setLocale } = useI18n();
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Language & Region</CardTitle><CardDescription>Set your preferred language and locale</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label className="text-sm">Language</Label>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {SUPPORTED_LOCALES.map((l) => (
                <SelectItem key={l.code} value={l.code}>{l.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  );
}

function DemoDataCard() {
  const [loading, setLoading] = useState<"load" | "clear" | null>(null);

  const run = async (action: "load" | "clear") => {
    setLoading(action);
    try {
      const { data, error } = await supabase.functions.invoke("seed-demo-data", {
        body: { action },
      });
      // The server's reason (a refused clear removes nothing and says what stopped it).
      const failure = await demoActionFailure(error, data);
      if (failure) throw new Error(failure);
      toast.success(action === "load" ? "Demo data loaded" : "Demo data cleared");
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      toast.error((e as Error).message || "Action failed");
    } finally {
      setLoading(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Sliders className="h-4 w-4" /> Demo Data
        </CardTitle>
        <CardDescription>
          Pre-fill your workspace with sample clients, shifts, invoices and more — or clear it when you're ready to go live.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex gap-2">
        <Button onClick={() => run("load")} disabled={loading !== null}>
          {loading === "load" ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
          Load demo data
        </Button>
        <Button variant="outline" onClick={() => run("clear")} disabled={loading !== null}>
          {loading === "clear" ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
          Clear demo data
        </Button>
      </CardContent>
    </Card>
  );
}
