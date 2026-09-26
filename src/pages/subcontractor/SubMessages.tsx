import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tag } from "@/components/workspace/primitives";
import {
  messageWhen, threadFrom, useSendSubMessage, useSubThreadMessages, useSubThreads, type SubThread,
} from "@/hooks/use-subcontractor-workspace";
import { cn } from "@/lib/utils";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

// Messages: the subcontractor's conversations with its workers and clients (its own tenant) and
// with PRTCAS operations (held in the PRTCAS tenant, answered from PRTCAS's messaging centre).
export default function SubMessages() {
  const threads = useSubThreads();
  const rows = threads.data ?? [];
  // null = closed; "new" = a new conversation with PRTCAS; otherwise the thread being read.
  const [open, setOpen] = useState<SubThread | "new" | null>(null);
  const hasPrtcas = rows.some((t) => t.from_kind === "prtcas");

  return (
    <SubcontractorShell
      title="Messages"
      description="PRTCAS, your clients and your workers — all in one thread list."
      actions={!hasPrtcas && !threads.isLoading ? <Button variant="outline" className="min-h-[42px]" onClick={() => setOpen("new")}>Message PRTCAS</Button> : undefined}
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

      {open && <ThreadDialog thread={open === "new" ? null : open} onClose={() => setOpen(null)} />}
    </SubcontractorShell>
  );
}

function ThreadDialog({ thread, onClose }: { thread: SubThread | null; onClose: () => void }) {
  const messages = useSubThreadMessages(thread?.id ?? null);
  const send = useSendSubMessage();
  const [body, setBody] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages.data]);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{thread ? threadFrom(thread) : "PRTCAS operations"}</DialogTitle>
          {!thread && <DialogDescription>Starts a conversation with the PRTCAS operations team.</DialogDescription>}
        </DialogHeader>
        {thread && (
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
        )}
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} placeholder="Write a reply" aria-label="Message" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button
            disabled={!body.trim() || send.isPending}
            onClick={() => send.mutate({ threadId: thread?.id ?? null, body: body.trim() }, { onSuccess: () => { setBody(""); if (!thread) onClose(); } })}
          >
            {send.isPending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
