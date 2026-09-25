// Worker design → Messages: conversations with the office, and a chat view.
import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { ArrowLeft, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useSendMessage, useThreadMessages, useThreads } from "@/hooks/use-worker-mobile";

export default function Messages() {
  const threads = useThreads();
  const [open, setOpen] = useState<string | "new" | null>(null);
  const noAccount = (threads.error as Error | null)?.message === "no_account";

  if (open) return <Chat threadId={open === "new" ? null : open} title={threads.data?.find((t) => t.id === open)?.title ?? "Message the office"} onBack={() => setOpen(null)} onCreated={(id) => setOpen(id)} />;

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Messages</h1>
        {!noAccount && <Button size="sm" onClick={() => setOpen("new")}>New message</Button>}
      </header>
      {threads.isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        : noAccount ? <p className="text-sm text-muted-foreground">Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office.</p>
        : (threads.data ?? []).length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No messages yet. Use “New message” to reach your managers.</p>
        : (
          <div className="divide-y border-2 border-border">
            {(threads.data ?? []).map((t) => (
              <button key={t.id} type="button" onClick={() => setOpen(t.id)} className="flex w-full items-start justify-between gap-3 px-3 py-3 text-left">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{t.title}</div>
                  <div className="truncate text-sm text-muted-foreground">{t.last_message ?? "—"}</div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[11px] text-muted-foreground">{format(new Date(t.last_at), "d MMM")}</div>
                  {t.unread > 0 && <span className="mt-1 inline-block min-w-5 bg-primary px-1.5 text-center text-[11px] font-bold text-primary-foreground">{t.unread}</span>}
                </div>
              </button>
            ))}
          </div>
        )}
    </div>
  );
}

function Chat({ threadId, title, onBack, onCreated }: { threadId: string | null; title: string; onBack: () => void; onCreated: (id: string) => void }) {
  const msgs = useThreadMessages(threadId);
  const send = useSendMessage();
  const [body, setBody] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs.data]);

  const submit = () => {
    const text = body.trim();
    if (!text) return;
    send.mutate({ threadId, body: text }, { onSuccess: (id) => { setBody(""); if (!threadId) onCreated(id); } });
  };

  return (
    <div className="flex h-[calc(100dvh-5rem)] flex-col max-w-md mx-auto w-full">
      <header className="flex items-center gap-2 border-b-2 border-border p-3">
        <button type="button" aria-label="Back" onClick={onBack}><ArrowLeft className="h-5 w-5" /></button>
        <div className="truncate font-semibold">{title}</div>
      </header>
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {!threadId && <p className="text-sm text-muted-foreground">Your message goes to your organisation’s managers.</p>}
        {(msgs.data ?? []).map((m) => (
          <div key={m.id} className={cn("max-w-[80%] px-3 py-2 text-sm", m.mine ? "ml-auto bg-foreground text-background" : "bg-muted")}>
            {!m.mine && <div className="text-[10px] font-bold uppercase tracking-wide opacity-70">{m.sender_name}</div>}
            <div className="whitespace-pre-line">{m.body ?? "(message unavailable)"}</div>
            <div className="mt-0.5 text-[10px] opacity-60">{format(new Date(m.created_at), "d MMM, h:mm a")}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="flex gap-2 border-t-2 border-border p-2">
        <Textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a message" className="min-h-0" maxLength={4000} />
        <Button aria-label="Send" disabled={!body.trim() || send.isPending} onClick={submit}><Send className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}
