import { useState, useRef } from "react";
import { RowCapNotice } from "@/components/RowCapNotice";
import { fetchAllRows } from "@/lib/paged-query";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "sonner";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { Plus, Search, BookOpen, Trash2, RefreshCw, Upload } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

/** The most price guide rows the page reads (every catalogue version together, about 1,000 items each). */
const PRICE_GUIDE_MAX = 20_000;

export default function NDISPriceGuide() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({
    support_item_number: "",
    support_item_name: "",
    registration_group: "",
    unit: "Hour",
    price_national: "",
    price_remote: "",
    price_very_remote: "",
    effective_from: "",
    effective_to: "",
  });

  // its own key under "ndis-price-guide" (the claims and bookings pickers share the prefix, not the shape)
  const { data: listed, isLoading } = useQuery({
    queryKey: ["ndis-price-guide", "all"],
    queryFn: () =>
      // every catalogue version is about 1,000 items: read them a page at a time (SEC4)
      fetchAllRows<any>((from, to) => dbUntyped.from("ndis_price_guide")
        .select("*")
        .order("support_item_number")
        .order("id")
        .range(from, to), { max: PRICE_GUIDE_MAX, overMax: "truncate" }),
    enabled: !!tenant,
  });
  const items = listed?.rows ?? [];

  const createMut = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      await insertMutation("ndis_price_guide", {
        tenant_id: tenant.id,
        support_item_number: form.support_item_number,
        support_item_name: form.support_item_name,
        registration_group: form.registration_group || null,
        unit: form.unit,
        price_national: Number(form.price_national) || 0,
        price_remote: Number(form.price_remote) || 0,
        price_very_remote: Number(form.price_very_remote) || 0,
        effective_from: form.effective_from || null,
        effective_to: form.effective_to || null,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ndis-price-guide"] });
      toast.success("Price guide item added");
      setOpen(false);
      setForm({ support_item_number: "", support_item_name: "", registration_group: "", unit: "Hour", price_national: "", price_remote: "", price_very_remote: "", effective_from: "", effective_to: "" });
    },
    onError: (e: any) => toast.error(e.message),
  });

  const [pendingConfirm, setPendingConfirm] = useState<{ title: string; description: string; label: string; run: () => void } | null>(null);
  const deleteMut = useMutation({
    mutationFn: async (id: string) => {
      await migrateMutation("ndis_price_guide", "delete", {}, { id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ndis-price-guide"] }); toast.success("Item removed"); },
    onError: (e: any) => toast.error(e.message),
  });

  const syncMut = useMutation({
    mutationFn: async (csvData?: string) => {
      const { data, error } = await supabase.functions.invoke("fetch-ndis-price-guide", {
        body: csvData ? { csv_data: csvData } : {},
      });
      if (error) throw error;
      if (data?.fallback) {
        // Not an error — just needs manual CSV upload
        return data;
      }
      if (data?.error) throw new Error(data.error);
      return data;
    },
    onSuccess: (data) => {
      if (data?.fallback) {
        toast.info("Download the NDIS Support Catalogue CSV from ndis.gov.au/providers/pricing-arrangements, then use 'Upload CSV' to import.", { duration: 10000 });
        return;
      }
      qc.invalidateQueries({ queryKey: ["ndis-price-guide"] });
      toast.success(data.message || `Imported ${data.total_items} items`);
    },
    onError: (e: any) => toast.error(e.message || "Import failed"),
  });

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isExcel = file.name.endsWith('.xlsx') || file.name.endsWith('.xls');
    if (isExcel) {
      const { read, utils } = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = read(buf);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const csv: string = utils.sheet_to_csv(ws);
      syncMut.mutate(csv);
    } else {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const text = ev.target?.result as string;
        if (text) syncMut.mutate(text);
      };
      reader.readAsText(file);
    }
    e.target.value = "";
  };

  const filtered = items.filter((i: any) =>
    i.support_item_number?.toLowerCase().includes(search.toLowerCase()) ||
    i.support_item_name?.toLowerCase().includes(search.toLowerCase()) ||
    i.registration_group?.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-4">
      <ConfirmActionDialog
        open={!!pendingConfirm}
        onOpenChange={(o) => { if (!o) setPendingConfirm(null); }}
        title={pendingConfirm?.title ?? ""}
        description={<p>{pendingConfirm?.description}</p>}
        confirmLabel={pendingConfirm?.label ?? "Confirm"}
        destructive
        onConfirm={() => { pendingConfirm?.run(); setPendingConfirm(null); }}
      />
      <div className="flex flex-col sm:flex-row gap-3 justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search item number or name..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => syncMut.mutate(undefined)}
            disabled={syncMut.isPending}
          >
            <RefreshCw className={`h-4 w-4 mr-1 ${syncMut.isPending ? "animate-spin" : ""}`} />
            {syncMut.isPending ? "Syncing..." : "Sync from NDIA"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => fileRef.current?.click()}
            disabled={syncMut.isPending}
          >
            <Upload className="h-4 w-4 mr-1" /> Upload CSV / XLSX
          </Button>
          <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={handleFileUpload} />
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="sm"><Plus className="h-4 w-4 mr-1" /> Add Item</Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Add NDIS Price Guide Item</DialogTitle></DialogHeader>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Item Number *</Label><Input value={form.support_item_number} onChange={e => setForm(f => ({ ...f, support_item_number: e.target.value }))} placeholder="01_011_0107_1_1" /></div>
                <div><Label>Registration Group</Label><Input value={form.registration_group} onChange={e => setForm(f => ({ ...f, registration_group: e.target.value }))} placeholder="Assistance with daily life" /></div>
                <div className="col-span-2"><Label>Item Name *</Label><Input value={form.support_item_name} onChange={e => setForm(f => ({ ...f, support_item_name: e.target.value }))} placeholder="Assistance with Self-Care Activities" /></div>
                <div><Label>Unit</Label><Input value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))} /></div>
                <div><Label>National Price ($)</Label><Input type="number" value={form.price_national} onChange={e => setForm(f => ({ ...f, price_national: e.target.value }))} /></div>
                <div><Label>Remote Price ($)</Label><Input type="number" value={form.price_remote} onChange={e => setForm(f => ({ ...f, price_remote: e.target.value }))} /></div>
                <div><Label>Very Remote Price ($)</Label><Input type="number" value={form.price_very_remote} onChange={e => setForm(f => ({ ...f, price_very_remote: e.target.value }))} /></div>
                <div><Label>Effective From</Label><Input type="date" value={form.effective_from} onChange={e => setForm(f => ({ ...f, effective_from: e.target.value }))} /></div>
                <div><Label>Effective To</Label><Input type="date" value={form.effective_to} onChange={e => setForm(f => ({ ...f, effective_to: e.target.value }))} /></div>
              </div>
              <Button onClick={() => createMut.mutate()} disabled={!form.support_item_number || !form.support_item_name || createMut.isPending} className="mt-2 w-full">
                {createMut.isPending ? "Saving..." : "Add Item"}
              </Button>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {listed?.truncated && (
        <RowCapNotice>Showing the first {PRICE_GUIDE_MAX.toLocaleString("en-AU")} items by support item number only.</RowCapNotice>
      )}
      {filtered.length === 0 ? (
        <EmptyState icon={BookOpen} title="No price guide items" description="Sync from NDIA or upload the NDIS Support Catalogue CSV to populate pricing." />
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item Number</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Group</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">National</TableHead>
                <TableHead className="text-right">Remote</TableHead>
                <TableHead className="text-right">V. Remote</TableHead>
                <TableHead>Effective</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((item: any) => (
                <TableRow key={item.id}>
                  <TableCell className="font-mono text-xs">{item.support_item_number}</TableCell>
                  <TableCell className="font-medium max-w-[200px] truncate">{item.support_item_name}</TableCell>
                  <TableCell><Badge variant="outline" className="text-xs">{item.registration_group || "—"}</Badge></TableCell>
                  <TableCell>{item.unit}</TableCell>
                  <TableCell className="text-right">${Number(item.price_national).toFixed(2)}</TableCell>
                  <TableCell className="text-right">${Number(item.price_remote).toFixed(2)}</TableCell>
                  <TableCell className="text-right">${Number(item.price_very_remote).toFixed(2)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {item.effective_from ? `${item.effective_from} → ${item.effective_to || "ongoing"}` : "—"}
                  </TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" aria-label="Delete price guide item" onClick={() => setPendingConfirm({
                      title: `Delete ${item.support_item_number}?`,
                      description: `This permanently removes "${item.support_item_name}" from your price guide. Claim validation and shift pricing that use this item will no longer find it.`,
                      label: "Delete item",
                      run: () => deleteMut.mutate(item.id),
                    })}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
