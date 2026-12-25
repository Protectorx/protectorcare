import { orgDaysFromToday, orgToday } from "@/lib/org-date";
import { useState, useEffect, useRef } from "react";
import { Plus, Loader2, Trash2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantSettings } from "@/hooks/use-tenant-settings";
import { useInvoiceSettings, DEFAULT_VISIBLE_FIELDS } from "@/components/finance/InvoiceSettingsDialog";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { roundCents } from "@/lib/invoice-money";

// ── Types ──────────────────────────────────────────
interface LineItem {
  service_date: string;
  description: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
}

const schema = z.object({
  invoiceNumber: z.string().trim().min(1, "Invoice number is required"),
  partnerId: z.string().optional(),
  contactName: z.string().optional(),
  contactAbn: z.string().optional(),
  contactAddress: z.string().optional(),
  contactPhone: z.string().optional(),
  contactEmail: z.string().trim().email("Enter a valid email address").optional().or(z.literal("")),
  issuedDate: z.string().min(1, "Issue date is required"),
  dueDate: z.string().min(1, "Due date is required"),
  reference: z.string().optional(),
  description: z.string().optional(),
}).refine((d) => !d.issuedDate || !d.dueDate || d.dueDate >= d.issuedDate, {
  path: ["dueDate"], message: "Due date must be on or after the issue date",
});
type FormData = z.infer<typeof schema>;

