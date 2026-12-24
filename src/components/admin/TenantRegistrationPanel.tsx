import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldCheck, Building2, AlertTriangle, Clock, Check, X } from "lucide-react";
import { REGISTRABLE_PROGRAMS, PROGRAM_NUMBER_LABEL, PROGRAM_REGISTRAR, PROGRAM_LABEL } from "@/lib/registration";
import { logAuditAction } from "@/lib/audit-log";
import { RegistrationGroupsCard } from "./RegistrationGroupsCard";
import { RegistrationGroupsAdmin } from "./RegistrationGroupsAdmin";
import { ndisRegistrationNumberProblem, normalizeRegistrationNumber } from "@/lib/ndis-bulk-claim";
import { AgedCareRegistrationCategories } from "@/components/admin/AgedCareRegistrationCategories";

/** The number to store: an NDIS one as digits only (the form the NDIA bulk claim file needs), others trimmed. */
function storedNumber(program: string, number: string): string {
  return program === "ndis" ? normalizeRegistrationNumber(number) : number.trim();
}

type Reg = { program: string; status: string; registration_number: string | null; verified_at: string | null; verification_method: string | null; umbrella_name?: string | null };

function RegisterMatchLine({ match }: { match: any }) {
  if (!match) return null;
  if (!match.register_loaded) {
    return <p className="text-xs text-muted-foreground">Official register not loaded yet — verify manually against the regulator.</p>;
  }
  if (match.found && match.status === "registered") {
    return <p className="text-xs text-success">✓ Register match: registered{match.legal_name ? ` as ${match.legal_name}` : ""}{match.source_version ? ` (${match.source} ${match.source_version})` : ""}</p>;
  }
  if (match.found) {
    return <p className="text-xs text-destructive">⚠ In the register but status is "{match.status}" (not currently registered).</p>;
  }
  return <p className="text-xs text-destructive">✗ Not found in the official register — confirm the number before verifying.</p>;
}

/**
 * Declare, per program, whether this provider is registered (with the regulator's number) or operates
 * under a registered provider's umbrella. Registration is what lets a provider claim directly; a
 * provider's self-declared "registered" is PENDING until Protector & Care verifies it, and stays under
 * the umbrella meanwhile. company_admin manages their own tenant; platform_admin verifies declarations.
 */
