// Worker design → Messages: conversations with the care team (name, role, last message, unread),
// and the secure thread view. "Message the office" starts a conversation with the managers.
import { useEffect, useRef, useState } from "react";
import { format, isToday } from "date-fns";
import { Loader2 } from "lucide-react";
import { useSendMessage, useThreadMessages } from "@/hooks/use-worker-mobile";
import { useThreadsDetail } from "@/hooks/use-worker-profile";
import { LoadError } from "@/components/mobile/ds";
import { Tabs } from "@/components/mobile/kit";
import { KnowledgePanel, TeamChatPanel } from "./TeamChatPanel";

type Section = "inbox" | "chat" | "kb";
const SECTIONS = [["inbox", "Care team"], ["chat", "Team chat"], ["kb", "Knowledge"]] as const;

const rowStyle: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, width: "100%", padding: "14px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)" };
const backBtn: React.CSSProperties = { background: "none", border: 0, cursor: "pointer", color: "var(--color-text)", width: 36, height: 36, display: "inline-flex", alignItems: "center", justifyContent: "center", padding: 0 };
const when = (iso: string) => { const d = new Date(iso); return isToday(d) ? format(d, "h:mm a") : format(d, "d MMM"); };

export default function Messages() {
  const [section, setSection] = useState<Section>("inbox");
  if (section !== "inbox") {
    return (
      <div data-screen-label={section === "chat" ? "Team chat" : "Knowledge"} style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 28, fontWeight: 700 }}>Messages</div>
        <div style={{ marginTop: 10 }}><Tabs<Section> tabs={SECTIONS} value={section} onChange={setSection} /></div>
        {section === "chat" ? <TeamChatPanel /> : <KnowledgePanel />}
      </div>
    );
  }
  return <Inbox section={section} setSection={setSection} />;
}

function Inbox({ section, setSection }: { section: Section; setSection: (s: Section) => void }) {
  const threads = useThreadsDetail();
  const [open, setOpen] = useState<string | "new" | null>(null);
  const noAccount = (threads.error as Error | null)?.message === "no_account";
  const active = threads.data?.find((t) => t.id === open);

  if (open) {
    return <Thread threadId={open === "new" ? null : open} name={active?.name ?? "The office"} role={active?.role ?? "Managers"} onBack={() => setOpen(null)} onCreated={setOpen} />;
  }
  return (
    <div data-screen-label="Messages" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 28, fontWeight: 700 }}>Messages</div>
      <div style={{ marginTop: 10 }}><Tabs<Section> tabs={SECTIONS} value={section} onChange={setSection} /></div>
      <div style={{ fontSize: 13, color: "var(--color-neutral-700)" }}>Secure — your care team can reach you here.</div>
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 14 }}>
        {threads.isLoading && <div style={{ display: "flex", justifyContent: "center", padding: 24 }}><Loader2 className="h-6 w-6 animate-spin" /></div>}
        {noAccount && <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "14px 0", lineHeight: 1.5 }}>Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office.</div>}
        {threads.isError && !noAccount && <LoadError what="your messages" onRetry={() => threads.refetch()} busy={threads.isFetching} />}
        {!threads.isLoading && !threads.isError && (threads.data ?? []).length === 0 && <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "14px 0" }}>No messages yet.</div>}
        {(threads.data ?? []).map((t) => (
          <button key={t.id} type="button" onClick={() => setOpen(t.id)} style={rowStyle}>
            <div style={{ textAlign: "left", minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{t.name}</div>
              {t.role && <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{t.role}</div>}
              <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.last_message ?? "—"}</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, flex: "0 0 auto" }}>
              <span style={{ fontSize: 11, color: "var(--color-neutral-500)" }}>{when(t.last_at)}</span>
              {t.unread > 0 && <span style={{ background: "var(--color-accent)", color: "#fff", fontSize: 11, fontWeight: 700, minWidth: 20, height: 20, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>{t.unread}</span>}
            </div>
          </button>
        ))}
      </div>
      {!noAccount && !threads.isLoading && <button type="button" className="btn btn-ghost" onClick={() => setOpen("new")} style={{ minHeight: 44, marginTop: 8, alignSelf: "flex-start" }}>+ Message the office</button>}
    </div>
  );
}

function Thread({ threadId, name, role, onBack, onCreated }: { threadId: string | null; name: string; role: string; onBack: () => void; onCreated: (id: string) => void }) {
  const msgs = useThreadMessages(threadId);
  const send = useSendMessage();
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs.data]);

  const sendMsg = () => {
    const text = draft.trim();
    if (!text || send.isPending) return;
    send.mutate({ threadId, body: text }, { onSuccess: (id) => { setDraft(""); if (!threadId) onCreated(id); } });
  };

  return (
    <div data-screen-label="Messages" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, borderBottom: "2px solid var(--color-divider)", paddingBottom: 10 }}>
        <button type="button" aria-label="Back" onClick={onBack} style={backBtn}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></svg></button>
        <div><div style={{ fontSize: 14, fontWeight: 700 }}>{name}</div><div style={{ fontSize: 11, color: "var(--color-neutral-600)" }}>{role} · Secure</div></div>
      </div>
      <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column", gap: 10, padding: "14px 0" }}>
        {!threadId && <div style={{ fontSize: 13, color: "var(--color-neutral-600)" }}>Your message goes to your organisation’s managers.</div>}
        {msgs.isError && <LoadError what="this conversation" onRetry={() => msgs.refetch()} busy={msgs.isFetching} />}
        {(msgs.data ?? []).map((m) => (
          <div key={m.id} style={{ alignSelf: m.mine ? "flex-end" : "flex-start", maxWidth: "82%", display: "flex", flexDirection: "column", alignItems: m.mine ? "flex-end" : "flex-start" }}>
            <div style={{ padding: "10px 12px", fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-line", background: m.mine ? "var(--color-accent-100)" : "var(--color-neutral-200)", color: m.mine ? "var(--color-accent-900)" : "var(--color-text)", border: `1px solid ${m.mine ? "var(--color-accent-300)" : "var(--color-neutral-300)"}` }}>{m.body ?? "(message unavailable)"}</div>
            <div style={{ fontSize: 10, color: "var(--color-neutral-500)", marginTop: 3 }}>{m.mine ? "You" : m.sender_name.split(" ")[0]} · {when(m.created_at)}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div style={{ display: "flex", gap: 8, borderTop: "2px solid var(--color-divider)", paddingTop: 10 }}>
        <input className="input" aria-label="Message" placeholder={`Message ${name.split(/[ ,]/)[0]}…`} value={draft} maxLength={4000}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") sendMsg(); }} style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" disabled={!draft.trim() || send.isPending} onClick={sendMsg} style={{ minHeight: 44, minWidth: 64 }}>Send</button>
      </div>
    </div>
  );
}
