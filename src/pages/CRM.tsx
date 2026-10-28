import { useState } from "react";
import { Plus, Filter, MoreHorizontal, Building2, Loader2, Handshake, Pencil, Trash2, UserPlus, ArrowRight } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, DragEndEvent, DragOverEvent, useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { supabase } from "@/integrations/supabase/client";
import { isDemo as isDemoMode } from "@/lib/demo-data";
import { useAuth } from "@/contexts/AuthContext";
import { onDealWon } from "@/lib/cross-module-automation";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable, Column } from "@/components/DataTable";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";
import { ModuleHeader } from "@/components/ModuleHeader";

const stages = [
  { name: "New", value: "new", color: "bg-info/10 border-info/30" },
  { name: "Qualified", value: "qualified", color: "bg-primary/10 border-primary/30" },
  { name: "Proposal", value: "proposal", color: "bg-warning/10 border-warning/30" },
  { name: "Negotiation", value: "negotiation", color: "bg-accent/10 border-accent/30" },
  { name: "Won", value: "won", color: "bg-success/10 border-success/30" },
  { name: "Lost", value: "lost", color: "bg-destructive/10 border-destructive/30" },
];

const dealSchema = z.object({
  title: z.string().trim().min(2, "Deal title is required"),
  contactName: z.string().trim().min(2, "Contact name is required"),
  contactEmail: z.string().trim().email("Enter a valid email address").optional().or(z.literal("")),
  contactCompany: z.string().optional(),
  value: z.coerce.number().min(0, "Deal value cannot be negative"),
  probability: z.coerce.number().min(0, "Probability must be between 0 and 100").max(100, "Probability must be between 0 and 100"),
  stage: z.enum(["new", "qualified", "proposal", "negotiation", "won", "lost"]),
});
type DealFormData = z.infer<typeof dealSchema>;

interface Deal {
  id: string;
  title: string;
  value: number;
  probability: number;
  stage: string;
  partner_id: string | null;
  partners: { name: string; company: string | null } | null;
}

function DroppableColumn({ stageValue, children }: { stageValue: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stageValue });
  return (
    <div ref={setNodeRef} className={`space-y-2 min-h-[200px] p-2 rounded-lg border-2 border-dashed transition-colors ${isOver ? "border-primary/50 bg-primary/5" : "border-transparent hover:border-muted"}`}>
      {children}
    </div>
  );
}

