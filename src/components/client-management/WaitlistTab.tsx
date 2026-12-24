import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { History, Loader2, Plus } from "lucide-react";
import { reportSaveError } from "@/lib/form-feedback";
import {
  CLOSED_REASONS, CLOSED_REASON_LABEL, FUNDING, FUNDING_LABEL, PRIORITIES, PRIORITY_LABEL, SERVICE_LABEL,
  WAITLIST_EVENT_LABEL, WAITLIST_SERVICES, WAITLIST_STATUS_LABEL, daysBetween, sortWaitlist, waitlistProblems,
  type ClosedReason, type Funding, type Priority, type WaitlistEntry, type WaitlistService,
} from "@/lib/waitlist";

/**
 * Waitlist (parity A03): people the provider cannot take yet.
 *
 * The rules live in the database (20261224105400_waitlist_and_coordination_risks.sql): only staff write it, the
 * history only grows, placed links a client record of the organisation, closed needs a reason, and the daily job tells
 * the managers when a follow-up is due. This screen offers what the caller may do; a refusal is the database's sentence.
 */

const localToday = () => new Date().toLocaleDateString("en-CA");
const fmtDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "-";
const fmtStamp = (ts: string) => new Date(ts).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const PRIORITY_CLASS: Record<Priority, string> = {
  urgent: "bg-red-100 text-red-900 border-red-300", high: "bg-amber-100 text-amber-900 border-amber-300",
  normal: "", low: "text-muted-foreground",
};

interface Form {
  id: string | null; person_name: string; phone: string; email: string; services: WaitlistService[]; funding: Funding;
  suburb: string; postcode: string; priority: Priority; follow_up_on: string; notes: string;
}
const blank = (): Form => ({
  id: null, person_name: "", phone: "", email: "", services: [], funding: "unknown", suburb: "", postcode: "",
  priority: "normal", follow_up_on: "", notes: "",
});
const toForm = (e: WaitlistEntry): Form => ({
  id: e.id, person_name: e.person_name, phone: e.phone ?? "", email: e.email ?? "", services: e.services, funding: e.funding,
  suburb: e.suburb ?? "", postcode: e.postcode ?? "", priority: e.priority, follow_up_on: e.follow_up_on ?? "", notes: e.notes ?? "",
});

type View = "open" | "placed" | "closed" | "all";

