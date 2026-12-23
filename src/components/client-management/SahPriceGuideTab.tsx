import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, DollarSign, Percent, Loader2 } from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { categoryForTypeOn, categoryChanges, type SahServiceType, type SahServiceTypePeriod } from "@/lib/sah-service-types";

// Support at Home (SaH) — the program that replaced Home Care Packages + STRC on 1 Nov 2025.
// Operator data-entry surface for the OFFICIAL caps/contributions published on health.gov.au.
// We NEVER invent numbers here: an admin transcribes the government figures so aged-care billing
// can later resolve rates. Both tables live outside the generated Supabase types → use dbUntyped.

const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

// SaH service categories (structural taxonomy, not invented pricing).
const SAH_CATEGORIES: { value: string; label: string }[] = [
  { value: "clinical", label: "Clinical care" },
  { value: "independence", label: "Independence" },
  { value: "everyday_living", label: "Everyday living" },
];

const SAH_UNITS = ["Hour", "Each", "Day", "Week", "Kilometre", "Service"];

const catLabel = (v?: string) =>
  SAH_CATEGORIES.find((c) => c.value === v)?.label ?? (v ? v.replace(/_/g, " ") : "—");

const num = (v: string) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const ADMIN_ROLES = ["company_admin", "platform_admin", "manager"] as const;

interface PriceCap {
  id: string;
  service_code: string;
  service_name: string;
  service_category: string;
  service_type: string | null;
  service_type_set_by: string | null;
  unit: string;
  price_cap: number;
  effective_from: string;
  effective_to: string | null;
  source: string | null;
  is_active: boolean;
}

interface ContributionRate {
  id: string;
  service_category: string;
  means_test_class: string;
  contribution_percent: number;
  effective_from: string;
  is_active: boolean;
}

