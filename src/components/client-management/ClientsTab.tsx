import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CalendarFeedCard } from "@/components/calendar/CalendarFeedCard";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, UserPlus, Printer, KeyRound, Loader2, Receipt, UserCog } from "lucide-react";
import { insertMutation, updateMutation, softDeleteMutation } from "@/lib/migrate-mutation";
import { emitEvent } from "@/lib/event-bus";
import { validateClientForm } from "@/lib/validation/client-schema";
import { fieldErrorsFromZod, firstError, reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { usePrintDocument } from "@/hooks/use-print-document";
import { edgeFunctionFailed, edgeFunctionMessage } from "@/lib/edge-function-error";
import AssignWorkerDialog from "./AssignWorkerDialog";
import { ClientCoordinatorsDialog } from "@/components/coordination/ClientCoordinatorsDialog";
import { QueryError } from "@/components/QueryError";
import { ConfirmActionDialog } from "@/components/ConfirmActionDialog";
import { ParticipantSubmissionsPanel } from "./ParticipantSubmissionsPanel";
import { dbUntyped } from "@/integrations/supabase/db";
import { getClientPii } from "@/lib/client-pii";
import { Checkbox } from "@/components/ui/checkbox";
import { segmentOf, terminologyFor, type Segment } from "@/lib/segment-config";
import { CONTACT_PREFERENCES, preferenceLabel } from "@/lib/contact-preference";

interface ClientForm {
  name: string;
  company: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  zip_code: string;
  country: string;
  notes: string;
  status: string;
  ndis_number: string;
  /** My Aged Care ID. Same encrypted-at-rest treatment as ndis_number: the plaintext
   *  column is written, the DB trigger encrypts it into aged_care_number_enc, writes
   *  aged_care_number_mask and NULLs the plaintext. Never write _enc/_mask from here. */
  aged_care_number: string;
  date_of_birth: string;
  primary_disability: string;
  support_level: string;
  plan_manager_name: string;
  plan_manager_email: string;
  plan_manager_phone: string;
  support_coordinator_name: string;
  support_coordinator_email: string;
  support_coordinator_phone: string;
  is_complex: boolean;
  /** "" = no preference stated; otherwise phone | sms | email | written (clients.contact_channel_preference). */
  contact_channel_preference: string;
  contact_preference_note: string;
}

const emptyForm: ClientForm = {
  name: "", company: "", email: "", phone: "", address: "",
  city: "", state: "", zip_code: "", country: "", notes: "", status: "active",
  ndis_number: "", aged_care_number: "", date_of_birth: "", primary_disability: "", support_level: "",
  plan_manager_name: "", plan_manager_email: "", plan_manager_phone: "",
  support_coordinator_name: "", support_coordinator_email: "", support_coordinator_phone: "",
  is_complex: false,
  contact_channel_preference: "", contact_preference_note: "",
};

export default function ClientsTab({ segment }: { segment?: string }) {
  const { tenantId, user, hasRole } = useAuth();
  // The segment this tab is operating in drives every label. A record being EDITED
  // keeps its own segment (see openEdit) — editing must never relabel, or re-file, a
  // client into the other programme.
  const viewSegment = segmentOf(segment ?? null);
  const [formSegment, setFormSegment] = useState<Segment>(viewSegment);
  const t = terminologyFor(viewSegment);
  const ft = terminologyFor(formSegment);
  const canDelete = hasRole("platform_admin") || hasRole("company_admin");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { print, isPrinting } = usePrintDocument();
  const [open, setOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [submissionsClientId, setSubmissionsClientId] = useState<string | null>(null);
  const [coordinatorsFor, setCoordinatorsFor] = useState<{ id: string; name: string } | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<ClientForm>(emptyForm);

  // Deep link: /client-management?tab=clients&create=1 (Control Wizard → "Add Clients") opens the
  // New Client dialog once, then strips the flag so a refresh doesn't reopen it.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get("create") !== "1") return;
    setEditId(null);
    setForm(emptyForm);
    setFormSegment(viewSegment);
    setOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("create");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");

  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const { data: clients = [], isLoading, error: clientsError, refetch: refetchClients, isFetching: clientsFetching } = useQuery({
    queryKey: ["clients", tenantId],
    meta: { errorInline: true },
    queryFn: async () => {
      // Columns are named rather than "*" because `authenticated` no longer holds table-wide SELECT
      // on clients — atsi_status, country_of_birth and means_test_class are revoked at the column
      // level so a role cannot read them by going around the UI. A wildcard select now fails for
      // everyone. Read those four through client_record_for_caller() instead.
      const { data, error } = await dbUntyped.from("clients")
        .select(
          "id, user_id, tenant_id, name, preferred_name, company, email, phone, " +
          "address, city, state, zip_code, country, notes, status, segment, " +
          "ndis_number_mask, aged_care_number_mask, date_of_birth, gender, " +
          "primary_disability, support_level, is_complex, " +
          "primary_language, requires_interpreter, cultural_considerations, " +
          "support_coordination_level, plan_management_type, " +
          "plan_manager_name, plan_manager_email, plan_manager_phone, " +
          "support_coordinator_name, support_coordinator_email, support_coordinator_phone, " +
          "contact_channel_preference, contact_preference_note, " +
          "source_participant_id, location_id, created_at, updated_at, deleted_at"
        )
        .eq("tenant_id", tenantId!)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data as any[];
    },
    enabled: !!tenantId,
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["client_assignments", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_assignments")
        .select("*, employees(full_name)")
        .eq("tenant_id", tenantId!)
        .eq("is_active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const save = useMutation({
    mutationFn: async () => {
      // Validate first
      const result = validateClientForm(form as unknown as Record<string, unknown>);
      if (!result.success) {
        const fieldErrors = fieldErrorsFromZod(result.error.issues);
        setErrors(fieldErrors);
        throw new Error(firstError(fieldErrors) ?? "Please fix the highlighted fields");
      }
      setErrors({});
      const v = result.data;
      const payload: Record<string, any> = {
        name: v.name.trim(),
        company: v.company || null,
        email: v.email || null,
        phone: v.phone || null,
        address: v.address || null,
        city: v.city || null,
        state: v.state || null,
        zip_code: v.zip_code || null,
        country: form.country || null,
        notes: v.notes || null,
        status: form.status,
        // Both scheme identifiers travel as PLAINTEXT into their own column; the
        // clients encrypt trigger writes the _enc + _mask columns and NULLs these.
        // An empty string must stay null so the trigger no-ops instead of wiping
        // ciphertext that is already on file.
        ndis_number: v.ndis_number || null,
        aged_care_number: form.aged_care_number.trim() || null,
        date_of_birth: v.date_of_birth || null,
        primary_disability: v.primary_disability || null,
        support_level: form.support_level || null,
        plan_manager_name: form.plan_manager_name || null,
        plan_manager_email: v.plan_manager_email || null,
        plan_manager_phone: v.plan_manager_phone || null,
        support_coordinator_name: form.support_coordinator_name || null,
        support_coordinator_email: v.support_coordinator_email || null,
        support_coordinator_phone: v.support_coordinator_phone || null,
        is_complex: !!form.is_complex,
        contact_channel_preference: form.contact_channel_preference || null,
        contact_preference_note: form.contact_preference_note.trim() || null,
        updated_at: new Date().toISOString(),
      };
      if (editId) {
        await updateMutation("clients", editId, payload, { tenantId: tenantId!, userId: user?.id });
      } else {
        payload.tenant_id = tenantId!;
        payload.created_by = user?.id;
        // Persist the programme the operator is working in. Without this the client fell to the
        // clients.segment default ('ndis'), so an aged-care participant added from the Aged Care
        // tab was silently filed — and later claimed — as NDIS. Set only on create; editing must
        // never silently flip an existing client's programme.
        payload.segment = formSegment;
        const created = await insertMutation<{ id: string }>("clients", payload, {
          tenantId: tenantId!, userId: user?.id, select: "id", single: true,
        });
        // Kick off the client-onboarding chain (previously dormant): seeds an
        // initial-assessment reminder note for the participant and, once per tenant,
        // the default compliance checklist. Fires the welcome email too, which
        // no-ops until email delivery is configured. onClientCreated is idempotent
        // per client, so this is safe on every create.
        if (created?.id) {
          await emitEvent("client_created", {
            id: created.id,
            entity_id: created.id,
            name: payload.name,
            email: payload.email,
          }, "client_management");
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clients"] });
      reportSaveSuccess("Client", editId ? "updated" : "created");
      // Aged Care Rules 2025 s 155-15: a copy of the Statement of Rights, explained, before or when services start.
      if (!editId && formSegment === "aged_care") {
        toast.info("Give them the Statement of Rights before services start", {
          description: "Record it on the Statement of Rights tab once it has been given and explained.",
          action: { label: "Open", onClick: () => navigate("/client-management?tab=aged_care_rights") },
        });
      }
      setOpen(false);
      setEditId(null);
      setForm(emptyForm);
      setErrors({});
    },
    onError: (e) => reportSaveError(e, { entity: "client", verb: editId ? "update" : "create" }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      await softDeleteMutation("clients", id, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clients"] });
      toast.success("Client deleted");
    },
    onError: (e) => reportSaveError(e, { entity: "client", verb: "delete" }),
  });

  // Invite a client to the client portal: creates their login (admin API),
  // grants the 'client' role, links the record. Requires the client to have an email.
  const invite = useMutation({
    mutationFn: async (clientId: string) => {
      const { data, error } = await supabase.functions.invoke("portal-invite", { body: { kind: "client", record_id: clientId } });
      // The function answers a failure with { error, detail } on a 4xx; supabase-js hides that
      // body behind "Edge Function returned a non-2xx status code" (QA 2026-09-24).
      if (edgeFunctionFailed(error, data)) throw new Error(await edgeFunctionMessage(error, data, "The portal invite could not be sent"));
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clients"] });
      toast.success("Portal invite sent — the client will get an email to set a password");
    },
    onError: (e) => reportSaveError(e, { entity: "portal invite", verb: "send" }),
  });

  const openEdit = async (c: any) => {
    setEditId(c.id);
    // The record keeps its own programme while being edited, whichever tab you came from.
    setFormSegment(segmentOf(c));
    // Both scheme numbers are encrypted at rest — decrypt (staff-gated, audit-logged) to
    // pre-fill the edit form with the real values, so a save can't silently blank them.
    const pii = await getClientPii(c.id);
    setForm({
      name: c.name, company: c.company || "", email: c.email || "",
      phone: c.phone || "", address: c.address || "", city: c.city || "",
      state: c.state || "", zip_code: c.zip_code || "", country: c.country || "",
      notes: c.notes || "", status: c.status,
      ndis_number: pii.ndis_number || "",
      aged_care_number: pii.aged_care_number || "",
      date_of_birth: c.date_of_birth || "",
      primary_disability: c.primary_disability || "", support_level: c.support_level || "",
      plan_manager_name: c.plan_manager_name || "", plan_manager_email: c.plan_manager_email || "",
      plan_manager_phone: c.plan_manager_phone || "",
      support_coordinator_name: c.support_coordinator_name || "",
      support_coordinator_email: c.support_coordinator_email || "",
      support_coordinator_phone: c.support_coordinator_phone || "",
      is_complex: !!c.is_complex,
      contact_channel_preference: c.contact_channel_preference || "",
      contact_preference_note: c.contact_preference_note || "",
    });
    setOpen(true);
  };

  const filtered = clients.filter((c: any) =>
    c.name.toLowerCase().includes(search.toLowerCase()) ||
    (c.company || "").toLowerCase().includes(search.toLowerCase()) ||
    (c.ndis_number_mask || "").toLowerCase().includes(search.toLowerCase()) ||
    (c.aged_care_number_mask || "").toLowerCase().includes(search.toLowerCase())
  );

  /** The masked scheme identifier for a row, chosen by the ROW's programme. */
  const identifierMask = (c: any) =>
    (segmentOf(c) === "aged_care" ? c.aged_care_number_mask : c.ndis_number_mask) || "—";

  const getAssignedWorkers = (clientId: string) =>
    assignments.filter((a: any) => a.client_id === clientId)
      .map((a: any) => (a as any).employees?.full_name || "Unknown")
      .join(", ");

  const set = (key: keyof ClientForm, val: string | boolean) => setForm(f => ({ ...f, [key]: val }));

  return (
    <div className="space-y-4">
      <ConfirmActionDialog
        open={!!pendingDelete}
        onOpenChange={(o) => { if (!o) setPendingDelete(null); }}
        title={`Delete ${pendingDelete?.name ?? "this client"}?`}
        description={<>
          <p>The client is removed from every roster, claim picker and portal. Their records are kept (soft delete), but restoring them needs an administrator.</p>
        </>}
        confirmLabel="Delete client"
        destructive
        onConfirm={() => { if (pendingDelete) remove.mutate(pendingDelete.id); setPendingDelete(null); }}
      />
      <div className="flex items-center justify-between gap-4">
        <Input placeholder={`Search clients or ${t.identifierShort}…`} value={search} onChange={e => setSearch(e.target.value)} className="max-w-sm" />
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setEditId(null); setForm(emptyForm); setFormSegment(viewSegment); } }}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />New Client</Button></DialogTrigger>
          <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>{editId ? "Edit Client" : "New Client"}</DialogTitle></DialogHeader>
            <div className="grid gap-4">
              <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Basic Information</h4>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Input placeholder="Name *" value={form.name} onChange={e => set("name", e.target.value)} {...fieldA11y(errors, "name", "client-name")} />
                  {errors.name && <p id={errorId("client-name")} className="text-xs text-destructive mt-1">{errors.name}</p>}
                </div>
                <Input placeholder="Company / Organisation" value={form.company} onChange={e => set("company", e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Input placeholder="Email" type="email" value={form.email} onChange={e => set("email", e.target.value)} {...fieldA11y(errors, "email", "client-email")} />
                  {errors.email && <p id={errorId("client-email")} className="text-xs text-destructive mt-1">{errors.email}</p>}
                </div>
                <div>
                  <Input placeholder="Phone (e.g. 0412 345 678)" value={form.phone} onChange={e => set("phone", e.target.value)} {...fieldA11y(errors, "phone", "client-phone")} />
                  {errors.phone && <p id={errorId("client-phone")} className="text-xs text-destructive mt-1">{errors.phone}</p>}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="client-contact-pref" className="text-xs">Preferred contact</Label>
                  <Select value={form.contact_channel_preference || "none"} onValueChange={v => set("contact_channel_preference", v === "none" ? "" : v)}>
                    <SelectTrigger id="client-contact-pref"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No preference stated</SelectItem>
                      {CONTACT_PREFERENCES.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {form.contact_channel_preference && (
                    <p className="text-xs text-muted-foreground mt-1">
                      {CONTACT_PREFERENCES.find(p => p.value === form.contact_channel_preference)?.hint} Texts and emails from the system follow this.
                    </p>
                  )}
                </div>
                <div>
                  <Label htmlFor="client-contact-note" className="text-xs">Contact note (optional)</Label>
                  <Input id="client-contact-note" maxLength={500} placeholder="e.g. after 10 am, or through their sister" value={form.contact_preference_note} onChange={e => set("contact_preference_note", e.target.value)} />
                </div>
              </div>
              <Input placeholder="Address" value={form.address} onChange={e => set("address", e.target.value)} />
              <div className="grid grid-cols-3 gap-3">
                <Input placeholder="City" value={form.city} onChange={e => set("city", e.target.value)} />
                <Input placeholder="State" value={form.state} onChange={e => set("state", e.target.value)} />
                <div>
                  <Input placeholder="Postcode" inputMode="numeric" maxLength={4} value={form.zip_code} onChange={e => set("zip_code", e.target.value)} {...fieldA11y(errors, "zip_code", "client-postcode")} />
                  {errors.zip_code && <p id={errorId("client-postcode")} className="text-xs text-destructive mt-1">{errors.zip_code}</p>}
                </div>
              </div>

              {/* One section per programme — an aged-care record has no NDIS number, and
                  asking for one is how NDIS constructs bled onto Support at Home files. */}
              <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mt-2">
                {formSegment === "aged_care" ? "Aged Care Details" : "NDIS & Disability Details"}
              </h4>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  {formSegment === "aged_care" ? (
                    <Input placeholder="My Aged Care ID" value={form.aged_care_number} onChange={e => set("aged_care_number", e.target.value)} {...fieldA11y(errors, "aged_care_number", "client-mac")} />
                  ) : (
                    <Input placeholder="NDIS Number (9 digits, starts with 43)" inputMode="numeric" maxLength={9} value={form.ndis_number} onChange={e => set("ndis_number", e.target.value)} {...fieldA11y(errors, "ndis_number", "client-ndis")} />
                  )}
                  {errors.ndis_number && formSegment !== "aged_care" && <p id={errorId("client-ndis")} className="text-xs text-destructive mt-1">{errors.ndis_number}</p>}
                </div>
                <div>
                  <label htmlFor="client-dob" className="text-xs text-muted-foreground">Date of Birth</label>
                  <Input type="date" value={form.date_of_birth} onChange={e => set("date_of_birth", e.target.value)} {...fieldA11y(errors, "date_of_birth", "client-dob")} />
                  {errors.date_of_birth && <p id={errorId("client-dob")} className="text-xs text-destructive mt-1">{errors.date_of_birth}</p>}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  placeholder={formSegment === "aged_care" ? "Primary Condition / Diagnosis" : "Primary Disability"}
                  value={form.primary_disability}
                  onChange={e => set("primary_disability", e.target.value)}
                />
                {/* clients.support_level is a programme-neutral ACUITY triage (low→complex).
                    It is NOT a Support at Home classification and NOT an NDIS support-coordination
                    level — the SaH class 1–8 lives on engagement_classifications.sah_classification. */}
                <Select value={form.support_level} onValueChange={v => set("support_level", v)}>
                  <SelectTrigger><SelectValue placeholder="Support Level (acuity)" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="complex">Complex</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <label className="flex items-start gap-2 rounded-md border border-border p-3 cursor-pointer">
                <Checkbox
                  checked={form.is_complex}
                  onCheckedChange={(v) => set("is_complex", v === true)}
                  className="mt-0.5"
                />
                <span className="text-sm">
                  <span className="font-medium">Complex / restrictive-practice {ft.person}</span>
                  <span className="block text-xs text-muted-foreground">
                    Flags behaviour-support oversight and enhanced reporting for this {ft.person}. Auto-suggested from the care plan when detected. Does not change the umbrella fee — that is a flat 18%.
                  </span>
                </span>
              </label>

              {/* plan_manager_* / support_coordinator_* are shared COLUMNS; the aged-care
                  programme calls the same two contacts the care manager and care partner. */}
              <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mt-2">{ft.fundingManagerTitle}</h4>
              <div className="grid grid-cols-3 gap-3">
                <Input placeholder="Name" value={form.plan_manager_name} onChange={e => set("plan_manager_name", e.target.value)} />
                <Input placeholder="Email" value={form.plan_manager_email} onChange={e => set("plan_manager_email", e.target.value)} />
                <Input placeholder="Phone" value={form.plan_manager_phone} onChange={e => set("plan_manager_phone", e.target.value)} />
              </div>

              <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mt-2">{ft.coordinatorTitle}</h4>
              <div className="grid grid-cols-3 gap-3">
                <Input placeholder="Name" value={form.support_coordinator_name} onChange={e => set("support_coordinator_name", e.target.value)} />
                <Input placeholder="Email" value={form.support_coordinator_email} onChange={e => set("support_coordinator_email", e.target.value)} />
                <Input placeholder="Phone" value={form.support_coordinator_phone} onChange={e => set("support_coordinator_phone", e.target.value)} />
              </div>

              <div>
                <label htmlFor="client-status" className="text-sm font-medium">Status</label>
                <Select value={form.status} onValueChange={v => set("status", v)}>
                  <SelectTrigger id="client-status" aria-label="Client status" className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                    <SelectItem value="prospect">Prospect</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Textarea placeholder="Notes" value={form.notes} onChange={e => set("notes", e.target.value)} rows={3} />
              <Button onClick={() => save.mutate()} disabled={!form.name || save.isPending} className="w-full">
                {save.isPending ? "Saving…" : editId ? "Update" : "Create"}
              </Button>
              {/* P11: the office can see and stop the participant's and family's calendar links */}
              {editId && <CalendarFeedCard kind="client" subjectId={editId} manage />}
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>{t.identifierShort}</TableHead>
              <TableHead className="hidden md:table-cell">Contact</TableHead>
              <TableHead className="hidden lg:table-cell">Workers</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-[120px]">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {clientsError ? (
              <TableRow><TableCell colSpan={6}><QueryError what="clients" error={clientsError} onRetry={() => void refetchClients()} retrying={clientsFetching} /></TableCell></TableRow>
            ) : isLoading ? (
              <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : filtered.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">No clients yet. Create your first client above.</TableCell></TableRow>
            ) : filtered.map((c: any) => {
              const isMirror = !!c.source_participant_id;
              return (
              <TableRow key={c.id}>
                <TableCell>
                  <div>
                    <span className="font-medium">{c.name}</span>
                    {isMirror && <Badge variant="outline" className="ml-2 text-[10px] align-middle">Protector & Care participant</Badge>}
                    {c.primary_disability && <span className="block text-xs text-muted-foreground">{c.primary_disability}</span>}
                  </div>
                </TableCell>
                <TableCell className="text-sm" title={terminologyFor(segmentOf(c)).identifier}>{identifierMask(c)}</TableCell>
                <TableCell className="text-sm hidden md:table-cell">
                  {c.email && <div>{c.email}</div>}
                  {c.phone && <div className="text-muted-foreground">{c.phone}</div>}
                  {c.contact_channel_preference && (
                    <Badge variant="outline" className="mt-1 text-[10px]" title={c.contact_preference_note || undefined}>
                      Prefers: {preferenceLabel(c.contact_channel_preference)}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground hidden lg:table-cell">{getAssignedWorkers(c.id) || "—"}</TableCell>
                <TableCell><Badge variant={c.status === "active" ? "default" : "secondary"}>{c.status}</Badge></TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" onClick={() => { setSelectedClientId(c.id); setAssignOpen(true); }}>
                      <UserPlus className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" title="Coordinators" aria-label={`Coordinators for ${c.name}`}
                      onClick={() => setCoordinatorsFor({ id: c.id, name: c.name })}>
                      <UserCog className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" title="Claims & plan reviews"
                      onClick={() => setSubmissionsClientId(c.id)}>
                      <Receipt className="h-4 w-4" />
                    </Button>
                    {c.user_id ? (
                      <Button variant="ghost" size="icon" disabled title="Client portal login enabled">
                        <KeyRound className="h-4 w-4 text-success" />
                      </Button>
                    ) : (
                      <Button variant="ghost" size="icon" disabled={isMirror || !c.email || invite.isPending}
                        title={isMirror ? "Protector & Care manages this participant's portal access" : c.email ? "Invite client to the portal" : "Add an email to this client first"}
                        onClick={() => invite.mutate(c.id)}>
                        {invite.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={isPrinting}
                      title="Print client profile (signed copy, logs to print_jobs)"
                      onClick={() => print("client_profile", c.id)}
                    >
                      <Printer className="h-4 w-4" />
                    </Button>
                    {isMirror ? (
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span tabIndex={0}>
                              <Button variant="ghost" size="icon" disabled aria-label="Edit (read-only)"><Pencil className="h-4 w-4" /></Button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="left" className="max-w-xs">
                            This is a Protector & Care participant you're engaged to deliver for. Their record is read-only here — you can roster shifts, log notes and run payroll, but their identity is managed by Protector & Care.
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    ) : (
                      <Button variant="ghost" size="icon" onClick={() => openEdit(c)}><Pencil className="h-4 w-4" /></Button>
                    )}
                    {canDelete && !isMirror ? (
                      <Button variant="ghost" size="icon" onClick={() => setPendingDelete({ id: c.id, name: c.name })} aria-label="Delete client">
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    ) : (
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span tabIndex={0}>
                              <Button variant="ghost" size="icon" disabled aria-label="Delete client (disabled)">
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="left" className="max-w-xs">
                            {isMirror
                              ? "This Protector & Care participant can't be deleted here — they're removed automatically if the engagement ends."
                              : "Client deletion is reserved for the workspace owner or company admin. Archive the client instead, or contact your account owner."}
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    )}
                  </div>
                </TableCell>
              </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={!!submissionsClientId} onOpenChange={(o) => { if (!o) setSubmissionsClientId(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{t.personTitle} claims &amp; {t.plan} reviews</DialogTitle></DialogHeader>
          {submissionsClientId && <ParticipantSubmissionsPanel clientId={submissionsClientId} />}
        </DialogContent>
      </Dialog>

      {coordinatorsFor && (
        <ClientCoordinatorsDialog
          open={!!coordinatorsFor}
          onOpenChange={(o) => { if (!o) setCoordinatorsFor(null); }}
          clientId={coordinatorsFor.id}
          clientName={coordinatorsFor.name}
        />
      )}

      {selectedClientId && (
        <AssignWorkerDialog
          open={assignOpen}
          onOpenChange={setAssignOpen}
          clientId={selectedClientId}
        />
      )}
    </div>
  );
}
