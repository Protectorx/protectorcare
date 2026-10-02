// Worker phone → "Other documents" upload rules, shared by the worker-mobile-document-upload edge
// function and the phone UI (src/pages/mobile/Profile.tsx) so both refuse the same files with the same
// words. Dependency-free (no Deno globals) so vitest imports it directly.
//
// Mirrors public._worker_document_types() (20261002040000): screening, police checks and
// qualifications have their own flows and are not filed here.

export const WORKER_DOCUMENT_TYPES = [
  ["drivers_licence", "Driver's licence"],
  ["car_insurance", "Car insurance"],
  ["vehicle_registration", "Vehicle registration"],
  ["visa", "Visa / work rights"],
  ["employment_contract", "Signed contract"],
  ["other", "Other document"],
] as const;
export type WorkerDocumentType = (typeof WORKER_DOCUMENT_TYPES)[number][0];
export const isWorkerDocumentType = (t: unknown): t is WorkerDocumentType =>
  typeof t === "string" && WORKER_DOCUMENT_TYPES.some(([k]) => k === t);

/** The worker's phone uploads have their own private bucket (20261002040300), separate from the
 *  compliance-docs bucket that holds the paid document templates. */
export const WORKER_DOCUMENT_BUCKET = "worker-documents";
/** Buckets a document_compliance row's file can be in (document_compliance.file_bucket). */
export const DOCUMENT_COMPLIANCE_BUCKETS = ["compliance-docs", WORKER_DOCUMENT_BUCKET] as const;

/** The bucket print-document signs a document_compliance file from; anything unexpected is refused. */
export function documentComplianceBucket(fileBucket: unknown): string | null {
  if (fileBucket == null || fileBucket === "") return "compliance-docs";
  return (DOCUMENT_COMPLIANCE_BUCKETS as readonly string[]).includes(String(fileBucket)) ? String(fileBucket) : null;
}

/** Who may open a worker's own upload: staff of the tenant (manager / company admin / platform admin),
 *  the worker it belongs to — the same rule as the bucket's storage policy — or, read-only, a Tier 1
 *  auditor whose live assignment on the tenant the database has confirmed (auditor_open_worker_document,
 *  which also logs the open). */
export function canOpenWorkerUpload(v: {
  isStaff: boolean; isLiveAuditor?: boolean; callerEmployeeIds: string[]; rowEmployeeId: string | null;
}): boolean {
  if (v.isStaff || v.isLiveAuditor === true) return true;
  return !!v.rowEmployeeId && v.callerEmployeeIds.includes(v.rowEmployeeId);
}

export const WORKER_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
/** PDF and photos the scanner can verify by their bytes. HEIC is refused: it has no magic-byte check. */
export const WORKER_DOCUMENT_MIME: Record<string, "pdf" | "jpg" | "png"> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
};

export type DocumentCheck = { ok: true; ext: "pdf" | "jpg" | "png" } | { ok: false; error: string };

/** Size and declared type — what the phone can check before sending. */
export function checkWorkerDocumentMeta(f: { size: number; type: string }): DocumentCheck {
  if (!f.size) return { ok: false, error: "That file is empty." };
  if (f.size > WORKER_DOCUMENT_MAX_BYTES) return { ok: false, error: "File too large — max 10 MB." };
  const ext = WORKER_DOCUMENT_MIME[f.type];
  if (!ext) return { ok: false, error: "Use a PDF, JPG or PNG. On iPhone, choose “Most Compatible” for photos." };
  return { ok: true, ext };
}

/** The file's real leading bytes must match its declared type (a renamed file is refused). */
export function bytesMatch(ext: "pdf" | "jpg" | "png", b: Uint8Array): boolean {
  const starts = (sig: number[]) => b.length >= sig.length && sig.every((v, i) => b[i] === v);
  if (ext === "pdf") return starts([0x25, 0x50, 0x44, 0x46]);
  if (ext === "jpg") return starts([0xff, 0xd8, 0xff]);
  return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

/** Full server-side check: meta plus magic bytes. */
export function checkWorkerDocument(f: { size: number; type: string }, bytes: Uint8Array): DocumentCheck {
  const m = checkWorkerDocumentMeta(f);
  if (!m.ok) return m;
  if (!bytesMatch(m.ext, bytes)) return { ok: false, error: "That file isn't the type its name says — export it again as a PDF, JPG or PNG." };
  return m;
}

/** Storage key under the worker's own folder; the extension follows the checked type. */
export function workerDocumentPath(tenantId: string, employeeId: string, ext: string, name: string, now = Date.now()): string {
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "document";
  return `${tenantId}/${employeeId}/worker-uploads/${now}-${base}.${ext}`;
}

/** Plain words for the RPC's refusal codes. */
export function workerDocumentError(message: string): string {
  const m = message || "";
  if (m.includes("Invalid or expired session")) return "Your session has ended — sign in again.";
  if (m.includes("invalid_document_type")) return "Choose what kind of document this is.";
  if (m.includes("invalid_document_name")) return "Give the document a name (2–120 characters).";
  if (m.includes("invalid_expiry")) return "That expiry date doesn't look right.";
  if (m.includes("invalid_issue_date")) return "That issue date doesn't look right.";
  if (m.includes("invalid_file")) return "That file can't be filed — use a PDF, JPG or PNG under 10 MB.";
  if (m.includes("file_not_uploaded") || m.includes("file_already_filed")) return "The upload didn't complete — try again.";
  return "Couldn't file the document — try again.";
}
