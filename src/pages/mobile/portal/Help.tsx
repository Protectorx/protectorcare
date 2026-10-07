// Participant / family → Get help: ask the provider for help (the app, invoices, supports) and follow
// the replies. The provider answers from its Helpdesk. Not a screen in the Worker design; reached from
// Settings. Server: helpdesk_raise / helpdesk_my_tickets / helpdesk_reply (the viewer is worked out from
// the login, like every mportal_* call).
import { useState } from "react";
import { usePortal } from "@/components/mobile/PortalLayout";
import { useMyTickets, useRaiseTicket, useReplyTicket } from "@/hooks/use-helpdesk";
import { CATEGORY_LABEL, REQUESTER_CATEGORIES, REQUESTER_STATUS_LABEL, type HelpdeskCategory, type HelpdeskTicket } from "@/lib/helpdesk";
import { LoadFail, Spinner, Thread, caps, h1, muted, rowBtn, ruled, smallBtn, sub } from "./ui";

export default function Help() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = useMyTickets();
  const [openId, setOpenId] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const open = (q.data?.tickets ?? []).find((t) => t.id === openId) ?? null;

  if (open) return <Conversation ticket={open} onBack={() => setOpenId(null)} />;

  return (
    <div data-screen-label={family ? "Family help" : "Participant help"}>
      <div style={h1}>Get help</div>
      <div style={sub}>Ask your care team about the app, invoices or your supports. They reply here.</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="your requests" retry={() => q.refetch()} />}
      {q.data && !q.data.enabled && (
        <div style={{ ...muted, marginTop: 16 }}>Your provider doesn’t take help requests in the app. Use Messages to reach your care team.</div>
      )}
      {q.data?.enabled && (
        <>
          {writing ? <NewRequest family={family} onDone={() => setWriting(false)} /> : (
            <button type="button" className="btn btn-primary btn-block" onClick={() => setWriting(true)} style={{ marginTop: 16, minHeight: 48 }}>Ask for help</button>
          )}
          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 4 }}>Your requests</div>
            {q.data.tickets.length === 0 && <div style={muted}>You haven’t asked for help yet.</div>}
            {q.data.tickets.map((t) => (
              <button key={t.id} type="button" style={rowBtn} onClick={() => setOpenId(t.id)}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{t.subject}</span>
                  <span style={{ display: "block", fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{t.ref} · {CATEGORY_LABEL[t.category]}</span>
                </span>
                <span className={t.status === "waiting" ? "tag tag-accent" : "tag tag-neutral"}>{REQUESTER_STATUS_LABEL[t.status]}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function NewRequest({ family, onDone }: { family: boolean; onDone: () => void }) {
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState("");
  const [category, setCategory] = useState<HelpdeskCategory>("general");
  const raise = useRaiseTicket(onDone);
  const cats = REQUESTER_CATEGORIES[family ? "family" : "participant"];
  return (
    <div style={{ ...ruled, display: "flex", flexDirection: "column", gap: 10 }}>
      <label style={caps} htmlFor="mh-subject">What do you need help with?</label>
      <input id="mh-subject" className="input" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="A short subject" />
      <label style={caps} htmlFor="mh-cat">Topic</label>
      <select id="mh-cat" className="input" value={category} onChange={(e) => setCategory(e.target.value as HelpdeskCategory)}>
        {cats.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
      </select>
      <label style={caps} htmlFor="mh-details">Details</label>
      <textarea id="mh-details" className="input" rows={4} maxLength={5000} value={details} onChange={(e) => setDetails(e.target.value)} />
      <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>If someone is hurt or in danger, call 000. To report an incident or make a complaint, contact your provider directly.</div>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn btn-primary" disabled={subject.trim().length < 3 || raise.isPending} style={{ minHeight: 44 }}
          onClick={() => raise.mutate({ subject: subject.trim(), description: details.trim(), category })}>{raise.isPending ? "Sending…" : "Send"}</button>
        <button type="button" style={smallBtn} onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function Conversation({ ticket, onBack }: { ticket: HelpdeskTicket; onBack: () => void }) {
  const reply = useReplyTicket();
  const messages = [
    ...(ticket.description ? [{ id: "d", mine: true, sender: "You", body: ticket.description, at: ticket.created_at }] : []),
    ...(ticket.messages ?? []).filter((m) => m.author_kind !== "system")
      .map((m) => ({ id: m.id, mine: m.mine, sender: m.author_name ?? "Your care team", body: m.body, at: m.created_at })),
  ];
  return (
    <div data-screen-label="Help request" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      <button type="button" style={{ ...smallBtn, alignSelf: "flex-start", marginTop: 0 }} onClick={onBack}>← All requests</button>
      <div style={{ ...h1, fontSize: 22, marginTop: 10 }}>{ticket.subject}</div>
      <div style={sub}>{ticket.ref} · {REQUESTER_STATUS_LABEL[ticket.status]}</div>
      {ticket.status === "closed" ? (
        <div style={{ ...muted, marginTop: 12 }}>This request is closed. Ask for help again if you still need it.</div>
      ) : (
        <Thread
          messages={messages}
          sending={reply.isPending}
          onSend={(t) => reply.mutate({ ticketId: ticket.id, body: t })}
          placeholder="Reply…"
          header={<span style={{ letterSpacing: ".12em", textTransform: "uppercase" }}>Your care team</span>}
        />
      )}
    </div>
  );
}
