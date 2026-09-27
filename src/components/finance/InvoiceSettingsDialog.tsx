import { useState, useEffect } from "react";
import { Loader2, Upload, Settings2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { toStorageRef } from "@/lib/storage-refs";
import { StoredImage } from "@/components/StoredImage";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

const TEMPLATES = [
  { value: "professional", label: "Professional" },
  { value: "simple", label: "Simple / Minimal" },
  { value: "detailed", label: "Detailed / Itemised" },
  { value: "modern", label: "Modern / Bold" },
];

export const DEFAULT_VISIBLE_FIELDS: Record<string, boolean> = {
  service_date: true,
  description: true,
  quantity: true,
  price: true,
  tax: true,
  reference: true,
  due_date: true,
  issue_date: true,
  notes: true,
  customer: true,
};

const FIELD_LABELS: Record<string, string> = {
  service_date: "Service Date",
  description: "Item Description",
  quantity: "Quantity",
  price: "Price",
  tax: "Tax / GST Column",
  reference: "Reference Field",
  due_date: "Due Date",
  issue_date: "Issue Date",
  notes: "Notes / Description",
  customer: "Customer Field",
};

export function useInvoiceSettings() {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["invoice_settings", tenant?.id],
    queryFn: async () => {
      if (!tenant) return null;
      const { data, error } = await supabase
        .from("invoice_settings")
        .select("*")
        .eq("tenant_id", tenant.id)
        .maybeSingle();
      if (error) throw error;
      return data as any;
    },
    enabled: !!tenant,
    staleTime: 60_000,
  });
}

