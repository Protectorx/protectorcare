import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { Plus, Users, Mail, ShieldCheck, CalendarDays, Clock, FileText, MessageSquare, Receipt, KeyRound, Loader2, Send, AlertTriangle } from "lucide-react";
import { format, addDays } from "date-fns";
import FamilyVerificationForm from "./FamilyVerificationForm";
import LegalNomineeControl from "./LegalNomineeControl";
import type { LegalNominee } from "@/lib/legal-nominee";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { notifyTenantManagers } from "@/lib/notify-managers";
import { errorId, reportSaveError } from "@/lib/form-feedback";
import { invoiceDisplayNumber } from "@/lib/billing-week";
import { EmailDeliveryBadge, useEmailDeliveryStatus } from "@/components/email/EmailDeliveryStatus";
import { describeSendOutcome } from "@/lib/email-delivery";

/**
 * The consent a family portal grant requires — the same question the self-service endpoint
 * (supabase/functions/family-verify) and the Change Requests gate ask:
 *
 *   has_active_consent(client, 'share_information', <scope>, <recipient kind>)
 *
 * Scope is left unpinned because the portal discloses several categories at once (schedule, shift
 * history, notes, invoices) and CONSENT_TYPES has no 'portal_access' value — pinning one category
 * would refuse a valid consent recorded against another. The recipient kind IS pinned to 'family',
 * because that is the whole point: a consent naming a plan manager does not authorise letting a
 * relative in. has_active_consent() already excludes withdrawn and expired records.
 */
const CONSENT_REQUIRED_MESSAGE =
  "No active consent to share information with family is recorded for this person. Record it under " +
  "Client Management → Consent first: a \"Share my information\" consent, shared with \"Family or " +
  "nominee\", with at least one information category ticked and no expiry in the past.";

