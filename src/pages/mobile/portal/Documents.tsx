// Documents — what the provider has shared with the participant (client_documents.shared_with_client),
// opened through a five-minute signed link (mportal-document-url, which asks the database first),
// "request a copy" (Desktop design → Portal Requests "Document access — NDIS plan copy"), and where
// those requests and statement re-sends are up to. Not a screen in the Worker design (see the PR's
// deviations); it follows the Plan screen. Participant and full-access family only — documents are
// outside the care-updates-only consent.
import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { usePortal } from "@/components/mobile/PortalLayout";
import { portalFn, usePortalAction, usePortalDocuments } from "@/hooks/use-mobile-portal";
import { portalError, shortDate } from "@/lib/mobile-portal";
import { DOCUMENT_KINDS, docRequestTag, fileSize, validateDocRequest, type DocumentKind } from "@/lib/portal-docs";
import { LoadFail, Spinner, caps, h1, muted, ruled, segStyle, smallBtn, sub } from "./ui";

export default function Documents() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalDocuments();
  const clientFirst = ctx.client?.first_name ?? "";
  const back = family ? "/m/f" : "/m/p";
  const [opening, setOpening] = useState<string | null>(null);

  const open = async (id: string) => {
    setOpening(id);
    try {
      const r = await portalFn<{ url: string }>("mportal-document-url", { document_id: id });
      if (!r?.url) throw new Error("file_unavailable");
      window.location.assign(r.url);
    } catch (e) {
      toast.error(portalError(e));
    } finally {
      setOpening(null);
    }
  };

  return (
    <div data-screen-label={family ? "Family documents" : "Participant documents"}>
      <Link to={back} style={{ fontSize: 13, color: "var(--color-accent-700)" }}>← Home</Link>
      <div style={{ ...h1, marginTop: 6 }}>Documents</div>
      <div style={sub}>{family ? `Documents ${ctx.brand?.provider_name ?? "the provider"} has shared about ${clientFirst}.` : `Documents ${ctx.brand?.provider_name ?? "your provider"} has shared with you.`}</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="your documents" retry={() => q.refetch()} />}
      {q.data && !q.data.allowed && (
        <div style={{ ...muted, marginTop: 14 }}>Documents are shared with family contacts who have full access. Ask {clientFirst || "them"} if you need one.</div>
      )}
      {q.data?.allowed && (
        <>
          <div style={ruled}>
            <div style={{ ...caps, marginBottom: 6 }}>Shared with you</div>
            {(q.data.documents ?? []).length === 0 && <div style={muted}>Nothing has been shared yet. Ask for a copy below.</div>}
            {(q.data.documents ?? []).map((d) => (
              <div key={d.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{d.name}</div>
                  <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 2 }}>
                    {[`Shared ${shortDate(d.shared_at.slice(0, 10))}`, fileSize(d.size)].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <button type="button" onClick={() => open(d.id)} disabled={opening !== null} style={{ ...smallBtn, marginTop: 0, flex: "0 0 auto" }} aria-label={`Open ${d.name}`}>
                  {opening === d.id ? "Opening…" : "Open"}
                </button>
              </div>
            ))}
          </div>
          <RequestCopy />
          {(q.data.requests ?? []).length > 0 && (
            <div style={ruled}>
              <div style={{ ...caps, marginBottom: 6 }}>Your requests</div>
              {(q.data.requests ?? []).map((r) => {
                const t = docRequestTag(r);
                return (
                  <div key={r.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{r.message ?? (r.kind === "statement_resend" ? "Statement re-send" : "Document request")}</span>
                      <span className={`tag ${t.cls}`} style={{ flex: "0 0 auto" }}>{t.tag}</span>
                    </div>
                    {r.decision_note && <div style={{ fontSize: 12, color: "var(--color-neutral-700)", marginTop: 2 }}>{r.decision_note}</div>}
                    <div style={{ fontSize: 11, color: "var(--color-neutral-500)", marginTop: 2 }}>Asked {shortDate(r.created_at.slice(0, 10))}{r.mine ? "" : " · by someone else on the record"}</div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function RequestCopy() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<DocumentKind>("ndis_plan");
  const [note, setNote] = useState("");
  const send = usePortalAction<{ _kind: DocumentKind; _note: string | null }>("mportal_request_document", {
    keys: ["mp-docs"],
    onDone: () => { toast("Sent — the care team will share it here"); setOpen(false); setNote(""); },
  });
  const submit = () => {
    const err = validateDocRequest(kind, note);
    if (err) { toast.error(err); return; }
    send.mutate({ _kind: kind, _note: note.trim() || null });
  };
  return (
    <div style={ruled}>
      <div style={{ ...caps, marginBottom: 6 }}>Request a copy</div>
      {!open && <button type="button" className="btn btn-secondary btn-block" onClick={() => setOpen(true)} style={{ minHeight: 44 }}>Ask for a document</button>}
      {open && (
        <div className="card" style={{ padding: 14 }}>
          <div role="radiogroup" aria-label="Which document" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {DOCUMENT_KINDS.map((k) => (
              <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind} onClick={() => setKind(k.kind)} style={segStyle(kind === k.kind)}>{k.label}</button>
            ))}
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="doc-note">{kind === "other" ? "Which document do you need?" : "Anything we should know? (optional)"}</label>
            <textarea id="doc-note" className="input" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--font-body)" }} />
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button type="button" className="btn btn-primary" disabled={send.isPending} onClick={submit} style={{ flex: 1, minHeight: 44 }}>{send.isPending ? "Sending…" : "Send"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} style={{ minHeight: 44 }}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