export default function WaitlistTab() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const today = localToday();
  const canWrite = (hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin")) && !hasRole("auditor");

  const [view, setView] = useState<View>("open");
  const [service, setService] = useState<WaitlistService | "any">("any");
  const [form, setForm] = useState<Form | null>(null);
  const [contact, setContact] = useState<{ e: WaitlistEntry; note: string; next: string } | null>(null);
  const [placing, setPlacing] = useState<{ e: WaitlistEntry; clientId: string; note: string } | null>(null);
  const [closing, setClosing] = useState<{ e: WaitlistEntry; reason: ClosedReason | ""; note: string } | null>(null);
  const [historyOf, setHistoryOf] = useState<WaitlistEntry | null>(null);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["waitlist", tenantId],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_waitlist").select("*").order("added_on").limit(1000);
      if (error) throw error;
      return (data ?? []) as WaitlistEntry[];
    },
  });

  // an alert's link (?entry=) opens that entry's history once per navigation, also when this tab is already open
  const handledLink = useRef<string | null>(null);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("entry");
    if (!id || handledLink.current === location.key) return;
    const e = rows.find((r) => r.id === id);
    if (e) {
      handledLink.current = location.key; setHistoryOf(e); setView("all");
      // take ?entry= off the address, so coming back to this tab does not open it again
      const p = new URLSearchParams(location.search); p.delete("entry");
      navigate({ pathname: location.pathname, search: p.toString() ? `?${p}` : "" }, { replace: true });
    }
  }, [location.key, location.search, location.pathname, rows, navigate]);

  const { data: clients = [] } = useQuery({
    queryKey: ["waitlist-clients", tenantId],
    enabled: !!tenantId && !!placing,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name").limit(2000);
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });

  const { data: events = [] } = useQuery({
    queryKey: ["waitlist-events", historyOf?.id],
    enabled: !!historyOf,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_waitlist_events").select("*").eq("waitlist_id", historyOf!.id).order("created_at");
      if (error) throw error;
      const list = (data ?? []) as { id: string; kind: string; note: string | null; closed_reason: ClosedReason | null; client_id: string | null; follow_up_on: string | null; created_by: string | null; created_at: string }[];
      const ids = [...new Set(list.map((x) => x.created_by).filter(Boolean))] as string[];
      const names: Record<string, string> = {};
      if (ids.length) {
        const { data: ps, error: pe } = await supabase.from("profiles").select("id, full_name").in("id", ids);
        if (pe) throw pe;
        for (const p of ps ?? []) names[p.id] = p.full_name ?? "Staff";
      }
      return list.map((x) => ({ ...x, who: x.created_by ? names[x.created_by] ?? "Staff" : "-" }));
    },
  });

  const shown = useMemo(() => sortWaitlist(rows.filter((r) =>
    (view === "all" || (view === "open" ? r.status === "waiting" || r.status === "offered" : r.status === view))
    && (service === "any" || r.services.includes(service)))), [rows, view, service]);

  const invalidate = () => { qc.invalidateQueries({ queryKey: ["waitlist"] }); qc.invalidateQueries({ queryKey: ["waitlist-events"] }); };

  const save = useMutation({
    mutationFn: async (f: Form) => {
      const fields: Record<string, unknown> = {
        person_name: f.person_name, phone: f.phone || null, email: f.email || null, services: f.services, funding: f.funding,
        suburb: f.suburb || null, postcode: f.postcode || null, priority: f.priority, follow_up_on: f.follow_up_on || null,
        notes: f.notes || null,
      };
      const { error } = await dbRpc("waitlist_save", { _id: f.id, _fields: fields });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Waitlist saved"); setForm(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "waitlist entry", verb: "save" }),
  });
  const logContact = useMutation({
    mutationFn: async (c: { e: WaitlistEntry; note: string; next: string }) => {
      const { error } = await dbRpc("waitlist_log_contact", { _id: c.e.id, _note: c.note, _next_follow_up_on: c.next || null });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Contact recorded"); setContact(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "contact", verb: "record" }),
  });
  const setStatus = useMutation({
    mutationFn: async (v: { id: string; status: string; clientId?: string | null; reason?: string | null; note?: string | null }) => {
      const { error } = await dbRpc("waitlist_set_status", {
        _id: v.id, _status: v.status, _client_id: v.clientId ?? null, _closed_reason: v.reason ?? null, _note: v.note ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Waitlist updated"); setPlacing(null); setClosing(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "waitlist entry", verb: "update" }),
  });

  const formProblems = form ? waitlistProblems(form, form.id ? "" : today) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="wl-view">Show</Label>
          <Select value={view} onValueChange={(v) => setView(v as View)}>
            <SelectTrigger id="wl-view" className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="open">Waiting or offered</SelectItem>
              <SelectItem value="placed">Placed</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
              <SelectItem value="all">Everyone</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="wl-service">Service</Label>
          <Select value={service} onValueChange={(v) => setService(v as WaitlistService | "any")}>
            <SelectTrigger id="wl-service" className="w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any service</SelectItem>
              {WAITLIST_SERVICES.map((s) => <SelectItem key={s} value={s}>{SERVICE_LABEL[s]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {canWrite && <Button onClick={() => setForm(blank())}><Plus className="mr-2 h-4 w-4" />Add to waitlist</Button>}
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Waitlist ({shown.length})</CardTitle></CardHeader>
        <CardContent>
          {isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            : shown.length === 0 ? <p className="text-sm text-muted-foreground">No one here.</p> : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead><TableHead>Priority</TableHead><TableHead>Wants</TableHead>
                  <TableHead>Waiting</TableHead><TableHead>Follow-up</TableHead><TableHead>Status</TableHead><TableHead className="w-0" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((e) => {
                  const open = e.status === "waiting" || e.status === "offered";
                  const due = open && e.follow_up_on && e.follow_up_on <= today;
                  return (
                    <TableRow key={e.id}>
                      <TableCell>
                        <div className="font-medium">{e.person_name}</div>
                        <div className="text-xs text-muted-foreground">
                          {[e.phone, e.email].filter(Boolean).join(" · ") || "No contact details"}
                          {(e.suburb || e.postcode) && ` · ${[e.suburb, e.postcode].filter(Boolean).join(" ")}`}
                        </div>
                      </TableCell>
                      <TableCell><Badge variant="outline" className={PRIORITY_CLASS[e.priority]}>{PRIORITY_LABEL[e.priority]}</Badge></TableCell>
                      <TableCell className="text-sm">
                        {e.services.map((s) => SERVICE_LABEL[s]).join(", ") || "-"}
                        <div className="text-xs text-muted-foreground">{FUNDING_LABEL[e.funding]}</div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {open ? <>{daysBetween(e.added_on, today)} days<div className="text-xs text-muted-foreground">since {fmtDate(e.added_on)}</div></> : <span className="text-xs text-muted-foreground">Added {fmtDate(e.added_on)}</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {open && e.follow_up_on ? (due ? <Badge variant="destructive">Due {fmtDate(e.follow_up_on)}</Badge> : fmtDate(e.follow_up_on)) : "-"}
                      </TableCell>
                      <TableCell className="text-sm">
                        {WAITLIST_STATUS_LABEL[e.status]}
                        {e.status === "closed" && e.closed_reason && <div className="text-xs text-muted-foreground">{CLOSED_REASON_LABEL[e.closed_reason]}</div>}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setHistoryOf(e)} aria-label={`History of ${e.person_name}`}><History className="h-4 w-4" /></Button>
                          {canWrite && open && <>
                            <Button size="sm" variant="ghost" onClick={() => setForm(toForm(e))}>Edit</Button>
                            <Button size="sm" variant="ghost" onClick={() => setContact({ e, note: "", next: e.follow_up_on && e.follow_up_on >= today ? e.follow_up_on : "" })}>Contacted</Button>
                            {e.status === "waiting" && <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: e.id, status: "offered" })}>Offer a place</Button>}
                            <Button size="sm" variant="ghost" onClick={() => setPlacing({ e, clientId: "", note: "" })}>Placed</Button>
                            <Button size="sm" variant="ghost" onClick={() => setClosing({ e, reason: "", note: "" })}>Close</Button>
                          </>}
                          {canWrite && !open && <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: e.id, status: "waiting", note: "Reopened" })}>Reopen</Button>}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* add or edit */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? "Waitlist entry" : "Add to waitlist"}</DialogTitle>
            <DialogDescription>Someone the organisation cannot take yet. Set a follow-up to be reminded.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="wl-name">Name</Label>
                <Input id="wl-name" value={form.person_name} maxLength={200} onChange={(e) => setForm({ ...form, person_name: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="wl-phone">Phone</Label>
                <Input id="wl-phone" value={form.phone} maxLength={40} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="wl-email">Email</Label>
                <Input id="wl-email" type="email" value={form.email} maxLength={200} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="wl-suburb">Suburb</Label>
                <Input id="wl-suburb" value={form.suburb} maxLength={100} onChange={(e) => setForm({ ...form, suburb: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="wl-postcode">Postcode</Label>
                <Input id="wl-postcode" value={form.postcode} inputMode="numeric" maxLength={4} onChange={(e) => setForm({ ...form, postcode: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="wl-funding">Funding</Label>
                <Select value={form.funding} onValueChange={(v) => setForm({ ...form, funding: v as Funding })}>
                  <SelectTrigger id="wl-funding"><SelectValue /></SelectTrigger>
                  <SelectContent>{FUNDING.map((f) => <SelectItem key={f} value={f}>{FUNDING_LABEL[f]}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="space-y-1"><Label htmlFor="wl-priority">Priority</Label>
                <Select value={form.priority} onValueChange={(v) => setForm({ ...form, priority: v as Priority })}>
                  <SelectTrigger id="wl-priority"><SelectValue /></SelectTrigger>
                  <SelectContent>{PRIORITIES.map((p) => <SelectItem key={p} value={p}>{PRIORITY_LABEL[p]}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="space-y-1 sm:col-span-2"><Label>Services wanted</Label>
                <div className="flex flex-wrap gap-3">
                  {WAITLIST_SERVICES.map((s) => (
                    <label key={s} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={form.services.includes(s)}
                        onCheckedChange={(c) => setForm({ ...form, services: c ? [...form.services, s] : form.services.filter((x) => x !== s) })} />
                      {SERVICE_LABEL[s]}
                    </label>
                  ))}
                </div></div>
              <div className="space-y-1"><Label htmlFor="wl-follow">Follow up on</Label>
                <Input id="wl-follow" type="date" min={today} value={form.follow_up_on} onChange={(e) => setForm({ ...form, follow_up_on: e.target.value })} /></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="wl-notes">Notes</Label>
                <Textarea id="wl-notes" value={form.notes} maxLength={2000} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
              {formProblems.length > 0 && <p role="alert" className="text-sm text-destructive sm:col-span-2">{formProblems.join(" ")}</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={!form || formProblems.length > 0 || save.isPending} onClick={() => form && save.mutate(form)}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* contacted */}
      <Dialog open={!!contact} onOpenChange={(o) => !o && setContact(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record a contact</DialogTitle><DialogDescription>{contact?.e.person_name}</DialogDescription></DialogHeader>
          {contact && (
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="wl-c-note">What happened</Label>
                <Textarea id="wl-c-note" value={contact.note} maxLength={2000} onChange={(e) => setContact({ ...contact, note: e.target.value })} placeholder="e.g. Called, still waiting, prefers mornings" /></div>
              <div className="space-y-1"><Label htmlFor="wl-c-next">Next follow-up (empty: no reminder)</Label>
                <Input id="wl-c-next" type="date" min={today} value={contact.next} onChange={(e) => setContact({ ...contact, next: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setContact(null)}>Cancel</Button>
            <Button disabled={!contact || contact.note.trim().length < 3 || logContact.isPending} onClick={() => contact && logContact.mutate(contact)}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* placed */}
      <Dialog open={!!placing} onOpenChange={(o) => !o && setPlacing(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Placed</DialogTitle>
            <DialogDescription>Link the client record {placing?.e.person_name} became (add the client first under Clients if needed).</DialogDescription></DialogHeader>
          {placing && (
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="wl-p-client">Client</Label>
                <Select value={placing.clientId} onValueChange={(v) => setPlacing({ ...placing, clientId: v })}>
                  <SelectTrigger id="wl-p-client"><SelectValue placeholder="Choose the client" /></SelectTrigger>
                  <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="space-y-1"><Label htmlFor="wl-p-note">Note (optional)</Label>
                <Input id="wl-p-note" value={placing.note} maxLength={2000} onChange={(e) => setPlacing({ ...placing, note: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPlacing(null)}>Cancel</Button>
            <Button disabled={!placing?.clientId || setStatus.isPending}
              onClick={() => placing && setStatus.mutate({ id: placing.e.id, status: "placed", clientId: placing.clientId, note: placing.note || null })}>Placed</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* closed */}
      <Dialog open={!!closing} onOpenChange={(o) => !o && setClosing(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Close</DialogTitle><DialogDescription>{closing?.e.person_name} leaves the waitlist; the entry and its history stay.</DialogDescription></DialogHeader>
          {closing && (
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="wl-x-reason">Why</Label>
                <Select value={closing.reason} onValueChange={(v) => setClosing({ ...closing, reason: v as ClosedReason })}>
                  <SelectTrigger id="wl-x-reason"><SelectValue placeholder="Choose a reason" /></SelectTrigger>
                  <SelectContent>{CLOSED_REASONS.map((r) => <SelectItem key={r} value={r}>{CLOSED_REASON_LABEL[r]}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="space-y-1"><Label htmlFor="wl-x-note">Note{closing.reason === "other" ? "" : " (optional)"}</Label>
                <Input id="wl-x-note" value={closing.note} maxLength={2000} onChange={(e) => setClosing({ ...closing, note: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setClosing(null)}>Cancel</Button>
            <Button disabled={!closing?.reason || (closing.reason === "other" && closing.note.trim().length < 3) || setStatus.isPending}
              onClick={() => closing && setStatus.mutate({ id: closing.e.id, status: "closed", reason: closing.reason || null, note: closing.note || null })}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* history */}
      <Dialog open={!!historyOf} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{historyOf?.person_name}</DialogTitle>
            <DialogDescription>{historyOf && `${PRIORITY_LABEL[historyOf.priority]} priority · ${WAITLIST_STATUS_LABEL[historyOf.status]} · added ${fmtDate(historyOf.added_on)}`}</DialogDescription></DialogHeader>
          {historyOf?.notes && <p className="text-sm">{historyOf.notes}</p>}
          <ul className="space-y-2 text-sm">
            {events.map((x) => (
              <li key={x.id}><span className="font-medium">{WAITLIST_EVENT_LABEL[x.kind] ?? x.kind}</span>
                <span className="text-muted-foreground"> · {x.who} · {fmtStamp(x.created_at)}</span>
                {x.closed_reason && <div className="text-muted-foreground">{CLOSED_REASON_LABEL[x.closed_reason].replace(" (say why)", "")}</div>}
                {x.kind === "placed" && x.client_id && <div className="text-muted-foreground">Linked to a client record</div>}
                {x.follow_up_on && <div className="text-muted-foreground">Follow-up {fmtDate(x.follow_up_on)}</div>}
                {x.note && <div>{x.note}</div>}</li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}
