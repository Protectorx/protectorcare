// G16 — Worker design → Messages → Team chat and Knowledge: the web Team Chat (channels + direct
// messages with anyone on the team) and the Knowledge Base (published team articles, with
// acknowledgement) on the phone.
import { useEffect, useRef, useState } from "react";
import { format, isToday } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { LoadError } from "@/components/mobile/ds";
import {
  chatProblem, useChatConversation, useChatJoin, useChatOverview, useChatSend, useKbAcknowledge, useKbLibrary, type KbArticle,
} from "@/hooks/use-worker-chat";

const rowStyle: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", padding: "12px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)", textAlign: "left" };
const label: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", marginTop: 16 };
const when = (iso: string) => { const d = new Date(iso); return isToday(d) ? format(d, "h:mm a") : format(d, "d MMM"); };
const Badge = ({ n }: { n: number }) => n > 0
  ? <span style={{ background: "var(--color-accent)", color: "#fff", fontSize: 11, fontWeight: 700, minWidth: 20, height: 20, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>{n}</span>
  : null;
const Spinner = () => <div style={{ display: "flex", justifyContent: "center", padding: 24 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;
const Note = ({ children }: { children: React.ReactNode }) => <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "14px 0", lineHeight: 1.5 }}>{children}</div>;

type Target = { kind: "channel" | "dm"; id: string; name: string };

export function TeamChatPanel() {
  const ov = useChatOverview();
  const join = useChatJoin();
  const [open, setOpen] = useState<Target | null>(null);
  if (open) return <Conversation target={open} onBack={() => setOpen(null)} />;
  const problem = ov.isError ? chatProblem(ov.error) : null;
  return (
    <div>
      {ov.isLoading && <Spinner />}
      {problem && <Note>{problem}</Note>}
      {ov.isError && !problem && <LoadError what="team chat" onRetry={() => ov.refetch()} busy={ov.isFetching} />}
      {ov.data && (
        <>
          <div style={label}>Channels</div>
          {ov.data.channels.length === 0 && <Note>No channels yet.</Note>}
          {ov.data.channels.map((c) => (
            <button key={c.id} type="button" style={rowStyle} disabled={join.isPending}
              onClick={() => {
                if (c.is_member) { setOpen({ kind: "channel", id: c.id, name: `#${c.name}` }); return; }
                join.mutate(c.id, {
                  onSuccess: () => setOpen({ kind: "channel", id: c.id, name: `#${c.name}` }),
                  onError: () => toast.error(`Couldn’t join #${c.name} — try again.`),
                });
              }}>
              <span><span style={{ fontWeight: 700 }}>#{c.name}</span>{c.is_private ? " · private" : ""}{!c.is_member ? <span style={{ color: "var(--color-neutral-600)" }}> · tap to join</span> : null}</span>
              <Badge n={c.unread} />
            </button>
          ))}
          <div style={label}>People</div>
          {ov.data.people.length === 0 && <Note>No one else on the team yet.</Note>}
          {ov.data.people.map((p) => (
            <button key={p.user_id} type="button" style={rowStyle} onClick={() => setOpen({ kind: "dm", id: p.user_id, name: p.name })}>
              <span style={{ fontWeight: 700 }}>{p.name}</span>
              <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>{p.last_at && <span style={{ fontSize: 11, color: "var(--color-neutral-500)" }}>{when(p.last_at)}</span>}<Badge n={p.unread} /></span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

function Conversation({ target, onBack }: { target: Target; onBack: () => void }) {
  const msgs = useChatConversation(target);
  const send = useChatSend();
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView?.({ block: "end" }); }, [msgs.data]);
  const submit = () => {
    const body = draft.trim();
    if (!body || send.isPending) return;
    send.mutate({ kind: target.kind, id: target.id, body }, {
      onSuccess: () => setDraft(""),
      onError: (e) => toast.error(chatProblem(e) ?? "Your message wasn’t sent — try again."),
    });
  };
  return (
    <div data-screen-label="Team chat" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, borderBottom: "2px solid var(--color-divider)", paddingBottom: 10 }}>
        <button type="button" aria-label="Back" onClick={onBack} className="btn btn-ghost" style={{ minHeight: 36 }}>←</button>
        <div style={{ fontSize: 14, fontWeight: 700 }}>{target.name}</div>
      </div>
      <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column", gap: 10, padding: "14px 0", minHeight: 200 }}>
        {msgs.isLoading && <Spinner />}
        {msgs.isError && <LoadError what="these messages" onRetry={() => msgs.refetch()} busy={msgs.isFetching} />}
        {msgs.data && msgs.data.length === 0 && <Note>No messages yet — say hello.</Note>}
        {(msgs.data ?? []).map((m) => (
          <div key={m.id} style={{ alignSelf: m.mine ? "flex-end" : "flex-start", maxWidth: "82%", display: "flex", flexDirection: "column", alignItems: m.mine ? "flex-end" : "flex-start" }}>
            <div style={{ padding: "10px 12px", fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-line", background: m.mine ? "var(--color-accent-100)" : "var(--color-neutral-200)", border: `1px solid ${m.mine ? "var(--color-accent-300)" : "var(--color-neutral-300)"}` }}>{m.body}</div>
            <div style={{ fontSize: 10, color: "var(--color-neutral-500)", marginTop: 3 }}>{m.mine ? "You" : m.author} · {when(m.created_at)}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div style={{ display: "flex", gap: 8, borderTop: "2px solid var(--color-divider)", paddingTop: 10 }}>
        <input className="input" aria-label="Message" placeholder={`Message ${target.name}…`} value={draft} maxLength={4000}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" disabled={!draft.trim() || send.isPending} onClick={submit} style={{ minHeight: 44, minWidth: 64 }}>Send</button>
      </div>
    </div>
  );
}

export function KnowledgePanel() {
  const kb = useKbLibrary();
  const ack = useKbAcknowledge();
  const [open, setOpen] = useState<KbArticle | null>(null);
  const problem = kb.isError ? chatProblem(kb.error) : null;
  if (open) {
    const current = kb.data?.find((a) => a.id === open.id) ?? open;
    return (
      <div data-screen-label="Knowledge article">
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(null)} style={{ minHeight: 36 }}>← Knowledge</button>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, marginTop: 8 }}>{current.title}</div>
        <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>{current.category} · version {current.version}</div>
        <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: "pre-wrap", marginTop: 12 }}>{current.body}</div>
        {current.requires_ack && (current.my_ack_at
          ? <Note>You acknowledged this version on {format(new Date(current.my_ack_at), "d MMM yyyy")}.</Note>
          : <button type="button" className="btn btn-primary" disabled={ack.isPending} style={{ minHeight: 44, marginTop: 16 }}
              onClick={() => ack.mutate(current.id, { onSuccess: () => toast.success("Acknowledged"), onError: () => toast.error("Your acknowledgement wasn’t saved — try again.") })}>
              I’ve read and understood this
            </button>)}
      </div>
    );
  }
  return (
    <div>
      {kb.isLoading && <Spinner />}
      {problem && <Note>{problem}</Note>}
      {kb.isError && !problem && <LoadError what="the knowledge base" onRetry={() => kb.refetch()} busy={kb.isFetching} />}
      {kb.data && kb.data.length === 0 && <Note>No articles published for the team yet.</Note>}
      {(kb.data ?? []).map((a) => (
        <button key={a.id} type="button" style={rowStyle} onClick={() => setOpen(a)}>
          <span><span style={{ fontWeight: 700 }}>{a.title}</span><span style={{ display: "block", fontSize: 12, color: "var(--color-neutral-600)" }}>{a.category}</span></span>
          {a.requires_ack && !a.my_ack_at && <span style={{ fontSize: 11, fontWeight: 700, color: "var(--color-accent)" }}>To acknowledge</span>}
        </button>
      ))}
    </div>
  );
}
