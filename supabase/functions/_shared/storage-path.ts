// Storage paths that edge functions open with the service role (task #12 round 4, FIXES4 H1).
//
// The service role bypasses the storage policies, so a path read from a row is only as safe as the row. A client used
// to be able to write any path into some of those rows (usign_envelopes, employee_qualifications, pm_invoice_intake,
// client_documents, ...), and the server then downloaded, signed or removed another tenant's object for it. The
// database now refuses a client write of a path outside its row's namespace (public.storage_path_ok and the
// trg_storage_path_guard triggers, migration 20261029153000); these are the same rules, applied by each edge function
// before it opens a path it read from a row, so a row written before the guard (or past it) is refused too.
//
// Pure functions (no Deno or network globals) so vitest imports them: src/test/storage-path-ties.test.ts.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// a backslash or a C0 / C1 control character (U+0000-U+001F, U+007F-U+009F): the same set storage_path_ok refuses
// eslint-disable-next-line no-control-regex
const BAD_CHAR_RE = /[\\\u0000-\u001f\u007f-\u009f]/;

/** The path's segments when it is a plain object key; null for anything else (empty, a non-string, an empty / "." /
 *  ".." segment, a leading or trailing "/", a backslash or a control character). Same test as storage_path_ok. */
export function objectPathSegments(path: unknown): string[] | null {
  if (typeof path !== "string" || path === "" || BAD_CHAR_RE.test(path)) return null;
  const segs = path.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return null;
  return segs;
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";

/** files bucket: the tenant's namespace, as files_write_allowed defines it - {tenant}/..., or client-docs/{tenant}/...
 *  or compliance/{tenant}/... (rule files). */
export function filesPathInTenant(path: unknown, tenantId: unknown): boolean {
  const s = objectPathSegments(path);
  if (!s || !nonEmpty(tenantId)) return false;
  if (s.length >= 2 && s[0] === tenantId) return true;
  return s.length >= 3 && (s[0] === "client-docs" || s[0] === "compliance") && s[1] === tenantId;
}

export interface EnvelopePathRow {
  id: string | null;
  tenant_id: string | null;
  business_entity_id?: string | null;
}

/** usign: the envelope's own folder {tenant}/usign/{envelope}/... (rule usign; where EsignPrepare stores the source and
 *  usign/seal the sealed copy and the certificate). */
export function usignPathInEnvelope(path: unknown, env: EnvelopePathRow): boolean {
  const s = objectPathSegments(path);
  return !!s && nonEmpty(env.tenant_id) && nonEmpty(env.id) && s.length >= 4
    && s[0] === env.tenant_id && s[1] === "usign" && s[2] === env.id;
}

/** The source PDF usign/seal may download: the envelope's own folder, or the agreement start-agreement-esign generated
 *  for the envelope's own business entity (agreements/{entity}-{timestamp}.pdf; only the service role writes those,
 *  and the database refuses a client-written source path outside the envelope's folder). */
export function usignSourcePathOk(path: unknown, env: EnvelopePathRow): boolean {
  if (usignPathInEnvelope(path, env)) return true;
  const s = objectPathSegments(path);
  return !!s && nonEmpty(env.business_entity_id) && s.length === 2 && s[0] === "agreements"
    && s[1].startsWith(`${env.business_entity_id}-`);
}

/** qualification-documents: {tenant}/{employee}/... of the qualification's own employee (rule qualification). */
export function qualificationPathOk(path: unknown, tenantId: unknown, employeeId: unknown): boolean {
  const s = objectPathSegments(path);
  return !!s && nonEmpty(tenantId) && nonEmpty(employeeId) && s.length >= 3 && s[0] === tenantId && s[1] === employeeId;
}

/** A bucket whose first folder is the tenant: {tenant}/... (rule tenant; document_compliance in compliance-docs or
 *  worker-documents). */
export function tenantFolderPathOk(path: unknown, tenantId: unknown): boolean {
  const s = objectPathSegments(path);
  return !!s && nonEmpty(tenantId) && s.length >= 2 && s[0] === tenantId;
}

/** pm-invoices: {entity}/... of the intake's own plan manager, in the pm-invoices bucket (rule pm_entity). */
export function pmIntakePathOk(path: unknown, bucket: unknown, entityId: unknown): boolean {
  if (bucket != null && bucket !== "pm-invoices") return false;
  const s = objectPathSegments(path);
  return !!s && nonEmpty(entityId) && s.length >= 2 && s[0] === entityId;
}

/** intake-uploads: the claim document submit-form stored for this submission, claims/{submission}/{file}. */
export function claimFilePathOk(path: unknown, submissionId: unknown): boolean {
  const s = objectPathSegments(path);
  return !!s && nonEmpty(submissionId) && s.length === 3 && s[0] === "claims" && s[1] === submissionId;
}

/** files: an external report participant-reports stored, {tenant}/participant-reports/{participant}/{file}. */
export function participantReportPathOk(path: unknown, tenantId: unknown, participantId: unknown): boolean {
  const s = objectPathSegments(path);
  return !!s && nonEmpty(tenantId) && nonEmpty(participantId) && s.length === 4 && s[0] === tenantId
    && s[1] === "participant-reports" && s[2] === participantId;
}

/** compliance-docs: a platform template is never inside a tenant's {tenant}/ folder of the bucket (rule platform). */
export function compliancePlatformPathOk(path: unknown): boolean {
  const s = objectPathSegments(path);
  return !!s && !(s.length >= 2 && UUID_RE.test(s[0]));
}

/** compliance-logos: the folder compliance-business-profile uploads a buyer's logo to (from their verified email). */
export function complianceLogoFolder(emailLc: string): string {
  return emailLc.replace(/[^a-z0-9._-]+/g, "_");
}

/** compliance-logos: a logo in the caller's own folder, {folder}/logo-{timestamp}.{ext}. */
export function complianceLogoPathOk(path: unknown, emailLc: unknown): boolean {
  const s = objectPathSegments(path);
  if (!s || !nonEmpty(emailLc)) return false;
  const folder = complianceLogoFolder(emailLc);
  return folder !== "" && s.length === 2 && s[0] === folder && s[1].startsWith("logo-");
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
