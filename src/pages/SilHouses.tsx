// SIL homes: houses, residencies and the versioned Roster of Care.
//
// The RoC is THE claiming source of truth — versions freeze once active
// (corrections are a new version), activation is four-eyes (the author can't
// activate their own version), and each block's resident shares must sum to 1
// across CURRENT residents. All of that is enforced in the database
// (phase D1); this surface makes the lifecycle visible and drivable.
import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Home, Plus, Users, CalendarDays, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { format } from "date-fns";
import SilReconcilePanel from "@/components/sil/SilReconcilePanel";
import { ModuleHeader } from "@/components/ModuleHeader";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const COVERAGE_TYPES = ["active_day", "evening", "sleepover", "active_night"] as const;

interface House { id: string; name: string; address: string | null; postcode: string | null; suburb: string | null; capacity: number; sda_enrolled: boolean; high_intensity: boolean; is_active: boolean; }
interface Residency { id: string; client_id: string; room: string | null; move_in_date: string; move_out_date: string | null; tenancy_reference: string | null; clients?: { name: string | null } | null; }
interface RocVersion { id: string; version_no: number; status: string; effective_from: string; effective_to: string | null; ndia_submitted: boolean; created_by: string | null; }
interface RocBlock { id: string; day_of_week: number; start_time: string; end_time: string; coverage_type: string; worker_count: number; ratio_label: string | null; shares: Record<string, number>; }

