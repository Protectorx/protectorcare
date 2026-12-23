import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, ListChecks, Trash2 } from "lucide-react";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  REGISTRATION_GROUP_NAMES, describeGroupPeriod, isRegistrationGroup, type TenantRegistrationGroup,
} from "@/lib/registration-groups";

/**
 * The NDIS Commission registration groups this organisation holds, with their dates. From 1 Jan 2027
 * the registered price limit for some supports applies only when the organisation holds the support's
 * group on the date of service; otherwise the claim is capped at the lower unregistered amount
 * (20261223100000_ndis_unregistered_price_limits.sql). Everyone in the organisation sees the list;
 * only Protector & Care (platform_admin) records or removes groups, from the registration certificate.
 */
export function RegistrationGroupsCard({ tenantId, canEdit }: { tenantId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState({ group: "", from: "", to: "", note: "" });

  const { data: groups = [], isLoading, error } = useQuery({
    queryKey: ["tenant_registration_groups", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("tenant_registration_groups")
        .select("id, registration_group, registered_from, registered_to, note")
        .eq("tenant_id", tenantId)
        .order("registration_group")
        .order("registered_from");
      if (error) throw error;
      return (data ?? []) as TenantRegistrationGroup[];
    },
  });

  const done = () => {
    qc.invalidateQueries({ queryKey: ["tenant_registration_groups"] });
  };

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("set_tenant_registration_group", {
        _tenant_id: tenantId, _registration_group: draft.group.trim(), _registered_from: draft.from,
        _registered_to: draft.to || null, _note: draft.note.trim() || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { done(); setDraft({ group: "", from: "", to: "", note: "" }); toast.success("Registration group recorded"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("remove_tenant_registration_group", { _id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { done(); toast.success("Registration group removed"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const valid = isRegistrationGroup(draft.group) && /^\d{4}-\d{2}-\d{2}$/.test(draft.from) && (!draft.to || draft.to >= draft.from);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <ListChecks className="h-4 w-4" /> NDIS registration groups
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          From 1 January 2027 the registered price limit for some daily-living and community participation supports
          applies only when this organisation is registered for the support&apos;s registration group on the day it was
          delivered. A support in a group not listed here is capped at the lower unregistered limit. Protector &amp; Care
          records the groups from the NDIS Commission registration certificate.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <p className="text-sm text-destructive">Couldn&apos;t load the registration groups. Refresh to retry.</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-warning-emphasis">
            No registration groups recorded: claims for supports with a lower unregistered limit are capped at that limit.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {groups.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm">
                    <span className="font-mono">{g.registration_group}</span>
                    {REGISTRATION_GROUP_NAMES[g.registration_group] ? ` ${REGISTRATION_GROUP_NAMES[g.registration_group]}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">{describeGroupPeriod(g)}{g.note ? ` · ${g.note}` : ""}</p>
                </div>
                {canEdit && (
                  <Button size="icon" variant="ghost" aria-label={`Remove registration group ${g.registration_group}`}
                    disabled={remove.isPending}
                    onClick={() => {
                      if (window.confirm(`Remove registration group ${g.registration_group} (${describeGroupPeriod(g)})? Claims for its supports will then be capped at the unregistered limit. Use this only for a record made in error; to end a group, record it again with an end date.`)) remove.mutate(g.id);
                    }}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {canEdit && (
          <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_1fr_1fr_2fr_auto] sm:items-end">
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="rg-group">Group</Label>
              <Input id="rg-group" placeholder="0107" inputMode="numeric" maxLength={4} value={draft.group}
                onChange={(e) => setDraft((d) => ({ ...d, group: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="rg-from">Registered from</Label>
              <Input id="rg-from" type="date" value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="rg-to">Until (optional)</Label>
              <Input id="rg-to" type="date" min={draft.from || undefined} value={draft.to}
                onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="rg-note">Note</Label>
              <Input id="rg-note" placeholder="Certificate checked" maxLength={500} value={draft.note}
                onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} />
            </div>
            <Button size="sm" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
              {save.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />} Record
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