export default function InvoiceSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { tenant } = useAuth();
  const queryClient = useQueryClient();
  const { data: existing } = useInvoiceSettings();

  const [form, setForm] = useState({
    company_name: "",
    company_address: "",
    company_phone: "",
    company_email: "",
    tax_label: "GST",
    tax_number: "",
    brand_color: "#1a1a2e",
    template: "professional",
    footer_text: "",
    logo_url: "",
    payment_method: "",
    bank_name: "",
    bsb: "",
    account_number: "",
    client_abn_label: "ABN",
    description_label: "Services rendered",
  });

  const [visibleFields, setVisibleFields] = useState<Record<string, boolean>>({ ...DEFAULT_VISIBLE_FIELDS });

  useEffect(() => {
    if (existing) {
      setForm({
        company_name: existing.company_name || "",
        company_address: existing.company_address || "",
        company_phone: existing.company_phone || "",
        company_email: existing.company_email || "",
        tax_label: existing.tax_label || "GST",
        tax_number: existing.tax_number || "",
        brand_color: existing.brand_color || "#1a1a2e",
        template: existing.template || "professional",
        footer_text: existing.footer_text || "",
        logo_url: existing.logo_url || "",
        payment_method: existing.payment_method || "",
        bank_name: existing.bank_name || "",
        bsb: existing.bsb || "",
        account_number: existing.account_number || "",
        client_abn_label: existing.client_abn_label || "ABN",
        description_label: existing.description_label || "Services rendered",
      });
      setVisibleFields({ ...DEFAULT_VISIBLE_FIELDS, ...(existing.visible_fields || {}) });
    }
  }, [existing]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      await migrateMutation("invoice_settings", "upsert", {
        tenant_id: tenant.id,
        ...form,
        visible_fields: visibleFields,
        updated_at: new Date().toISOString(),
      } as any);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoice_settings"] });
      toast.success("Invoice settings saved");
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !tenant) return;
    const ext = file.name.split(".").pop();
    const path = `${tenant.id}/branding/logo-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from("files").upload(path, file);
    if (error) { toast.error(`Upload failed: ${error.message}`); return; }
    // Private bucket: store the object reference and sign it whenever it is shown or printed
    // (a public URL would 400; a baked-in signed URL would outlive a revoked tenant).
    setForm((f) => ({ ...f, logo_url: toStorageRef("files", path) }));
    toast.success("Logo uploaded — save the settings to use it on invoices");
  };

  const set = (key: string, val: string) => setForm((f) => ({ ...f, [key]: val }));
  const toggleField = (key: string) => setVisibleFields((f) => ({ ...f, [key]: !f[key] }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Settings2 className="h-5 w-5" /> Invoice Settings</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Company Logo</Label>
            <div className="flex items-center gap-3">
              <StoredImage value={form.logo_url} alt="Logo" className="h-12 w-auto rounded border" />
              <label className="cursor-pointer">
                <Button variant="outline" size="sm" asChild><span><Upload className="h-4 w-4 mr-1" /> Upload Logo</span></Button>
                <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><Label>Company Name</Label><Input value={form.company_name} onChange={(e) => set("company_name", e.target.value)} /></div>
            <div className="space-y-2"><Label>Email</Label><Input value={form.company_email} onChange={(e) => set("company_email", e.target.value)} /></div>
          </div>
          <div className="space-y-2"><Label>Company Address</Label><Textarea rows={2} value={form.company_address} onChange={(e) => set("company_address", e.target.value)} placeholder="13 Minchinbury St&#10;EASTERN CREEK NSW 2766" /></div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><Label>Phone</Label><Input value={form.company_phone} onChange={(e) => set("company_phone", e.target.value)} /></div>
            <div className="space-y-2"><Label>Tax / ABN / VAT Number</Label><Input value={form.tax_number} onChange={(e) => set("tax_number", e.target.value)} /></div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><Label>Tax Label (e.g. GST, VAT, Tax)</Label><Input value={form.tax_label} onChange={(e) => set("tax_label", e.target.value)} /></div>
            <div className="space-y-2"><Label>Client ID Label (e.g. ABN, TIN)</Label><Input value={form.client_abn_label} onChange={(e) => set("client_abn_label", e.target.value)} placeholder="ABN" /></div>
          </div>
          <div className="space-y-2"><Label>General Description Label</Label><Input value={form.description_label} onChange={(e) => set("description_label", e.target.value)} placeholder="Services rendered" /></div>

          <Separator />
          <p className="text-sm font-semibold text-foreground">Payment Details</p>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><Label>Payment Method</Label><Input value={form.payment_method} onChange={(e) => set("payment_method", e.target.value)} placeholder="Transfer, Cash, Credit Card" /></div>
            <div className="space-y-2"><Label>Bank Name</Label><Input value={form.bank_name} onChange={(e) => set("bank_name", e.target.value)} /></div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><Label>BSB / Sort Code</Label><Input value={form.bsb} onChange={(e) => set("bsb", e.target.value)} /></div>
            <div className="space-y-2"><Label>Account Number</Label><Input value={form.account_number} onChange={(e) => set("account_number", e.target.value)} /></div>
          </div>

          <Separator />
          <p className="text-sm font-semibold text-foreground">Invoice Field Visibility</p>
          <p className="text-xs text-muted-foreground">Toggle which fields appear on your invoices. These settings apply to all new invoices.</p>
          <div className="grid grid-cols-2 gap-3">
            {Object.keys(DEFAULT_VISIBLE_FIELDS).map((key) => (
              <div key={key} className="flex items-center justify-between rounded-lg border px-3 py-2">
                <Label className="text-sm font-normal cursor-pointer" htmlFor={`field-${key}`}>{FIELD_LABELS[key]}</Label>
                <Switch id={`field-${key}`} checked={visibleFields[key] ?? true} onCheckedChange={() => toggleField(key)} />
              </div>
            ))}
          </div>

          <Separator />
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Brand Color</Label>
              <div className="flex items-center gap-2">
                <input type="color" value={form.brand_color} onChange={(e) => set("brand_color", e.target.value)} className="h-9 w-12 rounded border cursor-pointer" />
                <Input value={form.brand_color} onChange={(e) => set("brand_color", e.target.value)} className="flex-1" />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Invoice Template</Label>
              <Select value={form.template} onValueChange={(v) => set("template", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TEMPLATES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2"><Label>Footer Text</Label><Input value={form.footer_text} onChange={(e) => set("footer_text", e.target.value)} placeholder="Thank you for your business!" /></div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
              {saveMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save Settings
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
