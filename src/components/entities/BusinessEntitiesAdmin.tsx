import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Loader2, Plus, Building2, Check, Pause, Play, UserPlus, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { describeAbnProblem, isValidAbn, normalizeAbn, formatAbn } from "@/lib/abn";
import { errorId, reportFieldErrors, reportSaveError } from "@/lib/form-feedback";
import { edgeFunctionFailed, edgeFunctionMessage } from "@/lib/edge-function-error";

const TYPE_LABEL: Record<string, string> = { provider: "Provider", plan_management: "Plan Management", support_coordination: "Support Coordination" };
const statusColor: Record<string, string> = { invited: "bg-muted text-muted-foreground", pending: "bg-warning/15 text-warning-emphasis", active: "bg-success/15 text-success", suspended: "bg-destructive/10 text-destructive" };

interface Entity { id: string; entity_type: string; legal_name: string; trading_name: string | null; abn: string | null; contact_email: string | null; ndis_registration_id: string | null; status: string; }

/**
 * Which entity types are claiming to be on the NDIS register, and therefore must carry the
 * registration id that claim refers to.
 *
 *   provider        — the repo's own onboarding-completeness rule already says so:
 *                     recompute_entity_onboarding() requires
 *                     `entity_type <> 'provider' OR ndis_registration_id IS NOT NULL`
 *                     (supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql).
 *   plan_management — plan management is a registration group; it can only be delivered by a
 *                     registered provider, so a plan manager without a registration id is either
 *                     mis-recorded or not allowed to hold the money.
 *
 * Support coordination may legitimately be unregistered, so the id stays optional there — but a
 * value typed into the box still has to be a real one, not whitespace.
 */
const NDIS_REGISTRATION_REQUIRED = new Set(["provider", "plan_management"]);
const claimsNdisRegistration = (entityType: string) => NDIS_REGISTRATION_REQUIRED.has(entityType);

/**
 * Why an entity cannot be made ACTIVE, or null when nothing stands in the way. Active is the status
 * that puts a business in front of participants and starts money moving to it, so it is the point
 * where "we never checked who this is" stops being recoverable.
 */
function approvalBlocker(e: Pick<Entity, "entity_type" | "legal_name" | "trading_name" | "abn" | "ndis_registration_id">): string | null {
  const who = e.trading_name || e.legal_name || "This provider";
  if (!normalizeAbn(e.abn)) {
    return `${who} has no ABN on file. Record a valid ABN before approving — it is the only check that the business exists.`;
  }
  if (!isValidAbn(e.abn)) {
    return `${who}'s ABN (${e.abn}) fails the ATO checksum, so it is not an issued ABN. Correct it before approving.`;
  }
  if (claimsNdisRegistration(e.entity_type) && !(e.ndis_registration_id ?? "").trim()) {
    return `${who} is recorded as ${TYPE_LABEL[e.entity_type] ?? e.entity_type}, which requires NDIS registration, but has no NDIS registration ID. Record it before approving.`;
  }
  return null;
}

/**
 * Umbrella admin: invite & manage the independent Plan Management / Support Coordination businesses
 * that operate under the umbrella. PRTCAS never plan-manages/coordinates its own participants — these
 * separate entities do — so participants pick their PM/SC from the ACTIVE ones (conflict firewall).
 */