// ── Catalog Dropdown (shows on focus in description field) ──
function CatalogDescriptionInput({
  tenantId,
  value,
  onChange,
  onSelectItem,
}: {
  tenantId: string;
  value: string;
  onChange: (val: string) => void;
  onSelectItem: (item: { name: string; description: string; default_price: number; default_tax_rate: number }) => void;
}) {
  const [showDropdown, setShowDropdown] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const { data: items = [] } = useQuery({
    queryKey: ["catalog_items", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("catalog_items")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("is_active", true)
        .order("name")
        .limit(200);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenantId,
    staleTime: 30_000,
  });

  const filtered = items.filter((i: any) =>
    !value || i.name.toLowerCase().includes(value.toLowerCase()) || (i.description || "").toLowerCase().includes(value.toLowerCase())
  );

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div ref={containerRef} className="relative flex-1">
      <Input
        placeholder="Type or select from catalog..."
        className="h-8 border-0 shadow-none bg-transparent"
        value={value}
        onChange={(e) => { onChange(e.target.value); setShowDropdown(true); }}
        onFocus={() => setShowDropdown(true)}
      />
      {showDropdown && filtered.length > 0 && (
        <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-popover border rounded-md shadow-lg max-h-48 overflow-y-auto">
          {filtered.map((item: any) => (
            <button
              key={item.id}
              type="button"
              className="w-full text-left px-3 py-2 text-sm hover:bg-accent transition-colors flex justify-between items-center"
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectItem(item);
                setShowDropdown(false);
              }}
            >
              <div>
                <span className="font-medium">{item.name}</span>
                {item.description && <span className="text-muted-foreground ml-2 text-xs">{item.description}</span>}
              </div>
              <span className="text-muted-foreground text-xs ml-2">${item.default_price}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Reference Picker ───────────────────────────────
function ReferencePicker({
  tenantId,
  onSelect,
  currentValue,
}: {
  tenantId: string;
  onSelect: (label: string) => void;
  currentValue: string;
}) {
  const [newRef, setNewRef] = useState("");
  const queryClient = useQueryClient();

  const { data: refs = [] } = useQuery({
    queryKey: ["invoice_references", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoice_references")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("is_active", true)
        .order("label")
        .limit(100);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!tenantId,
    staleTime: 30_000,
  });

  const addRef = async () => {
    if (!newRef.trim()) return;
    try {
      await insertMutation("invoice_references", { tenant_id: tenantId, label: newRef.trim() });
    } catch (err: any) {
      toast.error(err?.message || "Failed to add reference");
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["invoice_references"] });
    onSelect(newRef.trim());
    setNewRef("");
  };

  if (refs.length === 0) return null;

  return (
    <Select value={currentValue || undefined} onValueChange={onSelect}>
      <SelectTrigger className="mt-1">
        <SelectValue placeholder="Pick saved reference..." />
      </SelectTrigger>
      <SelectContent>
        {refs.map((r: any) => (
          <SelectItem key={r.id} value={r.label}>{r.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ── Main Dialog ────────────────────────────────────
export default function CreateInvoiceDialog({
  open,
  onOpenChange,
  invoiceCount,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  invoiceCount: number;
}) {
  const { tenant, user } = useAuth();
  const { settings, formatCurrency, generateNumber } = useTenantSettings();
  const { data: invoiceSettings } = useInvoiceSettings();
  const queryClient = useQueryClient();

  // Visible fields config — tenant-adjustable
  const vf: Record<string, boolean> = { ...DEFAULT_VISIBLE_FIELDS, ...(invoiceSettings?.visible_fields || {}) };

  const today = orgToday();

  const [lineItems, setLineItems] = useState<LineItem[]>([
    { service_date: today, description: "", quantity: 1, unit_price: 0, tax_rate: settings.default_tax_rate },
  ]);

  const { register, handleSubmit, reset, setValue, watch, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      invoiceNumber: generateNumber(settings.invoice_prefix, invoiceCount),
      issuedDate: today,
      dueDate: (() => orgDaysFromToday(settings.default_payment_terms_days))(),
    },
  });

  // Reset invoice number & dates each time dialog opens
  useEffect(() => {
    if (open) {
      const newToday = orgToday();
      setValue("invoiceNumber", generateNumber(settings.invoice_prefix, invoiceCount));
      setValue("issuedDate", newToday);
      setValue("dueDate", orgDaysFromToday(settings.default_payment_terms_days));
      setLineItems([{ service_date: newToday, description: "", quantity: 1, unit_price: 0, tax_rate: settings.default_tax_rate }]);
    }
  }, [open, invoiceCount]);

  // Load clients/partners for dropdown
  const { data: partners = [] } = useQuery({
    queryKey: ["partners_for_invoice"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("partners")
        .select("id, name, email, phone")
        .eq("tenant_id", tenant!.id)
        .is("deleted_at", null)
        .order("name")
        .limit(200);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant && open,
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["clients_for_invoice"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id, name, email, phone, company")
        .eq("tenant_id", tenant!.id)
        .is("deleted_at", null)
        .order("name")
        .limit(200);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant && open,
  });

  const allContacts = [
    ...partners.map((p: any) => ({ id: p.id, name: p.name, type: "partner" as const })),
    ...clients.map((c: any) => ({ id: c.id, name: c.name + (c.company ? ` (${c.company})` : ""), type: "client" as const })),
  ];

  // ── Line item helpers ──
  const addLineItem = () =>
    setLineItems([...lineItems, { service_date: today, description: "", quantity: 1, unit_price: 0, tax_rate: settings.default_tax_rate }]);
  const removeLineItem = (i: number) => setLineItems(lineItems.filter((_, idx) => idx !== i));
  const updateLineItem = (i: number, field: keyof LineItem, value: string | number) => {
    const updated = [...lineItems];
    (updated[i] as any)[field] = value;
    setLineItems(updated);
  };

  const selectCatalogItem = (i: number, item: { name: string; description: string; default_price: number; default_tax_rate: number }) => {
    const updated = [...lineItems];
    updated[i] = {
      ...updated[i],
      description: item.description ? `${item.name} – ${item.description}` : item.name,
      unit_price: item.default_price,
      tax_rate: item.default_tax_rate,
    };
    setLineItems(updated);
  };

  // Money math: sum line totals in integer cents, then convert back to
  // dollars exactly once. Previously we summed raw `qty * price` floats,
  // which writes artefacts like `23.310000000000002` to the DB and breaks
  // partial-payment / "fully paid" comparisons downstream.
  // The server works it out the same way (each saved line rounded to the cent, half away from zero, as
  // Postgres round() does) and keeps its own figure: this is the preview. Lines without a description
  // aren't saved, so they don't count.
  const savedLines = lineItems.filter((li) => li.description);
  const subtotalCents = savedLines.reduce(
    (s, li) => s + roundCents(li.quantity * li.unit_price),
    0,
  );
  const totalTaxCents = savedLines.reduce(
    (s, li) =>
      s +
      roundCents(li.quantity * li.unit_price * (li.tax_rate / 100)),
    0,
  );
  const subtotal = subtotalCents / 100;
  const totalTax = totalTaxCents / 100;
  const amountDue = (subtotalCents + totalTaxCents) / 100;

  // ── Save new reference on-the-fly ──
  const saveReferenceIfNew = async (ref: string) => {
    if (!ref || !tenant) return;
    const { data: existing } = await supabase
      .from("invoice_references")
      .select("id")
      .eq("tenant_id", tenant.id)
      .eq("label", ref)
      .maybeSingle();
    if (!existing) {
      await insertMutation("invoice_references", { tenant_id: tenant.id, label: ref });
    }
  };

  // ── Create mutation ──
  const createMutation = useMutation({
    mutationFn: async (data: FormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");

      let partnerId: string | null = data.partnerId || null;

      if (!partnerId && data.contactName) {
        const { data: existing } = await supabase.from("partners").select("id").eq("tenant_id", tenant.id).eq("name", data.contactName).is("deleted_at", null).single();
        if (existing) {
          partnerId = existing.id;
          // Update partner with any new details provided
          const updates: any = {};
          if (data.contactAbn) updates.vat = data.contactAbn;
          if (data.contactAddress) updates.street = data.contactAddress;
          if (data.contactPhone) updates.phone = data.contactPhone;
          if (data.contactEmail) updates.email = data.contactEmail;
          if (Object.keys(updates).length > 0) {
            await updateMutation("partners", existing.id, updates);
          }
        } else {
          const nc = await insertMutation("partners", {
            tenant_id: tenant.id,
            name: data.contactName,
            vat: data.contactAbn || null,
            street: data.contactAddress || null,
            phone: data.contactPhone || null,
            email: data.contactEmail || null,
            created_by: user.id,
          }, { select: "id", single: true }) as any;
          partnerId = nc.id;
        }
      }

      if (!partnerId) throw new Error("Please select or enter a customer");

      // Save reference for future use
      if (data.reference) await saveReferenceIfNew(data.reference);

      const inv = await insertMutation("invoices", {
        tenant_id: tenant.id,
        partner_id: partnerId,
        invoice_number: data.invoiceNumber,
        subtotal,
        tax_amount: totalTax,
        total: amountDue,
        due_date: data.dueDate,
        issued_date: data.issuedDate,
        notes: data.description || null,
        reference: data.reference || null,
        // Manual invoices have no upstream source row. enforce_invoice_source_integrity
        // requires source_type to be set; mark it explicitly as 'manual'.
        source_type: "manual",
        created_by: user.id,
      }, { select: "id", single: true }) as any;

      // Insert line items
      if (lineItems.length > 0 && lineItems.some((li) => li.description)) {
        const items = lineItems
          .filter((li) => li.description)
          .map((li, idx) => ({
            invoice_id: inv.id,
            tenant_id: tenant.id,
            description: li.description,
            quantity: li.quantity,
            unit_price: li.unit_price,
            tax_rate: li.tax_rate,
            service_date: li.service_date || null,
            sort_order: idx,
          }));
        await insertMutation("invoice_line_items", items);
      }

      logAuditAction(tenant.id, user.id, "created", "invoice", inv.id, null, { invoice_number: data.invoiceNumber, total: amountDue });
      triggerWorkflow("invoice_created", tenant.id, { id: inv.id, invoice_number: data.invoiceNumber, total: amountDue }, user.id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["invoice_references"] });
      onOpenChange(false);
      reset();
      setLineItems([{ service_date: today, description: "", quantity: 1, unit_price: 0, tax_rate: settings.default_tax_rate }]);
      reportSaveSuccess("Invoice", "created");
    },
    onError: (e) => reportSaveError(e, { entity: "invoice", verb: "create" }),
  });

  const selectedPartnerId = watch("partnerId");
  const watchedReference = watch("reference");

  // ── Company info banner ──
  const hasCompanyInfo = invoiceSettings?.company_name || invoiceSettings?.tax_number;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Create Invoice</DialogTitle></DialogHeader>

        <form onSubmit={handleSubmit((d) => createMutation.mutate(d))} className="space-y-5">
          {/* Top row — Xero-style: Contact, Issue date, Due date, Invoice #, Reference */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {vf.customer && (
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Contact</Label>
                {allContacts.length > 0 ? (
                  <Select onValueChange={(v) => {
                    if (v === "__new__") {
                      setValue("partnerId", "");
                    } else {
                      setValue("partnerId", v);
                      setValue("contactName", "");
                    }
                  }}>
                    <SelectTrigger className="h-9"><SelectValue placeholder="Select..." /></SelectTrigger>
                    <SelectContent>
                      {allContacts.map((c) => (
                        <SelectItem key={`${c.type}-${c.id}`} value={c.id}>{c.name}</SelectItem>
                      ))}
                      <SelectItem value="__new__">+ New customer</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <>
                    <Input placeholder="Customer name *" {...register("contactName")} className="h-9" />
                    <Input placeholder="ABN" {...register("contactAbn")} className="h-8 text-xs mt-1" />
                    <Input placeholder="Address" {...register("contactAddress")} className="h-8 text-xs mt-1" />
                    <Input placeholder="Phone" {...register("contactPhone")} className="h-8 text-xs mt-1" />
                    <Input placeholder="Email" type="email" {...register("contactEmail")} className="h-8 text-xs mt-1" {...fieldA11y(errors, "contactEmail", "inv-contact-email")} />
                    {errors.contactEmail && <p id={errorId("inv-contact-email")} className="text-xs text-destructive">{errors.contactEmail.message}</p>}
                  </>
                )}
                {(!selectedPartnerId || selectedPartnerId === "" ) && allContacts.length > 0 && (
                  <>
                    <Input placeholder="Customer name *" {...register("contactName")} className="h-8 text-xs mt-1" />
                    <Input placeholder="ABN" {...register("contactAbn")} className="h-8 text-xs mt-1" />
                    <Input placeholder="Address" {...register("contactAddress")} className="h-8 text-xs mt-1" />
                    <Input placeholder="Phone" {...register("contactPhone")} className="h-8 text-xs mt-1" />
                    <Input placeholder="Email" type="email" {...register("contactEmail")} className="h-8 text-xs mt-1" {...fieldA11y(errors, "contactEmail", "inv-contact-email")} />
                    {errors.contactEmail && <p id={errorId("inv-contact-email")} className="text-xs text-destructive">{errors.contactEmail.message}</p>}
                  </>
                )}
              </div>
            )}
            {vf.issue_date && (
              <div className="space-y-1">
                <Label htmlFor="inv-issued" className="text-xs text-muted-foreground">Issue date</Label>
                <Input type="date" {...register("issuedDate")} className="h-9" {...fieldA11y(errors, "issuedDate", "inv-issued")} />
                {errors.issuedDate && <p id={errorId("inv-issued")} className="text-xs text-destructive">{errors.issuedDate.message}</p>}
              </div>
            )}
            {vf.due_date && (
              <div className="space-y-1">
                <Label htmlFor="inv-due" className="text-xs text-muted-foreground">Due date</Label>
                <Input type="date" {...register("dueDate")} className="h-9" {...fieldA11y(errors, "dueDate", "inv-due")} />
                {errors.dueDate && <p id={errorId("inv-due")} className="text-xs text-destructive">{errors.dueDate.message}</p>}
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="inv-number" className="text-xs text-muted-foreground">Invoice number</Label>
              <Input {...register("invoiceNumber")} className="h-9" {...fieldA11y(errors, "invoiceNumber", "inv-number")} />
              {errors.invoiceNumber && <p id={errorId("inv-number")} className="text-xs text-destructive">{errors.invoiceNumber.message}</p>}
            </div>
            {vf.reference && (
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Reference</Label>
                <Input placeholder="PO #, contract..." {...register("reference")} className="h-9" />
                {tenant && (
                  <ReferencePicker
                    tenantId={tenant.id}
                    currentValue={watchedReference || ""}
                    onSelect={(v) => setValue("reference", v)}
                  />
                )}
              </div>
            )}
          </div>

          {/* Company info banner (compact) */}
          {hasCompanyInfo && (
            <div className="rounded border bg-muted/30 px-3 py-2 text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-0.5">
              <span className="font-medium text-foreground">{invoiceSettings?.company_name}</span>
              {invoiceSettings?.tax_number && <span>{invoiceSettings.tax_label || "ABN"}: {invoiceSettings.tax_number}</span>}
              {invoiceSettings?.company_email && <span>{invoiceSettings.company_email}</span>}
              {invoiceSettings?.company_phone && <span>{invoiceSettings.company_phone}</span>}
            </div>
          )}
          {!hasCompanyInfo && (
            <p className="text-xs text-destructive bg-muted rounded px-3 py-2">
              ⚠️ Set up your company details in Invoice Settings so they appear on every invoice.
            </p>
          )}

          <Separator />

          {/* Line items — table style like Xero */}
          <div className="space-y-2">
            <div className="overflow-x-auto rounded border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/50 text-xs text-muted-foreground">
                    {vf.service_date && <th className="text-left px-2 py-2 font-medium">Service Date</th>}
                    {vf.description && <th className="text-left px-2 py-2 font-medium">Item Description</th>}
                    {vf.quantity && <th className="text-right px-2 py-2 font-medium w-[70px]">Qty.</th>}
                    {vf.price && <th className="text-right px-2 py-2 font-medium w-[90px]">Price</th>}
                    {vf.tax && <th className="text-right px-2 py-2 font-medium w-[80px]">{invoiceSettings?.tax_label || "GST"} %</th>}
                    <th className="text-right px-2 py-2 font-medium w-[90px]">Amount</th>
                    <th className="w-[36px]"></th>
                  </tr>
                </thead>
                <tbody>
                  {lineItems.map((li, i) => {
                    const lineAmount = li.quantity * li.unit_price;
                    const lineTax = vf.tax ? lineAmount * (li.tax_rate / 100) : 0;
                    return (
                      <tr key={i} className="border-t border-border/50">
                        {vf.service_date && (
                          <td className="px-1 py-1">
                            <Input type="date" className="h-8 border-0 shadow-none bg-transparent" value={li.service_date} onChange={(e) => updateLineItem(i, "service_date", e.target.value)} />
                          </td>
                        )}
                        {vf.description && (
                          <td className="px-1 py-1">
                            {tenant ? (
                              <CatalogDescriptionInput
                                tenantId={tenant.id}
                                value={li.description}
                                onChange={(val) => updateLineItem(i, "description", val)}
                                onSelectItem={(item) => selectCatalogItem(i, item)}
                              />
                            ) : (
                              <Input placeholder="Item description" className="h-8 border-0 shadow-none bg-transparent" value={li.description} onChange={(e) => updateLineItem(i, "description", e.target.value)} />
                            )}
                          </td>
                        )}
                        {vf.quantity && (
                          <td className="px-1 py-1">
                            <Input type="number" min="0" step="0.01" className="h-8 border-0 shadow-none bg-transparent text-right w-[70px]" value={li.quantity} onChange={(e) => updateLineItem(i, "quantity", Number(e.target.value))} />
                          </td>
                        )}
                        {vf.price && (
                          <td className="px-1 py-1">
                            <Input type="number" min="0" step="0.01" className="h-8 border-0 shadow-none bg-transparent text-right w-[90px]" value={li.unit_price} onChange={(e) => updateLineItem(i, "unit_price", Number(e.target.value))} />
                          </td>
                        )}
                        {vf.tax && (
                          <td className="px-1 py-1">
                            <Input type="number" min="0" step="0.01" className="h-8 border-0 shadow-none bg-transparent text-right w-[80px]" value={li.tax_rate} onChange={(e) => updateLineItem(i, "tax_rate", Number(e.target.value))} />
                          </td>
                        )}
                        <td className="px-2 py-1 text-right font-medium">{formatCurrency(lineAmount + lineTax)}</td>
                        <td className="px-1 py-1">
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7" disabled={lineItems.length === 1} onClick={() => removeLineItem(i)}>
                            <Trash2 className="h-3 w-3 text-destructive" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {/* Empty add-row */}
                  <tr className="border-t border-border/50">
                    <td colSpan={99} className="px-2 py-1">
                      <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={addLineItem}><Plus className="h-3 w-3 mr-1" /> Add row</Button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <Separator />

          {/* Totals */}
          <div className="space-y-2 max-w-xs ml-auto">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Subtotal</span>
              <span>{formatCurrency(subtotal)}</span>
            </div>
            {vf.tax && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">{invoiceSettings?.tax_label || "GST"}</span>
                <span>{formatCurrency(totalTax)}</span>
              </div>
            )}
            <Separator />
            <div className="flex justify-between font-bold text-lg">
              <span>Amount Due</span>
              <span>{formatCurrency(amountDue)}</span>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create Invoice
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
