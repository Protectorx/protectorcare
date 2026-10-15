// Worker design → Profile → Other documents → "+ Upload": what the document is, an optional expiry,
// the file, then a real progress bar. Errors stay on the form (with the server's words) and the form
// keeps what was entered, so a failed upload is never mistaken for a filed one.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { checkWorkerDocumentMeta, WORKER_DOCUMENT_MIME, WORKER_DOCUMENT_TYPES } from "../../../supabase/functions/_shared/worker-document";
import { uploadWorkerDocument } from "@/lib/worker-document-upload";

const ACCEPT = Object.keys(WORKER_DOCUMENT_MIME).join(",");

export function OtherDocumentUpload({ token, onDone }: { token: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState("");
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pct, setPct] = useState(0);
  const [err, setErr] = useState<string | null>(null);

  const up = useMutation({
    mutationFn: () => uploadWorkerDocument({ token, type, name, file: file!, expiry: expiry || undefined }, setPct),
    onMutate: () => { setErr(null); setPct(0); },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["wm-profile"] });
      toast(r.expiry_date
        ? `Filed to your record (expires ${format(parseISO(r.expiry_date), "d MMM yyyy")}) — your manager checks the details.`
        : "Filed to your record — your manager checks the details.");
      onDone();
    },
    onError: (e) => { setErr((e as Error).message); setPct(0); },
  });

  const pick = (f: File | null) => {
    setErr(null);
    if (!f) { setFile(null); return; }
    const c = checkWorkerDocumentMeta(f);
    if ("error" in c) { setFile(null); setErr(c.error); return; }
    setFile(f);
    if (!name.trim()) setName(f.name.replace(/\.[A-Za-z0-9]{1,5}$/, "").slice(0, 120));
  };

  const ready = !!type && name.trim().length >= 2 && !!file && !up.isPending;
  return (
    <form className="card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }} onSubmit={(e) => { e.preventDefault(); if (ready) up.mutate(); }}>
      <div className="card-kicker">Upload a document</div>
      <div className="field"><label htmlFor="od-type">What is it?</label>
        <select id="od-type" className="input" value={type} disabled={up.isPending} onChange={(e) => {
          setType(e.target.value);
          const label = WORKER_DOCUMENT_TYPES.find(([k]) => k === e.target.value)?.[1];
          if (label && e.target.value !== "other" && !name.trim()) setName(label);
        }}>
          <option value="">Choose…</option>
          {WORKER_DOCUMENT_TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </div>
      <div className="field"><label htmlFor="od-name">Name</label><input id="od-name" className="input" value={name} maxLength={120} disabled={up.isPending} onChange={(e) => setName(e.target.value)} placeholder="e.g. Car insurance 2026–27" autoComplete="off" /></div>
      <div className="field"><label htmlFor="od-exp">Expiry date (if it has one)</label><input id="od-exp" type="date" className="input" value={expiry} disabled={up.isPending} onChange={(e) => setExpiry(e.target.value)} /></div>
      <div className="field"><label htmlFor="od-file">File (PDF, JPG or PNG, up to 10 MB)</label><input id="od-file" type="file" accept={ACCEPT} disabled={up.isPending} onChange={(e) => pick(e.target.files?.[0] ?? null)} /></div>
      {up.isPending && (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Upload progress">
          <div style={{ height: 6, background: "var(--color-neutral-300)" }}><div style={{ height: 6, width: `${pct}%`, background: "var(--color-accent)", transition: "width .2s" }} /></div>
          <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>{pct < 99 ? `Uploading… ${pct}%` : "Checking and filing…"}</div>
        </div>
      )}
      {err && <div role="alert" style={{ fontSize: 13, color: "var(--color-accent-700)", fontWeight: 600 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="btn btn-primary" disabled={!ready} style={{ flex: 1, minHeight: 44 }}>{up.isPending ? "Uploading…" : err ? "Try again" : "Upload"}</button>
        <button type="button" className="btn btn-ghost" disabled={up.isPending} onClick={onDone} style={{ minHeight: 44 }}>Cancel</button>
      </div>
      <div style={{ fontSize: 12, color: "var(--color-neutral-600)" }}>Your manager is notified and ticks off the details.</div>
    </form>
  );
}