export default function FamilyPortalTab() {
  const { tenantId, user, hasRole } = useAuth();
  const canManageNominees = hasRole("manager") || hasRole("company_admin");
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ client_id: "", name: "", email: "", relationship: "" });
  // Set when a send reports that outbound email is not configured: queued mail cannot leave.
  const [emailNotConfigured, setEmailNotConfigured] = useState(false);
  const [activeTab, setActiveTab] = useState("manage");
  const [selectedClient, setSelectedClient] = useState<string>("");

  const { data: clients } = useQuery({
    queryKey: ["clients-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: portalUsers, isLoading } = useQuery({
    queryKey: ["family-portal-users"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("family_portal_users")
        // Explicit columns: token material is not selectable (hashed, column-revoked).
        .select("id, tenant_id, client_id, user_id, name, email, relationship, is_active, last_login, approval_status, verified_at, revoked_at, expires_at, created_at, access_scope, access_scope_set_at, nominated_by, nominated_at, nomination_note, clients(name)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  // Contacts recorded as the participant's legal nominee (they may sign the agreement in the app).
  const { data: nominees, isError: nomineesFailed } = useQuery({
    queryKey: ["legal-nominees"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("participant_legal_nominees")
        .select("id, family_id, client_id, nominee_type, legal_name, evidence_note, marked_at").is("ended_at", null);
      if (error) throw new Error(error.message);
      return new Map(((data ?? []) as LegalNominee[]).map((n) => [n.family_id, n]));
    },
  });

  // Shift History for selected client
  const { data: shiftHistory = [] } = useQuery({
    queryKey: ["family-shift-history", selectedClient],
    queryFn: async () => {
      const { data, error } = await supabase.from("client_shifts")
        .select("id, shift_date, start_time, end_time, status, employees(full_name), notes")
        .eq("client_id", selectedClient)
        .eq("status", "completed")
        .order("shift_date", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data || [];
    },
    enabled: !!selectedClient,
  });

  // Upcoming shifts (next 7 days)
  const todayStr = new Date().toISOString().split("T")[0];
  const nextWeekStr = addDays(new Date(), 7).toISOString().split("T")[0];

  const { data: upcomingShifts = [] } = useQuery({
    queryKey: ["family-upcoming-shifts", selectedClient],
    queryFn: async () => {
      const { data, error } = await supabase.from("client_shifts")
        .select("id, shift_date, start_time, end_time, status, employees(full_name)")
        .eq("client_id", selectedClient)
        .gte("shift_date", todayStr)
        .lte("shift_date", nextWeekStr)
        .in("status", ["scheduled", "approved"])
        .order("shift_date");
      if (error) throw error;
      return data || [];
    },
    enabled: !!selectedClient,
  });

  // Invoices for client
  const { data: clientInvoices = [], error: clientInvoicesError } = useQuery({
    queryKey: ["family-invoices", selectedClient],
    queryFn: async () => {
      // Weekly participant invoices carry the participant (billing_client_id); legacy per-shift
      // invoices link to the client via source_id -> client_shifts.id.
      const [weekly, shiftRows] = await Promise.all([
        dbUntyped.from("invoices")
          .select("id, invoice_number, total, status, due_date, created_at, source_type, billing_week_start")
          .eq("source_type", "participant_week")
          .eq("billing_client_id", selectedClient)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(20),
        supabase.from("client_shifts").select("id").eq("client_id", selectedClient),
      ]);
      if (weekly.error) throw weekly.error;
      if (shiftRows.error) throw shiftRows.error;
      const shiftIds = (shiftRows.data || []).map((s: any) => s.id);
      let legacy: any[] = [];
      if (shiftIds.length > 0) {
        const { data, error } = await supabase.from("invoices")
          .select("id, invoice_number, total, status, due_date, created_at, source_type")
          .eq("source_type", "client_shift")
          .in("source_id", shiftIds)
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .limit(20);
        if (error) throw error;
        legacy = data || [];
      }
      return [...(weekly.data || []), ...legacy]
        .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 20);
    },
    enabled: !!selectedClient,
  });

  // Feedback records
  const { data: feedbackRecords = [] } = useQuery({
    queryKey: ["family-feedback", selectedClient],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("family_portal_feedback")
        .select("*, client_shifts(shift_date, employees(full_name))")
        .eq("client_id", selectedClient)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!selectedClient,
  });

  // Shifts needing feedback
  const feedbackShiftIds = new Set(feedbackRecords.map((f: any) => f.shift_id));
  const shiftsNeedingFeedback = shiftHistory.filter((s: any) => !feedbackShiftIds.has(s.id));

  // Consent state for the client selected in the Add dialog. Staff creating a portal user by hand
  // bypassed the self-service verification entirely, so it bypassed every check that lives there —
  // including consent. Same predicate, asked here so the operator sees the problem before they type
  // an email address rather than after the family already has a login.
  const { data: consentOk, isFetching: consentLoading } = useQuery({
    queryKey: ["family-portal-consent", form.client_id],
    enabled: !!form.client_id,
    queryFn: async () => {
      const { data, error } = await dbRpc<boolean>("has_active_consent", {
        _client_id: form.client_id,
        _consent_type: "share_information",
        _scope_item: null,
        _share_with_kind: "family",
        _share_with_entity_id: null,
      });
      // Fail closed: a consent check that errored is not a consent.
      if (error) return false;
      return data === true;
    },
  });
  const consentBlocked = !!form.client_id && !consentLoading && consentOk === false;

  const createUser = useMutation({
    mutationFn: async () => {
      const { data: profile } = await supabase.from("profiles").select("tenant_id").single();
      if (!profile?.tenant_id) throw new Error("No tenant");
      // Submit-time guard — the query above drives the UI, this one decides. A stale cache, a
      // consent withdrawn while the dialog sat open, or a click before the check resolved must not
      // be able to open the door.
      const { data: consented, error: consentErr } = await dbRpc<boolean>("has_active_consent", {
        _client_id: form.client_id,
        _consent_type: "share_information",
        _scope_item: null,
        _share_with_kind: "family",
        _share_with_entity_id: null,
      });
      if (consentErr || consented !== true) throw new Error(CONSENT_REQUIRED_MESSAGE);
      const token = crypto.randomUUID();
      const created = await insertMutation<any>("family_portal_users", {
        tenant_id: profile.tenant_id,
        client_id: form.client_id,
        name: form.name,
        email: form.email,
        relationship: form.relationship || null,
        access_token: token,
      }, { select: "id", single: true });
      return created?.id as string | undefined;
    },
    onSuccess: async (newId) => {
      qc.invalidateQueries({ queryKey: ["family-portal-users"] });
      const grantedTo = form.name;
      const grantedFor = clients?.find((c) => c.id === form.client_id)?.name ?? "a client";
      setOpen(false);
      setForm({ client_id: "", name: "", email: "", relationship: "" });
      toast.success("Family portal user created");
      // Access to someone's care record was just opened. Tell the tenant's staff, the same way the
      // self-service path does — a grant nobody hears about is a grant nobody can revoke in time.
      // notify_tenant_managers() is the definer RPC that reaches every manager/admin of the tenant;
      // a client-side user_roles lookup only returns what RLS shows the caller. If the notice is
      // refused, say so: the grant stands, but nobody else has been told about it.
      void notifyTenantManagers({
        title: "Family portal access granted",
        message: `Family portal access granted to ${grantedTo} for ${grantedFor}.`,
        type: "info",
        link: "/client-management",
      }).then((notSent) => {
        if (notSent) toast.warning(`Your managers were not told about this access (${notSent}). Let them know yourself.`);
      });
      // Email the family their access link (code) automatically on generation. The outcome is
      // reported as it is: queued (not "sent"), not configured, or failed.
      if (newId) {
        try {
          const { data, error } = await supabase.functions.invoke("send-family-access", { body: { family_user_id: newId } });
          const d = data as { ok?: boolean; error?: string; status?: string; delivery_configured?: boolean } | null;
          if (error || d?.error || !d?.ok) {
            toast.error(`The access email was not queued: ${d?.error || error?.message || "unknown error"}. Use "Send access email" to try again.`);
          } else {
            if (d.delivery_configured === false) setEmailNotConfigured(true);
            toast.success(`Access email: ${describeSendOutcome(d).message}`);
          }
        } catch (e) {
          toast.error(`The access email was not queued: ${(e as Error)?.message || "unknown error"}. Use "Send access email" to try again.`);
        }
        qc.invalidateQueries({ queryKey: ["email-delivery-status", "family_portal_user"] });
      }
    },
    onError: (e: unknown) => reportSaveError(e, { entity: "family portal user", verb: "create" }),
  });

  // Delivery status of each family member's latest access email (queued / sent / failed).
  const accessEmailStatus = useEmailDeliveryStatus("family_portal_user", (portalUsers ?? []).map((u: { id: string }) => u.id));

  // Send (first time) or explicitly re-send the access email. A re-send issues a new link (the old
  // one stops working) and is never deduplicated against the earlier email.
  const sendAccess = useMutation({
    mutationFn: async ({ id, resend }: { id: string; resend: boolean }) => {
      const { data, error } = await supabase.functions.invoke("send-family-access", { body: { family_user_id: id, resend } });
      let reason = (data as { error?: string } | null)?.error;
      if (error && !reason) {
        try { reason = String((await (error as { context?: Response }).context?.clone().json())?.error ?? ""); } catch { /* no body */ }
      }
      if (error || reason) throw new Error(reason || error?.message || "Send failed");
      return data as { status?: string; delivery_configured?: boolean };
    },
    onSuccess: (d) => {
      if (d?.delivery_configured === false) setEmailNotConfigured(true);
      toast.success(`Access email: ${describeSendOutcome(d).message}`);
      qc.invalidateQueries({ queryKey: ["email-delivery-status", "family_portal_user"] });
    },
    onError: (e: Error) => toast.error(`Access email not queued: ${e.message}`),
  });

  const toggleActive = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await dbUntyped.from("family_portal_users")
        .update({ is_active: active, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["family-portal-users"] });
      toast.success("Updated");
    },
    onError: (e: any) => toast.error(e.message),
  });

  // Record the participant's sharing choice given on paper or verbally (for participants who don't
  // sign in to the app). Managers and admins only; the server writes the consent record.
  const setAccess = useMutation({
    mutationFn: async ({ id, scope }: { id: string; scope: "full" | "care" }) => {
      const { error } = await dbRpc("mportal_set_family_access", { _family_id: id, _scope: scope });
      if (error) throw new Error(error.message === "not_authorised" ? "Only managers and admins can record a consent." : error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["family-portal-users"] });
      toast.success(v.scope === "full" ? "Consent recorded — full access" : "Consent recorded — care updates only");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // A contact the participant nominated in their app: approve (they then choose what to share, and
  // you send the login invite as usual) or decline with a reason the participant sees.
  const [declining, setDeclining] = useState<{ id: string; name: string } | null>(null);
  const [declineNote, setDeclineNote] = useState("");
  const decideNomination = useMutation({
    mutationFn: async ({ id, approve, note }: { id: string; approve: boolean; note?: string }) => {
      const { data, error } = await dbRpc<{ invite_ready?: boolean }>("staff_decide_family_nomination", { _family_id: id, _approve: approve, _note: note ?? null });
      if (error) {
        const map: Record<string, string> = {
          not_authorised: "Only managers and admins can approve a nominated contact.",
          request_closed: "This nomination has already been decided.",
          note_required: "Add a reason — the participant sees it.",
        };
        throw new Error(map[error.message] ?? error.message);
      }
      return data;
    },
    onSuccess: (d, v) => {
      qc.invalidateQueries({ queryKey: ["family-portal-users"] });
      setDeclining(null); setDeclineNote("");
      toast.success(v.approve
        ? `Approved. The participant chooses what to share next time they open the app.${d?.invite_ready ? " Send the login invite when you're ready." : ""}`
        : "Declined — the participant has been told why");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Send a login invite: creates the auth account (admin API), grants the family
  // role, links the record, and activates it. Works for staff-created records and
  // for approving self-requested (pending) ones.
  const invite = useMutation({
    mutationFn: async (recordId: string) => {
      const { data, error } = await supabase.functions.invoke("portal-invite", { body: { record_id: recordId } });
      if (error || (data as any)?.error) throw new Error((data as any)?.error || error?.message || "Invite failed");
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["family-portal-users"] });
      toast.success("Login invite sent — they'll get an email to set a password");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const submitFeedback = useMutation({
    mutationFn: async ({ shiftId, rating, comments }: { shiftId: string; rating: string; comments: string }) => {
      await insertMutation("family_portal_feedback", {
        tenant_id: tenantId!,
        client_id: selectedClient,
        shift_id: shiftId,
        portal_user_id: user?.id || null,
        rating,
        comments: comments || null,
      });
      // If issue, notify admin
      if (rating === "issue") {
        await insertMutation("notifications", {
          tenant_id: tenantId!,
          user_id: user?.id || null,
          title: "⚠️ Family Feedback: Issue Reported",
          message: `Issue reported for shift on ${shiftHistory.find((s: any) => s.id === shiftId)?.shift_date || "unknown date"}. ${comments || "No details."}`,
          type: "warning",
          link: "/client-management",
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["family-feedback"] });
      qc.invalidateQueries({ queryKey: ["family-shift-history"] });
      toast.success("Feedback submitted");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const [feedbackForm, setFeedbackForm] = useState<{ shiftId: string; rating: string; comments: string } | null>(null);

  return (
    <div className="space-y-4">
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="flex flex-wrap h-auto gap-1 p-1">
          <TabsTrigger value="manage" className="flex items-center gap-1 text-xs">
            <Users className="h-3.5 w-3.5" /> Manage Users
          </TabsTrigger>
          <TabsTrigger value="self-service" className="flex items-center gap-1 text-xs">
            <ShieldCheck className="h-3.5 w-3.5" /> Self-Service
          </TabsTrigger>
          <TabsTrigger value="shift_history" className="flex items-center gap-1 text-xs">
            <Clock className="h-3.5 w-3.5" /> Shift History
          </TabsTrigger>
          <TabsTrigger value="schedule" className="flex items-center gap-1 text-xs">
            <CalendarDays className="h-3.5 w-3.5" /> Schedule
          </TabsTrigger>
          <TabsTrigger value="invoices" className="flex items-center gap-1 text-xs">
            <Receipt className="h-3.5 w-3.5" /> Invoices
          </TabsTrigger>
          <TabsTrigger value="feedback" className="flex items-center gap-1 text-xs">
            <MessageSquare className="h-3.5 w-3.5" /> Feedback
          </TabsTrigger>
        </TabsList>

        {/* Client selector for portal views */}
        {["shift_history", "schedule", "invoices", "feedback"].includes(activeTab) && (
          <div className="flex items-center gap-2 mt-3">
            <Label className="text-sm">Client:</Label>
            <Select value={selectedClient} onValueChange={setSelectedClient}>
              <SelectTrigger className="w-[250px]">
                <SelectValue placeholder="Select client" />
              </SelectTrigger>
              <SelectContent>
                {clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Manage Users Tab */}
        <TabsContent value="manage" className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-muted-foreground" />
              <h3 className="font-semibold">Family Portal Users</h3>
            </div>
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" />Add Portal User</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Add Family Portal User</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div>
                    <Label htmlFor="family-portal-client">Client *</Label>
                    <Select value={form.client_id} onValueChange={v => setForm(p => ({ ...p, client_id: v }))}>
                      <SelectTrigger
                        id="family-portal-client"
                        aria-invalid={consentBlocked ? true : undefined}
                        aria-describedby={consentBlocked ? errorId("family-portal-client") : undefined}
                      ><SelectValue placeholder="Select client" /></SelectTrigger>
                      <SelectContent>{clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                    </Select>
                    {consentBlocked && (
                      <p
                        id={errorId("family-portal-client")}
                        className="mt-2 flex items-start gap-2 border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      >
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>{CONSENT_REQUIRED_MESSAGE}</span>
                      </p>
                    )}
                  </div>
                  <div><Label>Name *</Label><Input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} /></div>
                  <div><Label>Email *</Label><Input type="email" value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))} /></div>
                  <div><Label>Relationship</Label><Input value={form.relationship} onChange={e => setForm(p => ({ ...p, relationship: e.target.value }))} placeholder="e.g. Parent, Sibling" /></div>
                  <Button className="w-full" onClick={() => createUser.mutate()} disabled={!form.client_id || !form.name || !form.email || createUser.isPending || consentBlocked || consentLoading}>Create User</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !portalUsers?.length ? (
            <Card><CardContent className="py-6 text-center text-muted-foreground">No family portal users</CardContent></Card>
          ) : (
            <div className="space-y-2">
              {portalUsers.map((u: any) => (
                <Card key={u.id}>
                  <CardContent className="py-3 flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <p className="text-sm font-medium">{u.name}</p>
                      <p className="text-xs text-muted-foreground flex items-center gap-1">
                        <Mail className="h-3 w-3" />{u.email}
                        {u.relationship && <> · {u.relationship}</>}
                        {u.clients?.name && <> · Client: {u.clients.name}</>}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      {u.last_login && <span className="text-xs text-muted-foreground">Last login: {format(new Date(u.last_login), "dd MMM")}</span>}
                      <EmailDeliveryBadge
                        row={accessEmailStatus.data?.get(u.id)}
                        loading={accessEmailStatus.isLoading}
                        error={accessEmailStatus.error}
                        deliveryConfigured={emailNotConfigured ? false : undefined}
                      />
                      {(() => {
                        const sentBefore = !!accessEmailStatus.data?.get(u.id)?.status;
                        const busy = sendAccess.isPending && sendAccess.variables?.id === u.id;
                        return (
                          <Button
                            size="sm" variant="ghost" className="h-7 text-xs"
                            disabled={sendAccess.isPending || accessEmailStatus.isLoading}
                            onClick={() => sendAccess.mutate({ id: u.id, resend: sentBefore })}
                            title={sentBefore ? "Email a new access link/code (the previous link stops working)" : "Email the access link/code to this family member"}
                            data-testid="family-access-send"
                          >
                            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Send className="h-3 w-3 mr-1" /> {sentBefore ? "Resend access email" : "Send access email"}</>}
                          </Button>
                        );
                      })()}
                      {u.user_id ? (
                        <Badge variant="outline" className="text-[10px] gap-1"><KeyRound className="h-3 w-3" /> Login enabled</Badge>
                      ) : (
                        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={invite.isPending} onClick={() => invite.mutate(u.id)}>
                          {invite.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Mail className="h-3 w-3 mr-1" /> Invite to log in</>}
                        </Button>
                      )}
                      <Select value={u.access_scope_set_at ? u.access_scope : "undecided"}
                        onValueChange={(v) => { if (v === "full" || v === "care") setAccess.mutate({ id: u.id, scope: v }); }}
                        disabled={setAccess.isPending}>
                        <SelectTrigger className="h-7 w-[190px] text-xs" aria-label="What the participant shares with this contact" title="The participant's consent — set by them in the app, or recorded here from paper/verbal consent">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="undecided" disabled>Sharing not decided (care only)</SelectItem>
                          <SelectItem value="care">Care updates only</SelectItem>
                          <SelectItem value="full">Full access</SelectItem>
                        </SelectContent>
                      </Select>
                      {u.nominated_by && u.approval_status === "pending" && !u.revoked_at && (
                        <>
                          <Badge variant="outline" className="text-[10px]" title={u.nomination_note || undefined}>Nominated in the app — needs approval</Badge>
                          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={decideNomination.isPending}
                            onClick={() => decideNomination.mutate({ id: u.id, approve: true })}>Approve</Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" disabled={decideNomination.isPending}
                            onClick={() => { setDeclining({ id: u.id, name: u.name }); setDeclineNote(""); }}>Decline</Button>
                        </>
                      )}
                      {nomineesFailed
                        ? <span className="text-xs text-destructive">Couldn’t load nominee status</span>
                        : <LegalNomineeControl contact={u} nominee={nominees?.get(u.id)} canManage={canManageNominees} />}
                      <Badge variant={u.is_active ? "default" : "secondary"}>{u.is_active ? "Active" : "Disabled"}</Badge>
                      <Switch checked={u.is_active} onCheckedChange={v => toggleActive.mutate({ id: u.id, active: v })} />
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          <Dialog open={!!declining} onOpenChange={(o) => { if (!o) { setDeclining(null); setDeclineNote(""); } }}>
            <DialogContent>
              <DialogHeader><DialogTitle>Decline {declining?.name}?</DialogTitle></DialogHeader>
              <div className="space-y-2">
                <Label htmlFor="decline-note">Reason (the participant sees this)</Label>
                <Textarea id="decline-note" maxLength={500} value={declineNote} onChange={(e) => setDeclineNote(e.target.value)} />
                <Button className="w-full" variant="destructive" disabled={!declineNote.trim() || decideNomination.isPending}
                  onClick={() => declining && decideNomination.mutate({ id: declining.id, approve: false, note: declineNote.trim() })}>Decline</Button>
              </div>
            </DialogContent>
          </Dialog>
        </TabsContent>

        <TabsContent value="self-service">
          <FamilyVerificationForm />
        </TabsContent>

        {/* Shift History */}
        <TabsContent value="shift_history">
          {!selectedClient ? (
            <Card><CardContent className="py-8 text-center text-muted-foreground">Select a client to view shift history</CardContent></Card>
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Completed Shifts</CardTitle>
                <CardDescription>Full shift history with timestamps and notes</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Worker</TableHead>
                      <TableHead>Time</TableHead>
                      <TableHead>Notes</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shiftHistory.length === 0 ? (
                      <TableRow><TableCell colSpan={5} className="text-center py-6 text-muted-foreground">No completed shifts</TableCell></TableRow>
                    ) : shiftHistory.map((s: any) => (
                      <TableRow key={s.id}>
                        <TableCell className="text-sm font-medium">{s.shift_date}</TableCell>
                        <TableCell className="text-sm">{(s.employees as any)?.full_name || "—"}</TableCell>
                        <TableCell className="text-sm">{s.start_time} – {s.end_time}</TableCell>
                        <TableCell className="text-sm max-w-[200px] truncate">{s.notes || "—"}</TableCell>
                        <TableCell>
                          <Badge variant="default">Completed</Badge>
                          {feedbackShiftIds.has(s.id) && <Badge variant="secondary" className="ml-1 text-[10px]">Reviewed</Badge>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Schedule */}
        <TabsContent value="schedule">
          {!selectedClient ? (
            <Card><CardContent className="py-8 text-center text-muted-foreground">Select a client to view schedule</CardContent></Card>
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Upcoming Schedule (Next 7 Days)</CardTitle>
                {upcomingShifts.length > 0 && (
                  <CardDescription>Next shift: {upcomingShifts[0]?.shift_date} at {upcomingShifts[0]?.start_time}</CardDescription>
                )}
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Worker</TableHead>
                      <TableHead>Time</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {upcomingShifts.length === 0 ? (
                      <TableRow><TableCell colSpan={4} className="text-center py-6 text-muted-foreground">No upcoming shifts</TableCell></TableRow>
                    ) : upcomingShifts.map((s: any) => (
                      <TableRow key={s.id}>
                        <TableCell className="text-sm font-medium">{s.shift_date}</TableCell>
                        <TableCell className="text-sm">{(s.employees as any)?.full_name || "TBD"}</TableCell>
                        <TableCell className="text-sm">{s.start_time} – {s.end_time}</TableCell>
                        <TableCell><Badge variant="secondary">{s.status}</Badge></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Invoices */}
        <TabsContent value="invoices">
          {!selectedClient ? (
            <Card><CardContent className="py-8 text-center text-muted-foreground">Select a client to view invoices</CardContent></Card>
          ) : (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Invoices</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice #</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Due Date</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {clientInvoicesError ? (
                      <TableRow><TableCell colSpan={4} className="text-center py-6 text-destructive">Couldn't load invoices: {(clientInvoicesError as Error).message}</TableCell></TableRow>
                    ) : clientInvoices.length === 0 ? (
                      <TableRow><TableCell colSpan={4} className="text-center py-6 text-muted-foreground">No invoices</TableCell></TableRow>
                    ) : clientInvoices.map((inv: any) => (
                      <TableRow key={inv.id}>
                        <TableCell className="font-medium">{invoiceDisplayNumber(inv)}</TableCell>
                        <TableCell>${Number(inv.total).toFixed(2)}</TableCell>
                        <TableCell className="text-sm">{inv.due_date}</TableCell>
                        <TableCell>
                          <Badge variant={inv.status === "paid" ? "default" : inv.status === "overdue" ? "destructive" : "secondary"}>
                            {inv.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Feedback */}
        <TabsContent value="feedback">
          {!selectedClient ? (
            <Card><CardContent className="py-8 text-center text-muted-foreground">Select a client to provide feedback</CardContent></Card>
          ) : (
            <div className="space-y-4">
              {shiftsNeedingFeedback.length === 0 && feedbackRecords.length === 0 && !feedbackForm && (
                <Card><CardContent className="py-8 text-center text-muted-foreground">No feedback needed right now — completed shifts awaiting feedback and past feedback will appear here.</CardContent></Card>
              )}
              {/* Shifts needing feedback */}
              {shiftsNeedingFeedback.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Provide Feedback</CardTitle>
                    <CardDescription>Was support delivered as expected?</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {shiftsNeedingFeedback.slice(0, 5).map((s: any) => (
                      <div key={s.id} className="flex items-center justify-between p-3 rounded-md border">
                        <div>
                          <p className="text-sm font-medium">{s.shift_date} • {(s.employees as any)?.full_name || "Worker"}</p>
                          <p className="text-xs text-muted-foreground">{s.start_time} – {s.end_time}</p>
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" onClick={() => submitFeedback.mutate({ shiftId: s.id, rating: "positive", comments: "" })}>
                            ✓ Yes
                          </Button>
                          <Button size="sm" variant="destructive" onClick={() => setFeedbackForm({ shiftId: s.id, rating: "issue", comments: "" })}>
                            ⚠ Issue
                          </Button>
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              {/* Issue feedback dialog */}
              {feedbackForm && feedbackForm.rating === "issue" && (
                <Card className="border-destructive/30">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Report Issue</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <Textarea
                      placeholder="Describe the issue..."
                      value={feedbackForm.comments}
                      onChange={e => setFeedbackForm(p => p ? { ...p, comments: e.target.value } : null)}
                      rows={3}
                    />
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => {
                        submitFeedback.mutate(feedbackForm);
                        setFeedbackForm(null);
                      }} disabled={!feedbackForm.comments.trim()}>Submit Issue</Button>
                      <Button size="sm" variant="outline" onClick={() => setFeedbackForm(null)}>Cancel</Button>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Past feedback */}
              {feedbackRecords.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Past Feedback</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {feedbackRecords.map((f: any) => (
                      <div key={f.id} className="flex items-center justify-between p-2 rounded border text-sm">
                        <div>
                          <span className="font-medium">{f.client_shifts?.shift_date || "—"}</span>
                          <span className="text-muted-foreground ml-2">{f.client_shifts?.employees?.full_name || ""}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={f.rating === "positive" || f.rating === "yes" ? "default" : "destructive"}>
                            {f.rating === "positive" || f.rating === "yes" ? "✓ Satisfied" : "⚠ Issue"}
                          </Badge>
                          {f.comments && <span className="text-xs text-muted-foreground max-w-[150px] truncate">{f.comments}</span>}
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
