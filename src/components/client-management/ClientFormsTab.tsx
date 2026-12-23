// Client Management > Forms: fill in a published form about a client (optionally on one of their
// shifts), send a form to the participant or a family contact through the phone portal, and read what
// came back. Forms are built and published in /forms (FormBuilder). Every write goes through a checked
// database function (form_submit, form_send_request, form_cancel_request); the tables themselves are
// read-only to the app (20261223120500_forms_capture_answers).
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { format } from "date-fns";
import { ClipboardList, Send, Eye } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormAnswersView, FormFill, type Answers } from "@/components/forms/FormFill";
import { answersForSubmit, fillableSchema, formSaveError, validateResponse } from "@/lib/form-schema";
import {
  RESPONDENT_KIND_LABEL as KIND_LABEL, respondentName, viewSchema, type FamilyContact, type ResponseRow,
} from "@/lib/form-responses";

interface PublishedForm { id: string; title: string; description: string | null; form_kind: string; questions: unknown }
interface RequestRow {
  id: string; survey_id: string; recipient_kind: "participant" | "family"; family_portal_user_id: string | null;
  title: string | null; status: "sent" | "answered" | "cancelled"; sent_at: string; answered_at: string | null;
  due_on: string | null; response_id: string | null;
}

const STAFF_ROLES = ["platform_admin", "company_admin", "manager"] as const;
const STATUS_BADGE: Record<RequestRow["status"], { label: string; variant: "secondary" | "outline" | "default" }> = {
  sent: { label: "Waiting", variant: "outline" },
  answered: { label: "Answered", variant: "secondary" },
  cancelled: { label: "Withdrawn", variant: "outline" },
};

const when = (iso: string) => format(new Date(iso), "d MMM yyyy, h:mm a");

function useNames(ids: { users: string[]; employees: string[] }) {
  return useQuery({
    queryKey: ["form-names", ids.users.join(","), ids.employees.join(",")],
    enabled: ids.users.length + ids.employees.length > 0,
    queryFn: async () => {
      const out: Record<string, string> = {};
      if (ids.users.length) {
        const { data, error } = await supabase.from("profiles").select("id, full_name").in("id", ids.users);
        if (error) throw error;
        for (const p of (data ?? []) as Array<{ id: string; full_name: string | null }>) if (p.full_name) out[p.id] = p.full_name;
      }
      if (ids.employees.length) {
        const { data, error } = await dbUntyped.from("employees").select("id, full_name").in("id", ids.employees);
        if (error) throw error;
        for (const e of (data ?? []) as Array<{ id: string; full_name: string | null }>) if (e.full_name) out[e.id] = e.full_name;
      }
      return out;
    },
  });
}