export default function SahPriceGuideTab() {
  const { hasRole } = useAuth();
  const canWrite = ADMIN_ROLES.some((r) => hasRole(r));

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Support at Home price guide</h2>
        <p className="text-sm text-muted-foreground">
          Enter the official Support at Home caps and participant contributions from health.gov.au.
          These figures drive aged-care billing — transcribe them exactly, never estimate.
        </p>
      </div>

      <Tabs defaultValue="caps" className="w-full">
        <TabsList>
          <TabsTrigger value="caps">Service price caps</TabsTrigger>
          <TabsTrigger value="contributions">Participant contributions</TabsTrigger>
        </TabsList>
        <TabsContent value="caps" className="mt-4">
          <PriceCapsSection canWrite={canWrite} />
        </TabsContent>
        <TabsContent value="contributions" className="mt-4">
          <ContributionsSection canWrite={canWrite} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Section 1 — SaH service price caps
// ─────────────────────────────────────────────────────────────────────────────

// "none" = no official service type chosen (a Radix Select item cannot have an empty value).
const NO_TYPE = "none";

const emptyCapForm = {
  service_code: "",
  service_name: "",
  service_type: NO_TYPE,
  service_category: "clinical",
  unit: "Hour",
  price_cap: "",
  effective_from: "",
  effective_to: "",
  source: "",
};

function PriceCapsSection({ canWrite }: { canWrite: boolean }) {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const today = new Date().toISOString().split("T")[0];
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...emptyCapForm });

  const { data: rows = [], isLoading, isError } = useQuery({
    queryKey: ["sah_price_guide", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("sah_price_guide")
        .select("id, service_code, service_name, service_category, service_type, service_type_set_by, unit, price_cap, effective_from, effective_to, source, is_active")
        .eq("tenant_id", tenant!.id)
        .order("service_code");
      if (error) throw error;
      return (data ?? []) as unknown as PriceCap[];
    },
    enabled: !!tenant,
  });

  // The 14 official service types and their contribution category by date (national reference data).
  const { data: serviceTypes = [] } = useQuery({
    queryKey: ["sah_service_types"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sah_service_types").select("code, name, sort_order").order("sort_order");
      if (error) throw error;
      return (data ?? []) as SahServiceType[];
    },
    staleTime: 60 * 60 * 1000,
  });
  const { data: typePeriods = [] } = useQuery({
    queryKey: ["sah_service_type_categories"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sah_service_type_categories")
        .select("service_type, contribution_category, effective_from, effective_to");
      if (error) throw error;
      return (data ?? []) as SahServiceTypePeriod[];
    },
    staleTime: 60 * 60 * 1000,
  });
  const typeName = (code: string | null) => serviceTypes.find((t) => t.code === code)?.name ?? code ?? "";
  const untyped = rows.filter((r) => r.is_active && !r.service_type);
  // Rows the 1 Oct 2026 update typed as personal care from their name, until an administrator saves them.
  const guessed = rows.filter((r) => r.is_active && r.service_type && r.service_type_set_by === "backfill");

  // Picking an official type pre-fills the category it is in today (the stored category is only the
  // fallback: with a type set, each claim's category follows the type on the service date).
  const pickType = (code: string) => setForm((f) => {
    const cat = code === NO_TYPE ? null : categoryForTypeOn(typePeriods, code, today);
    return { ...f, service_type: code, service_category: cat ?? f.service_category };
  });

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...emptyCapForm });
    setOpen(true);
  };

  const openEdit = (row: PriceCap) => {
    setEditingId(row.id);
    setForm({
      service_code: row.service_code ?? "",
      service_name: row.service_name ?? "",
      service_type: row.service_type ?? NO_TYPE,
      service_category: row.service_category ?? "clinical",
      unit: row.unit ?? "Hour",
      price_cap: row.price_cap != null ? String(row.price_cap) : "",
      effective_from: row.effective_from ?? "",
      effective_to: row.effective_to ?? "",
      source: row.source ?? "",
    });
    setOpen(true);
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      if (!form.service_code.trim() || !form.service_name.trim()) throw new Error("Service code and name are required");
      const payload = {
        service_code: form.service_code.trim(),
        service_name: form.service_name.trim(),
        service_type: form.service_type === NO_TYPE ? null : form.service_type,
        service_type_set_by: form.service_type === NO_TYPE ? null : "admin",
        service_category: form.service_category,
        unit: form.unit,
        price_cap: num(form.price_cap),
        effective_from: form.effective_from || today,
        effective_to: form.effective_to || null,
        source: form.source.trim() || null,
        updated_at: new Date().toISOString(),
      };
      if (editingId) {
        const { error } = await dbUntyped.from("sah_price_guide").update(payload).eq("id", editingId);
        if (error) throw error;
        return { id: editingId, action: "updated" as const, payload };
      }
      const { data, error } = await dbUntyped
        .from("sah_price_guide")
        .insert({ ...payload, tenant_id: tenant.id })
        .select("id")
        .single();
      if (error) throw error;
      return { id: (data as { id?: string } | null)?.id, action: "created" as const, payload };
    },
    // A price cap is a money control — it decides what aged-care billing is allowed to charge.
    // These tables aren't in the migrate-mutation module map, so nothing audited them; log
    // explicitly (same helper the rest of the app uses) so every cap change has an actor.
    onSuccess: (res) => {
      logAuditAction(tenant?.id, user?.id, res.action, "sah_price_guide", res.id, null, res.payload);
      qc.invalidateQueries({ queryKey: ["sah_price_guide"] });
      toast.success(editingId ? "Price cap updated" : "Price cap added");
      setOpen(false);
      setEditingId(null);
      setForm({ ...emptyCapForm });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save price cap"),
  });

  // Soft-delete: retire the cap (is_active=false, effective_to=today) — official data stays auditable.
  const retire = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped
        .from("sah_price_guide")
        .update({ is_active: false, effective_to: today, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
      return id;
    },
    onSuccess: (id) => {
      logAuditAction(tenant?.id, user?.id, "retired", "sah_price_guide", id, null, { is_active: false, effective_to: today });
      qc.invalidateQueries({ queryKey: ["sah_price_guide"] });
      toast.success("Price cap retired");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't retire price cap"),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Official service list &amp; price caps (effective 1 Nov 2025).
        </p>
        {canWrite && (
          <Button size="sm" onClick={openAdd}>
            <Plus className="h-4 w-4 mr-1" /> Add service
          </Button>
        )}
      </div>

      {untyped.length > 0 && (
        <div role="alert" className="rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
          <strong>{untyped.length} active price(s) have no service type.</strong> Set the official service type on each one.
          Personal care moved from Independence to Clinical supports (no contribution) for services delivered from 1 October
          2026, so until its type is set, a price stored as Independence cannot be claimed for services from that date, and a
          price stored as Clinical cannot be claimed for services before it: the claim cannot tell whether it is personal care.
          <span className="block mt-1 text-xs text-muted-foreground">{untyped.map((r) => r.service_code).join(", ")}</span>
        </div>
      )}

      {guessed.length > 0 && (
        <div role="status" className="rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
          <strong>{guessed.length} price(s) were set to Personal care from their name.</strong> Check each one and save it
          (edit, then save) to confirm, or change its service type: a price set to Personal care carries no contribution for
          services from 1 October 2026.
          <span className="block mt-1 text-xs text-muted-foreground">{guessed.map((r) => `${r.service_code} (${r.service_name})`).join(", ")}</span>
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
      ) : isError ? (
        <div className="p-4 text-sm text-destructive">Couldn't load Support at Home price caps.</div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={DollarSign}
          title="No Support at Home price caps loaded yet"
          description="Add the official caps from health.gov.au (service list & price caps, effective 1 Nov 2025)."
          actionLabel={canWrite ? "Add service" : undefined}
          onAction={canWrite ? openAdd : undefined}
        />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Service</TableHead>
                <TableHead>Service type</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">Price cap</TableHead>
                <TableHead>Effective from</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Status</TableHead>
                {canWrite && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className={row.is_active ? "" : "opacity-60"}>
                  <TableCell className="font-mono text-xs">{row.service_code}</TableCell>
                  <TableCell className="font-medium max-w-[220px] truncate">{row.service_name}</TableCell>
                  <TableCell className="text-xs">
                    {row.service_type ? typeName(row.service_type) : <Badge variant="outline" className="text-xs text-warning-emphasis">Not set</Badge>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-xs">
                      {row.service_type ? catLabel(categoryForTypeOn(typePeriods, row.service_type, today) ?? row.service_category) : catLabel(row.service_category)}
                    </Badge>
                    {row.service_type && categoryChanges(typePeriods, row.service_type).map((c) => (
                      <div key={c.from} className="text-[11px] text-muted-foreground">{catLabel(c.category)} from {c.from}</div>
                    ))}
                  </TableCell>
                  <TableCell>{row.unit}</TableCell>
                  <TableCell className="text-right tabular-nums">{AUD.format(Number(row.price_cap))}</TableCell>
                  <TableCell className="whitespace-nowrap">{row.effective_from}</TableCell>
                  <TableCell className="max-w-[160px] truncate text-xs text-muted-foreground">{row.source || "—"}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className={row.is_active ? "bg-success/15 text-success" : ""}>
                      {row.is_active ? "Active" : "Retired"}
                    </Badge>
                  </TableCell>
                  {canWrite && (
                    <TableCell className="text-right whitespace-nowrap">
                      <Button variant="ghost" size="icon" onClick={() => openEdit(row)}><Pencil className="h-4 w-4" /></Button>
                      {row.is_active && (
                        <Button variant="ghost" size="icon" onClick={() => retire.mutate(row.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editingId ? "Edit price cap" : "Add Support at Home price cap"}</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Service code *</Label><Input value={form.service_code} onChange={(e) => setForm((f) => ({ ...f, service_code: e.target.value }))} placeholder="SAH-CL-001" /></div>
            <div className="col-span-2">
              <Label>Service type (official service list)</Label>
              <Select value={form.service_type} onValueChange={pickType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TYPE}>Not set</SelectItem>
                  {serviceTypes.map((t) => <SelectItem key={t.code} value={t.code}>{t.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">
                With a service type, the contribution category follows the official list on each service date
                (personal care: Independence to 30 Sep 2026, Clinical supports from 1 Oct 2026).
              </p>
            </div>
            <div>
              <Label>Category</Label>
              <Select value={form.service_category} onValueChange={(v) => setForm((f) => ({ ...f, service_category: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SAH_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="col-span-2"><Label>Service name *</Label><Input value={form.service_name} onChange={(e) => setForm((f) => ({ ...f, service_name: e.target.value }))} placeholder="Nursing — registered nurse" /></div>
            <div>
              <Label>Unit</Label>
              <Select value={form.unit} onValueChange={(v) => setForm((f) => ({ ...f, unit: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SAH_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Price cap ($)</Label><Input type="number" min="0" step="0.01" value={form.price_cap} onChange={(e) => setForm((f) => ({ ...f, price_cap: e.target.value }))} /></div>
            <div><Label>Effective from</Label><Input type="date" value={form.effective_from} onChange={(e) => setForm((f) => ({ ...f, effective_from: e.target.value }))} /></div>
            <div><Label>Effective to</Label><Input type="date" value={form.effective_to} onChange={(e) => setForm((f) => ({ ...f, effective_to: e.target.value }))} /></div>
            <div className="col-span-2"><Label>Source</Label><Input value={form.source} onChange={(e) => setForm((f) => ({ ...f, source: e.target.value }))} placeholder="health.gov.au — SaH price caps, 1 Nov 2025" /></div>
          </div>
          <Button
            onClick={() => save.mutate()}
            disabled={!form.service_code.trim() || !form.service_name.trim() || save.isPending}
            className="mt-2 w-full"
          >
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            {editingId ? "Save changes" : "Add service"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Section 2 — SaH participant-contribution / means-test rates
// ─────────────────────────────────────────────────────────────────────────────

const emptyRateForm = {
  service_category: "clinical",
  means_test_class: "",
  contribution_percent: "",
  effective_from: "",
};

function ContributionsSection({ canWrite }: { canWrite: boolean }) {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const today = new Date().toISOString().split("T")[0];
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ ...emptyRateForm });

  const { data: rows = [], isLoading, isError } = useQuery({
    queryKey: ["sah_contribution_rates", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("sah_contribution_rates")
        .select("id, service_category, means_test_class, contribution_percent, effective_from, is_active")
        .eq("tenant_id", tenant!.id)
        .order("service_category");
      if (error) throw error;
      return (data ?? []) as unknown as ContributionRate[];
    },
    enabled: !!tenant,
  });

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...emptyRateForm });
    setOpen(true);
  };

  const openEdit = (row: ContributionRate) => {
    setEditingId(row.id);
    setForm({
      service_category: row.service_category ?? "clinical",
      means_test_class: row.means_test_class ?? "",
      contribution_percent: row.contribution_percent != null ? String(row.contribution_percent) : "",
      effective_from: row.effective_from ?? "",
    });
    setOpen(true);
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      if (!form.means_test_class.trim()) throw new Error("Means-test class is required");
      const payload = {
        service_category: form.service_category,
        means_test_class: form.means_test_class.trim(),
        contribution_percent: num(form.contribution_percent),
        effective_from: form.effective_from || today,
        updated_at: new Date().toISOString(),
      };
      if (editingId) {
        const { error } = await dbUntyped.from("sah_contribution_rates").update(payload).eq("id", editingId);
        if (error) throw error;
        return { id: editingId, action: "updated" as const, payload };
      }
      const { data, error } = await dbUntyped
        .from("sah_contribution_rates")
        .insert({ ...payload, tenant_id: tenant.id })
        .select("id")
        .single();
      if (error) throw error;
      return { id: (data as { id?: string } | null)?.id, action: "created" as const, payload };
    },
    onSuccess: (res) => {
      // Same money control as the caps above: this percentage is what the participant is charged.
      logAuditAction(tenant?.id, user?.id, res.action, "sah_contribution_rates", res.id, null, res.payload);
      qc.invalidateQueries({ queryKey: ["sah_contribution_rates"] });
      toast.success(editingId ? "Contribution rate updated" : "Contribution rate added");
      setOpen(false);
      setEditingId(null);
      setForm({ ...emptyRateForm });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save contribution rate"),
  });

  const retire = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped
        .from("sah_contribution_rates")
        .update({ is_active: false, effective_to: today, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
      return id;
    },
    onSuccess: (id) => {
      logAuditAction(tenant?.id, user?.id, "retired", "sah_contribution_rates", id, null, { is_active: false, effective_to: today });
      qc.invalidateQueries({ queryKey: ["sah_contribution_rates"] });
      toast.success("Contribution rate retired");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't retire contribution rate"),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Participant contribution percentages (enter 5 for 5%) from the official means-test schedule (health.gov.au).
          Each line uses the rate for the participant's means-test class in force on the service date. Clinical supports,
          including personal care delivered from 1 October 2026, never carry a contribution: a Clinical rate here is ignored.
        </p>
        {canWrite && (
          <Button size="sm" onClick={openAdd}>
            <Plus className="h-4 w-4 mr-1" /> Add rate
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
      ) : isError ? (
        <div className="p-4 text-sm text-destructive">Couldn't load participant contribution rates.</div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Percent}
          title="No participant contribution rates loaded yet"
          description="Add the contribution percentages from the official Support at Home means-test schedule on health.gov.au. Never estimate — enter the published figures only."
          actionLabel={canWrite ? "Add rate" : undefined}
          onAction={canWrite ? openAdd : undefined}
        />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Means-test class</TableHead>
                <TableHead className="text-right">Contribution</TableHead>
                <TableHead>Effective from</TableHead>
                <TableHead>Status</TableHead>
                {canWrite && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className={row.is_active ? "" : "opacity-60"}>
                  <TableCell><Badge variant="outline" className="text-xs">{catLabel(row.service_category)}</Badge></TableCell>
                  <TableCell className="font-medium capitalize">{row.means_test_class?.replace(/_/g, " ") || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums font-medium">{Number(row.contribution_percent)}%</TableCell>
                  <TableCell className="whitespace-nowrap">{row.effective_from}</TableCell>
                  <TableCell>
                    <Badge variant="secondary" className={row.is_active ? "bg-success/15 text-success" : ""}>
                      {row.is_active ? "Active" : "Retired"}
                    </Badge>
                  </TableCell>
                  {canWrite && (
                    <TableCell className="text-right whitespace-nowrap">
                      <Button variant="ghost" size="icon" onClick={() => openEdit(row)}><Pencil className="h-4 w-4" /></Button>
                      {row.is_active && (
                        <Button variant="ghost" size="icon" onClick={() => retire.mutate(row.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{editingId ? "Edit contribution rate" : "Add participant contribution rate"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Service category</Label>
              <Select value={form.service_category} onValueChange={(v) => setForm((f) => ({ ...f, service_category: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SAH_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Means-test class *</Label>
              <Input
                value={form.means_test_class}
                onChange={(e) => setForm((f) => ({ ...f, means_test_class: e.target.value }))}
                placeholder="e.g. full_pensioner, part_pensioner, self_funded"
              />
              <p className="text-xs text-muted-foreground mt-1">Use the class names from the official means-test schedule.</p>
            </div>
            <div>
              <Label>Contribution (%)</Label>
              <Input type="number" min="0" max="100" step="0.1" value={form.contribution_percent} onChange={(e) => setForm((f) => ({ ...f, contribution_percent: e.target.value }))} />
            </div>
            <div>
              <Label>Effective from</Label>
              <Input type="date" value={form.effective_from} onChange={(e) => setForm((f) => ({ ...f, effective_from: e.target.value }))} />
            </div>
          </div>
          <Button
            onClick={() => save.mutate()}
            disabled={!form.means_test_class.trim() || save.isPending}
            className="mt-2 w-full"
          >
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            {editingId ? "Save changes" : "Add rate"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
