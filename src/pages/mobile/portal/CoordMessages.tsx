// Worker design → "Coordinator messages": live threads with workers, participants and family; tap one
// to read and reply.
import { useState } from "react";
import { useCoordThread, useCoordThreads, usePortalAction } from "@/hooks/use-mobile-portal";
import { clock12 } from "@/lib/worker-shift";
import { dayLabel } from "@/lib/mobile-portal";
import { LoadFail, Spinner, Thread, h1, muted } from "./ui";

// "8:44 AM" today, otherwise the day ("Yesterday", "Fri 8 Aug").
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const threadTime = (at: string) => { const day = localDay(new Date(at)); const today = localDay(new Date()); return day === today ? clock12(at) : dayLabel(day, today); };

export default function CoordMessages() {
  const q = useCoordThreads();
  const [open, setOpen] = useState<string | null>(null);
  const thread = useCoordThread(open);
  const send = usePortalAction<{ _body: string; _thread_id: string }>("mportal_send_message", { keys: ["mc-thread", "mc-threads"] });
  const sel = q.data?.find((t) => t.id === open);

  if (open && sel) {
    return (
      <div data-screen-label="Coordinator thread" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(null)} style={{ minHeight: 40, alignSelf: "flex-start" }}>← Messages</button>
        <div style={{ ...h1, fontSize: 24 }}>{sel.name}</div>
        {thread.isLoading && <Spinner />}
        {thread.data && (
          <Thread messages={thread.data.messages} sending={send.isPending} onSend={(t) => send.mutate({ _body: t, _thread_id: open })}
            placeholder={`Message ${sel.name.split(" ")[0]}…`} header={<span style={{ letterSpacing: ".12em", textTransform: "uppercase" }}>{sel.role}</span>} />
        )}
      </div>
    );
  }
  return (
    <div data-screen-label="Coordinator messages">
      <div style={h1}>Messages</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="messages" retry={() => q.refetch()} />}
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 14 }}>
        {q.data?.length === 0 && <div style={{ ...muted, paddingTop: 12 }}>No conversations yet.</div>}
        {q.data?.map((t) => (
          <button key={t.id} type="button" onClick={() => setOpen(t.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, padding: "14px 0", width: "100%", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", textAlign: "left", fontFamily: "var(--font-body)", color: "var(--color-text)" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{t.name}{t.unread > 0 && <span className="tag tag-accent" style={{ marginLeft: 8 }}>{t.unread} new</span>}</div>
              <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{t.role}</div>
              <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 }}>{t.last ?? "No messages yet"}</div>
            </div>
            <span style={{ fontSize: 11, color: "var(--color-neutral-500)", flex: "0 0 auto" }}>{threadTime(t.at)}</span>
          </button>
        ))}
      </div>
      <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 10 }}>Live threads — replies from workers, participants and family land here.</div>
    </div>
  );
}
