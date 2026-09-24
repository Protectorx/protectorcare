import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import {
  ROLE_TEMPLATES_BY_SEGMENT,
  DOC_CATALOG,
  effectiveRoleTemplates,
  docLabelFor,
  type RoleKey,
  type RoleRequiredOverrides,
} from "@/lib/compliance-docs";
import { segmentOf, terminologyFor } from "@/lib/segment-config";

const ROLE_ORDER: RoleKey[] = ["support_worker", "coordinator", "registered_nurse", "team_leader", "default"];
const ALL_CODES = Object.keys(DOC_CATALOG);

/**
 * Editor for the per-tenant role -> required-doc templates (tenants.role_compliance_templates).
 * Defaults come from code; a contractor tunes which documents each role must hold. Saving writes
 * the override map and refreshes the Worker Compliance Hub so gaps recompute against the new policy.
 */
export default function RoleComplianceTemplates({ onSaved, segment }: { onSaved?: () => void; segment?: string }) {
  const { tenant } = useAuth();
  // The DEFAULTS this editor starts from — and the doc labels — follow the segment.
  const seg = segmentOf(segment ?? null);
  const defaults = ROLE_TEMPLATES_BY_SEGMENT[seg];
  const t = terminologyFor(seg);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [required, setRequired] = useState<Record<RoleKey, Set<string>>>(() => blank());

  function blank(): Record<RoleKey, Set<string>> {
    return Object.fromEntries(ROLE_ORDER.map((r) => [r, new Set<string>()])) as Record<RoleKey, Set<string>>;
  }

  useEffect(() => {
    if (!open || !tenant) return;
    setLoading(true);
    dbUntyped.from("tenants").select("role_compliance_templates").eq("id", tenant.id).single()
      .then(({ data }) => {
        const overrides = (data as { role_compliance_templates?: RoleRequiredOverrides } | null)?.role_compliance_templates ?? null;
        const eff = effectiveRoleTemplates(overrides, seg);
        const next = blank();
        for (const r of ROLE_ORDER) next[r] = new Set(eff[r].required);
        setRequired(next);
      })
      .finally(() => setLoading(false));
  }, [open, tenant, seg]);

  const toggle = (role: RoleKey, code: string, on: boolean) => {
    setRequired((prev) => {
      const set = new Set(prev[role]);
      if (on) set.add(code); else set.delete(code);
      return { ...prev, [role]: set };
    });
  };

  const save = async () => {
    if (!tenant) return;
    setSaving(true);
    const overrides: RoleRequiredOverrides = {};
    for (const r of ROLE_ORDER) overrides[r] = [...required[r]];
    const { error } = await dbUntyped.from("tenants")
      .update({ role_compliance_templates: overrides }).eq("id", tenant.id);
    setSaving(false);
    if (error) { toast.error("Couldn't save: " + error.message); return; }
    qc.invalidateQueries({ queryKey: ["role_compliance_templates"] });
    qc.invalidateQueries({ queryKey: ["compliance_employees"] });
    toast.success("Role requirements saved — worker compliance recomputed.");
    setOpen(false);
    onSaved?.();
  };

  const resetToDefaults = () => {
    const next = blank();
    for (const r of ROLE_ORDER) next[r] = new Set(defaults[r].required);
    setRequired(next);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline"><SlidersHorizontal className="h-4 w-4 mr-1" /> Role requirements</Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Role compliance requirements</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">
          Choose which documents each role must hold. These start from {t.segmentName}-practice defaults — tune them
          to your policy. Subcontractor insurances and transport/WWCC docs are added automatically on top of these.
          {seg === "aged_care" && (
            <>
              {" "}Under the Aged Care Quality and Safety Commission a worker needs a National Police Certificate;
              an NDIS Worker Screening clearance is accepted in its place, so holding either satisfies the
              police-check requirement.
            </>
          )}
        </p>

        {loading ? (
          <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4">
            {ROLE_ORDER.map((role) => (
              <div key={role} className="rounded-md border border-border p-3">
                <p className="text-sm font-medium mb-2">{defaults[role].label}</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                  {ALL_CODES.map((code) => (
                    <label key={code} className="flex items-center gap-2 text-xs cursor-pointer">
                      <Checkbox
                        checked={required[role].has(code)}
                        onCheckedChange={(v) => toggle(role, code, v === true)}
                      />
                      {docLabelFor(code, seg)}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="ghost" size="sm" onClick={resetToDefaults} disabled={saving}>Reset to defaults</Button>
          <Button onClick={save} disabled={saving || loading}>
            {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null} Save requirements
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
