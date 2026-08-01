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
import { Loader2, ShieldCheck, Building2, AlertTriangle } from "lucide-react";
import { REGISTRABLE_PROGRAMS, PROGRAM_NUMBER_LABEL, PROGRAM_REGISTRAR } from "@/lib/registration";

type Reg = { program: string; status: string; registration_number: string | null; umbrella_name?: string | null };

/**
 * Declare, per program, whether this provider is registered (with the regulator's number) or operates
 * under a registered provider's umbrella. Registration is what lets a provider claim directly; an
 * unregistered provider claims through its umbrella. company_admin manages their own tenant.
 */
export function TenantRegistrationPanel() {
  const { tenant, hasRole } = useAuth();
  const canEdit = hasRole("company_admin") || hasRole("platform_admin");
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { status: string; number: string }>>({});

  const { data: regs = [], isLoading, error } = useQuery({
    queryKey: ["tenant_registrations", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("tenant_registrations")
        .select("program, status, registration_number, umbrella_tenant_id, tenants:umbrella_tenant_id(name)")
        .eq("tenant_id", tenant!.id);
      if (error) throw error;
      return (data || []).map((r: any) => ({ ...r, umbrella_name: r.tenants?.name ?? null })) as Reg[];
    },
    enabled: !!tenant?.id,
  });

  const save = useMutation({
    mutationFn: async ({ program, status, number }: { program: string; status: string; number: string }) => {
      const { error } = await dbRpc("set_tenant_registration", {
        _program: program, _status: status, _registration_number: status === "registered" ? number.trim() : null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["tenant_registrations"] });
      qc.invalidateQueries({ queryKey: ["claiming_context"] });
      setDrafts((d) => { const n = { ...d }; delete n[v.program]; return n; });
      toast.success("Registration updated");
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="text-sm text-destructive py-6 text-center">Couldn't load registration. Refresh to retry.</p>;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" /> Provider registration
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          To claim directly with a funder you must be registered for that program. If you're not
          registered, you operate under a registered provider's umbrella and claim through them.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {REGISTRABLE_PROGRAMS.map((prog) => {
          const reg = regs.find((r) => r.program === prog.key);
          const declared = !!reg;
          const registered = reg?.status === "registered";
          const draft = drafts[prog.key];
          const editing = !!draft;
          return (
            <div key={prog.key} className="rounded-md border p-3 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium">{prog.label}</span>
                {!declared ? (
                  <Badge variant="outline" className="bg-warning/10 text-warning border-warning/20">
                    <AlertTriangle className="h-3 w-3 mr-0.5" /> Not declared
                  </Badge>
                ) : registered ? (
                  <Badge variant="outline" className="bg-success/10 text-success border-success/20">Registered</Badge>
                ) : (
                  <Badge variant="outline" className="bg-info/10 text-info border-info/20">Under umbrella</Badge>
                )}
                {registered && reg?.registration_number && (
                  <span className="text-xs text-muted-foreground font-mono">{reg.registration_number}</span>
                )}
                {registered && !reg?.registration_number && (
                  <span className="text-xs text-warning">registration number missing</span>
                )}
              </div>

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
                          placeholder={PROGRAM_NUMBER_LABEL[prog.key]} />
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Button size="sm" disabled={save.isPending || (draft.status === "registered" && !draft.number.trim())}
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
  );
}
