// Helpdesk — the staff desk for support requests from workers, participants and family (and calls
// staff log for them). Module `helpdesk`. Server: 20260930050000_helpdesk.sql. Every read and write is
// an RPC that checks the caller is a manager / admin of this tenant.
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { format, formatDistanceToNow } from "date-fns";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { StatCards } from "@/components/provider/DesignTable";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import {
  CATEGORY_LABEL, CHANNEL_LABEL, KIND_LABEL, PRIORITY_LABEL, STATUS_LABEL, isActive, responseLine,
  type HelpdeskCategory, type HelpdeskPriority, type HelpdeskStatus, type HelpdeskTicket,
} from "@/lib/helpdesk";
import {
  useHelpdeskAgents, useHelpdeskQueue, useHelpdeskRequesters, useHelpdeskTicket, useLogTicket, usePostTicket, useUpdateTicket,
} from "@/hooks/use-helpdesk";
import { useLayaDecisions } from "@/hooks/use-laya";
import { HelpdeskLayaPanel } from "@/components/laya/HelpdeskLayaPanel";
import { LayaFlagChips } from "@/components/laya/LayaDecisionBox";
import { latestBySource, openFlags } from "@/lib/laya";

const FILTERS: Array<{ key: string; label: string }> = [
  { key: "active", label: "Active" },
  { key: "open", label: "Open" },
  { key: "in_progress", label: "In progress" },
  { key: "waiting", label: "Waiting" },
  { key: "resolved", label: "Resolved" },
  { key: "closed", label: "Closed" },
  { key: "all", label: "All" },
];

const priorityTone = (p: HelpdeskPriority): TagTone => (p === "urgent" || p === "high" ? "accent" : "neutral");
const statusTone = (s: HelpdeskStatus): TagTone => (s === "open" ? "accent" : s === "resolved" || s === "closed" ? "neutral" : "outline");