export default function SilHousesPage() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [selectedHouse, setSelectedHouse] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [houseOpen, setHouseOpen] = useState(false);
  // Editing a house's address: its suburb and postcode set the NDIS price region of its SIL claims.
  const [addrOpen, setAddrOpen] = useState(false);
  const [addrForm, setAddrForm] = useState({ address: "", suburb: "", postcode: "" });
  const [houseForm, setHouseForm] = useState({ name: "", address: "", suburb: "", postcode: "", capacity: "3", sda_enrolled: false, high_intensity: false });
  const [resOpen, setResOpen] = useState(false);
  const [resForm, setResForm] = useState({ client_id: "", room: "", move_in_date: new Date().toISOString().slice(0, 10), tenancy_reference: "", related_party_declared: false });
  const [verOpen, setVerOpen] = useState(false);
  const [verForm, setVerForm] = useState({ effective_from: new Date().toISOString().slice(0, 10), copy_from: "none", notes: "" });
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockForm, setBlockForm] = useState({ day_of_week: "1", start_time: "07:00", end_time: "15:00", coverage_type: "active_day", worker_count: "1", ratio_label: "" });
  const [shares, setShares] = useState<Record<string, string>>({});

  const { data: houses = [], isLoading } = useQuery({
    queryKey: ["sil_houses", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_houses").select("id, name, address, postcode, suburb, capacity, sda_enrolled, high_intensity, is_active")
        .eq("tenant_id", tenant!.id).eq("is_active", true).order("name");
      if (error) throw error;
      return (data ?? []) as House[];
    },
    enabled: !!tenant,
  });
  const house = houses.find((h) => h.id === selectedHouse) ?? houses[0] ?? null;

  const { data: residencies = [] } = useQuery({
    queryKey: ["sil_residencies", house?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_residencies")
        .select("id, client_id, room, move_in_date, move_out_date, tenancy_reference, clients(name)")
        .eq("house_id", house!.id).order("move_in_date");
      if (error) throw error;
      return (data ?? []) as Residency[];
    },
    enabled: !!house,
  });
  const currentResidents = residencies.filter((r) => !r.move_out_date);

  const { data: versions = [] } = useQuery({
    queryKey: ["sil_roc_versions", house?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_roc_versions")
        .select("id, version_no, status, effective_from, effective_to, ndia_submitted, created_by")
        .eq("house_id", house!.id).order("version_no", { ascending: false });
      if (error) throw error;
      return (data ?? []) as RocVersion[];
    },
    enabled: !!house,
  });
  const version = versions.find((v) => v.id === selectedVersion) ?? versions[0] ?? null;

  const { data: blocks = [] } = useQuery({
    queryKey: ["sil_roc_blocks", version?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("sil_roc_blocks")
        .select("id, day_of_week, start_time, end_time, coverage_type, worker_count, ratio_label, shares")
        .eq("roc_version_id", version!.id).order("day_of_week").order("start_time");
      if (error) throw error;
      return (data ?? []) as RocBlock[];
    },
    enabled: !!version,
  });

  const { data: allClients = [] } = useQuery({
    queryKey: ["sil_clients", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("clients").select("id, name")
        .eq("tenant_id", tenant!.id).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
    enabled: !!tenant,
  });
  const clientName = (id: string) =>
    residencies.find((r) => r.client_id === id)?.clients?.name
    ?? allClients.find((c) => c.id === id)?.name ?? "—";

  const invalidate = (keys: string[]) => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  const createHouse = useMutation({
    mutationFn: async () => {
      if (!houseForm.name.trim()) throw new Error("Name the house");
      if (houseForm.postcode && !/^\d{4}$/.test(houseForm.postcode)) throw new Error("The postcode must be four digits");
      const { error } = await dbUntyped.from("sil_houses").insert({
        tenant_id: tenant!.id, name: houseForm.name.trim(), address: houseForm.address || null,
        // The house's postcode and suburb set its NDIS price region (remote and very remote
        // areas have higher price limits).
        postcode: houseForm.postcode || null, suburb: houseForm.suburb.trim() || null,
        capacity: Math.max(1, Number(houseForm.capacity) || 1), sda_enrolled: houseForm.sda_enrolled,
        high_intensity: houseForm.high_intensity,
        created_by: user?.id ?? null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { invalidate(["sil_houses"]); setHouseOpen(false); setHouseForm({ name: "", address: "", suburb: "", postcode: "", capacity: "3", sda_enrolled: false, high_intensity: false }); toast.success("House created"); },
    onError: (e: Error) => toast.error(e.message),
  });

  // The claiming engine picks HI vs standard SIL items off this flag — a house
  // set up wrongly must be correctable, prospectively (past reconciliations keep
  // the items they were built with).
  const toggleHi = useMutation({
    mutationFn: async ({ id, next }: { id: string; next: boolean }) => {
      const { error } = await dbUntyped.from("sil_houses").update({ high_intensity: next }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => { invalidate(["sil_houses"]); toast.success(v.next ? "House marked high-intensity — future reconciliations claim the HI items" : "House marked standard intensity"); },
    onError: (e: Error) => toast.error(e.message),
  });

  // Future reconciliations price at the new address; a saved run keeps the location it was priced at.
  const saveAddress = useMutation({
    mutationFn: async (id: string) => {
      if (addrForm.postcode && !/^\d{4}$/.test(addrForm.postcode)) throw new Error("The postcode must be four digits");
      const { error } = await dbUntyped.from("sil_houses").update({
        address: addrForm.address.trim() || null,
        suburb: addrForm.suburb.trim() || null,
        postcode: addrForm.postcode || null,
      }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { invalidate(["sil_houses"]); setAddrOpen(false); toast.success("Address saved — future reconciliations price at this location"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const addResidency = useMutation({
    mutationFn: async () => {
      if (!resForm.client_id) throw new Error("Choose the participant");
      await dbUntyped.from("sil_residencies").insert({
        tenant_id: tenant!.id, house_id: house!.id, client_id: resForm.client_id,
        room: resForm.room || null, move_in_date: resForm.move_in_date,
        tenancy_reference: resForm.tenancy_reference || null,
        related_party_declared: resForm.related_party_declared, created_by: user?.id ?? null,
      });
    },
    onSuccess: () => { invalidate(["sil_residencies"]); setResOpen(false); toast.success("Resident added"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const moveOut = useMutation({
    mutationFn: async (id: string) => {
      await dbUntyped.from("sil_residencies").update({ move_out_date: new Date().toISOString().slice(0, 10) }).eq("id", id);
    },
    onSuccess: () => { invalidate(["sil_residencies"]); toast.success("Move-out recorded"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const createVersion = useMutation({
    mutationFn: async () => {
      const nextNo = (versions[0]?.version_no ?? 0) + 1;
      const { data: inserted, error } = await dbUntyped.from("sil_roc_versions").insert({
        tenant_id: tenant!.id, house_id: house!.id, version_no: nextNo,
        effective_from: verForm.effective_from, notes: verForm.notes || null, created_by: user?.id ?? null,
      }).select("id").single();
      if (error) throw new Error(error.message);
      if (verForm.copy_from !== "none") {
        const { data: src } = await dbUntyped.from("sil_roc_blocks")
          .select("day_of_week, start_time, end_time, coverage_type, worker_count, ratio_label, shares")
          .eq("roc_version_id", verForm.copy_from);
        for (const b of (src ?? []) as Omit<RocBlock, "id">[]) {
          await dbUntyped.from("sil_roc_blocks").insert({ ...b, tenant_id: tenant!.id, roc_version_id: (inserted as { id: string }).id });
        }
      }
      return (inserted as { id: string }).id;
    },
    onSuccess: (id) => { invalidate(["sil_roc_versions", "sil_roc_blocks"]); setSelectedVersion(id as string); setVerOpen(false); toast.success("Draft version created"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const activate = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("activate_roc_version", { _version: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { invalidate(["sil_roc_versions", "sil_roc_blocks"]); toast.success("Version activated — it now governs claiming from its effective date"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const shareSum = useMemo(() =>
    Object.values(shares).reduce((a, v) => a + (Number(v) || 0), 0), [shares]);

  const openBlockDialog = () => {
    const eq = currentResidents.length > 0 ? (1 / currentResidents.length) : 0;
    setShares(Object.fromEntries(currentResidents.map((r) => [r.client_id, eq.toFixed(4)])));
    setBlockOpen(true);
  };

  const addBlock = useMutation({
    mutationFn: async () => {
      if (!version || version.status !== "draft") throw new Error("Blocks can only be added to a draft version");
      if (Math.abs(shareSum - 1) > 0.001) throw new Error(`Resident shares sum to ${shareSum.toFixed(3)} — they must sum to 1`);
      const shareObj: Record<string, number> = {};
      for (const [k, v] of Object.entries(shares)) if (Number(v) > 0) shareObj[k] = Number(v);
      await dbUntyped.from("sil_roc_blocks").insert({
        tenant_id: tenant!.id, roc_version_id: version.id,
        day_of_week: Number(blockForm.day_of_week), start_time: blockForm.start_time, end_time: blockForm.end_time,
        coverage_type: blockForm.coverage_type, worker_count: Math.max(1, Number(blockForm.worker_count) || 1),
        ratio_label: blockForm.ratio_label || null, shares: shareObj,
      });
    },
    onSuccess: () => { invalidate(["sil_roc_blocks"]); setBlockOpen(false); toast.success("Block added"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const [pendingConfirm, setPendingConfirm] = useState<{ title: string; description: string; label: string; run: () => void } | null>(null);
  const removeBlock = useMutation({
    mutationFn: async (id: string) => { const { error } = await dbUntyped.from("sil_roc_blocks").delete().eq("id", id); if (error) throw new Error(error.message); },
    onSuccess: () => { invalidate(["sil_roc_blocks"]); },
    onError: (e: Error) => toast.error(e.message),
  });

  const statusBadge = (s: string) =>
    s === "active" ? <Badge>active</Badge>
    : s === "draft" ? <Badge variant="secondary">draft</Badge>
    : <Badge variant="outline">superseded</Badge>;

  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-4">
      <Helmet><title>SIL Homes | ProtectorCare</title></Helmet>
      <ConfirmActionDialog
        open={!!pendingConfirm}
        onOpenChange={(o) => { if (!o) setPendingConfirm(null); }}
        title={pendingConfirm?.title ?? ""}
        description={<p>{pendingConfirm?.description}</p>}
        confirmLabel={pendingConfirm?.label ?? "Confirm"}
        destructive
        onConfirm={() => { pendingConfirm?.run(); setPendingConfirm(null); }}
      />
      <ModuleHeader
        moduleId="sil-homes"
        title="SIL Homes"
        description="Houses, residencies, and the versioned Roster of Care. The version effective on the service date governs claiming — versions freeze once active; corrections are a new version."
        actions={<Button onClick={() => setHouseOpen(true)}><Plus className="h-4 w-4 mr-1" /> House</Button>}
      />

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Houses</CardTitle></CardHeader>
          <CardContent className="space-y-1">
            {houses.length === 0 && <p className="text-xs text-muted-foreground">No houses yet.</p>}
            {houses.map((h) => (
              <button key={h.id}
                className={`w-full text-left rounded border px-2.5 py-2 text-sm hover:bg-muted/40 ${house?.id === h.id ? "ring-1 ring-primary" : ""}`}
                onClick={() => { setSelectedHouse(h.id); setSelectedVersion(null); }}>
                <p className="font-medium">{h.name}</p>
                <p className="text-xs text-muted-foreground">{h.address || "—"}{h.postcode && !(h.address ?? "").includes(h.postcode) ? ` ${[h.suburb, h.postcode].filter(Boolean).join(" ")}` : ""} · cap {h.capacity}{h.sda_enrolled ? " · SDA" : ""}{h.high_intensity ? " · HI" : ""}</p>
              </button>
            ))}
          </CardContent>
        </Card>

        {house ? (
          <div className="space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center justify-between">
                  <span className="flex items-center gap-2"><Users className="h-4 w-4" /> Residents ({currentResidents.length}/{house.capacity})</span>
                  <span className="flex items-center gap-2">
                    <Button size="sm" variant={house.high_intensity ? "default" : "outline"} className="h-7 text-xs"
                      disabled={toggleHi.isPending}
                      onClick={() => toggleHi.mutate({ id: house.id, next: !house.high_intensity })}
                      title="High-intensity houses claim the HI SIL line items — flip this if the house was set up wrongly">
                      {house.high_intensity ? "High intensity" : "Standard intensity"}
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs"
                      onClick={() => { setAddrForm({ address: house.address ?? "", suburb: house.suburb ?? "", postcode: house.postcode ?? "" }); setAddrOpen(true); }}
                      title="The suburb and postcode set the NDIS price region (remote and very remote areas have higher price limits)">
                      {house.postcode ? `${[house.suburb, house.postcode].filter(Boolean).join(" ")}` : "Add postcode"}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setResOpen(true)}>Add resident</Button>
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                {residencies.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 border-b last:border-0 py-1">
                    <span className={r.move_out_date ? "text-muted-foreground line-through" : ""}>
                      {r.clients?.name ?? "—"}{r.room ? ` · room ${r.room}` : ""}
                      <span className="text-xs text-muted-foreground ml-2">
                        in {format(new Date(r.move_in_date), "dd MMM yy")}
                        {r.move_out_date ? ` → out ${format(new Date(r.move_out_date), "dd MMM yy")}` : ""}
                        {r.tenancy_reference ? ` · tenancy ${r.tenancy_reference}` : ""}
                      </span>
                    </span>
                    {!r.move_out_date && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setPendingConfirm({
                        title: "Record this move-out?",
                        description: "The resident is moved out of the house from today. They stop counting toward this house's SIL sharing and claims from that date.",
                        label: "Move out",
                        run: () => moveOut.mutate(r.id),
                      })}>Move out</Button>
                    )}
                  </div>
                ))}
                {residencies.length === 0 && <p className="text-xs text-muted-foreground">No residents recorded. Tenancy is held separately from the service agreement.</p>}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center justify-between">
                  <span className="flex items-center gap-2"><CalendarDays className="h-4 w-4" /> Roster of Care</span>
                  <Button size="sm" variant="outline" onClick={() => setVerOpen(true)}>New draft version</Button>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {versions.map((v) => (
                    <button key={v.id}
                      className={`rounded border px-2 py-1 text-xs flex items-center gap-1.5 hover:bg-muted/40 ${version?.id === v.id ? "ring-1 ring-primary" : ""}`}
                      onClick={() => setSelectedVersion(v.id)}>
                      v{v.version_no} {statusBadge(v.status)}
                      <span className="text-muted-foreground">
                        {format(new Date(v.effective_from), "dd MMM yy")}{v.effective_to ? `–${format(new Date(v.effective_to), "dd MMM yy")}` : "→"}
                      </span>
                    </button>
                  ))}
                  {versions.length === 0 && <p className="text-xs text-muted-foreground">No RoC versions yet — create a draft and add the weekly coverage blocks.</p>}
                </div>

                {version && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-medium">
                        v{version.version_no} · {version.status} · effective {format(new Date(version.effective_from), "dd MMM yyyy")}
                      </p>
                      <span className="flex gap-2">
                        {version.status === "draft" && (
                          <>
                            <Button size="sm" variant="outline" onClick={openBlockDialog}>Add block</Button>
                            <Button size="sm" onClick={() => activate.mutate(version.id)} disabled={activate.isPending}>
                              <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Activate
                            </Button>
                          </>
                        )}
                      </span>
                    </div>
                    {version.status === "draft" && (
                      <p className="text-xs text-muted-foreground">
                        Activation is four-eyes: a different staff member than the author must
                        activate. Once active, blocks freeze — corrections are a new version.
                      </p>
                    )}
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead><tr className="border-b text-xs text-muted-foreground">
                          <th className="text-left py-1">Day</th><th className="text-left">Time</th>
                          <th className="text-left">Type</th><th className="text-left">Workers</th>
                          <th className="text-left">Ratio</th><th className="text-left">Resident shares</th>
                          {version.status === "draft" && <th />}
                        </tr></thead>
                        <tbody>
                          {blocks.map((b) => (
                            <tr key={b.id} className="border-b last:border-0">
                              <td className="py-1">{DOW[b.day_of_week]}</td>
                              <td className="font-mono text-xs">{b.start_time.slice(0, 5)}–{b.end_time.slice(0, 5)}</td>
                              <td>{b.coverage_type.replace("_", " ")}</td>
                              <td>{b.worker_count}</td>
                              <td>{b.ratio_label ?? "—"}</td>
                              <td className="text-xs">
                                {Object.entries(b.shares).map(([cid, f]) => `${clientName(cid)} ${(Number(f) * 100).toFixed(0)}%`).join(" · ")}
                              </td>
                              {version.status === "draft" && (
                                <td className="text-right">
                                  <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setPendingConfirm({
                                    title: "Remove this roster-of-care block?",
                                    description: "The block is deleted from this draft roster of care. SIL claiming follows the active roster, so check the draft before you activate it.",
                                    label: "Remove block",
                                    run: () => removeBlock.mutate(b.id),
                                  })}>Remove</Button>
                                </td>
                              )}
                            </tr>
                          ))}
                          {blocks.length === 0 && <tr><td colSpan={7} className="py-4 text-center text-muted-foreground text-xs">No coverage blocks.</td></tr>}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <SilReconcilePanel
              tenantId={tenant!.id}
              houseId={house.id}
              houseName={house.name}
              userId={user?.id}
              residents={currentResidents.map((r) => ({ client_id: r.client_id, name: r.clients?.name ?? "—" }))}
              clientName={clientName}
            />
          </div>
        ) : (
          <Card><CardContent className="py-12 text-center text-muted-foreground text-sm">Create a house to begin.</CardContent></Card>
        )}
      </div>

      {/* dialogs */}
      <Dialog open={addrOpen} onOpenChange={setAddrOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>House address</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Address</Label><Input value={addrForm.address} onChange={(e) => setAddrForm((p) => ({ ...p, address: e.target.value }))} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Suburb</Label><Input value={addrForm.suburb} placeholder="e.g. Broken Hill" onChange={(e) => setAddrForm((p) => ({ ...p, suburb: e.target.value }))} /></div>
              <div><Label>Postcode</Label><Input inputMode="numeric" maxLength={4} value={addrForm.postcode} onChange={(e) => setAddrForm((p) => ({ ...p, postcode: e.target.value.replace(/\D/g, "") }))} /></div>
            </div>
            <p className="text-xs text-muted-foreground">The suburb and postcode set the NDIS price region for this house's SIL claims. Reconciliations already saved keep the location they were priced at.</p>
            <Button className="w-full" disabled={!house || saveAddress.isPending} onClick={() => house && saveAddress.mutate(house.id)}>Save address</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={houseOpen} onOpenChange={setHouseOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New SIL house</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={houseForm.name} onChange={(e) => setHouseForm((p) => ({ ...p, name: e.target.value }))} /></div>
            <div><Label>Address</Label><Input value={houseForm.address} onChange={(e) => setHouseForm((p) => ({ ...p, address: e.target.value }))} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Suburb</Label><Input value={houseForm.suburb} placeholder="e.g. Broken Hill" onChange={(e) => setHouseForm((p) => ({ ...p, suburb: e.target.value }))} /></div>
              <div><Label>Postcode</Label><Input inputMode="numeric" maxLength={4} value={houseForm.postcode} onChange={(e) => setHouseForm((p) => ({ ...p, postcode: e.target.value.replace(/\D/g, "") }))} /></div>
            </div>
            <p className="text-xs text-muted-foreground">The suburb and postcode set the NDIS price region for this house's SIL claims (remote and very remote areas have higher price limits).</p>
            <div className="grid grid-cols-2 gap-3 items-end">
              <div><Label>Capacity (rooms)</Label><Input type="number" min={1} value={houseForm.capacity} onChange={(e) => setHouseForm((p) => ({ ...p, capacity: e.target.value }))} /></div>
              <label className="flex items-center gap-2 text-sm pb-2">
                <input type="checkbox" checked={houseForm.sda_enrolled} onChange={(e) => setHouseForm((p) => ({ ...p, sda_enrolled: e.target.checked }))} />
                SDA enrolled
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={houseForm.high_intensity} onChange={(e) => setHouseForm((p) => ({ ...p, high_intensity: e.target.checked }))} />
              High-intensity supports (claims the HI SIL line items)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHouseOpen(false)}>Cancel</Button>
            <Button onClick={() => createHouse.mutate()} disabled={createHouse.isPending}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resOpen} onOpenChange={setResOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add resident — {house?.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Participant *</Label>
              <Select value={resForm.client_id} onValueChange={(v) => setResForm((p) => ({ ...p, client_id: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose participant" /></SelectTrigger>
                <SelectContent>{allClients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Room</Label><Input value={resForm.room} onChange={(e) => setResForm((p) => ({ ...p, room: e.target.value }))} /></div>
              <div><Label>Move-in *</Label><Input type="date" value={resForm.move_in_date} onChange={(e) => setResForm((p) => ({ ...p, move_in_date: e.target.value }))} /></div>
            </div>
            <div>
              <Label>Tenancy agreement reference</Label>
              <Input value={resForm.tenancy_reference} onChange={(e) => setResForm((p) => ({ ...p, tenancy_reference: e.target.value }))} />
              <p className="text-xs text-muted-foreground mt-1">Tenancy is held separately from the service agreement (Module 5A cl.5).</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={resForm.related_party_declared} onChange={(e) => setResForm((p) => ({ ...p, related_party_declared: e.target.checked }))} />
              Related-party arrangement declared (provider/landlord connected)
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResOpen(false)}>Cancel</Button>
            <Button onClick={() => addResidency.mutate()} disabled={addResidency.isPending}>Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={verOpen} onOpenChange={setVerOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New RoC draft — {house?.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Effective from *</Label><Input type="date" value={verForm.effective_from} onChange={(e) => setVerForm((p) => ({ ...p, effective_from: e.target.value }))} /></div>
            <div>
              <Label>Copy blocks from</Label>
              <Select value={verForm.copy_from} onValueChange={(v) => setVerForm((p) => ({ ...p, copy_from: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Start empty</SelectItem>
                  {versions.map((v) => <SelectItem key={v.id} value={v.id}>v{v.version_no} ({v.status})</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Notes</Label><Textarea rows={2} value={verForm.notes} onChange={(e) => setVerForm((p) => ({ ...p, notes: e.target.value }))} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVerOpen(false)}>Cancel</Button>
            <Button onClick={() => createVersion.mutate()} disabled={createVersion.isPending}>Create draft</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={blockOpen} onOpenChange={setBlockOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Add coverage block — v{version?.version_no}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Day</Label>
                <Select value={blockForm.day_of_week} onValueChange={(v) => setBlockForm((p) => ({ ...p, day_of_week: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{DOW.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Start</Label><Input type="time" value={blockForm.start_time} onChange={(e) => setBlockForm((p) => ({ ...p, start_time: e.target.value }))} /></div>
              <div><Label>End</Label><Input type="time" value={blockForm.end_time} onChange={(e) => setBlockForm((p) => ({ ...p, end_time: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>Type</Label>
                <Select value={blockForm.coverage_type} onValueChange={(v) => setBlockForm((p) => ({ ...p, coverage_type: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{COVERAGE_TYPES.map((t) => <SelectItem key={t} value={t}>{t.replace("_", " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Workers</Label><Input type="number" min={1} value={blockForm.worker_count} onChange={(e) => setBlockForm((p) => ({ ...p, worker_count: e.target.value }))} /></div>
              <div><Label>Ratio label</Label><Input placeholder="e.g. 1:3" value={blockForm.ratio_label} onChange={(e) => setBlockForm((p) => ({ ...p, ratio_label: e.target.value }))} /></div>
            </div>
            <div>
              <div className="flex items-center justify-between">
                <Label>Resident shares (must sum to 1)</Label>
                <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => {
                  const eq = currentResidents.length > 0 ? 1 / currentResidents.length : 0;
                  setShares(Object.fromEntries(currentResidents.map((r) => [r.client_id, eq.toFixed(4)])));
                }}>Split equally</Button>
              </div>
              <div className="space-y-1.5 mt-1">
                {currentResidents.map((r) => (
                  <div key={r.client_id} className="flex items-center gap-2">
                    <span className="text-sm flex-1 truncate">{r.clients?.name ?? "—"}</span>
                    <Input type="number" step="0.0001" min={0} max={1} className="w-28"
                      value={shares[r.client_id] ?? "0"}
                      onChange={(e) => setShares((p) => ({ ...p, [r.client_id]: e.target.value }))} />
                  </div>
                ))}
              </div>
              <p className={`text-xs mt-1 ${Math.abs(shareSum - 1) > 0.001 ? "text-destructive" : "text-muted-foreground"}`}>
                Sum: {shareSum.toFixed(4)} {Math.abs(shareSum - 1) > 0.001 ? "— must be 1.0000" : "✓"}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                Asymmetric arrangements (A at 1:1 while B and C share 1:2) are separate blocks for the
                same hours, each with its own shares.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBlockOpen(false)}>Cancel</Button>
            <Button onClick={() => addBlock.mutate()} disabled={addBlock.isPending}>Add block</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
