// Worker design → "Case detail": the suggested update from services provided (the latest visit note
// not yet reviewed), case notes & goals, documents, and export / import of the case record.
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { mcall, useCase, usePortalAction } from "@/hooks/use-mobile-portal";
import { downloadText, planTag, portalError, shortDate, toCsv } from "@/lib/mobile-portal";
import { LoadFail, Spinner, caps, muted } from "./ui";

const del: React.CSSProperties = { background: "none", border: 0, cursor: "pointer", color: "var(--color-neutral-500)", fontSize: 13, padding: "2px 6px", flex: "0 0 auto", minHeight: 30 };

export default function CoordCase() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { tenantId } = useAuth();
  const q = useCase(id);
  const [draft, setDraft] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const review = usePortalAction<{ _note_id: string; _verdict: string; _save_to_record: boolean }>("mportal_coord_review_note", {
    onDone: (_r, a) => toast(a._verdict === "satisfied" ? "Reviewed & saved to the case record" : "Dismissed — marked as reviewed"),
  });
  const addNote = usePortalAction<{ _client_id: string; _text: string }>("mportal_coord_add_note", {
    onDone: () => { setDraft(""); toast("Note added to the case record"); },
  });
  const delNote = usePortalAction<{ _note_id: string }>("mportal_coord_delete_note", { onDone: () => toast("Note deleted") });

  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) return <LoadFail what="this case" retry={() => q.refetch()} />;
  const c = q.data;

  const upload = async (file: File | undefined, kind: "general" | "imported_records") => {
    if (!file || !tenantId) return;
    setUploading(true);
    try {
      const path = `client-docs/${tenantId}/${c.id}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
      const { error } = await supabase.storage.from("files").upload(path, file);
      if (error) throw error;
      await mcall("mportal_coord_file_document", { _client_id: c.id, _file_name: file.name, _path: path, _size: file.size, _mime: file.type || null, _type: kind });
      toast(kind === "imported_records" ? "Records imported and filed to the case" : `Document filed to ${c.name}`);
      q.refetch();
    } catch (e) { toast.error(portalError(e)); } finally { setUploading(false); }
  };
  const open = async (path: string, name: string) => {
    const { data, error } = await supabase.storage.from("files").createSignedUrl(path, 60, { download: name });
    if (error || !data) { toast.error("Couldn’t open the document"); return; }
    window.location.assign(data.signedUrl);
  };
  const exportCase = () => {
    const rows: Array<Array<string | null>> = [
      ...c.notes.map((n) => ["Case note", n.at.slice(0, 10), n.text]),
      ...c.documents.map((d) => ["Document", d.at.slice(0, 10), d.name]),
    ];
    downloadText(`${c.name.replace(/\s+/g, "-").toLowerCase()}-case.csv`, toCsv(["Record", "Date", "Detail"], rows));
    toast("Case export downloaded (CSV)");
  };
  const meta = [c.age != null ? String(c.age) : null, c.disability, c.number ? `${c.segment === "aged_care" ? "" : "NDIS "}${c.number}` : null, c.city].filter(Boolean).join(" · ");

  return (
    <div data-screen-label="Case detail">
      <button type="button" className="btn btn-ghost" onClick={() => navigate("/m/c/caseload")} style={{ minHeight: 40, marginBottom: 10, alignSelf: "flex-start" }}>← Caseload</button>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
        <div style={{ fontFamily: "var(--font-heading)", fontSize: 24, fontWeight: 700 }}>{c.name}</div>
        <span className="tag tag-neutral">{planTag(c.segment, c.funding)}</span>
      </div>
      {meta && <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>{meta}</div>}

      {c.update && (
        <div className="card elev-sm" style={{ marginTop: 16, padding: 14, borderLeft: "4px solid var(--color-accent)" }}>
          <span className="card-kicker" style={{ color: "var(--color-accent-700)" }}>Suggested update · from services provided</span>
          <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 4 }}>{[c.update.date ? shortDate(c.update.date) : null, c.update.service, c.update.worker].filter(Boolean).join(" · ")}</div>
          <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6, whiteSpace: "pre-wrap" }}>{c.update.text}</div>
          <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
            <button type="button" className="btn btn-primary" disabled={review.isPending} onClick={() => review.mutate({ _note_id: c.update!.note_id, _verdict: "satisfied", _save_to_record: true })} style={{ flex: 1, minHeight: 44 }}>Review &amp; save to record</button>
            <button type="button" className="btn btn-ghost" disabled={review.isPending} onClick={() => review.mutate({ _note_id: c.update!.note_id, _verdict: "dismissed", _save_to_record: false })} style={{ minHeight: 44 }}>Dismiss</button>
          </div>
        </div>
      )}

      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 18, paddingTop: 12 }}>
        <div style={{ ...caps, marginBottom: 6 }}>Case notes &amp; goals</div>
        {c.notes.length === 0 && <div style={muted}>No notes yet — add the first one below.</div>}
        {c.notes.map((n) => (
          <div key={n.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, padding: "10px 0", borderBottom: "1px solid var(--color-neutral-300)" }}>
            <span style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{n.text}</span>
            {n.mine && <button type="button" title="Delete" aria-label="Delete note" disabled={delNote.isPending} onClick={() => delNote.mutate({ _note_id: n.id })} style={del}>✕</button>}
          </div>
        ))}
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <input className="input" aria-label="New note" placeholder="Add a note, goal or change…" value={draft} onChange={(e) => setDraft(e.target.value)} style={{ flex: 1 }} />
          <button type="button" className="btn btn-secondary" disabled={addNote.isPending || !draft.trim()} onClick={() => addNote.mutate({ _client_id: c.id, _text: draft.trim() })} style={{ minHeight: 44 }}>Add</button>
        </div>
      </div>

      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 18, paddingTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <span style={caps}>Documents</span>
          <button type="button" className="btn btn-secondary" disabled={uploading} onClick={() => fileRef.current?.click()} style={{ minHeight: 40 }}>{uploading ? "Uploading…" : "+ Upload"}</button>
          <input ref={fileRef} type="file" hidden onChange={(e) => { upload(e.target.files?.[0], "general"); e.target.value = ""; }} />
        </div>
        {c.documents.length === 0 && <div style={muted}>No documents yet.</div>}
        {c.documents.map((d) => (
          <button key={d.id} type="button" onClick={() => d.path && open(d.path, d.name)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "10px 0", width: "100%", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", fontFamily: "var(--font-body)", color: "var(--color-text)", textAlign: "left" }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{d.name}</span>
            <span style={{ fontSize: 11, color: "var(--color-neutral-600)", flex: "0 0 auto" }}>{[d.by, shortDate(d.at)].filter(Boolean).join(" · ")}</span>
          </button>
        ))}
      </div>

      <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
        <button type="button" className="btn btn-secondary" onClick={exportCase} style={{ flex: 1, minHeight: 44 }}>Export case data</button>
        <button type="button" className="btn btn-secondary" disabled={uploading} onClick={() => importRef.current?.click()} style={{ flex: 1, minHeight: 44 }}>Import records</button>
        <input ref={importRef} type="file" hidden onChange={(e) => { upload(e.target.files?.[0], "imported_records"); e.target.value = ""; }} />
      </div>
      <div style={{ fontSize: 11, color: "var(--color-neutral-600)", marginTop: 8, lineHeight: 1.5 }}>Export downloads this case’s notes and documents list as a file to share with parties the client has agreed to. Import files records from other systems or third parties to the case.</div>
    </div>
  );
}