export default function Helpdesk() {
  const { isReadOnly } = useAuth();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState("active");
  const [mine, setMine] = useState(false);
  const [logging, setLogging] = useState(false);
  const selected = params.get("ticket");
  const queue = useHelpdeskQueue(filter, mine);
  const counts = queue.data?.counts;
  const tickets = queue.data?.tickets ?? [];
  // Laya's open flags per ticket (Suggest mode only; nothing when Laya is off). A failed read is said
  // above the list — never shown as "no flags".
  const laya = useLayaDecisions("helpdesk_tickets", tickets.map((t) => t.id));
  const layaBy = latestBySource(laya.data ?? []);

  const select = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("ticket", id); else next.delete("ticket");
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-5">
      <Helmet><title>Helpdesk — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Helpdesk"
        description="Support requests from your workers, participants and their families — plus calls and emails you log for them. Reply, assign and resolve here; the person follows along in their own app."
        actions={!isReadOnly ? <Button className="min-h-[42px]" onClick={() => setLogging(true)}>+ Log a request</Button> : undefined}
      />

      {queue.error ? (
        <QueryError what="the helpdesk" error={queue.error} onRetry={() => queue.refetch()} retrying={queue.isFetching} />
      ) : (
        <>
          <StatCards cards={[
            { k: "Open", v: counts ? counts.open : "…", sub: "new, not yet picked up" },
            { k: "In progress / waiting", v: counts ? counts.in_progress + counts.waiting : "…", sub: counts ? `${counts.waiting} waiting on the requester` : "" },
            { k: "Unassigned", v: counts ? counts.unassigned : "…", sub: "active requests with no owner" },
            { k: "Reply overdue", v: counts ? counts.overdue : "…", sub: "past the first-reply target" },
          ]} />

          {laya.error && (
            <p role="alert" className="text-[12px] text-destructive">
              Couldn't load Laya's flags, so the list below shows none. <button type="button" className="underline" onClick={() => laya.refetch()}>Try again</button>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" className="flex flex-wrap gap-0 border-b-2 border-border">
              {FILTERS.map((f) => (
                <button
                  key={f.key} role="tab" type="button" aria-selected={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  className={cn("-mb-[2px] min-h-[40px] border-2 border-border px-3 text-[12px] font-bold",
                    filter === f.key ? "border-b-background bg-background text-primary" : "bg-sidebar-active text-foreground/60 hover:text-foreground")}
                >{f.label}</button>
              ))}
            </div>
            <label className="ml-auto flex items-center gap-2 text-[12px]">
              <Switch checked={mine} onCheckedChange={setMine} aria-label="Assigned to me" /> Assigned to me
            </label>
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="border-2 border-border bg-card">
              {queue.isLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              ) : tickets.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">No requests here.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {tickets.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button" onClick={() => select(t.id)}
                        className={cn("flex w-full flex-col gap-1 px-3.5 py-3 text-left hover:bg-sidebar-active", selected === t.id && "border-l-[3px] border-primary bg-sidebar-active")}
                      >
                        <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.1em] text-primary">
                          <span>{t.ref}</span><span className="text-foreground/50">· {KIND_LABEL[t.requester_kind]}</span>
                          <Tag tone={statusTone(t.status)} className="ml-auto">{STATUS_LABEL[t.status]}</Tag>
                        </div>
                        <div className="text-[14px] font-bold leading-tight">{t.subject}</div>
                        <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-foreground/60">
                          <span>{t.requester_name ?? "Unknown"}{t.client_name && t.requester_kind === "family" ? ` for ${t.client_name}` : ""}</span>
                          <span>· {formatDistanceToNow(new Date(t.last_activity_at), { addSuffix: true })}</span>
                          <span>· {t.assignee_name ? t.assignee_name : "unassigned"}</span>
                          {(t.priority === "urgent" || t.priority === "high") && <Tag tone={priorityTone(t.priority)}>{PRIORITY_LABEL[t.priority]}</Tag>}
                          {t.response_overdue && <span className="font-semibold text-destructive">Reply overdue</span>}
                          <LayaFlagChips flags={openFlags(layaBy.get(t.id)).filter((f) => f === "urgent" || f === "safety")} />
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              {selected ? <TicketPanel id={selected} readOnly={isReadOnly} onClose={() => select(null)} />
                : <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">Choose a request to read and reply.</p>}
            </div>
          </div>
          <p className="text-[11px] text-foreground/50">
            First-reply targets: urgent 4 h, high 8 h, medium 24 h, low 72 h (calendar hours). They are targets for your team, not promises shown to the requester.
          </p>
        </>
      )}
      {logging && <LogDialog onClose={() => setLogging(false)} />}
    </div>
  );
}

function TicketPanel({ id, readOnly, onClose }: { id: string; readOnly: boolean; onClose: () => void }) {
  const q = useHelpdeskTicket(id);
  const agents = useHelpdeskAgents(!readOnly);
  const update = useUpdateTicket();
  const post = usePostTicket();
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  useEffect(() => { setBody(""); setInternal(false); }, [id]);

  if (q.isLoading) return <div className="flex justify-center border-2 border-border py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (q.error || !q.data) return <QueryError what="this request" error={q.error ?? new Error("Not found")} onRetry={() => q.refetch()} />;
  const t: HelpdeskTicket = q.data;
  const closed = t.status === "closed";
  const can = !readOnly && !closed;
  const set = (patch: Parameters<typeof update.mutate>[0]) => update.mutate(patch);

  return (
    <div className="border-2 border-border bg-card">
      <div className="border-b-2 border-border p-4">
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.1em] text-primary">
          <span>{t.ref}</span>
          <span className="text-foreground/50">· {CHANNEL_LABEL[t.channel]} · opened {format(new Date(t.created_at), "d MMM yyyy, h:mm a")}</span>
          <button type="button" onClick={onClose} className="ml-auto text-foreground/50 underline lg:hidden">Back</button>
        </div>
        <h2 className="mt-1.5 text-[19px] font-bold leading-tight">{t.subject}</h2>
        <div className="mt-1 text-[12px] text-foreground/60">
          {KIND_LABEL[t.requester_kind]}: <b className="text-foreground">{t.requester_name ?? "Unknown"}</b>
          {t.client_id && t.client_name && <> · participant <Link className="underline" to="/client-management">{t.client_name}</Link></>}
          {t.employee_id && <> · <Link className="underline" to={`/hr/employees/${t.employee_id}`}>employee record</Link></>}
          {!t.has_login && <> · <span className="text-destructive">no login — replies won’t reach them in an app</span></>}
        </div>
        <div className="mt-1 text-[12px] text-foreground/60">{responseLine(t)}</div>
        <div className="mt-3">
          <HelpdeskLayaPanel ticket={t} canAct={can} apply={(patch) => update.mutateAsync(patch)} />
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Field label="Status">
            <Select value={t.status} disabled={!can || update.isPending} onValueChange={(v) => set({ ticketId: t.id, status: v })}>
              <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(STATUS_LABEL) as HelpdeskStatus[]).map((s) => <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Priority">
            <Select value={t.priority} disabled={!can || update.isPending} onValueChange={(v) => set({ ticketId: t.id, priority: v })}>
              <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(PRIORITY_LABEL) as HelpdeskPriority[]).map((p) => <SelectItem key={p} value={p}>{PRIORITY_LABEL[p]}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Category">
            <Select value={t.category} disabled={!can || update.isPending} onValueChange={(v) => set({ ticketId: t.id, category: v })}>
              <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(CATEGORY_LABEL) as HelpdeskCategory[]).map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Assigned to">
            <Select
              value={t.assigned_to ?? "__none__"} disabled={!can || update.isPending || agents.isLoading || !!agents.error}
              onValueChange={(v) => set(v === "__none__" ? { ticketId: t.id, unassign: true } : { ticketId: t.id, assignedTo: v })}
            >
              <SelectTrigger aria-label="Assigned to"><SelectValue placeholder={agents.error ? "Couldn’t load team" : "Unassigned"} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Unassigned</SelectItem>
                {(agents.data ?? []).map((a) => <SelectItem key={a.user_id} value={a.user_id}>{a.name}</SelectItem>)}
                {t.assigned_to && !(agents.data ?? []).some((a) => a.user_id === t.assigned_to) && <SelectItem value={t.assigned_to}>{t.assignee_name ?? "Former team member"}</SelectItem>}
              </SelectContent>
            </Select>
          </Field>
        </div>
      </div>

      <div className="max-h-[48vh] space-y-3 overflow-y-auto p-4">
        {t.description && (
          <Bubble kind="requester" name={t.requester_name} at={t.created_at} internal={false} body={t.description} />
        )}
        {(t.messages ?? []).map((m) => (
          m.author_kind === "system"
            ? <p key={m.id} className="text-center text-[11px] text-foreground/50">{m.body} · {m.author_name ?? "System"} · {format(new Date(m.created_at), "d MMM, h:mm a")}</p>
            : <Bubble key={m.id} kind={m.author_kind} name={m.author_name} at={m.created_at} internal={m.is_internal} body={m.body} />
        ))}
        {!t.description && (t.messages ?? []).length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
      </div>

      {can ? (
        <div className="space-y-2 border-t-2 border-border p-4">
          <Textarea
            value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={5000}
            placeholder={internal ? "Internal note — only your team sees this" : t.has_login ? `Reply to ${t.requester_name ?? "the requester"}` : "Reply (they have no login — record what you told them)"}
            aria-label="Reply"
            className={cn(internal && "border-primary bg-primary/5")}
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-[12px]"><Switch checked={internal} onCheckedChange={setInternal} aria-label="Internal note" /> Internal note</label>
            <div className="ml-auto flex flex-wrap gap-2">
              {isActive(t.status) && (
                <Button variant="outline" disabled={update.isPending} onClick={() => set({ ticketId: t.id, status: "resolved" })}>Mark resolved</Button>
              )}
              <Button
                disabled={!body.trim() || post.isPending}
                onClick={() => post.mutate({ ticketId: t.id, body: body.trim(), internal }, { onSuccess: () => setBody("") })}
              >{post.isPending ? "Sending…" : internal ? "Add note" : "Send reply"}</Button>
            </div>
          </div>
        </div>
      ) : closed ? (
        <p className="border-t-2 border-border p-4 text-[12px] text-foreground/60">Closed {t.closed_at ? format(new Date(t.closed_at), "d MMM yyyy") : ""} — the record is kept as it stands.</p>
      ) : null}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1"><div className="text-[10px] uppercase tracking-[0.1em] text-foreground/50">{label}</div>{children}</div>;
}

function Bubble({ kind, name, at, internal, body }: { kind: "staff" | "requester"; name: string | null; at: string; internal: boolean; body: string }) {
  return (
    <div className={cn("max-w-[92%] border-2 p-3", kind === "staff" ? "ml-auto border-border bg-background" : "border-border bg-sidebar-active",
      internal && "border-dashed border-primary bg-primary/5")}>
      <div className="flex items-center gap-2 text-[11px] text-foreground/60">
        <b className="text-foreground">{name ?? (kind === "staff" ? "Staff" : "Requester")}</b>
        {internal && <Tag tone="outline">Internal</Tag>}
        <span className="ml-auto">{format(new Date(at), "d MMM, h:mm a")}</span>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-[13px] leading-[1.55]">{body}</p>
    </div>
  );
}

function LogDialog({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState<"worker" | "participant" | "family" | "staff">("participant");
  const [q, setQ] = useState("");
  const [who, setWho] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<HelpdeskCategory>("general");
  const [priority, setPriority] = useState<HelpdeskPriority>("medium");
  const [channel, setChannel] = useState("phone");
  const people = useHelpdeskRequesters(kind, q, true);
  const log = useLogTicket(onClose);
  const ready = subject.trim().length >= 3 && (kind === "staff" || !!who);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Log a request</DialogTitle>
          <DialogDescription>For a call, email or conversation. If the person has a login, they can follow the request and your replies in their app.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label>Who is it for?</Label>
              <Select value={kind} onValueChange={(v) => { setKind(v as typeof kind); setWho(null); setQ(""); }}>
                <SelectTrigger aria-label="Requester type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="participant">Participant / client</SelectItem>
                  <SelectItem value="family">Family member</SelectItem>
                  <SelectItem value="worker">Worker</SelectItem>
                  <SelectItem value="staff">Internal (staff)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>How did it come in?</Label>
              <Select value={channel} onValueChange={setChannel}>
                <SelectTrigger aria-label="Channel"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="phone">Phone</SelectItem>
                  <SelectItem value="email">Email</SelectItem>
                  <SelectItem value="in_person">In person</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {kind !== "staff" && (
            <div className="space-y-1">
              <Label htmlFor="hd-who">Find the person</Label>
              <Input id="hd-who" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a name" />
              <div className="max-h-40 overflow-y-auto border-2 border-border">
                {people.isLoading ? <p className="p-2 text-xs text-muted-foreground">Loading…</p>
                  : people.error ? <p className="p-2 text-xs text-destructive">Couldn’t load people: {(people.error as Error).message}</p>
                  : (people.data ?? []).length === 0 ? <p className="p-2 text-xs text-muted-foreground">No one matches.</p>
                  : (people.data ?? []).map((p) => (
                    <button key={p.id} type="button" onClick={() => setWho(p.id)}
                      className={cn("flex w-full items-center justify-between px-2 py-1.5 text-left text-[13px] hover:bg-sidebar-active", who === p.id && "bg-primary/10 font-bold")}>
                      <span>{p.name}{p.client_name ? ` (for ${p.client_name})` : ""}</span>
                      <span className="text-[11px] text-foreground/50">{p.has_login ? "has a login" : "no login"}</span>
                    </button>
                  ))}
              </div>
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="hd-subject">Subject</Label>
            <Input id="hd-subject" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="hd-desc">Details</Label>
            <Textarea id="hd-desc" rows={4} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Select value={category} onValueChange={(v) => setCategory(v as HelpdeskCategory)}>
              <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(CATEGORY_LABEL) as HelpdeskCategory[]).map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={priority} onValueChange={(v) => setPriority(v as HelpdeskPriority)}>
              <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(PRIORITY_LABEL) as HelpdeskPriority[]).map((p) => <SelectItem key={p} value={p}>{PRIORITY_LABEL[p]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || log.isPending} onClick={() => log.mutate({
            subject: subject.trim(), description: description.trim(), category, priority, kind, channel,
            employeeId: kind === "worker" ? who : null, clientId: kind === "participant" ? who : null, familyUserId: kind === "family" ? who : null,
          })}>{log.isPending ? "Logging…" : "Log request"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
