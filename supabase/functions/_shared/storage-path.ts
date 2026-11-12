// Storage paths that edge functions open with the service role (task #12 round 4, FIXES4 H1; round 5, FIXES5 J1).
//
// The service role bypasses the storage policies, so a path read from a row is only as safe as the row. A client used
// to be able to write any path into some of those rows (usign_envelopes, employee_qualifications, pm_invoice_intake,
// client_documents, ...), and the server then downloaded, signed or removed another tenant's object for it. The
// database now refuses a client write of a path outside its row's namespace (public.storage_path_ok and the
// trg_storage_path_guard triggers, migrations 20261029153000 and 20261029154000); these are the same rules, applied by
// each edge function before it opens a path it read from a row, so a row written before the guard (or past it) is
// refused too.
//
// A path is judged as written AND as the storage service resolves it (round 5, H1-ENC): @supabase/storage-js puts the
// path into the request URL unchanged, the WHATWG URL parser (fetch) reads "%2e" / "%2E" as "." and drops dot
// segments, and the storage API decodes every escape once more when it reads the object name. So
// "{A}/usign/{env}/%2e%2e/%2e%2e/%2e%2e/{B}/x.pdf" passed a segment test on the raw text and opened tenant B's object.
// Each segment is now percent-decoded until no "%XX" escape is left; a path is refused when an escape decodes to a
// control character or a byte above 0x7E, or a decoded segment is "." / ".." or holds "/" or "\". The bucket rule must
// hold for both the written and the decoded segments. A "%" that starts no escape ("50% off.pdf") stays as it is.
//
// And the key the storage service opens is judged too (round 6, J1-CUT): the URL parser ends the path at the first
// literal "?" (the query) or "#" (the fragment), and, with neither, trims the path's trailing spaces (the end of the
// URL); then it drops the dot segments of what is left. So "compliance/{A}/..?/x.pdf" opened "compliance/". When that
// key differs from the path, it must pass the same tests (segments as written and decoded, the bucket rule); an empty
// key is refused. migration 20261029155000 does the same in storage_path_ok.
// src/test/fixtures/storage-paths.json is the case list this file and public.storage_path_ok are both pinned to.
//
// Pure functions (no Deno or network globals) so vitest imports them: src/test/storage-path-ties.test.ts and
// src/test/storage-path-encoding.test.ts.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// a backslash or a C0 / C1 control character (U+0000-U+001F, U+007F-U+009F): the same set storage_path_ok refuses
// eslint-disable-next-line no-control-regex
const BAD_CHAR_RE = /[\\\u0000-\u001f\u007f-\u009f]/;
const HAS_ESCAPE_RE = /%[0-9A-Fa-f]{2}/;
const ESCAPE_RE = /%([0-9A-Fa-f]{2})/g;

/** One segment as the storage service resolves it: its "%XX" escapes decoded, again and again until none is left
 *  ("%252e" -> "%2e" -> "."). null when an escape is a control character or a byte above 0x7E, or the decoded segment
 *  is "." / ".." or holds "/" or "\" (decoding would change the segments). */
function resolvedSegment(segment: string): string | null {
  let d = segment;
  while (HAS_ESCAPE_RE.test(d)) {
    let bad = false;
    d = d.replace(ESCAPE_RE, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      if (code < 0x20 || code > 0x7e) bad = true;
      return String.fromCharCode(code);
    });
    if (bad) return null;
  }
  return d === "." || d === ".." || d.includes("/") || d.includes("\\") ? null : d;
}

/** The path's segments as written and as the storage service resolves them, when it is a plain object key; null for
 *  anything else (empty, a non-string, an empty / "." / ".." segment written or decoded, a leading or trailing "/", a
 *  backslash or a control character written or decoded, an escaped "/", or an escaped byte above 0x7E). Same test as
 *  storage_path_ok. */
export function objectPathViews(path: unknown): { written: string[]; resolved: string[] } | null {
  if (typeof path !== "string" || path === "" || BAD_CHAR_RE.test(path)) return null;
  const written = path.split("/");
  const resolved: string[] = [];
  for (const s of written) {
    if (s === "" || s === "." || s === "..") return null;
    const d = resolvedSegment(s);
    if (d === null) return null;
    resolved.push(d);
  }
  return { written, resolved };
}

/** The text of the key the storage service opens for a path: the URL parser ends the path at the first literal "?"
 *  (the query) or "#" (the fragment); with neither, the path is the end of the URL, whose trailing spaces it trims.
 *  The dot segments the parser then drops are judged by objectPathViews on this text. Same cut as storage_path_ok. */