export default function ClientFormsTab() {
  const { tenantId, roles } = useAuth();
  const canWrite = roles.some((r) => (STAFF_ROLES as readonly string[]).includes(r)) && !roles.includes("auditor");
  const qc = useQueryClient();
  const [clientId, setClientId] = useState<string>("");
  const [filling, setFilling] = useState(false);
  const [sending, setSending] = useState(false);
  const [viewing, setViewing] = useState<ResponseRow | null>(null);

  const clients = useQuery({
    queryKey: ["forms-clients", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name, user_id").eq("tenant_id", tenantId!)
        .is("deleted_at", null).order("name").limit(1000);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string; user_id: string | null }>;
    },
  });
  const forms = useQuery({
    queryKey: ["forms-published", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("surveys").select("id, title, description, form_kind, questions")
        .eq("tenant_id", tenantId).eq("is_published", true).is("deleted_at", null).order("title");
      if (error) throw error;
      return (data ?? []) as PublishedForm[];
    },
  });
  const responses = useQuery({
    queryKey: ["form-responses", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("form_responses")
        .select("id, survey_id, client_id, shift_id, respondent_kind, submitted_by, employee_id, family_portal_user_id, form_snapshot, answers, submitted_at")
        .eq("client_id", clientId).order("submitted_at", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as ResponseRow[];
    },
  });
  const requests = useQuery({
    queryKey: ["form-requests", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("form_requests")
        .select("id, survey_id, recipient_kind, family_portal_user_id, title:form_snapshot->>title, status, sent_at, answered_at, due_on, response_id")
        .eq("client_id", clientId).order("sent_at", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as RequestRow[];
    },
  });
  const family = useQuery({
    queryKey: ["form-family", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("family_portal_users")
        .select("id, name, relationship, is_active, revoked_at, approval_status, expires_at").eq("client_id", clientId).order("name");
      if (error) throw error;
      return (data ?? []) as FamilyContact[];
    },
  });
  const nameIds = useMemo(() => ({
    users: [...new Set((responses.data ?? []).map((r) => r.submitted_by).filter((x): x is string => !!x))].sort(),
    employees: [...new Set((responses.data ?? []).map((r) => r.employee_id).filter((x): x is string => !!x))].sort(),
  }), [responses.data]);
  const names = useNames(nameIds);

  const cancel = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("form_cancel_request", { _request_id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Form withdrawn"); qc.invalidateQueries({ queryKey: ["form-requests"] }); },
    onError: (e) => toast.error(formSaveError(e)),
  });

  // The answers to a request: from the list when it is there, otherwise by id (the list holds the newest 200).
  const openResponse = async (id: string) => {
    const listed = responses.data?.find((x) => x.id === id);
    if (listed) { setViewing(listed); return; }
    const { data, error } = await dbUntyped.from("form_responses")
      .select("id, survey_id, client_id, shift_id, respondent_kind, submitted_by, employee_id, family_portal_user_id, form_snapshot, answers, submitted_at")
      .eq("id", id).maybeSingle();
    if (error || !data) { toast.error("Couldn’t open those answers."); return; }
    setViewing(data as ResponseRow);
  };

  const client = clients.data?.find((c) => c.id === clientId) ?? null;
  const familyList = family.data ?? [];
  const recipientName = (r: RequestRow) => r.recipient_kind === "participant" ? "Participant"
    : familyList.find((f) => f.id === r.family_portal_user_id)?.name ?? "Family contact";

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2"><ClipboardList className="h-4 w-4" /> Forms</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-[minmax(14rem,24rem)_1fr] gap-3 items-end">
            <div>
              <Label htmlFor="forms-client" className="text-xs">Client</Label>
              <Select value={clientId || undefined} onValueChange={setClientId}>
                <SelectTrigger id="forms-client" className="h-9"><SelectValue placeholder={clients.isLoading ? "Loading…" : "Choose a client"} /></SelectTrigger>
                <SelectContent>{(clients.data ?? []).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={!clientId || !forms.data?.length} onClick={() => setFilling(true)}>
                  <ClipboardList className="h-4 w-4 mr-2" /> Fill in a form
                </Button>
                <Button size="sm" variant="outline" disabled={!clientId || !forms.data?.length} onClick={() => setSending(true)}>
                  <Send className="h-4 w-4 mr-2" /> Send to the portal
                </Button>
              </div>
            )}
          </div>
          {forms.data && forms.data.length === 0 && (
            <p className="text-sm text-muted-foreground">No published forms yet. Build and publish one in Forms first.</p>
          )}
        </CardContent>
      </Card>

      {clientId && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base font-semibold">Completed forms</CardTitle></CardHeader>
          <CardContent>
            {responses.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
              : responses.isError ? <p className="text-sm text-destructive">Couldn’t load the completed forms.</p>
              : !responses.data?.length ? <p className="text-sm text-muted-foreground">No forms completed for {client?.name ?? "this client"} yet.</p>
              : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="border-b text-xs text-muted-foreground">
                      <th className="text-left py-1.5">Form</th><th className="text-left">Filled in by</th>
                      <th className="text-left">When</th><th className="text-left">Shift</th><th className="sr-only">View</th>
                    </tr></thead>
                    <tbody>
                      {responses.data.map((r) => (
                        <tr key={r.id} className="border-b last:border-0">
                          <td className="py-1.5">{r.form_snapshot?.title ?? "Form"}</td>
                          <td className="text-xs">{respondentName(r, names.data ?? {}, familyList)} <Badge variant="outline" className="text-[10px] ml-1">{KIND_LABEL[r.respondent_kind] ?? r.respondent_kind}</Badge></td>
                          <td className="text-xs text-muted-foreground">{when(r.submitted_at)}</td>
                          <td className="text-xs text-muted-foreground">{r.shift_id ? "Yes" : "—"}</td>
                          <td className="text-right">
                            <Button size="sm" variant="ghost" onClick={() => setViewing(r)} aria-label={`View ${r.form_snapshot?.title ?? "form"}`}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </CardContent>
        </Card>
      )}

      {clientId && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base font-semibold">Sent to the portal</CardTitle></CardHeader>
          <CardContent>
            {requests.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
              : requests.isError ? <p className="text-sm text-destructive">Couldn’t load the forms sent.</p>
              : !requests.data?.length ? <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
              : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="border-b text-xs text-muted-foreground">
                      <th className="text-left py-1.5">Form</th><th className="text-left">To</th><th className="text-left">Sent</th>
                      <th className="text-left">Status</th><th className="sr-only">Actions</th>
                    </tr></thead>
                    <tbody>
                      {requests.data.map((r) => (
                        <tr key={r.id} className="border-b last:border-0">
                          <td className="py-1.5">{r.title ?? "Form"}</td>
                          <td className="text-xs">{recipientName(r)}</td>
                          <td className="text-xs text-muted-foreground">{when(r.sent_at)}{r.due_on ? ` · due ${format(new Date(`${r.due_on}T00:00:00`), "d MMM")}` : ""}</td>
                          <td><Badge variant={STATUS_BADGE[r.status].variant}>{STATUS_BADGE[r.status].label}</Badge></td>
                          <td className="text-right whitespace-nowrap">
                            {r.status === "answered" && r.response_id && (
                              <Button size="sm" variant="ghost" onClick={() => openResponse(r.response_id!)}>View answers</Button>
                            )}
                            {r.status === "sent" && canWrite && (
                              <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>Withdraw</Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </CardContent>
        </Card>
      )}

      {filling && client && forms.data && (
        <FillDialog client={client} forms={forms.data} onClose={() => setFilling(false)}
          onSaved={() => { setFilling(false); qc.invalidateQueries({ queryKey: ["form-responses"] }); qc.invalidateQueries({ queryKey: ["forms"] }); }} />
      )}
      {sending && client && forms.data && (
        <SendDialog client={client} forms={forms.data} family={familyList} onClose={() => setSending(false)}
          onSent={() => { setSending(false); qc.invalidateQueries({ queryKey: ["form-requests"] }); }} />
      )}
      <ResponseDialog response={viewing} who={viewing ? respondentName(viewing, names.data ?? {}, familyList) : ""} onClose={() => setViewing(null)} />
    </div>
  );
}

export function ResponseDialog({ response, who, onClose }: { response: ResponseRow | null; who: string; onClose: () => void }) {
  const schema = response ? viewSchema(response.form_snapshot) : null;
  return (
    <Dialog open={!!response} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{response?.form_snapshot?.title ?? "Form"}</DialogTitle></DialogHeader>
        {response && (
          <p className="text-xs text-muted-foreground">{who} · {when(response.submitted_at)}</p>
        )}
        {response && schema ? <FormAnswersView schema={schema} answers={response.answers} />
          : response ? <p className="text-sm text-muted-foreground">This form’s questions can’t be shown.</p> : null}
      </DialogContent>
    </Dialog>
  );
}

function FillDialog({ client, forms, onClose, onSaved }: {
  client: { id: string; name: string }; forms: PublishedForm[]; onClose: () => void; onSaved: () => void;
}) {
  const [formId, setFormId] = useState("");
  const [shiftId, setShiftId] = useState("none");
  const [answers, setAnswers] = useState<Answers>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const form = forms.find((f) => f.id === formId) ?? null;
  const schema = useMemo(() => form ? fillableSchema({ title: form.title, description: form.description, fields: form.questions }) : null, [form]);

  const shifts = useQuery({
    queryKey: ["form-shifts", client.id],
    queryFn: async () => {
      const today = new Date();
      const from = new Date(today.getTime() - 30 * 86400000).toISOString().slice(0, 10);
      const to = new Date(today.getTime() + 7 * 86400000).toISOString().slice(0, 10);
      const { data, error } = await supabase.from("client_shifts").select("id, shift_date, start_time, service_type")
        .eq("client_id", client.id).gte("shift_date", from).lte("shift_date", to).order("shift_date", { ascending: false }).limit(60);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; shift_date: string; start_time: string | null; service_type: string | null }>;
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!schema || !form) throw new Error("form_not_found");
      const { data, error } = await dbRpc<string>("form_submit", {
        _survey_id: form.id, _client_id: client.id, _answers: answersForSubmit(schema, answers),
        _shift_id: shiftId === "none" ? null : shiftId,
      });
      if (error) throw new Error(error.message);
      return data;
    },
    onSuccess: () => { toast.success(`Saved to ${client.name}’s record`); onSaved(); },
    onError: (e) => toast.error(formSaveError(e)),
  });

  const submit = () => {
    if (!schema) return;
    const v = validateResponse(schema, answers);
    setErrors(v.errors);
    if (!v.ok) { toast.error("Some answers need attention."); return; }
    save.mutate();
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Fill in a form about {client.name}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label htmlFor="fill-form" className="text-xs">Form</Label>
            <Select value={formId || undefined} onValueChange={(v) => { setFormId(v); setAnswers({}); setErrors({}); }}>
              <SelectTrigger id="fill-form" className="h-9"><SelectValue placeholder="Choose a form" /></SelectTrigger>
              <SelectContent>{forms.map((f) => <SelectItem key={f.id} value={f.id}>{f.title}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="fill-shift" className="text-xs">Shift (optional)</Label>
            <Select value={shiftId} onValueChange={setShiftId}>
              <SelectTrigger id="fill-shift" className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not for a particular shift</SelectItem>
                {(shifts.data ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {format(new Date(`${s.shift_date}T00:00:00`), "EEE d MMM")}{s.start_time ? ` ${s.start_time.slice(0, 5)}` : ""}{s.service_type ? ` · ${s.service_type}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {form && !schema && <p className="text-sm text-destructive">This form can’t be filled in — check it in Forms.</p>}
        {schema && (
          <div className="pt-2">
            {schema.description && <p className="text-sm text-muted-foreground mb-3">{schema.description}</p>}
            <FormFill schema={schema} answers={answers} errors={errors} disabled={save.isPending} idPrefix="cm-fill"
              onChange={(k, v) => { setAnswers((a) => ({ ...a, [k]: v })); setErrors((e) => { const n = { ...e }; delete n[k]; return n; }); }} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!schema || save.isPending} onClick={submit}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SendDialog({ client, forms, family, onClose, onSent }: {
  client: { id: string; name: string; user_id: string | null }; forms: PublishedForm[]; family: FamilyContact[];
  onClose: () => void; onSent: () => void;
}) {
  const [formId, setFormId] = useState("");
  const [to, setTo] = useState("participant");
  const [message, setMessage] = useState("");
  const [due, setDue] = useState("");
  const now = Date.now();
  const active = family.filter((f) => (f.is_active ?? true) && !f.revoked_at && (f.approval_status ?? "approved") === "approved"
    && (!f.expires_at || new Date(f.expires_at).getTime() > now));
  const form = forms.find((f) => f.id === formId) ?? null;
  const fillable = form ? !!fillableSchema({ title: form.title, description: form.description, fields: form.questions }) : false;

  const send = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc<string>("form_send_request", {
        _survey_id: formId, _client_id: client.id, _family_portal_user_id: to === "participant" ? null : to,
        _message: message.trim() || null, _due_on: due || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Sent — it appears in their app under Forms"); onSent(); },
    onError: (e) => toast.error(formSaveError(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Send a form to the portal</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="send-form" className="text-xs">Form</Label>
            <Select value={formId || undefined} onValueChange={setFormId}>
              <SelectTrigger id="send-form" className="h-9"><SelectValue placeholder="Choose a form" /></SelectTrigger>
              <SelectContent>{forms.map((f) => <SelectItem key={f.id} value={f.id}>{f.title}</SelectItem>)}</SelectContent>
            </Select>
            {form && !fillable && <p className="text-xs text-destructive mt-1">This form can’t be filled in — check it in Forms.</p>}
          </div>
          <div>
            <Label htmlFor="send-to" className="text-xs">To</Label>
            <Select value={to} onValueChange={setTo}>
              <SelectTrigger id="send-to" className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="participant">{client.name} (participant)</SelectItem>
                {active.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}{f.relationship ? ` (${f.relationship})` : ""}</SelectItem>)}
              </SelectContent>
            </Select>
            {to === "participant" && !client.user_id && (
              <p className="text-xs text-muted-foreground mt-1">{client.name} hasn’t signed in to the app yet. The form waits there until they do.</p>
            )}
          </div>
          <div>
            <Label htmlFor="send-message" className="text-xs">Message (optional)</Label>
            <Textarea id="send-message" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)}
              placeholder="Why you are asking, and anything they should know." />
          </div>
          <div>
            <Label htmlFor="send-due" className="text-xs">Please answer by (optional)</Label>
            <Input id="send-due" type="date" className="max-w-[12rem]" value={due} onChange={(e) => setDue(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!formId || !fillable || send.isPending} onClick={() => send.mutate()}>{send.isPending ? "Sending…" : "Send"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
