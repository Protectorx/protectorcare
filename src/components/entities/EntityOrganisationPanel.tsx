import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Building2, Lock, AlertTriangle, Save } from "lucide-react";
import { toast } from "sonner";

/**
 * The entity's own business record — the screen that did not exist.
 *
 * business_entities RLS is scoped to the UMBRELLA tenant, but an approved PM/SC/provider operates
 * from its OWN tenant, so it could not read its own row at all: the onboarding form is the only
 * editor and the server closes it the moment the entity is approved
 * (`update_my_onboarding` → "onboarding is closed for this entity"). After approval there was
 * nowhere to correct a changed email or address.
 *
 * Identity fields (legal name, ABN) and governance fields (status, approval) stay READ-ONLY here by
 * design — the ABN is what the provider register is matched against to permit direct claiming, so
 * changing it is a conversation with Protector & Care, not a text box.
 */

type EntityProfile = {
  entity_id: string;
  entity_type: string;
  legal_name: string;
  trading_name: string | null;
  abn: string | null;
  contact_email: string | null;
  registered_address: string | null;
  ndis_registration_id: string | null;
  status: string;
  onboarding_status: string | null;
  member_role: string;
  can_edit: boolean;
  umbrella_tenant_name: string | null;
  has_own_workspace: boolean;
  active_participants: number;
  team_members: number;
  bank_details_on_file: boolean;
};

const TYPE_LABEL: Record<string, string> = {
  plan_management: "Plan management",
  support_coordination: "Support coordination",
  provider: "Provider",
};

function ReadOnlyField({ label, value, note }: { label: string; value: string | null; note?: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground flex items-center gap-1">
        {label} <Lock className="h-3 w-3" />
      </p>
      <p className="text-sm font-medium mt-0.5">{value?.trim() ? value : "—"}</p>
      {note && <p className="text-[11px] text-muted-foreground mt-0.5">{note}</p>}
    </div>
  );
}

export default function EntityOrganisationPanel() {
  const qc = useQueryClient();
  const [form, setForm] = useState({ trading_name: "", contact_email: "", registered_address: "" });
  const [dirty, setDirty] = useState(false);

  const { data: profiles = [], isLoading, error } = useQuery({
    queryKey: ["my_entity_profile"],
    queryFn: async () => {
      const { data, error } = await dbRpc<EntityProfile[]>("get_my_entity_profile");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  // A member almost always belongs to exactly one entity; if more, the first is the primary record.
  const p = profiles[0];

  useEffect(() => {
    if (p && !dirty) {
      setForm({
        trading_name: p.trading_name ?? "",
        contact_email: p.contact_email ?? "",
        registered_address: p.registered_address ?? "",
      });
    }
  }, [p, dirty]);

  const save = useMutation({
    mutationFn: async () => {
      if (!p) throw new Error("No business record loaded");
      const { error } = await dbRpc("update_my_entity_contact", {
        _entity_id: p.entity_id,
        _trading_name: form.trading_name,
        _contact_email: form.contact_email,
        _registered_address: form.registered_address,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["my_entity_profile"] });
      qc.invalidateQueries({ queryKey: ["my_entities"] });
      toast.success("Business details updated.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load your business record: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  if (!p) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No business record is linked to your account.
        </CardContent>
      </Card>
    );
  }

  const set = (k: keyof typeof form) => (v: string) => {
    setDirty(true);
    setForm((f) => ({ ...f, [k]: v }));
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Building2 className="h-4 w-4" /> {p.trading_name?.trim() || p.legal_name}
          </CardTitle>
          <CardDescription>
            {TYPE_LABEL[p.entity_type] ?? p.entity_type}
            {p.umbrella_tenant_name ? ` · under ${p.umbrella_tenant_name}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <ReadOnlyField
            label="Legal entity name"
            value={p.legal_name}
            note="Contact Protector & Care to change your legal name"
          />
          <ReadOnlyField label="ABN" value={p.abn} note="Matched against the provider register" />
          {/* BR-1: a care-provider subcontractor is never registered; PM / SC firms show their own registration. */}
          {p.entity_type === "provider"
            ? <ReadOnlyField label="Registration" value="Not registered — operates under PRTCAS" note="PRTCAS subcontractors work under PRTCAS's NDIS and aged care registration" />
            : <ReadOnlyField label="NDIS registration ID" value={p.ndis_registration_id} />}
          <div>
            <p className="text-xs text-muted-foreground">Status</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <Badge variant={p.status === "active" ? "default" : "secondary"} className="capitalize">
                {p.status}
              </Badge>
              {p.onboarding_status && p.onboarding_status !== p.status && (
                <Badge variant="outline" className="capitalize">
                  onboarding: {p.onboarding_status.replace(/_/g, " ")}
                </Badge>
              )}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Your role</p>
            <p className="text-sm font-medium mt-0.5 capitalize">{p.member_role}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Bank details</p>
            <p className="text-sm font-medium mt-0.5">
              {p.bank_details_on_file ? "On file" : "Not provided"}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Held encrypted; never shown here
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{p.active_participants}</p>
            <p className="text-xs text-muted-foreground">Engaged participants</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold tabular-nums">{p.team_members}</p>
            <p className="text-xs text-muted-foreground">Active team members</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-2xl font-semibold">{p.has_own_workspace ? "Yes" : "No"}</p>
            <p className="text-xs text-muted-foreground">Own workspace provisioned</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Contact details</CardTitle>
          <CardDescription>
            {p.can_edit
              ? "How Protector & Care and participants reach your business."
              : "Only an owner or admin of your business can change these."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label className="text-xs">Trading name</Label>
              <Input
                value={form.trading_name}
                disabled={!p.can_edit}
                onChange={(e) => set("trading_name")(e.target.value)}
                placeholder={p.legal_name}
              />
            </div>
            <div>
              <Label className="text-xs">Contact email</Label>
              <Input
                type="email"
                value={form.contact_email}
                disabled={!p.can_edit}
                onChange={(e) => set("contact_email")(e.target.value)}
                placeholder="ops@yourbusiness.com.au"
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">Registered address</Label>
            <Textarea
              rows={2}
              value={form.registered_address}
              disabled={!p.can_edit}
              onChange={(e) => set("registered_address")(e.target.value)}
              placeholder="Street, suburb, state, postcode"
            />
          </div>
          {p.can_edit && (
            <div className="flex justify-end gap-2">
              {dirty && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDirty(false);
                    setForm({
                      trading_name: p.trading_name ?? "",
                      contact_email: p.contact_email ?? "",
                      registered_address: p.registered_address ?? "",
                    });
                  }}
                >
                  Discard
                </Button>
              )}
              <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5 mr-1" />
                )}
                Save changes
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
