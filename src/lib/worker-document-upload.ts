// Phone → worker-mobile-document-upload, with upload progress (fetch can't report it; XHR can).
// Resolves only on a 2xx with ok:true; every other outcome rejects with the server's own words, so
// the screen never says "filed" for something that wasn't.
import { workerDocumentError } from "../../supabase/functions/_shared/worker-document";

export interface DocumentUploadInput {
  token: string; type: string; name: string; file: File; expiry?: string; issued?: string;
}
export interface DocumentUploadResult { id: string; expiry_date: string | null; issued_date: string | null; ai_read: { expiry_date?: string | null } | null }

export function documentUploadForm(v: DocumentUploadInput): FormData {
  const f = new FormData();
  f.append("session_token", v.token);
  f.append("document_type", v.type);
  f.append("document_name", v.name.trim());
  if (v.expiry) f.append("expiry_date", v.expiry);
  if (v.issued) f.append("issued_date", v.issued);
  f.append("file", v.file);
  return f;
}

/** Turn the function's response into a result or a plain-words error. */
export function parseDocumentUploadResponse(status: number, body: string): DocumentUploadResult {
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(body || "{}"); } catch { /* not JSON */ }
  if (status >= 200 && status < 300 && j.ok === true && typeof j.id === "string") {
    return { id: j.id, expiry_date: (j.expiry_date as string) ?? null, issued_date: (j.issued_date as string) ?? null, ai_read: (j.ai_read as DocumentUploadResult["ai_read"]) ?? null };
  }
  if (status === 0) throw new Error("No connection — the document wasn't sent. Try again when you're back online.");
  if (typeof j.error === "string" && j.error) throw new Error(j.error);
  if (status === 401) throw new Error(workerDocumentError("Invalid or expired session"));
  throw new Error(`Upload failed (${status}) — try again.`);
}

export function uploadWorkerDocument(v: DocumentUploadInput, onProgress: (pct: number) => void): Promise<DocumentUploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;
    xhr.open("POST", `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-document-upload`);
    // JWT-verified at the gateway: the anon key is the bearer; the worker session token is in the form.
    xhr.setRequestHeader("apikey", key);
    xhr.setRequestHeader("authorization", `Bearer ${key}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100))); };
    xhr.onload = () => { try { const r = parseDocumentUploadResponse(xhr.status, xhr.responseText); onProgress(100); resolve(r); } catch (e) { reject(e); } };
    xhr.onerror = () => { try { parseDocumentUploadResponse(0, ""); } catch (e) { reject(e); } };
    xhr.ontimeout = () => reject(new Error("The upload timed out — the document wasn't filed. Try again."));
    xhr.timeout = 120_000;
    xhr.send(documentUploadForm(v));
  });
}