export function TenantRegistrationPanel() {
  const { tenant, user, hasRole } = useAuth();
  const isPlatform = hasRole("platform_admin");
  const canEdit = hasRole("company_admin") || isPlatform;
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { status: string; number: string }>>({});

  const { data: regs = [], isLoading, error } = useQuery({
    queryKey: ["tenant_registrations", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("tenant_registrations")
        .select("program, status, registration_number, verified_at, verification_method, umbrella_tenant_id, tenants:umbrella_tenant_id(name)")
        .eq("tenant_id", tenant!.id);
      if (error) throw error;
      return (data || []).map((r: any) => ({ ...r, umbrella_name: r.tenants?.name ?? null })) as Reg[];
    },
    enabled: !!tenant?.id,
  });

  const save = useMutation({
    mutationFn: async ({ program, status, number }: { program: string; status: string; number: string }) => {
      const { error } = await dbRpc("set_tenant_registration", {
        _program: program, _status: status, _registration_number: status === "registered" ? storedNumber(program, number) : null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      // The declaration decides whether this provider claims directly or under the umbrella — a
      // money-route change. It goes through an RPC, so the migrate-mutation pipeline never sees
      // it and nothing was audited; log it explicitly with who declared what, for which program.
      logAuditAction(
        tenant?.id, user?.id,
        v.status === "registered" ? "declared_registered" : "declared_under_umbrella",
        "tenant_registration", undefined, null,
        { program: v.program, status: v.status, registration_number: v.status === "registered" ? storedNumber(v.program, v.number) : null },
      );
      qc.invalidateQueries({ queryKey: ["tenant_registrations"] });
      qc.invalidateQueries({ queryKey: ["claiming_context"] });
      setDrafts((d) => { const n = { ...d }; delete n[v.program]; return n; });
      // Name the PROGRAM that was declared. A generic (or NDIS-shaped) message on an
      // Aged Care declaration told the operator the wrong regulator had been notified.
      const programLabel = PROGRAM_LABEL[v.program] ?? v.program;
      toast.success(v.status === "registered" && !isPlatform
        ? `${programLabel} registration submitted — pending Protector & Care verification before you can claim ${programLabel} directly`
        : `${programLabel} registration updated`);
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-sm text-destructive py-6 text-center">Couldn't load registration. Refresh to retry.</p>;

  return (
    <div className="space-y-4">
    {isPlatform && <PendingVerifications />}
    {isPlatform && <RegistrationGroupsAdmin />}
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" /> Provider registration
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          To claim directly with a funder you must be registered for that program. Declaring "registered"
          is submitted to Protector & Care to verify — until it's verified you operate under the umbrella
          and claim through them.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {REGISTRABLE_PROGRAMS.map((prog) => {
          const reg = regs.find((r) => r.program === prog.key);
          const declared = !!reg;
          const registered = reg?.status === "registered";
          const verified = !!reg?.verified_at;
          const pending = registered && !verified;
          const draft = drafts[prog.key];
          const editing = !!draft;
          // An NDIS number the bulk claim file would refuse is refused here, before it can be verified.
          const numberProblem = draft && draft.status === "registered" && prog.key === "ndis"
            ? ndisRegistrationNumberProblem(draft.number) : null;
          return (
            <div key={prog.key} className="rounded-md border p-3 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium">{prog.label}</span>
                {!declared ? (
                  <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/20">
                    <AlertTriangle className="h-3 w-3 mr-0.5" /> Not declared
                  </Badge>
                ) : registered && verified ? (
                  <Badge variant="outline" className="bg-success/10 text-success border-success/20"><Check className="h-3 w-3 mr-0.5" /> Registered &amp; verified{reg?.verification_method === "register_auto" ? " (register)" : ""}</Badge>
                ) : pending ? (
                  <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/20"><Clock className="h-3 w-3 mr-0.5" /> Registered — pending verification</Badge>
                ) : (
                  <Badge variant="outline" className="bg-info/10 text-info border-info/20">Under umbrella</Badge>
                )}
                {registered && reg?.registration_number && (
                  <span className="text-xs text-muted-foreground font-mono">{reg.registration_number}</span>
                )}
                {registered && !reg?.registration_number && (
                  <span className="text-xs text-warning-emphasis">registration number missing</span>
                )}
              </div>

              {pending && (
                <p className="text-xs text-muted-foreground flex items-center gap-1">
                  <Clock className="h-3 w-3" /> Awaiting Protector &amp; Care verification. You can't claim {prog.label} directly yet — services are claimed through the umbrella until verified.
                </p>
              )}

              {declared && !registered && reg?.umbrella_name && (
                <p className="text-xs text-muted-foreground flex items-center gap-1">
                  <Building2 className="h-3 w-3" /> Claims for {prog.label} are submitted through your umbrella provider,{" "}
                  <span className="font-medium">{reg.umbrella_name}</span>.
                </p>
              )}

              {canEdit && (
                editing ? (
                  <div className="space-y-2 pt-1">
                    <div className="flex gap-2">
                      <Button size="sm" variant={draft.status === "registered" ? "default" : "outline"}
                        onClick={() => setDrafts((d) => ({ ...d, [prog.key]: { ...draft, status: "registered" } }))}>
                        Registered
                      </Button>
                      <Button size="sm" variant={draft.status === "unregistered" ? "default" : "outline"}
                        onClick={() => setDrafts((d) => ({ ...d, [prog.key]: { ...draft, status: "unregistered" } }))}>
                        Not registered (under umbrella)
                      </Button>
                    </div>
                    {draft.status === "registered" && (
                      <div className="space-y-1">
                        <Label className="text-xs">{PROGRAM_NUMBER_LABEL[prog.key]} ({PROGRAM_REGISTRAR[prog.key]})</Label>
                        <Input value={draft.number} onChange={(e) => setDrafts((d) => ({ ...d, [prog.key]: { ...draft, number: e.target.value } }))}
                          placeholder={PROGRAM_NUMBER_LABEL[prog.key]}
                          aria-invalid={numberProblem ? true : undefined} />
                        {numberProblem && draft.number.trim() !== "" && (
                          <p className="text-xs text-destructive">{numberProblem}</p>
                        )}
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Button size="sm" disabled={save.isPending || (draft.status === "registered" && (!draft.number.trim() || !!numberProblem))}
                        onClick={() => save.mutate({ program: prog.key, status: draft.status, number: draft.number })}>
                        {save.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Save
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDrafts((d) => { const n = { ...d }; delete n[prog.key]; return n; })}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <Button size="sm" variant="outline"
                    onClick={() => setDrafts((d) => ({ ...d, [prog.key]: { status: reg?.status || "registered", number: reg?.registration_number || "" } }))}>
                    {declared ? "Update" : "Declare registration"}
                  </Button>
                )
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
    {/* Protector & Care records groups for every organisation in the list above; others see their own. */}
    {!isPlatform && tenant?.id && regs.some((r) => r.program === "ndis" && r.status === "registered") && (
      <RegistrationGroupsCard tenantId={tenant.id} canEdit={false} />
    )}
    <AgedCareRegistrationCategories registered={regs.some((r) => r.program === "aged_care" && r.status === "registered")} />
    </div>
  );
}

/** PRTCAS-only queue of providers' self-declared registrations awaiting verification. */
function PendingVerifications() {
  const qc = useQueryClient();
  const { data: pending = [], isLoading } = useQuery({
    queryKey: ["pending_registrations"],
    queryFn: async () => {
      const { data, error } = await dbRpc<any[]>("list_pending_tenant_registrations");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const decide = useMutation({
    mutationFn: async ({ tenant_id, program, approve }: { tenant_id: string; program: string; approve: boolean }) => {
      const { error } = await dbRpc("verify_tenant_registration", { _tenant_id: tenant_id, _program: program, _approve: approve });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["pending_registrations"] });
      qc.invalidateQueries({ queryKey: ["tenant_registrations"] });
      qc.invalidateQueries({ queryKey: ["claiming_context"] });
      toast.success(v.approve ? "Registration verified — provider can now claim directly" : "Rejected — provider stays under the umbrella");
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading || pending.length === 0) return null;

  return (
    <Card className="border-warning/40">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Clock className="h-4 w-4 text-warning-emphasis" /> Registrations awaiting verification
          <Badge variant="secondary">{pending.length}</Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Providers who declared they're registered. Verify the number against the regulator before they can
          claim directly; reject to keep them under the Protector &amp; Care umbrella.
        </p>
      </CardHeader>
      <CardContent className="space-y-2">
        {pending.map((p: any) => (
          <div key={`${p.tenant_id}-${p.program}`} className="rounded-md border p-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <p className="text-sm font-medium">{p.tenant_name}</p>
              <p className="text-xs text-muted-foreground">
                {PROGRAM_LABEL[p.program] || p.program} · <span className="font-mono">{p.registration_number || "no number"}</span>
              </p>
              <RegisterMatchLine match={p.register_match} />
            </div>
            <div className="flex gap-1.5 shrink-0">
              <Button size="sm" onClick={() => decide.mutate({ tenant_id: p.tenant_id, program: p.program, approve: true })} disabled={decide.isPending}>
                <Check className="h-3.5 w-3.5 mr-1" /> Verify
              </Button>
              <Button size="sm" variant="outline" className="text-destructive" onClick={() => decide.mutate({ tenant_id: p.tenant_id, program: p.program, approve: false })} disabled={decide.isPending}>
                <X className="h-3.5 w-3.5 mr-1" /> Reject
              </Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
