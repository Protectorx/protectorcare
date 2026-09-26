// Shared pieces of the participant / family / coordinator screens, as the Worker design draws them.
import { useEffect, useRef, useState } from "react";
import type { ThreadMessage } from "@/hooks/use-mobile-portal";
import { clock12 } from "@/lib/worker-shift";

export const dateKicker: React.CSSProperties = { fontFamily: "var(--font-heading)", fontSize: 12, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" };
export const h1: React.CSSProperties = { fontFamily: "var(--font-heading)", fontSize: 28, fontWeight: 700 };
export const sub: React.CSSProperties = { fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 };
export const caps: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" };
export const ruled: React.CSSProperties = { borderTop: "2px solid var(--color-divider)", marginTop: 20, paddingTop: 12 };
export const rowBtn: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", padding: "12px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)", textAlign: "left" };
export const smallBtn: React.CSSProperties = { marginTop: 8, padding: "8px 12px", minHeight: 40, border: "2px solid var(--color-divider)", background: "var(--color-bg)", fontFamily: "var(--font-body)", fontSize: 12, fontWeight: 600, cursor: "pointer", color: "var(--color-neutral-700)" };
export const xBtn: React.CSSProperties = { background: "none", border: "2px solid var(--color-divider)", cursor: "pointer", color: "var(--color-neutral-600)", width: 30, height: 30, fontSize: 12, padding: 0 };
export const muted: React.CSSProperties = { fontSize: 13, color: "var(--color-neutral-600)", padding: "4px 0 8px" };

export function segStyle(on: boolean): React.CSSProperties {
  const base: React.CSSProperties = { padding: "8px 12px", minHeight: 40, border: "2px solid var(--color-divider)", background: "var(--color-bg)", fontFamily: "var(--font-body)", fontSize: 12, fontWeight: 600, cursor: "pointer", color: "var(--color-text)" };
  return on ? { ...base, background: "var(--color-text)", color: "var(--color-neutral-100)", borderColor: "var(--color-text)" } : base;
}

/** The design's horizontal progress bar. */
export function Bar({ pct, height = 8, accentOver }: { pct: number | null; height?: number; accentOver?: number }) {
  const p = Math.max(0, Math.min(100, pct ?? 0));
  const bg = accentOver != null ? (p > accentOver ? "var(--color-accent)" : "var(--color-text)") : "var(--color-accent)";
  return <div style={{ height, background: "var(--color-neutral-300)", marginTop: 8 }}><div style={{ height: "100%", width: `${p}%`, background: bg }} /></div>;
}

export function Spinner() {
  return <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "18px 0" }}>Loading…</div>;
}

export function LoadFail({ what, retry }: { what: string; retry: () => void }) {
  return (
    <div className="card" style={{ marginTop: 12, padding: 16 }}>
      <div className="card-title">Couldn’t load {what}</div>
      <div className="card-meta" style={{ marginTop: 4 }}>Check your connection and try again.</div>
      <button type="button" className="btn btn-secondary" onClick={retry} style={{ marginTop: 10, minHeight: 44 }}>Try again</button>
    </div>
  );
}

/** The worker's photo (or their initials) beside the visit card title. */
export function Face({ name, url, size = 40 }: { name: string | null; url: string | null; size?: number }) {
  const initials = (name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");
  return url
    ? <img src={url} alt="" style={{ width: size, height: size, objectFit: "cover", flex: "0 0 auto" }} />
    : <span aria-hidden style={{ width: size, height: size, flex: "0 0 auto", display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--color-neutral-300)", fontFamily: "var(--font-heading)", fontWeight: 700, fontSize: 14 }}>{initials || "·"}</span>;
}

/** A chat thread in the design's bubbles, with the send box under it. */
export function Thread({ messages, onSend, placeholder, sending, header }: {
  messages: ThreadMessage[]; onSend: (text: string) => void; placeholder: string; sending?: boolean; header: React.ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [messages.length]);
  const send = () => { const d = draft.trim(); if (!d || sending) return; onSend(d); setDraft(""); };
  return (
    <>
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 14, paddingTop: 10, fontSize: 12, color: "var(--color-neutral-600)", display: "flex", justifyContent: "space-between", gap: 8 }}>
        {header}<span>Secure</span>
      </div>
      <div style={{ flex: 1, overflow: "auto", display: "flex", flexDirection: "column", gap: 10, padding: "14px 0" }}>
        {messages.length === 0 && <div style={{ fontSize: 13, color: "var(--color-neutral-600)" }}>No messages yet.</div>}
        {messages.map((m) => (
          <div key={m.id} style={{ alignSelf: m.mine ? "flex-end" : "flex-start", maxWidth: "82%", display: "flex", flexDirection: "column", alignItems: m.mine ? "flex-end" : "flex-start" }}>
            <div style={{ padding: "10px 12px", fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap", background: m.mine ? "var(--color-accent-100)" : "var(--color-neutral-200)", color: m.mine ? "var(--color-accent-900)" : "var(--color-text)", border: `1px solid ${m.mine ? "var(--color-accent-300)" : "var(--color-neutral-300)"}` }}>{m.body}</div>
            <div style={{ fontSize: 10, color: "var(--color-neutral-500)", marginTop: 3 }}>{m.mine ? "You" : m.sender} · {clock12(m.at)}</div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div style={{ display: "flex", gap: 8, borderTop: "2px solid var(--color-divider)", paddingTop: 10 }}>
        <input className="input" aria-label="Message" placeholder={placeholder} value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") send(); }} style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" onClick={send} disabled={sending || !draft.trim()} style={{ minHeight: 44, minWidth: 64 }}>Send</button>
      </div>
    </>
  );
}
