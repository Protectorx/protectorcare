import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import {
  messageWhen, threadFrom, useSendSubMessage, useStartClientThread, useStartWorkerThread, useSubPortalUsers, useSubThreadMessages, useSubThreads, useSubWorkers, type SubThread,
} from "@/hooks/use-subcontractor-workspace";
import { cn } from "@/lib/utils";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

// Messages: the subcontractor's conversations with its workers and clients (its own tenant) and
// with PRTCAS operations (held in the PRTCAS tenant, answered from PRTCAS's messaging centre).
export default function SubMessages() {
  const threads = useSubThreads();
  const rows = threads.data ?? [];
  // null = closed; "new" = a new conversation; otherwise the thread being read.
  const [open, setOpen] = useState<SubThread | "new" | null>(null);
  const prtcas = rows.find((t) => t.from_kind === "prtcas") ?? null;

  return (
    <SubcontractorShell
      title="Messages"
      description="PRTCAS, your clients and your workers — all in one thread list."
      actions={!threads.isLoading ? <Button variant="outline" className="min-h-[42px]" onClick={() => setOpen("new")}>New message</Button> : undefined}
    >
      <SectionState
        loading={threads.isLoading}
        error={threads.error}
        empty={rows.length === 0 ? "No conversations yet. Your workers can message you from the worker app." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>From</TableHead>
              <TableHead>Message</TableHead>
              <TableHead>When</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((t) => (
              <TableRow key={t.id}>
                <TableCell className="text-[13px] font-semibold whitespace-nowrap">
                  {threadFrom(t)}
                  {t.unread > 0 && <Tag tone="accent" className="ml-2">{t.unread} new</Tag>}
                </TableCell>
                <TableCell className={cn("text-[13px] max-w-[60ch]", t.unread > 0 && "font-semibold")}>{t.last_message ?? "—"}</TableCell>
                <TableCell className="text-[13px] whitespace-nowrap">{messageWhen(t.last_at)}</TableCell>
                <TableCell className="text-right">
                  <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => setOpen(t)}>
                    {t.awaiting_reply ? "Reply" : "Open"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionState>

      {open === "new" && <NewMessageDialog prtcas={prtcas} onOpenThread={(t) => setOpen(t)} onClose={() => setOpen(null)} />}
      {open && open !== "new" && <ThreadDialog thread={open} onClose={() => setOpen(null)} />}
    </SubcontractorShell>
  );
}

function ThreadDialog({ thread, onClose }: { thread: SubThread; onClose: () => void }) {
  const messages = useSubThreadMessages(thread.id);
  const send = useSendSubMessage();
  const [body, setBody] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages.data]);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{threadFrom(thread)}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-2 overflow-y-auto border-2 border-border p-3">
          {(messages.data ?? []).map((m) => (
            <div key={m.id} className={cn("max-w-[85%] px-3 py-2 text-[13px]", m.mine ? "ml-auto bg-primary/10" : "bg-muted")}>
              <div className="text-[11px] font-semibold text-muted-foreground">{m.mine ? "You" : m.sender_name} · {messageWhen(m.created_at)}</div>
              <div className="whitespace-pre-wrap">{m.body ?? "—"}</div>
            </div>
          ))}
          {messages.isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
          <div ref={endRef} />
        </div>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} placeholder="Write a reply" aria-label="Message" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button
            disabled={!body.trim() || send.isPending}
            onClick={() => send.mutate({ threadId: thread.id, body: body.trim() }, { onSuccess: () => setBody("") })}
          >
            {send.isPending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const PRTCAS = "prtcas";

// A new conversation: with PRTCAS operations (an existing one is reopened), one of your workers
// who has signed in to the worker app, or one of your clients who has a portal login.
const CLIENT = "client:";
function NewMessageDialog({ prtcas, onOpenThread, onClose }: { prtcas: SubThread | null; onOpenThread: (t: SubThread) => void; onClose: () => void }) {
  const { user } = useAuth();
  const workers = useSubWorkers();
  const startWorker = useStartWorkerThread();
  const startClient = useStartClientThread();
  const portalUsers = useSubPortalUsers();
  const sendPrtcas = useSendSubMessage();
  const [to, setTo] = useState(PRTCAS);
  const [body, setBody] = useState("");
  const reachable = (workers.data ?? []).filter((w) => w.user_id && w.user_id !== user?.id);
  const clients = (portalUsers.data ?? []).filter((u) => u.kind === "client" && (u.status === "active" || u.status === "invited"));
  const pending = startWorker.isPending || startClient.isPending || sendPrtcas.isPending;

  const send = () => {
    const text = body.trim();
    if (to === PRTCAS) sendPrtcas.mutate({ threadId: prtcas?.id ?? null, body: text }, { onSuccess: onClose });
    else if (to.startsWith(CLIENT)) startClient.mutate({ mirrorClientId: to.slice(CLIENT.length), body: text }, { onSuccess: onClose });
    else startWorker.mutate({ employeeId: to, body: text }, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Workers read and reply in the worker app, clients in their portal; PRTCAS operations reply from their messaging centre.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label>To</Label>
          <Select value={to} onValueChange={setTo}>
            <SelectTrigger aria-label="To"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={PRTCAS}>PRTCAS operations</SelectItem>
              {clients.map((c) => <SelectItem key={c.client_id} value={`${CLIENT}${c.client_id}`}>{c.client_name} (client)</SelectItem>)}
              {reachable.map((w) => <SelectItem key={w.id} value={w.id}>{w.full_name} (worker)</SelectItem>)}
            </SelectContent>
          </Select>
          {portalUsers.isError && <p className="text-xs text-destructive">Couldn’t load your clients’ portal logins — only PRTCAS and workers are listed.</p>}
          {!portalUsers.isLoading && !portalUsers.isError && clients.length === 0 && (
            <p className="text-xs text-muted-foreground">None of your clients has a portal login yet, so they can’t be messaged here.</p>
          )}
          {to === PRTCAS && prtcas && (
            <button type="button" className="text-left text-xs underline" onClick={() => onOpenThread(prtcas)}>Open your conversation with PRTCAS</button>
          )}
        </div>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} placeholder="Write a message" aria-label="Message" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!body.trim() || pending} onClick={send}>{pending ? "Sending…" : "Send"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