export function openedKeyText(path: string): string {
  const cut = path.search(/[?#]/);
  return cut >= 0 ? path.slice(0, cut) : path.replace(/ +$/, "");
}

/** The views of the path and, when it differs, of the key the storage service opens for it (openedKeyText); null
 *  unless both are plain object keys (objectPathViews; an empty key, the bucket's root, is not). */
function pathAndKeyViews(path: unknown): { written: string[]; resolved: string[] }[] | null {
  const v = objectPathViews(path);
  if (!v) return null;
  const opened = openedKeyText(path as string);
  if (opened === path) return [v];
  const k = objectPathViews(opened);
  return k ? [v, k] : null;
}

/** The segments of the key the storage service opens for the path (cut at "?" / "#", decoded); null unless the path
 *  and that key are plain object keys (objectPathViews, openedKeyText). */
export function objectPathSegments(path: unknown): string[] | null {
  const views = pathAndKeyViews(path);
  return views ? views[views.length - 1].resolved : null;
}

/** `rule` holds for the path's segments as written and as resolved, and for those of the key the storage service opens
 *  (an id the rule anchors on is never an escape, and a "?" / "#" cannot cut the path back to a parent folder). */
function holds(path: unknown, rule: (s: string[]) => boolean): boolean {
  const views = pathAndKeyViews(path);
  return !!views && views.every((v) => rule(v.written) && rule(v.resolved));
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";

/** files bucket: the tenant's namespace, as files_write_allowed defines it - {tenant}/..., or client-docs/{tenant}/...
 *  or compliance/{tenant}/... (rule files). */
export function filesPathInTenant(path: unknown, tenantId: unknown): boolean {
  return nonEmpty(tenantId) && holds(path, (s) => (s.length >= 2 && s[0] === tenantId)
    || (s.length >= 3 && (s[0] === "client-docs" || s[0] === "compliance") && s[1] === tenantId));
}

export interface EnvelopePathRow {
  id: string | null;
  tenant_id: string | null;
  business_entity_id?: string | null;
}

/** usign: the envelope's own folder {tenant}/usign/{envelope}/... (rule usign; where EsignPrepare stores the source and
 *  usign/seal the sealed copy and the certificate). */
export function usignPathInEnvelope(path: unknown, env: EnvelopePathRow): boolean {
  return nonEmpty(env.tenant_id) && nonEmpty(env.id)
    && holds(path, (s) => s.length >= 4 && s[0] === env.tenant_id && s[1] === "usign" && s[2] === env.id);
}

/** The source PDF usign/seal may download: the envelope's own folder, or the agreement start-agreement-esign generated
 *  for the envelope's own business entity (agreements/{entity}-{timestamp}.pdf; only the service role writes those,
 *  and the database refuses a client-written source path outside the envelope's folder). */
export function usignSourcePathOk(path: unknown, env: EnvelopePathRow): boolean {
  if (usignPathInEnvelope(path, env)) return true;
  return nonEmpty(env.business_entity_id)
    && holds(path, (s) => s.length === 2 && s[0] === "agreements" && s[1].startsWith(`${env.business_entity_id}-`));
}

/** qualification-documents: {tenant}/{employee}/... of the qualification's own employee (rule qualification). */
export function qualificationPathOk(path: unknown, tenantId: unknown, employeeId: unknown): boolean {
  return nonEmpty(tenantId) && nonEmpty(employeeId)
    && holds(path, (s) => s.length >= 3 && s[0] === tenantId && s[1] === employeeId);
}

/** A bucket whose first folder is the tenant: {tenant}/... (rule tenant; document_compliance in compliance-docs or
 *  worker-documents). */
export function tenantFolderPathOk(path: unknown, tenantId: unknown): boolean {
  return nonEmpty(tenantId) && holds(path, (s) => s.length >= 2 && s[0] === tenantId);
}

/** pm-invoices: {entity}/... of the intake's own plan manager, in the pm-invoices bucket (rule pm_entity). */
export function pmIntakePathOk(path: unknown, bucket: unknown, entityId: unknown): boolean {
  if (bucket != null && bucket !== "pm-invoices") return false;
  return nonEmpty(entityId) && holds(path, (s) => s.length >= 2 && s[0] === entityId);
}

/** intake-uploads: the claim document submit-form stored for this submission, claims/{submission}/{file}. */
export function claimFilePathOk(path: unknown, submissionId: unknown): boolean {
  return nonEmpty(submissionId) && holds(path, (s) => s.length === 3 && s[0] === "claims" && s[1] === submissionId);
}

/** files: an external report participant-reports stored, {tenant}/participant-reports/{participant}/{file}. */
export function participantReportPathOk(path: unknown, tenantId: unknown, participantId: unknown): boolean {
  return nonEmpty(tenantId) && nonEmpty(participantId)
    && holds(path, (s) => s.length === 4 && s[0] === tenantId && s[1] === "participant-reports" && s[2] === participantId);
}

/** compliance-docs: a platform template is never inside a tenant's {tenant}/ folder of the bucket (rule platform). */
export function compliancePlatformPathOk(path: unknown): boolean {
  return holds(path, (s) => !(s.length >= 2 && UUID_RE.test(s[0])));
}

/** compliance-logos: the folder compliance-business-profile uploads a buyer's logo to (from their verified email). */
export function complianceLogoFolder(emailLc: string): string {
  return emailLc.replace(/[^a-z0-9._-]+/g, "_");
}

/** compliance-logos: a logo in the caller's own folder, {folder}/logo-{timestamp}.{ext}. */
export function complianceLogoPathOk(path: unknown, emailLc: unknown): boolean {
  if (!nonEmpty(emailLc)) return false;
  const folder = complianceLogoFolder(emailLc);
  return folder !== "" && holds(path, (s) => s.length === 2 && s[0] === folder && s[1].startsWith("logo-"));
}

/** Where a stored document print-document signs must be: a client document in the files namespace of the caller's
 *  tenant; a document_compliance file under the tenant's folder of its bucket. */
export function storedDocumentPathOk(table: string, path: unknown, tenantId: unknown): boolean {
  if (table === "client_document") return filesPathInTenant(path, tenantId);
  if (table === "document_compliance") return tenantFolderPathOk(path, tenantId);
  return false;
}

/** check-claim: the submission must belong to the caller's own tenant (OBS-CHECKCLAIM). */
export function submissionTenantRefusal(submissionTenant: unknown, callerTenant: unknown): "forbidden" | null {
  return nonEmpty(submissionTenant) && nonEmpty(callerTenant) && submissionTenant === callerTenant ? null : "forbidden";
}