export default function BusinessEntitiesAdmin() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ entity_type: "plan_management", legal_name: "", trading_name: "", abn: "", contact_email: "", ndis_registration_id: "" });
  const [memberFor, setMemberFor] = useState<Entity | null>(null);
  const [memberForm, setMemberForm] = useState({ email: "", full_name: "" });

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["business_entities", tenant?.id],
    queryFn: async (): Promise<Entity[]> => {
      const { data, error } = await dbUntyped.from("business_entities").select("id, entity_type, legal_name, trading_name, abn, contact_email, ndis_registration_id, status").eq("tenant_id", tenant!.id).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Entity[];
    },
    enabled: !!tenant,
  });

  // Inline validation for the invite dialog. The ABN is required here rather than "later during
  // onboarding": a record created without one was reaching Approve with the box still empty, and
  // Approve was a single status flip that asked nothing.
  const formErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    if (form.legal_name.trim().length < 2) errs.legal_name = "Legal name is required.";
    const abnProblem = describeAbnProblem(form.abn);
    if (abnProblem) errs.abn = abnProblem;
    const ndis = form.ndis_registration_id.trim();
    if (claimsNdisRegistration(form.entity_type) && !ndis) {
      errs.ndis_registration_id = `${TYPE_LABEL[form.entity_type] ?? form.entity_type} requires NDIS registration — record the registration ID.`;
    }
    return errs;
  }, [form]);
  const formValid = Object.keys(formErrors).length === 0;

  const invite = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      // Submit-time guard, not just a disabled button.
      if (reportFieldErrors(formErrors)) throw new Error("__reported__");
      const { error } = await dbUntyped.from("business_entities").insert({
        tenant_id: tenant.id, entity_type: form.entity_type, legal_name: form.legal_name.trim(),
        // Stored as bare digits so every later comparison (and the DB's own completeness check)
        // sees one shape, not "51 824 753 556" and "51824753556" as two different businesses.
        trading_name: form.trading_name || null, abn: normalizeAbn(form.abn), contact_email: form.contact_email || null,
        ndis_registration_id: form.ndis_registration_id.trim() || null, status: "invited", invited_by: user?.id ?? null,
      });
      // The result was being discarded, so an RLS refusal still toasted "Provider invited".
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["business_entities"] }); setOpen(false); setForm({ entity_type: "plan_management", legal_name: "", trading_name: "", abn: "", contact_email: "", ndis_registration_id: "" }); toast.success("Provider invited (status: invited)"); },
    onError: (e: unknown) => {
      // The field errors were already toasted individually; don't stack a second toast on top.
      if (e instanceof Error && e.message === "__reported__") return;
      reportSaveError(e, { entity: "provider", verb: "invite" });
    },
  });

  const inviteMember = useMutation({
    mutationFn: async () => {
      if (!memberFor) throw new Error("No entity");
      const { data, error } = await supabase.functions.invoke("invite-entity-member", {
        body: { entity_id: memberFor.id, email: memberForm.email.trim(), full_name: memberForm.full_name.trim() || undefined },
      });
      // A 4xx carries { error: "invite_failed", detail } — read it instead of the generic
      // "Edge Function returned a non-2xx status code" (QA 2026-09-24).
      if (edgeFunctionFailed(error, data)) throw new Error(await edgeFunctionMessage(error, data, "The member invite could not be sent"));
    },
    onSuccess: () => { setMemberFor(null); setMemberForm({ email: "", full_name: "" }); toast.success("Member invited — they'll receive a set-password email and land on their scoped portal."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const setStatus = useMutation({
    mutationFn: async ({ entity, status }: { entity: Entity; status: string }) => {
      // Both doors into ACTIVE (Approve and Reactivate) go through the same identity check. An
      // entity that was suspended for a bad ABN must not come back by a different button.
      if (status === "active") {
        const blocker = approvalBlocker(entity);
        if (blocker) throw new Error(blocker);
      }
      const { error } = await dbUntyped.from("business_entities").update({ status, updated_at: new Date().toISOString() }).eq("id", entity.id);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["business_entities"] }); toast.success("Status updated"); },
    onError: (e: unknown) => reportSaveError(e, { entity: "provider", verb: "update" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><Building2 className="h-5 w-5" /> Plan Management &amp; Support Coordination providers</h2>
          <p className="text-sm text-muted-foreground">Independent PM/SC businesses under the umbrella. Only <strong>active</strong> providers appear in the participant's choice. The umbrella never plan-manages or coordinates its own participants.</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Invite provider</Button></DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Invite a PM / SC provider</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1"><Label className="text-xs">Type</Label>
                <Select value={form.entity_type} onValueChange={(v) => setForm((f) => ({ ...f, entity_type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="plan_management">Plan Management</SelectItem><SelectItem value="support_coordination">Support Coordination</SelectItem></SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs" htmlFor="entity-legal-name">Legal name *</Label>
                <Input
                  id="entity-legal-name"
                  value={form.legal_name}
                  onChange={(e) => setForm((f) => ({ ...f, legal_name: e.target.value }))}
                  aria-invalid={formErrors.legal_name ? true : undefined}
                  aria-describedby={formErrors.legal_name ? errorId("entity-legal-name") : undefined}
                />
                {formErrors.legal_name && <p id={errorId("entity-legal-name")} className="text-xs text-destructive">{formErrors.legal_name}</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Trading name</Label><Input value={form.trading_name} onChange={(e) => setForm((f) => ({ ...f, trading_name: e.target.value }))} /></div>
                <div className="space-y-1">
                  <Label className="text-xs" htmlFor="entity-abn">ABN *</Label>
                  <Input
                    id="entity-abn"
                    inputMode="numeric"
                    placeholder="51 824 753 556"
                    value={form.abn}
                    onChange={(e) => setForm((f) => ({ ...f, abn: e.target.value }))}
                    aria-invalid={formErrors.abn ? true : undefined}
                    aria-describedby={formErrors.abn ? errorId("entity-abn") : undefined}
                  />
                  {formErrors.abn
                    ? <p id={errorId("entity-abn")} className="text-xs text-destructive">{formErrors.abn}</p>
                    : form.abn.trim() && <p className="text-xs text-muted-foreground">ABN {formatAbn(form.abn)} — checksum OK</p>}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label className="text-xs">Contact email</Label><Input type="email" value={form.contact_email} onChange={(e) => setForm((f) => ({ ...f, contact_email: e.target.value }))} /></div>
                <div className="space-y-1">
                  <Label className="text-xs" htmlFor="entity-ndis-reg">
                    NDIS registration ID{claimsNdisRegistration(form.entity_type) ? " *" : " (optional)"}
                  </Label>
                  <Input
                    id="entity-ndis-reg"
                    value={form.ndis_registration_id}
                    onChange={(e) => setForm((f) => ({ ...f, ndis_registration_id: e.target.value }))}
                    aria-invalid={formErrors.ndis_registration_id ? true : undefined}
                    aria-describedby={formErrors.ndis_registration_id ? errorId("entity-ndis-reg") : undefined}
                  />
                  {formErrors.ndis_registration_id && <p id={errorId("entity-ndis-reg")} className="text-xs text-destructive">{formErrors.ndis_registration_id}</p>}
                </div>
              </div>
            </div>
            <DialogFooter><Button onClick={() => invite.mutate()} disabled={invite.isPending || !formValid}>{invite.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Invite</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      : rows.length === 0 ? <Card><CardContent className="py-10 text-center text-muted-foreground text-sm">No PM/SC providers yet. Invite one to build your marketplace.</CardContent></Card>
      : <div className="grid gap-2">{rows.map((e) => {
          const blocker = approvalBlocker(e);
          return (
          <Card key={e.id}><CardContent className="p-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-medium text-sm truncate">{e.trading_name || e.legal_name} <Badge variant="outline" className="ml-1 text-[10px]">{TYPE_LABEL[e.entity_type] ?? e.entity_type}</Badge></div>
              <p className="text-[11px] text-muted-foreground truncate">{e.abn ? `ABN ${formatAbn(e.abn)} · ` : ""}{e.ndis_registration_id ? `NDIS ${e.ndis_registration_id} · ` : ""}{e.contact_email || ""}</p>
              {blocker && e.status !== "suspended" && (
                <p className="mt-1 flex items-start gap-1 text-[11px] text-destructive">
                  <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                  <span>{blocker}</span>
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Badge className={statusColor[e.status] || ""}>{e.status}</Badge>
              {(e.status === "invited" || e.status === "pending") && <Button size="sm" className="h-7 text-xs" title={blocker ?? "Approve this provider — it becomes visible to participants"} onClick={() => setStatus.mutate({ entity: e, status: "active" })}><Check className="h-3.5 w-3.5 mr-1" /> Approve</Button>}
              {e.status === "active" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setMemberFor(e); setMemberForm({ email: "", full_name: "" }); }}><UserPlus className="h-3.5 w-3.5 mr-1" /> Invite member</Button>}
              {e.status === "active" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setStatus.mutate({ entity: e, status: "suspended" })}><Pause className="h-3.5 w-3.5 mr-1" /> Suspend</Button>}
              {e.status === "suspended" && <Button size="sm" variant="outline" className="h-7 text-xs" title={blocker ?? "Make this provider visible to participants again"} onClick={() => setStatus.mutate({ entity: e, status: "active" })}><Play className="h-3.5 w-3.5 mr-1" /> Reactivate</Button>}
            </div>
          </CardContent></Card>
          );
        })}</div>}

      <Dialog open={!!memberFor} onOpenChange={(o) => { if (!o) setMemberFor(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Invite a member — {memberFor?.trading_name || memberFor?.legal_name}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Creates a portal login for this person and links them to the entity. They get a set-password email and land on a scoped portal showing only their engaged participants. They stay tenant-less — no access to platform data.</p>
          <div className="space-y-3">
            <div className="space-y-1"><Label className="text-xs">Email *</Label><Input type="email" value={memberForm.email} onChange={(e) => setMemberForm((f) => ({ ...f, email: e.target.value }))} /></div>
            <div className="space-y-1"><Label className="text-xs">Full name</Label><Input value={memberForm.full_name} onChange={(e) => setMemberForm((f) => ({ ...f, full_name: e.target.value }))} /></div>
          </div>
          <DialogFooter><Button onClick={() => inviteMember.mutate()} disabled={inviteMember.isPending || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(memberForm.email)}>{inviteMember.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Send invite</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
