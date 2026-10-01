// Worker portal → Support: raise a request with the helpdesk and follow the replies. Goes through the
// helpdesk RPCs (helpdesk_raise / helpdesk_my_tickets / helpdesk_reply). The previous version wrote
// worker_support_tickets directly without an employee id, which RLS refused for every real worker,
// and promised "admin has been notified" when nothing notified anyone.
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Ticket, Plus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { QueryError } from "@/components/QueryError";
import { Tag } from "@/components/workspace/primitives";
import { useMyTickets, useRaiseTicket, useReplyTicket } from "@/hooks/use-helpdesk";
import {
  CATEGORY_LABEL, PRIORITY_LABEL, REQUESTER_CATEGORIES, REQUESTER_STATUS_LABEL,
  type HelpdeskCategory, type HelpdeskPriority, type HelpdeskTicket,
} from "@/lib/helpdesk";

interface Props {
  /** Kept for the WorkerPortal call site; the server works out who the worker is. */
  tenantId?: string | null;
  userId?: string;
  employeeId?: string;
  onMessageManager?: () => void;
}

export default function WorkerSupportTickets({ onMessageManager }: Props) {
  const mine = useMyTickets();
  const [showForm, setShowForm] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<{ subject: string; description: string; category: HelpdeskCategory; priority: HelpdeskPriority }>({
    subject: "", description: "", category: "general", priority: "medium",
  });
  const raise = useRaiseTicket(() => { setForm({ subject: "", description: "", category: "general", priority: "medium" }); setShowForm(false); });

  if (mine.isLoading) return <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>;
  if (mine.error || !mine.data) return <QueryError what="your support requests" error={mine.error} onRetry={() => mine.refetch()} />;
  const data = mine.data;

  // No Helpdesk and no way to raise (shouldn't happen for a worker, but never show a dead form).
  if (!data.can_raise) {
    return (
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Ticket className="h-5 w-5" /> Support</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>Support requests can't be raised from your account here.</p>
          {onMessageManager && <Button variant="outline" onClick={onMessageManager}>Open messages</Button>}
          {data.tickets.length > 0 && <TicketList tickets={data.tickets} openId={openId} onOpen={setOpenId} canReply={false} />}
        </CardContent>
      </Card>
    );
  }
  const toManagers = data.route === "managers";
  const noContacts = toManagers && (data.support_contacts ?? 0) === 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 font-semibold"><Ticket className="h-5 w-5" /> Support requests</h3>
        {!noContacts && (
          <Button size="sm" onClick={() => setShowForm((s) => !s)}><Plus className="mr-1 h-3.5 w-3.5" /> New request</Button>
        )}
      </div>
      {noContacts && (
        <p role="alert" className="border-2 border-destructive/40 bg-destructive/5 p-3 text-sm">
          Your organisation has no admin or manager set up to receive support requests, so a request would reach no one. Contact your organisation directly.
        </p>
      )}

      {showForm && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Ask for help</CardTitle>
            <CardDescription>
              {toManagers
                ? `Your organisation doesn't use the Helpdesk, so this goes to its admins and managers (${data.support_contacts}) as a notification. They reply here.`
                : "It goes to your organisation's helpdesk; managers are notified and reply here."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <Label className="text-xs" htmlFor="wst-subject">Subject *</Label>
              <Input id="wst-subject" value={form.subject} maxLength={200} onChange={(e) => setForm((p) => ({ ...p, subject: e.target.value }))} placeholder="Brief summary" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Category</Label>
                <Select value={form.category} onValueChange={(v) => setForm((p) => ({ ...p, category: v as HelpdeskCategory }))}>
                  <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
                  <SelectContent>{REQUESTER_CATEGORIES.worker.map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">How urgent?</Label>
                <Select value={form.priority} onValueChange={(v) => setForm((p) => ({ ...p, priority: v as HelpdeskPriority }))}>
                  <SelectTrigger aria-label="Priority"><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(PRIORITY_LABEL) as HelpdeskPriority[]).map((p) => <SelectItem key={p} value={p}>{PRIORITY_LABEL[p]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label className="text-xs" htmlFor="wst-desc">Details</Label>
              <Textarea id="wst-desc" rows={4} maxLength={5000} value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} />
            </div>
            <p className="text-[11px] text-muted-foreground">For an incident or a safety concern, use incident reporting instead — this is for questions and problems.</p>
            <div className="flex gap-2">
              <Button onClick={() => raise.mutate(form)} disabled={form.subject.trim().length < 3 || raise.isPending}>
                {raise.isPending ? "Sending…" : "Send request"}
              </Button>
              <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {data.tickets.length === 0
        ? <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">You haven’t raised any support requests.</p>
        : <TicketList tickets={data.tickets} openId={openId} onOpen={setOpenId} canReply />}
    </div>
  );
}

function TicketList({ tickets, openId, onOpen, canReply }: { tickets: HelpdeskTicket[]; openId: string | null; onOpen: (id: string | null) => void; canReply: boolean }) {
  return (
    <div className="divide-y border-2 border-border bg-card">
      {tickets.map((t) => (
        <div key={t.id}>
          <button type="button" onClick={() => onOpen(openId === t.id ? null : t.id)} className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left hover:bg-sidebar-active">
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{t.ref} · {CATEGORY_LABEL[t.category]}</div>
              <div className="truncate text-sm font-semibold">{t.subject}</div>
              <div className="text-[11px] text-muted-foreground">Raised {format(parseISO(t.created_at), "d MMM, h:mm a")}</div>
            </div>
            <Tag tone={t.status === "waiting" ? "accent" : t.status === "resolved" || t.status === "closed" ? "neutral" : "outline"}>{REQUESTER_STATUS_LABEL[t.status]}</Tag>
          </button>
          {openId === t.id && <Conversation ticket={t} canReply={canReply} />}
        </div>
      ))}
    </div>
  );
}

function Conversation({ ticket, canReply }: { ticket: HelpdeskTicket; canReply: boolean }) {
  const reply = useReplyTicket();
  const [body, setBody] = useState("");
  const messages = (ticket.messages ?? []).filter((m) => m.author_kind !== "system");
  return (
    <div className="space-y-2 border-t border-border bg-background px-3 py-3">
      {ticket.description && <p className="whitespace-pre-wrap text-[13px]">{ticket.description}</p>}
      {messages.map((m) => (
        <div key={m.id} className={m.mine ? "ml-6 border-l-2 border-border pl-2" : "mr-6 border-l-2 border-primary pl-2"}>
          <div className="text-[11px] text-muted-foreground">{m.mine ? "You" : m.author_name ?? "Your manager"} · {format(parseISO(m.created_at), "d MMM, h:mm a")}</div>
          <p className="whitespace-pre-wrap text-[13px]">{m.body}</p>
        </div>
      ))}
      {messages.length === 0 && <p className="text-[12px] text-muted-foreground">No reply yet.</p>}
      {canReply && ticket.status !== "closed" && (
        <div className="flex gap-2 pt-1">
          <Textarea rows={2} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a reply" aria-label="Reply" />
          <Button disabled={!body.trim() || reply.isPending} onClick={() => reply.mutate({ ticketId: ticket.id, body: body.trim() }, { onSuccess: () => setBody("") })}>Send</Button>
        </div>
      )}
    </div>
  );
}
