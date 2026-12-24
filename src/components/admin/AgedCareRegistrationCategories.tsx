// The organisation's provider registration categories under the Aged Care Act 2024 (s 11(3); Aged Care Rules 2025
// s 11-5) and its registration period (s 115, 3 years unless the Commission sets another). Organisation admins edit
// their own; platform admins any (through set_aged_care_registration_categories). Shown, not enforced: nothing gates
// claiming or rostering on the categories yet.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Layers } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/display-format";
import { todayIso } from "@/lib/coordination";
import { REGISTRATION_CATEGORIES, categoryName, registrationPeriodState, type AgedCareRegistration } from "@/lib/aged-care-rights";

export function AgedCareRegistrationCategories({ registered }: { registered: boolean }) {
  const { tenant, hasRole } = useAuth();
  const canEdit = hasRole("company_admin") || hasRole("platform_admin");
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [cats, setCats] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");

  const q = useQuery({
    queryKey: ["tenant_aged_care_registration", tenant?.id],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("tenant_aged_care_registration")
        .select("tenant_id, categories, registered_from, registered_until, updated_at")
        .eq("tenant_id", tenant!.id).maybeSingle();
      if (error) throw new Error(error.message);
      return (data ?? null) as AgedCareRegistration | null;
    },
  });
  useEffect(() => {
    if (!editing) {
      setCats(q.data?.categories ?? []);
      setFrom(q.data?.registered_from ?? "");
      setUntil(q.data?.registered_until ?? "");
    }
  }, [q.data, editing]);

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("set_aged_care_registration_categories", {
        _categories: cats, _registered_from: from || null, _registered_until: until || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Registration categories saved");
      setEditing(false);
      qc.invalidateQueries({ queryKey: ["tenant_aged_care_registration"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggle = (key: string, on: boolean) => setCats((c) => (on ? [...new Set([...c, key])] : c.filter((x) => x !== key)));
  const submit = () => {
    if (from && until && until <= from) { toast.error("The registration must end after it starts."); return; }
    save.mutate();
  };
  const period = registrationPeriodState(q.data?.registered_until ?? null, todayIso());
  const saved = q.data?.categories ?? [];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Layers className="h-4 w-4" /> Aged care registration categories
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Under the Aged Care Act 2024 the Aged Care Quality and Safety Commission registers a provider in one or more
          categories, and the provider delivers only the service types those categories cover. Record the categories and
          the registration period on your Commission notice of decision.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!registered ? (
          <p className="text-sm text-muted-foreground">
            Declare your organisation registered for Aged Care above first. An organisation that is not registered works
            under its umbrella provider's registration.
          </p>
        ) : q.isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : q.isError ? (
          <p className="text-sm text-destructive">Couldn't load the registration categories. Refresh to retry.</p>
        ) : !editing ? (
          <>
            {saved.length === 0 ? (
              <p className="text-sm text-warning-emphasis">No categories recorded yet.</p>
            ) : (
              <ul className="space-y-1">
                {saved.map((k) => <li key={k} className="text-sm">{categoryName(k)}</li>)}
              </ul>
            )}
            <div className="flex items-center gap-2 flex-wrap text-sm">
              <span className="text-muted-foreground">Registration period:</span>
              <span>{q.data?.registered_from ? formatDate(q.data.registered_from) : "start not recorded"} to {q.data?.registered_until ? formatDate(q.data.registered_until) : "end not recorded"}</span>
              {period === "ended" && <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20">Ended: renew or update it</Badge>}
              {period === "due" && <Badge variant="outline" className="bg-warning/10 text-warning-emphasis border-warning/20">Ends within 90 days</Badge>}
            </div>
            {canEdit && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit categories</Button>}
          </>
        ) : (
          <>
            <div className="space-y-2">
              {REGISTRATION_CATEGORIES.map((c) => (
                <label key={c.key} className="flex items-start gap-2 rounded-md border p-2 cursor-pointer">
                  <Checkbox checked={cats.includes(c.key)} onCheckedChange={(v) => toggle(c.key, v === true)} className="mt-0.5" aria-label={categoryName(c.key)} />
                  <span className="text-sm">
                    <span className="font-medium">{categoryName(c.key)}</span>
                    {c.auditRequired && <Badge variant="outline" className="ml-2 text-[10px]">Audit against the Quality Standards</Badge>}
                    <span className="block text-xs text-muted-foreground">{c.serviceTypes}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="acreg-from" className="text-xs">Registered from</Label>
                <Input id="acreg-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="acreg-until" className="text-xs">Registered until</Label>
                <Input id="acreg-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={submit} disabled={save.isPending}>{save.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
