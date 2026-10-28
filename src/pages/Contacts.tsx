import { useState } from "react";
import { Plus, Loader2, Users, Download, Pencil, Trash2, Building2, User, Truck } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { exportToCsv } from "@/lib/export-csv";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { EmptyState } from "@/components/EmptyState";
import { ActivityTimeline } from "@/components/ActivityTimeline";
import { ChatterBox } from "@/components/ChatterBox";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable, Column } from "@/components/DataTable";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { isDemo, DEMO_CONTACTS } from "@/lib/demo-data";
import { insertMutation, updateMutation as pipelineUpdate, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";

const contactSchema = z.object({
  name: z.string().trim().min(2, "Name is required"),
  email: z.string().trim().email("Enter a valid email address").optional().or(z.literal("")),
  phone: z.string().optional(),
  company: z.string().optional(),
  partner_type: z.enum(["customer", "vendor", "both"]).default("customer"),
  website: z.string().optional(),
  street: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  vat: z.string().optional(),
  notes: z.string().optional(),
});
type ContactFormData = z.infer<typeof contactSchema>;

const typeColors: Record<string, string> = {
  customer: "bg-success/10 text-success",
  vendor: "bg-info/10 text-info",
  both: "bg-primary/10 text-primary",
};

export default function Contacts() {
  const [isOpen, setIsOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [selectedPartner, setSelectedPartner] = useState<any>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof contactSchema>, unknown, ContactFormData>({ resolver: zodResolver(contactSchema) });
  const demo = isDemo();

  const { data: dbContacts = [], isLoading } = useQuery({
    queryKey: ["partners"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("partners").select("*").is("deleted_at", null).order("name").limit(50);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenant && !demo,
    staleTime: 30_000,
  });

  const contacts = demo ? DEMO_CONTACTS : dbContacts;

  const createMutation = useMutation({
    mutationFn: async (data: ContactFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const c = await insertMutation("partners", {
        tenant_id: tenant.id, name: data.name, email: data.email || null,
        phone: data.phone || null, company: data.company || null,
        partner_type: data.partner_type, is_customer: data.partner_type !== "vendor",
        is_vendor: data.partner_type !== "customer", website: data.website || null,
        street: data.street || null, city: data.city || null, country: data.country || null,
        vat: data.vat || null, notes: data.notes || null, created_by: user.id,
      } as any, { select: "id", single: true });
      logAuditAction(tenant.id, user.id, "created", "partner", (c as any).id, null, { name: data.name });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["partners"] }); closeDialog(); reportSaveSuccess("Partner", "created"); },
    onError: (e) => reportSaveError(e, { entity: "partner", verb: "create" }),
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: ContactFormData }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await pipelineUpdate("partners", id, {
        name: data.name, email: data.email || null, phone: data.phone || null,
        company: data.company || null, partner_type: data.partner_type,
        is_customer: data.partner_type !== "vendor", is_vendor: data.partner_type !== "customer",
        website: data.website || null, street: data.street || null, city: data.city || null,
        country: data.country || null, vat: data.vat || null, notes: data.notes || null,
      });
      logAuditAction(tenant.id, user.id, "updated", "partner", id, null, { name: data.name });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["partners"] }); closeDialog(); reportSaveSuccess("Partner", "updated"); },
    onError: (e) => reportSaveError(e, { entity: "partner", verb: "update" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("partners", id);
      logAuditAction(tenant.id, user.id, "deleted", "partner", id);
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["partners"] }); setDeletingId(null); reportSaveSuccess("Partner", "deleted"); },
    onError: (e) => reportSaveError(e, { entity: "partner", verb: "delete" }),
  });

  const closeDialog = () => { setIsOpen(false); setEditing(null); reset(); };

  const openEdit = (c: any) => {
    setEditing(c);
    setValue("name", c.name);
    setValue("email", c.email || "");
    setValue("phone", c.phone || "");
    setValue("company", c.company || "");
    setValue("partner_type", c.partner_type || "customer");
    setValue("website", c.website || "");
    setValue("street", c.street || "");
    setValue("city", c.city || "");
    setValue("country", c.country || "");
    setValue("vat", c.vat || "");
    setValue("notes", c.notes || "");
    setIsOpen(true);
  };

  const openCreate = () => { setEditing(null); reset({ partner_type: "customer" }); setIsOpen(true); };

  if (!demo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const companies = [...new Set(contacts.map((c: any) => c.company).filter(Boolean))];
  const customers = contacts.filter((c: any) => c.partner_type !== "vendor" || c.is_customer);
  const vendors = contacts.filter((c: any) => c.partner_type !== "customer" || c.is_vendor);

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="contacts"
        title="Partners"
        description="Manage customers, vendors, and contacts"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => {
            if (contacts.length === 0) return;
            exportToCsv("partners", ["Name", "Email", "Phone", "Company", "Type"],
              contacts.map((c: any) => [c.name, c.email || "", c.phone || "", c.company || "", c.partner_type || "customer"]));
          }}><Download className="h-4 w-4 mr-1" /> Export</Button>
          {!demo && <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Partner</Button>}
        </>}
      />

      {/* Create/Edit Dialog */}
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeDialog(); else setIsOpen(true); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editing ? "Edit Partner" : "Add Partner"}</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => editing ? updateMutation.mutate({ id: editing.id, data: d }) : createMutation.mutate(d))} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label htmlFor="partner-name">Name *</Label><Input {...register("name")} {...fieldA11y(errors, "name", "partner-name")} />{errors.name && <p id={errorId("partner-name")} className="text-xs text-destructive">{errors.name.message}</p>}</div>
              <div className="space-y-2">
                <Label>Type</Label>
                <Select defaultValue={editing?.partner_type || "customer"} onValueChange={(v) => setValue("partner_type", v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="customer">Customer</SelectItem>
                    <SelectItem value="vendor">Vendor</SelectItem>
                    <SelectItem value="both">Both</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Company</Label><Input {...register("company")} /></div>
              <div className="space-y-2"><Label htmlFor="partner-email">Email</Label><Input type="email" {...register("email")} {...fieldA11y(errors, "email", "partner-email")} />{errors.email && <p id={errorId("partner-email")} className="text-xs text-destructive">{errors.email.message}</p>}</div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Phone</Label><Input {...register("phone")} /></div>
              <div className="space-y-2"><Label>Website</Label><Input {...register("website")} /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2"><Label>Street</Label><Input {...register("street")} /></div>
              <div className="space-y-2"><Label>City</Label><Input {...register("city")} /></div>
              <div className="space-y-2"><Label>Country</Label><Input {...register("country")} /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label>VAT / Tax ID</Label><Input {...register("vat")} /></div>
              <div className="space-y-2"><Label>Notes</Label><Input {...register("notes")} /></div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={closeDialog}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending || updateMutation.isPending}>
                {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {editing ? "Save" : "Add"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Partner detail sheet */}
      <Dialog open={!!selectedPartner} onOpenChange={(open) => !open && setSelectedPartner(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          {selectedPartner && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {selectedPartner.name}
                  <Badge className={typeColors[selectedPartner.partner_type || "customer"]}>{selectedPartner.partner_type || "customer"}</Badge>
                </DialogTitle>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-4 text-sm mb-4">
                {selectedPartner.company && <div><span className="text-muted-foreground">Company:</span> {selectedPartner.company}</div>}
                {selectedPartner.email && <div><span className="text-muted-foreground">Email:</span> {selectedPartner.email}</div>}
                {selectedPartner.phone && <div><span className="text-muted-foreground">Phone:</span> {selectedPartner.phone}</div>}
                {selectedPartner.city && <div><span className="text-muted-foreground">Location:</span> {[selectedPartner.city, selectedPartner.country].filter(Boolean).join(", ")}</div>}
              </div>
              <Tabs defaultValue="activities">
                <TabsList><TabsTrigger value="activities">Activities</TabsTrigger><TabsTrigger value="messages">Messages</TabsTrigger></TabsList>
                <TabsContent value="activities"><ActivityTimeline entityType="partner" entityId={selectedPartner.id} /></TabsContent>
                <TabsContent value="messages"><ChatterBox entityType="partner" entityId={selectedPartner.id} /></TabsContent>
              </Tabs>
            </>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete partner?</AlertDialogTitle><AlertDialogDescription>This will soft-delete the partner.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => deletingId && deleteMutation.mutate(deletingId)}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {contacts.length === 0 ? (
        <EmptyState icon={Users} title="No partners yet" description="Add customers and vendors to connect them across all modules." actionLabel="Add First Partner" onAction={openCreate} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Total Partners", value: contacts.length, icon: Users },
              { label: "Customers", value: customers.length, icon: User },
              { label: "Vendors", value: vendors.length, icon: Truck },
              { label: "Companies", value: companies.length, icon: Building2 },
            ].map((kpi) => (
              <Card key={kpi.label}><CardContent className="pt-6 flex items-start gap-3"><kpi.icon className="h-5 w-5 mt-0.5 text-primary" /><div><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></div></CardContent></Card>
            ))}
          </div>

          <DataTable
            data={contacts}
            searchPlaceholder="Search partners..."
            searchKeys={["name", "email", "company"]}
            filterKey="partner_type"
            filterLabel="Type"
            filterOptions={[
              { label: "Customer", value: "customer" },
              { label: "Vendor", value: "vendor" },
              { label: "Both", value: "both" },
            ]}
            columns={[
              { key: "name", label: "Name", sortable: true, render: (row: any) => (
                <button className="font-medium text-primary hover:underline text-left" onClick={() => setSelectedPartner(row)}>{row.name}</button>
              )},
              { key: "partner_type", label: "Type", sortable: true, render: (row: any) => <Badge className={typeColors[row.partner_type || "customer"]}>{row.partner_type || "customer"}</Badge> },
              { key: "company", label: "Company", sortable: true, className: "hidden sm:table-cell", render: (row: any) => row.company || "—" },
              { key: "email", label: "Email", sortable: true, className: "hidden md:table-cell text-muted-foreground", render: (row: any) => row.email || "—" },
              { key: "phone", label: "Phone", className: "hidden lg:table-cell text-muted-foreground", render: (row: any) => row.phone || "—" },
              {
                key: "actions", label: "", render: (row: any) => demo ? null : (
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(row)}><Pencil className="h-3 w-3" /></Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setDeletingId(row.id)}><Trash2 className="h-3 w-3" /></Button>
                  </div>
                ),
              },
            ] as Column<any>[]}
          />
        </>
      )}
    </div>
  );
}
