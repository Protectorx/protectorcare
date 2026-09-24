import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, MapPin, Plus, Info } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";

const AU_STATES = ["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"] as const;

type LocRow = {
  location_id: string; name: string; code: string | null; state: string | null;
  is_active: boolean; clients: number; staff: number; shifts: number;
};
type Rollup = { locations: LocRow[]; unattributed: { clients: number; staff: number; shifts: number } };

/**
 * Locations & Multi-site — operating sites within one tenant.
 *
 * A location is a branch/office/hub, NOT an organisational boundary: cross-organisation grouping is
 * Franchise & Group. Attribution is nullable throughout, so a single-site provider can ignore this
 * entirely and nothing they already have changes.
 */
export default function Locations() {
  const { tenant, hasRole } = useAuth();
  const qc = useQueryClient();
  const canManage = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");
  const [draft, setDraft] = useState({ name: "", code: "", suburb: "", state: "", postcode: "" });
  const [errors, setErrors] = useState<FieldErrors>({});

  const { data, isLoading, error } = useQuery({
    queryKey: ["location-rollup", tenant?.id],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const { data, error } = await dbRpc<Rollup>("location_rollup", { _from: null, _to: null });
      if (error) throw new Error(error.message);
      return data as Rollup;
    },
  });

  const create = useMutation({
    mutationFn: async () => {
      if (!draft.name.trim()) throw new Error("A site needs a name");
      const { error } = await dbUntyped.from("locations").insert({
        tenant_id: tenant!.id,
        name: draft.name.trim(),
        code: draft.code.trim() || null,
        suburb: draft.suburb.trim() || null,
        state: draft.state || null,
        postcode: draft.postcode.trim() || null,
      });
      // Throw the PostgrestError itself so the code (23505 duplicate code, 42501) survives to the toast mapping.
      if (error) throw error;
    },
    onSuccess: () => {
      setDraft({ name: "", code: "", suburb: "", state: "", postcode: "" });
      setErrors({});
      reportSaveSuccess("Site", "added");
      qc.invalidateQueries({ queryKey: ["location-rollup"] });
    },
    onError: (e) => reportSaveError(e, { entity: "site", verb: "add" }),
  });

  const submitSite = () => {
    const errs = validateRequired(draft, {
      name: { required: true, minLength: 2 },
      code: { maxLength: 16 },
      postcode: { kind: "postcode" },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    create.mutate();
  };

  const toggleActive = useMutation({
    mutationFn: async (v: { id: string; next: boolean }) => {
      const { error } = await dbUntyped.from("locations")
        .update({ is_active: v.next, updated_at: new Date().toISOString() }).eq("id", v.id);
      // Throw the PostgrestError itself so the code (e.g. 42501) survives to the toast mapping.
      if (error) throw error;
    },
    onSuccess: () => { reportSaveSuccess("Site", "updated"); qc.invalidateQueries({ queryKey: ["location-rollup"] }); },
    onError: (e) => reportSaveError(e, { entity: "site", verb: "update" }),
  });

  const locs = data?.locations ?? [];
  const un = data?.unattributed;
  const hasUnattributed = !!un && (un.clients > 0 || un.staff > 0 || un.shifts > 0);

  return (
    <div className="space-y-4">
      <Helmet><title>Locations & Multi-site — ProtectorCare</title></Helmet>
      <ModuleHeader
        moduleId="locations"
        title="Locations & Multi-site"
        description="Operating sites within your organisation. Attribution is optional — a single-site provider can leave this empty and nothing changes."
      />

      {isLoading && (
        <Card><CardContent className="py-10 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading sites…
        </CardContent></Card>
      )}
      {error && <Card><CardContent className="py-8 text-sm text-destructive">Couldn't load sites.</CardContent></Card>}

      {!isLoading && !error && (
        <>
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <MapPin className="h-4 w-4" /> Sites
                <Badge variant="secondary">{locs.length}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {locs.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No sites yet. Add one to start attributing clients, staff and shifts.
                </p>
              )}
              {locs.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-xs text-muted-foreground">
                        <th className="text-left py-1.5">Site</th><th className="text-left">Code</th>
                        <th className="text-left">State</th><th className="text-right">Clients</th>
                        <th className="text-right">Staff</th><th className="text-right">Shifts</th>
                        <th className="text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {locs.map((l) => (
                        <tr key={l.location_id} className="border-b last:border-0">
                          <td className="py-1.5">{l.name}</td>
                          <td className="font-mono text-xs">{l.code ?? "—"}</td>
                          <td>{l.state ?? "—"}</td>
                          <td className="text-right font-mono tabular-nums">{l.clients}</td>
                          <td className="text-right font-mono tabular-nums">{l.staff}</td>
                          <td className="text-right font-mono tabular-nums">{l.shifts}</td>
                          <td className="text-right">
                            {canManage ? (
                              <Button size="sm" variant="outline"
                                disabled={toggleActive.isPending}
                                onClick={() => toggleActive.mutate({ id: l.location_id, next: !l.is_active })}>
                                {l.is_active ? "Close" : "Reopen"}
                              </Button>
                            ) : (
                              <Badge variant={l.is_active ? "secondary" : "outline"}>
                                {l.is_active ? "open" : "closed"}
                              </Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Unassigned records are shown, not hidden — a rollup that quietly omits them reads as
                  "no gaps" when the opposite is true. */}
              {hasUnattributed && (
                <div className="flex gap-2 rounded-md border bg-muted/40 p-3">
                  <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <p className="text-sm text-muted-foreground">
                    Not attributed to any site: <strong>{un!.clients}</strong> client(s),{" "}
                    <strong>{un!.staff}</strong> staff, <strong>{un!.shifts}</strong> shift(s). These
                    are valid — they simply won't appear in per-site breakdowns.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {canManage && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-semibold">Add a site</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div><Label htmlFor="site-name" className="text-xs">Name *</Label>
                    <Input className="h-8 text-sm" value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Sydney North"
                      {...fieldA11y(errors, "name", "site-name")} />
                    {errors.name && <p id={errorId("site-name")} className="text-xs text-destructive mt-1">{errors.name}</p>}</div>
                  <div><Label htmlFor="site-code" className="text-xs">Code</Label>
                    <Input className="h-8 text-sm" value={draft.code}
                      onChange={(e) => setDraft({ ...draft, code: e.target.value })} placeholder="SYD-N"
                      {...fieldA11y(errors, "code", "site-code")} />
                    {errors.code && <p id={errorId("site-code")} className="text-xs text-destructive mt-1">{errors.code}</p>}</div>
                  <div><Label className="text-xs">Suburb</Label>
                    <Input className="h-8 text-sm" value={draft.suburb}
                      onChange={(e) => setDraft({ ...draft, suburb: e.target.value })} /></div>
                  <div><Label className="text-xs">State</Label>
                    <Select value={draft.state} onValueChange={(v) => setDraft({ ...draft, state: v })}>
                      <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="—" /></SelectTrigger>
                      <SelectContent>{AU_STATES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                    </Select></div>
                  <div><Label htmlFor="site-postcode" className="text-xs">Postcode</Label>
                    <Input className="h-8 text-sm" value={draft.postcode} inputMode="numeric" maxLength={4}
                      onChange={(e) => setDraft({ ...draft, postcode: e.target.value })}
                      {...fieldA11y(errors, "postcode", "site-postcode")} />
                    {errors.postcode && <p id={errorId("site-postcode")} className="text-xs text-destructive mt-1">{errors.postcode}</p>}</div>
                </div>
                <p className="text-xs text-muted-foreground mt-2">
                  State sets the public-holiday jurisdiction for this site. It is not a timezone
                  override — payroll and billing still resolve against the organisation's timezone.
                </p>
                <Button className="mt-3" size="sm" disabled={create.isPending}
                  onClick={submitSite}>
                  {create.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Plus className="h-4 w-4 mr-2" />}
                  Add site
                </Button>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
