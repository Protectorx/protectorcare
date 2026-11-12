// Task #12 round 4 (FIXES4 H1): the storage-path checks edge functions apply before they open a path read from a row
// with the service role (supabase/functions/_shared/storage-path.ts), and the call sites that apply them. The
// database applies the same rules to client writes (public.storage_path_ok, migration 20261029153000; pinned by
// supabase/tests/storage_path_ties_regression.sql).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claimFilePathOk,
  complianceLogoFolder,
  complianceLogoPathOk,
  compliancePlatformPathOk,
  filesPathInTenant,
  objectPathSegments,
  participantReportPathOk,
  pmIntakePathOk,
  qualificationPathOk,
  storedDocumentPathOk,
  submissionTenantRefusal,
  tenantFolderPathOk,
  usignPathInEnvelope,
  usignSourcePathOk,
} from "../../supabase/functions/_shared/storage-path";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ENV = "33333333-3333-4333-8333-333333333333";
const ENV2 = "44444444-4444-4444-8444-444444444444";
const EMP = "55555555-5555-4555-8555-555555555555";
const EMP_B = "66666666-6666-4666-8666-666666666666";
const ENT = "77777777-7777-4777-8777-777777777777";
const ENT2 = "88888888-8888-4888-8888-888888888888";
const SUB = "99999999-9999-4999-8999-999999999999";
const SUB2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const QUAL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("objectPathSegments", () => {
  it("splits a plain object key", () => {
    expect(objectPathSegments(`${A}/usign/${ENV}/source.pdf`)).toEqual([A, "usign", ENV, "source.pdf"]);
    expect(objectPathSegments("policy.pdf")).toEqual(["policy.pdf"]);
    expect(objectPathSegments(`client-docs/${A}/${CLIENT}/1712-My file (1).pdf`)).toHaveLength(4);
  });
  it("refuses anything that is not a plain key", () => {
    for (const bad of ["", "/a/b", "a/b/", "a//b", "a/./b", "a/../b", "..", ".", "a\\b", "a\tb", "a\u0000b", "a\u007fb", "a\u0085b", "a\u009fb"]) {
      expect(objectPathSegments(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(objectPathSegments(null)).toBeNull();
    expect(objectPathSegments(undefined)).toBeNull();
    expect(objectPathSegments(42)).toBeNull();
    expect(objectPathSegments(["a", "b"])).toBeNull();
  });
  it("keeps characters storage_path_ok keeps (no false refusals of real file names)", () => {
    expect(objectPathSegments("a/b c-d_e.(f)+g@h,i;j=k&l~m'n o p")).not.toBeNull();
  });
});

describe("filesPathInTenant (files bucket, rule files)", () => {
  it("accepts the shapes the writers build for the tenant", () => {
    for (const p of [`client-docs/${A}/${CLIENT}/1712-x.pdf`, `compliance/${A}/${ENV}/photo.jpg`, `${A}/branding/logo.png`,
      `${A}/participant-reports/${CLIENT}/u-x.pdf`, `${A}/usign/${ENV}/sealed.pdf`, `${A}/employee-docs/${EMP}/x.pdf`]) {
      expect(filesPathInTenant(p, A), p).toBe(true);
    }
  });
  it("refuses another tenant's namespace and the planted shapes", () => {
    for (const p of [`${B}/client-docs/vp-secret.pdf`, `${B}/${A}/x.pdf`, `client-docs/${B}/${CLIENT}/x.pdf`,
      `compliance/${B}/x.jpg`, `other/${A}/x.pdf`, `agreements/${ENT}-1.pdf`, A, `client-docs/${A}`, `${A}/../${B}/x.pdf`,
      `/${A}/x.pdf`, `${A}//x.pdf`, `${A}/x\\y.pdf`, ""]) {
      expect(filesPathInTenant(p, A), p).toBe(false);
    }
  });
  it("refuses without a tenant", () => {
    expect(filesPathInTenant(`${A}/x.pdf`, null)).toBe(false);
    expect(filesPathInTenant(`${A}/x.pdf`, "")).toBe(false);
    expect(filesPathInTenant("/x.pdf", "")).toBe(false);
    expect(filesPathInTenant(null, A)).toBe(false);
  });
});

describe("usign envelope paths (rule usign)", () => {
  const env = { id: ENV, tenant_id: A, business_entity_id: null };
  it("accepts the envelope's own folder (EsignPrepare's source, usign/seal's outputs)", () => {
    for (const f of ["source.pdf", "sealed.pdf", "certificate.pdf"]) {
      expect(usignPathInEnvelope(`${A}/usign/${ENV}/${f}`, env), f).toBe(true);
      expect(usignSourcePathOk(`${A}/usign/${ENV}/${f}`, env), f).toBe(true);
    }
  });
  it("refuses another tenant's or another envelope's object (NEW-1: B's file planted into A's envelope)", () => {
    for (const p of [`${B}/client-docs/vp-secret.pdf`, `${B}/usign/${ENV}/source.pdf`, `${A}/usign/${ENV2}/source.pdf`,
      `${A}/usign/${ENV}`, `${A}/client-docs/x.pdf`, `${A}/client-docs/${ENV}/x.pdf`, `${A}/usign/${ENV}/../../${B}/x.pdf`,
      `usign/${A}/${ENV}/x.pdf`, ""]) {
      expect(usignPathInEnvelope(p, env), p).toBe(false);
      expect(usignSourcePathOk(p, env), p).toBe(false);
    }
    expect(usignPathInEnvelope(`${A}/usign/${ENV}/x.pdf`, { id: null, tenant_id: A })).toBe(false);
    expect(usignPathInEnvelope(`${A}/usign/${ENV}/x.pdf`, { id: ENV, tenant_id: null })).toBe(false);
    expect(usignPathInEnvelope(`/usign/${ENV}/x.pdf`, { id: ENV, tenant_id: "" })).toBe(false);
  });
  it("accepts start-agreement-esign's agreement only as the source of its own entity's envelope", () => {
    const agr = { id: ENV, tenant_id: A, business_entity_id: ENT };
    expect(usignSourcePathOk(`agreements/${ENT}-1712345678901.pdf`, agr)).toBe(true);
    expect(usignPathInEnvelope(`agreements/${ENT}-1712345678901.pdf`, agr)).toBe(false); // never a sealed path
    expect(usignSourcePathOk(`agreements/${ENT2}-1712345678901.pdf`, agr)).toBe(false);
    expect(usignSourcePathOk(`agreements/${ENT}-1712345678901.pdf`, env)).toBe(false);
    expect(usignSourcePathOk(`agreements/${ENT}-1/x.pdf`, agr)).toBe(false);
    expect(usignSourcePathOk(`agreements/${ENT}.pdf`, agr)).toBe(false);
    expect(usignSourcePathOk(`other/${ENT}-1.pdf`, agr)).toBe(false);
    expect(usignSourcePathOk(`agreements/-1.pdf`, { id: ENV, tenant_id: A, business_entity_id: "" })).toBe(false);
  });
});

describe("qualificationPathOk (rule qualification)", () => {
  it("accepts the qualification's own employee folder", () => {
    expect(qualificationPathOk(`${A}/${EMP}/${QUAL}/1712-cert.pdf`, A, EMP)).toBe(true);
  });
  it("refuses another tenant, another employee, a bare folder and a missing id", () => {
    expect(qualificationPathOk(`${B}/${EMP_B}/${QUAL}/x.pdf`, A, EMP)).toBe(false);
    expect(qualificationPathOk(`${A}/${EMP_B}/${QUAL}/x.pdf`, A, EMP)).toBe(false);
    expect(qualificationPathOk(`${A}/${EMP}`, A, EMP)).toBe(false);
    expect(qualificationPathOk(`${EMP}/${A}/x.pdf`, A, EMP)).toBe(false);
    expect(qualificationPathOk(`${A}/${EMP}/x.pdf`, A, null)).toBe(false);
    expect(qualificationPathOk(`${A}/${EMP}/x.pdf`, null, EMP)).toBe(false);
    expect(qualificationPathOk(`/${EMP}/x.pdf`, "", EMP)).toBe(false);
    expect(qualificationPathOk(`${A}//x.pdf`, A, "")).toBe(false);
  });
});

describe("tenantFolderPathOk (rule tenant: document_compliance)", () => {
  it("accepts the tenant's folder of either bucket", () => {
    expect(tenantFolderPathOk(`${A}/${EMP}/worker-uploads/x.pdf`, A)).toBe(true);
    expect(tenantFolderPathOk(`${A}/staff/x.pdf`, A)).toBe(true);
  });
  it("refuses another tenant's folder and the tenant id further down", () => {
    expect(tenantFolderPathOk(`${B}/${EMP_B}/worker-uploads/x.pdf`, A)).toBe(false);
    expect(tenantFolderPathOk(`${B}/${A}/x.pdf`, A)).toBe(false);
    expect(tenantFolderPathOk(A, A)).toBe(false);
    expect(tenantFolderPathOk(`${A}/x.pdf`, null)).toBe(false);
    expect(tenantFolderPathOk("/x.pdf", "")).toBe(false);
  });
});

describe("pmIntakePathOk (rule pm_entity)", () => {
  it("accepts the intake's own plan manager's folder of pm-invoices", () => {
    expect(pmIntakePathOk(`${ENT}/${SUB}/invoice.pdf`, "pm-invoices", ENT)).toBe(true);
    expect(pmIntakePathOk(`${ENT}/${SUB}/invoice.pdf`, null, ENT)).toBe(true);
    expect(pmIntakePathOk(`${ENT}/${SUB}/invoice.pdf`, undefined, ENT)).toBe(true);
  });
  it("refuses another plan manager's folder and another bucket", () => {
    expect(pmIntakePathOk(`${ENT2}/${SUB}/invoice.pdf`, "pm-invoices", ENT)).toBe(false);
    expect(pmIntakePathOk(`${ENT}/${SUB}/invoice.pdf`, "files", ENT)).toBe(false);
    expect(pmIntakePathOk(`${ENT}/${SUB}/invoice.pdf`, "", ENT)).toBe(false);
    expect(pmIntakePathOk(ENT, "pm-invoices", ENT)).toBe(false);
    expect(pmIntakePathOk(`${ENT}/x.pdf`, "pm-invoices", null)).toBe(false);
    expect(pmIntakePathOk("/x.pdf", "pm-invoices", "")).toBe(false);
  });
});

describe("claimFilePathOk (check-claim)", () => {
  it("accepts the claim's own upload, as submit-form stores it", () => {
    expect(claimFilePathOk(`claims/${SUB}/${QUAL}.pdf`, SUB)).toBe(true);
  });
  it("refuses another submission's upload, the plan uploads and other shapes", () => {
    for (const p of [`claims/${SUB2}/${QUAL}.pdf`, `ndis-intake/${SUB}/${QUAL}.pdf`, `claims/${SUB}/a/b.pdf`, `claims/${SUB}`,
      `${SUB}/claims/x.pdf`, `claims/${SUB}/../${SUB2}/x.pdf`, ""]) {
      expect(claimFilePathOk(p, SUB), p).toBe(false);
    }
    expect(claimFilePathOk(`claims/${SUB}/x.pdf`, null)).toBe(false);
    expect(claimFilePathOk("claims//x.pdf", "")).toBe(false);
  });
});

describe("participantReportPathOk (participant-reports sign)", () => {
  it("accepts a report the upload action stored for this participant", () => {
    expect(participantReportPathOk(`${A}/participant-reports/${CLIENT}/${QUAL}-report.pdf`, A, CLIENT)).toBe(true);
  });
  it("refuses any other shape", () => {
    expect(participantReportPathOk(`${B}/participant-reports/${CLIENT}/x.pdf`, A, CLIENT)).toBe(false);
    expect(participantReportPathOk(`${A}/participant-reports/${EMP}/x.pdf`, A, CLIENT)).toBe(false);
    expect(participantReportPathOk(`client-docs/${A}/${CLIENT}/x.pdf`, A, CLIENT)).toBe(false);
    expect(participantReportPathOk(`${A}/participant-reports/${CLIENT}/a/x.pdf`, A, CLIENT)).toBe(false);
    expect(participantReportPathOk(`${A}/other/${CLIENT}/x.pdf`, A, CLIENT)).toBe(false);
    expect(participantReportPathOk(`${A}/participant-reports/${CLIENT}/x.pdf`, null, CLIENT)).toBe(false);
    expect(participantReportPathOk(`${A}/participant-reports//x.pdf`, A, "")).toBe(false);
  });
});

describe("compliance paths", () => {
  it("a paid template is never inside a tenant's folder (rule platform)", () => {
    expect(compliancePlatformPathOk("templates/ndis/policy.pdf")).toBe(true);
    expect(compliancePlatformPathOk("policy.pdf")).toBe(true);
    expect(compliancePlatformPathOk(`${A}.pdf`)).toBe(true);
    expect(compliancePlatformPathOk(A)).toBe(true); // a top-level object named like a uuid is no tenant folder
    expect(compliancePlatformPathOk(`${A}/worker-cert.pdf`)).toBe(false);
    expect(compliancePlatformPathOk(`${CLIENT.toUpperCase()}/worker-cert.pdf`)).toBe(false); // hex letters upper-cased
    expect(compliancePlatformPathOk(`templates/../${A}/x.pdf`)).toBe(false);
    expect(compliancePlatformPathOk("")).toBe(false);
    expect(compliancePlatformPathOk(null)).toBe(false);
  });
  it("a buyer's logo is in their own folder", () => {
    expect(complianceLogoFolder("jo.smith+x@acme.com.au")).toBe("jo.smith_x_acme.com.au");
    const mine = "jo@acme.com";
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/logo-1712345.png`, mine)).toBe(true);
    expect(complianceLogoPathOk(`${complianceLogoFolder("eve@evil.com")}/logo-1712345.png`, mine)).toBe(false);
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/other-1712345.png`, mine)).toBe(false);
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/x/logo-1.png`, mine)).toBe(false);
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/logo-1.png`, "")).toBe(false);
    expect(complianceLogoPathOk(`/logo-1.png`, "")).toBe(false);
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/logo-1.png`, null)).toBe(false);
  });
});

describe("storedDocumentPathOk (print-document)", () => {
  it("a client document uses the files namespace; a document_compliance file the tenant's folder", () => {
    expect(storedDocumentPathOk("client_document", `client-docs/${A}/${CLIENT}/x.pdf`, A)).toBe(true);
    expect(storedDocumentPathOk("client_document", `${A}/documents/x.pdf`, A)).toBe(true);
    expect(storedDocumentPathOk("document_compliance", `${A}/${EMP}/worker-uploads/x.pdf`, A)).toBe(true);
    expect(storedDocumentPathOk("document_compliance", `client-docs/${A}/x.pdf`, A)).toBe(false);
  });
  it("the shape the old includes() test let through is refused", () => {
    expect(storedDocumentPathOk("client_document", `${B}/${A}/x.pdf`, A)).toBe(false);
    expect(storedDocumentPathOk("document_compliance", `${B}/${A}/x.pdf`, A)).toBe(false);
    expect(storedDocumentPathOk("other_table", `${A}/x.pdf`, A)).toBe(false);
  });
});

describe("submissionTenantRefusal (check-claim, OBS-CHECKCLAIM)", () => {
  it("only the caller's own tenant's submission", () => {
    expect(submissionTenantRefusal(A, A)).toBeNull();
    expect(submissionTenantRefusal(B, A)).toBe("forbidden");
    expect(submissionTenantRefusal(A, null)).toBe("forbidden");
    expect(submissionTenantRefusal(null, A)).toBe("forbidden");
    expect(submissionTenantRefusal(null, null)).toBe("forbidden");
    expect(submissionTenantRefusal("", "")).toBe("forbidden");
  });
});

// The call sites: each edge function that opens a path read from a row checks it first. (No Deno runtime in CI, so
// these read the source, as worker-decisions-pr44.test.ts does for print-document.)
const fn = (p: string) => readFileSync(resolve(__dirname, "../../supabase/functions", p), "utf8");
function guardedBefore(src: string, guard: string, open: string) {
  const g = src.indexOf(guard);
  const o = src.indexOf(open);
  expect(g, `missing guard ${guard}`).toBeGreaterThanOrEqual(0);
  expect(o, `missing call ${open}`).toBeGreaterThanOrEqual(0);
  expect(g, `${guard} must come before ${open}`).toBeLessThan(o);
}

describe("edge call sites check the path before opening it", () => {
  it("usign/seal: the source must be the envelope's own", () => {
    const s = fn("usign/seal.ts");
    expect(s).toMatch(/import \{ usignSourcePathOk \} from "\.\.\/_shared\/storage-path\.ts"/);
    guardedBefore(s, 'if (!usignSourcePathOk(env.source_document_path, env)) return json({ error: "bad_document_path" }', ".download(env.source_document_path)");
  });
  it("usign/verify: the sealed copy and the certificate must be in the envelope's folder", () => {
    const s = fn("usign/verify.ts");
    guardedBefore(s, "if (!usignPathInEnvelope(env.sealed_document_path, env)", ".download(env.sealed_document_path)");
    guardedBefore(s, "|| (env.certificate_path && !usignPathInEnvelope(env.certificate_path, env))) {\n    return json({ error: \"bad_document_path\" }", ".createSignedUrl(env.certificate_path");
  });
  it("check-claim: the caller's tenant only, and the claim's own upload", () => {
    const s = fn("check-claim/index.ts");
    guardedBefore(s, 'admin.rpc("get_user_tenant_id", { _user_id: user.id })', "submissionTenantRefusal(sub.tenant_id, callerTenant)");
    guardedBefore(s, 'if (!sub || submissionTenantRefusal(sub.tenant_id, callerTenant)) return json(404', "resolveTenantAi(admin, sub.tenant_id)");
    guardedBefore(s, "if (!claimFilePathOk(filePath, sub.id)) return json(200", '.download(filePath)');
    guardedBefore(s, "if (!claimFilePathOk(filePath, sub.id)) return json(200", 'eq("path", filePath)');
  });
  it("compliance-doc-download: a platform template, and the buyer's own logo", () => {
    const s = fn("compliance-doc-download/index.ts");
    guardedBefore(s, "if (!compliancePlatformPathOk(doc.file_path)) return json(", ".createSignedUrl(doc.file_path");
    guardedBefore(s, "if (!compliancePlatformPathOk(doc.file_path)) return json(", ".download(doc.file_path)");
    guardedBefore(s, "if (profile.logo_path && complianceLogoPathOk(profile.logo_path, emailLc)) {", ".download(profile.logo_path)");
  });
  it("compliance-business-profile: attach and sign only the caller's own logo", () => {
    const s = fn("compliance-business-profile/index.ts");
    guardedBefore(s, "if (!complianceLogoPathOk(path, emailLc)) return json(", ".update({ logo_path: path })");
    guardedBefore(s, "if (!profile?.logo_path || !complianceLogoPathOk(profile.logo_path, emailLc)) return json({ url: null })", ".createSignedUrl(profile.logo_path");
    expect(s).toContain("const path = `${complianceLogoFolder(emailLc)}/logo-${Date.now()}.${ext}`;");
  });
  it("participant-reports, the qualification signers and remover, extract-provider-invoice, print-document", () => {
    guardedBefore(fn("participant-reports/index.ts"),
      "if (!participantReportPathOk(doc.file_path, participant.tenant_id, participantId)) return json(403", ".createSignedUrl(doc.file_path");
    const q = fn("qualification-signed-url/index.ts");
    expect(q).toContain(".select('id, tenant_id, employee_id, document_url')");
    guardedBefore(q, "if (!qualificationPathOk(qual.document_url, qual.tenant_id, qual.employee_id)) {\n    return json(", ".createSignedUrl(qual.document_url");
    guardedBefore(fn("worker-mobile-qualification-signed-url/index.ts"),
      "if (!qualificationPathOk(row.document_url, row.tenant_id, row.employee_id)) {\n    return json(", ".createSignedUrl(row.document_url");
    guardedBefore(fn("worker-mobile-qualification-upload/index.ts"),
      "&& qualificationPathOk(row.document_url, row.tenant_id, row.employee_id)) {\n    await admin.storage.from('qualification-documents').remove([row.document_url])",
      ".remove([row.document_url])");
    guardedBefore(fn("extract-provider-invoice/index.ts"),
      "if (!pmIntakePathOk(intake.file_path, intake.file_bucket, intake.entity_id)) {\n      return json(200", ".download(intake.file_path)");
    const pd = fn("print-document/index.ts");
    guardedBefore(pd, "if (!storedDocumentPathOk(table, path, tenantId)) {\n    throw new Error(\"path_not_in_tenant\")", ".createSignedUrl(path, 600)");
    expect(pd).not.toContain("path.includes(`/${tenantId}/`)");
  });
});