function DraggableDealCard({ deal, stageColor, onEdit, onDelete }: { deal: Deal; stageColor: string; onEdit: (d: Deal) => void; onDelete: (id: string) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: deal.id, data: { stage: deal.stage } });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  const fmt = (v: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(v);

  return (
    <Card ref={setNodeRef} style={style} {...attributes} {...listeners} className={`${stageColor} border cursor-grab active:cursor-grabbing hover:shadow-sm transition-shadow`}>
      <CardContent className="p-3">
        <div className="flex items-start justify-between mb-2">
          <p className="text-sm font-semibold line-clamp-2">{deal.title}</p>
          <DropdownMenu>
            <DropdownMenuTrigger asChild onPointerDown={(e) => e.stopPropagation()}>
              <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"><MoreHorizontal className="h-3 w-3" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onEdit(deal)}><Pencil className="h-3 w-3 mr-2" />Edit</DropdownMenuItem>
              <DropdownMenuItem className="text-destructive" onClick={() => onDelete(deal.id)}><Trash2 className="h-3 w-3 mr-2" />Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {deal.partners && (
          <div className="flex items-center gap-1 text-xs text-muted-foreground mb-2">
            <Building2 className="h-3 w-3" /><span className="truncate">{deal.partners.name}</span>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-sm font-bold">{fmt(deal.value)}</span>
          <span className="text-xs text-muted-foreground">{deal.probability}%</span>
        </div>
      </CardContent>
    </Card>
  );
}

export default function CRM() {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState<Deal | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const isDemo = isDemoMode(); // local dev_bypass preview only; never in a production build

  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<z.input<typeof dealSchema>, unknown, DealFormData>({
    resolver: zodResolver(dealSchema),
    defaultValues: { stage: "new", probability: 20, value: 0 },
  });

  const demoDeals: Deal[] = [
    { id: "d1", title: "Enterprise SaaS Deal", value: 85000, probability: 75, stage: "negotiation", partner_id: null, partners: { name: "Sarah Chen", company: "TechCorp" } },
    { id: "d2", title: "Website Redesign", value: 32000, probability: 90, stage: "proposal", partner_id: null, partners: { name: "James Wilson", company: "MediaFlow" } },
    { id: "d3", title: "Cloud Migration", value: 120000, probability: 40, stage: "qualified", partner_id: null, partners: { name: "Priya Patel", company: "FinServ Global" } },
    { id: "d4", title: "API Integration", value: 18000, probability: 95, stage: "won", partner_id: null, partners: { name: "Marcus Brown", company: "DataBridge" } },
    { id: "d5", title: "Mobile App Development", value: 65000, probability: 60, stage: "new", partner_id: null, partners: { name: "Elena Rodriguez", company: "HealthFirst" } },
    { id: "d6", title: "Data Analytics Platform", value: 45000, probability: 50, stage: "qualified", partner_id: null, partners: { name: "Tom Nguyen", company: "InsightCo" } },
    { id: "d7", title: "Security Audit", value: 28000, probability: 80, stage: "proposal", partner_id: null, partners: { name: "Lisa Park", company: "SecureNet" } },
    { id: "d8", title: "ERP Implementation", value: 150000, probability: 30, stage: "new", partner_id: null, partners: { name: "David Kim", company: "MegaCorp" } },
  ];

  const { data: dbDeals, isLoading } = useQuery({
    queryKey: ["crm_deals"],
    queryFn: async () => {
      const { data, error } = await supabase.from("crm_deals").select("id, title, value, probability, stage, partner_id, partners(name, company)").is("deleted_at", null).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data as Deal[];
    },
    enabled: !!tenant && !isDemo,
    staleTime: 30_000,
  });

  const deals = isDemo ? demoDeals : dbDeals;

  const createDealMutation = useMutation({
    mutationFn: async (data: DealFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      let partnerId: string | null = null;
      if (data.contactName) {
        const { data: existing } = await dbUntyped.from("partners").select("id").eq("tenant_id", tenant.id).eq("name", data.contactName).is("deleted_at", null).single();
        if (existing) { partnerId = (existing as any).id; }
        else {
          const nc = await insertMutation("partners", { tenant_id: tenant.id, name: data.contactName, email: data.contactEmail || null, company: data.contactCompany || null, created_by: user.id }, { select: "id", single: true, tenantId: tenant.id, userId: user.id });
          partnerId = (nc as any)?.id;
        }
      }
      await insertMutation("crm_deals", { tenant_id: tenant.id, partner_id: partnerId, title: data.title, value: data.value, probability: data.probability, stage: data.stage, assigned_to: user.id }, { select: "id, title", single: true, tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["crm_deals"] }); setIsDialogOpen(false); reset(); reportSaveSuccess("Deal", "created"); },
    onError: (e) => reportSaveError(e, { entity: "deal", verb: "create" }),
  });

  const updateDealMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: DealFormData }) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await updateMutation("crm_deals", id, {
        title: data.title, value: data.value, probability: data.probability, stage: data.stage,
      }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["crm_deals"] }); setIsDialogOpen(false); setEditingDeal(null); reset(); reportSaveSuccess("Deal", "updated"); },
    onError: (e) => reportSaveError(e, { entity: "deal", verb: "update" }),
  });

  const deleteDealMutation = useMutation({
    mutationFn: async (id: string) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await softDeleteMutation("crm_deals", id, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["crm_deals"] }); setDeletingId(null); reportSaveSuccess("Deal", "deleted"); },
    onError: (e) => reportSaveError(e, { entity: "deal", verb: "delete" }),
  });

  const updateStageMutation = useMutation({
    mutationFn: async ({ dealId, newStage }: { dealId: string; newStage: string }) => {
      await updateMutation("crm_deals", dealId, { stage: newStage as any }, { tenantId: tenant?.id, userId: user?.id });
      if (tenant && user && newStage === "won") {
        const deal = deals?.find(d => d.id === dealId);
        if (deal) {
          onDealWon(tenant.id, user.id, {
            id: dealId,
            title: deal.title,
            value: deal.value,
            partner_id: deal.partner_id,
          });
        }
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["crm_deals"] });
      const stageName = stages.find((s) => s.value === variables.newStage)?.name ?? variables.newStage;
      toast.success(`Moved to ${stageName}`);
    },
    onError: (e) => reportSaveError(e, { entity: "deal", verb: "move" }),
  });

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const dealId = active.id as string;
    const overId = over.id as string;
    // Check if dropped on a stage column (droppable)
    const targetStage = stages.find((s) => s.value === overId);
    if (targetStage) {
      const deal = deals?.find((d) => d.id === dealId);
      if (deal && deal.stage !== targetStage.value) {
        updateStageMutation.mutate({ dealId, newStage: targetStage.value });
      }
      return;
    }
    // Dropped on another deal card — find which stage that card belongs to
    const targetDeal = deals?.find((d) => d.id === overId);
    if (targetDeal) {
      const deal = deals?.find((d) => d.id === dealId);
      if (deal && deal.stage !== targetDeal.stage) {
        updateStageMutation.mutate({ dealId, newStage: targetDeal.stage });
      }
    }
  };

  const openEdit = (deal: Deal) => {
    setEditingDeal(deal);
    setValue("title", deal.title);
    setValue("value", deal.value);
    setValue("probability", deal.probability);
    setValue("stage", deal.stage as any);
    setValue("contactName", deal.partners?.name || "");
    setValue("contactCompany", deal.partners?.company || "");
    setValue("contactEmail", "");
    setIsDialogOpen(true);
  };

  const openCreate = () => {
    setEditingDeal(null);
    reset({ stage: "new", probability: 20, value: 0, title: "", contactName: "", contactEmail: "", contactCompany: "" });
    setIsDialogOpen(true);
  };

  const getDealsByStage = (stageValue: string) => deals?.filter((d) => d.stage === stageValue) || [];

  if (!isDemo && isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const hasDeals = deals && deals.length > 0;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="crm"
        title="CRM"
        description="Manage your sales pipeline and relationships"
        actions={<Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> New Deal</Button>}
      />

      {/* Create / Edit Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={(open) => { setIsDialogOpen(open); if (!open) setEditingDeal(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editingDeal ? "Edit Deal" : "Create New Deal"}</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => editingDeal ? updateDealMutation.mutate({ id: editingDeal.id, data: d }) : createDealMutation.mutate(d))} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="deal-title">Deal Title *</Label><Input placeholder="e.g., Website Redesign" {...register("title")} {...fieldA11y(errors, "title", "deal-title")} />{errors.title && <p id={errorId("deal-title")} className="text-xs text-destructive">{errors.title.message}</p>}</div>
            {!editingDeal && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2"><Label htmlFor="deal-contact">Contact Name *</Label><Input placeholder="John Doe" {...register("contactName")} {...fieldA11y(errors, "contactName", "deal-contact")} />{errors.contactName && <p id={errorId("deal-contact")} className="text-xs text-destructive">{errors.contactName.message}</p>}</div>
                  <div className="space-y-2"><Label>Company</Label><Input placeholder="Acme Inc" {...register("contactCompany")} /></div>
                </div>
                <div className="space-y-2"><Label htmlFor="deal-email">Contact Email</Label><Input type="email" placeholder="john@acme.com" {...register("contactEmail")} {...fieldA11y(errors, "contactEmail", "deal-email")} />{errors.contactEmail && <p id={errorId("deal-email")} className="text-xs text-destructive">{errors.contactEmail.message}</p>}</div>
              </>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2"><Label htmlFor="deal-value">Deal Value ($)</Label><Input type="number" min="0" step="100" {...register("value")} {...fieldA11y(errors, "value", "deal-value")} />{errors.value && <p id={errorId("deal-value")} className="text-xs text-destructive">{errors.value.message}</p>}</div>
              <div className="space-y-2"><Label htmlFor="deal-probability">Probability (%)</Label><Input type="number" min="0" max="100" {...register("probability")} {...fieldA11y(errors, "probability", "deal-probability")} />{errors.probability && <p id={errorId("deal-probability")} className="text-xs text-destructive">{errors.probability.message}</p>}</div>
            </div>
            <div className="space-y-2">
              <Label>Stage</Label>
              <Select defaultValue={editingDeal?.stage || "new"} onValueChange={(v) => setValue("stage", v as any)}>
                <SelectTrigger><SelectValue placeholder="Select stage" /></SelectTrigger>
                <SelectContent>{stages.map((s) => <SelectItem key={s.value} value={s.value}>{s.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex justify-end gap-2 pt-4">
              <Button type="button" variant="outline" onClick={() => setIsDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createDealMutation.isPending || updateDealMutation.isPending}>
                {(createDealMutation.isPending || updateDealMutation.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {editingDeal ? "Save Changes" : "Create Deal"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete deal?</AlertDialogTitle>
            <AlertDialogDescription>This will soft-delete the deal. You can restore it later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deletingId && deleteDealMutation.mutate(deletingId)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Tabs defaultValue="pipeline">
        <TabsList className="w-full sm:w-auto">
          <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
          <TabsTrigger value="leads">Leads</TabsTrigger>
        </TabsList>

        <TabsContent value="pipeline">
          {!hasDeals ? (
            <EmptyState icon={Handshake} title="No deals yet" description="Start building your pipeline by creating your first deal." actionLabel="Create First Deal" onAction={openCreate} />
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 overflow-x-auto">
                {stages.map((stage) => {
                  const stageDeals = getDealsByStage(stage.value);
                  return (
                    <div key={stage.value} className="space-y-3 min-w-[200px]">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold">{stage.name}</h3>
                        <Badge variant="secondary" className="text-xs">{stageDeals.length}</Badge>
                      </div>
                      <SortableContext items={stageDeals.map((d) => d.id)} strategy={verticalListSortingStrategy}>
                        <DroppableColumn stageValue={stage.value}>
                          {stageDeals.map((deal) => <DraggableDealCard key={deal.id} deal={deal} stageColor={stage.color} onEdit={openEdit} onDelete={setDeletingId} />)}
                          {stageDeals.length === 0 && <div className="flex items-center justify-center h-24 text-muted-foreground text-sm">No deals</div>}
                        </DroppableColumn>
                      </SortableContext>
                    </div>
                  );
                })}
              </div>
            </DndContext>
          )}
        </TabsContent>

        <TabsContent value="leads">
          <LeadsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ─── Leads Tab ─── */
const leadSchema = z.object({
  name: z.string().trim().min(2, "Name is required"),
  email: z.string().trim().email("Enter a valid email address").optional().or(z.literal("")),
  phone: z.string().optional(),
  company: z.string().optional(),
  source: z.string().optional(),
});
type LeadFormData = z.infer<typeof leadSchema>;

const leadStatusColors: Record<string, string> = {
  new: "bg-info/10 text-info",
  contacted: "bg-primary/10 text-primary",
  qualified: "bg-warning/10 text-warning-emphasis",
  converted: "bg-success/10 text-success",
  lost: "bg-destructive/10 text-destructive",
};

function LeadsTab() {
  const [isOpen, setIsOpen] = useState(false);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, formState: { errors } } = useForm<LeadFormData>({ resolver: zodResolver(leadSchema) });

  const { data: leads = [], isLoading } = useQuery({
    queryKey: ["leads"],
    queryFn: async () => {
      const { data, error } = await supabase.from("leads").select("*").eq("tenant_id", tenant.id).is("deleted_at", null).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data;
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const createMutation = useMutation({
    mutationFn: async (data: LeadFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      await insertMutation("leads", {
        tenant_id: tenant.id, name: data.name, email: data.email || null,
        phone: data.phone || null, company: data.company || null, source: data.source || null, created_by: user.id,
      });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["leads"] }); setIsOpen(false); reset(); reportSaveSuccess("Lead", "created"); },
    onError: (e) => reportSaveError(e, { entity: "lead", verb: "create" }),
  });

  const convertMutation = useMutation({
    mutationFn: async (lead: any) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      // Create a deal from the lead
      const deal = await insertMutation("crm_deals", {
        tenant_id: tenant.id, title: `${lead.name} - ${lead.company || 'New Deal'}`,
        value: 0, probability: 20, stage: "new", assigned_to: user.id,
      } as any, { select: "id", single: true });
      await updateMutation("leads", lead.id, { status: "converted", converted_deal_id: (deal as any).id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leads"] });
      queryClient.invalidateQueries({ queryKey: ["crm_deals"] });
      toast.success("Lead converted to deal");
    },
    onError: (e) => reportSaveError(e, { entity: "lead", verb: "convert" }),
  });

  if (isLoading) return <div className="flex items-center justify-center h-32"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => { reset(); setIsOpen(true); }}><UserPlus className="h-4 w-4 mr-1" /> New Lead</Button>
      </div>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Create Lead</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit((d) => createMutation.mutate(d))} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="lead-name">Name *</Label><Input {...register("name")} {...fieldA11y(errors, "name", "lead-name")} />{errors.name && <p id={errorId("lead-name")} className="text-xs text-destructive">{errors.name.message}</p>}</div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label htmlFor="lead-email">Email</Label><Input type="email" {...register("email")} {...fieldA11y(errors, "email", "lead-email")} />{errors.email && <p id={errorId("lead-email")} className="text-xs text-destructive">{errors.email.message}</p>}</div>
              <div className="space-y-2"><Label>Phone</Label><Input {...register("phone")} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Company</Label><Input {...register("company")} /></div>
              <div className="space-y-2"><Label>Source</Label><Input placeholder="website, referral..." {...register("source")} /></div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setIsOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending}>{createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {leads.length === 0 ? (
        <EmptyState icon={UserPlus} title="No leads yet" description="Capture leads and convert them into deals." actionLabel="Create First Lead" onAction={() => { reset(); setIsOpen(true); }} />
      ) : (
        <DataTable
          data={leads}
          searchPlaceholder="Search leads..."
          searchKeys={["name", "email", "company"]}
          filterKey="status"
          filterLabel="Status"
          filterOptions={[
            { label: "New", value: "new" },
            { label: "Contacted", value: "contacted" },
            { label: "Qualified", value: "qualified" },
            { label: "Converted", value: "converted" },
            { label: "Lost", value: "lost" },
          ]}
          columns={[
            { key: "name", label: "Name", sortable: true, render: (row: any) => <span className="font-medium">{row.name}</span> },
            { key: "company", label: "Company", sortable: true, className: "hidden sm:table-cell", render: (row: any) => row.company || "—" },
            { key: "email", label: "Email", className: "hidden md:table-cell text-muted-foreground", render: (row: any) => row.email || "—" },
            { key: "source", label: "Source", className: "hidden lg:table-cell", render: (row: any) => row.source ? <Badge variant="outline">{row.source}</Badge> : "—" },
            { key: "status", label: "Status", sortable: true, render: (row: any) => <Badge className={leadStatusColors[row.status] || ""}>{row.status}</Badge> },
            { key: "actions", label: "", render: (row: any) => row.status !== "converted" ? (
              <Button variant="ghost" size="sm" className="text-xs" onClick={() => convertMutation.mutate(row)} disabled={convertMutation.isPending}>
                <ArrowRight className="h-3 w-3 mr-1" /> Convert
              </Button>
            ) : null },
          ] as Column<any>[]}
        />
      )}
    </div>
  );
}
