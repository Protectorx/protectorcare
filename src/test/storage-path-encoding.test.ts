// Task #12 round 5 (FIXES5 J1, H1-ENC): a stored storage path is judged as the storage service resolves it.
//
// Round 4's verifier showed "{A}/usign/{env}/%2e%2e/%2e%2e/%2e%2e/{B}/client-docs/secret.pdf" passing both the database
// rule (public.storage_path_ok) and the edge helper (supabase/functions/_shared/storage-path.ts): @supabase/storage-js
// puts the path into the request URL as it is, the WHATWG URL parser (fetch) reads "%2e" as "." and drops the dot
// segments, so the service role opened tenant B's object. Both judges now decode each segment until no "%XX" escape is
// left and apply the bucket rule to the segments as written and as decoded. ONE case list pins both: this file reads
// src/test/fixtures/storage-paths.json, supabase/tests/storage_path_ties_regression.sql has the same rows inline, and the
// last test below fails if the two lists differ.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claimFilePathOk,
  complianceLogoFolder,
  complianceLogoPathOk,
  compliancePlatformPathOk,
  filesPathInTenant,
  objectPathSegments,
  objectPathViews,
  participantReportPathOk,
  pmIntakePathOk,
  qualificationPathOk,
  storedDocumentPathOk,
  tenantFolderPathOk,
  usignPathInEnvelope,
  usignSourcePathOk,
} from "../../supabase/functions/_shared/storage-path";

type PathCase = { id: string; rule: string; path: string; ok: boolean };
const FIXTURE = JSON.parse(readFileSync(join(process.cwd(), "src", "test", "fixtures", "storage-paths.json"), "utf8")) as {
  ids: Record<string, string>;
  cases: PathCase[];
};
const IDS = FIXTURE.ids;
const CASES = FIXTURE.cases;
const fill = (p: string) => p.replace(/\{([A-Z0-9_]+)\}/g, (m, k: string) => IDS[k] ?? m);
const A = IDS.A;
const B = IDS.B;
const ENV = IDS.ENV;
const EMP = IDS.EMP;
const ENT = IDS.ENT;

// The rule each case names, through the edge helpers (the row is tenant {A}, envelope {ENV}, employee {EMP}, entity {ENT}).
function judge(rule: string, path: string): boolean[] {
  const env = { id: ENV, tenant_id: A, business_entity_id: null };
  switch (rule) {
    case "files":
      return [filesPathInTenant(path, A), storedDocumentPathOk("client_document", path, A)];
    case "usign":
      return [usignPathInEnvelope(path, env), usignSourcePathOk(path, env)];
    case "qualification":
      return [qualificationPathOk(path, A, EMP)];
    case "tenant":
      return [tenantFolderPathOk(path, A), storedDocumentPathOk("document_compliance", path, A)];
    case "pm_entity":
      return [pmIntakePathOk(path, "pm-invoices", ENT), pmIntakePathOk(path, null, ENT)];
    case "platform":
      return [compliancePlatformPathOk(path)];
    default:
      throw new Error(`unknown rule ${rule}`);
  }
}

// What the storage service opens for a path: storage-js builds `${url}/object/${bucket}/${path}` without encoding it,
// fetch parses that with the WHATWG URL parser (dot segments, "%2e" included, are removed; "\" is "/"; "?" and "#" end
// the path), and the storage API decodes the object name once more (find-my-way's wildcard parameter; a malformed escape
// fails the request). null: the request fails or leaves the object route.
function resolveLikeStorage(bucket: string, path: string): { bucket: string; key: string } | null {
  const u = new URL(`https://project.supabase.co/storage/v1/object/${bucket}/${path}`);
  const m = /^\/storage\/v1\/object\/([^/]+)\/(.*)$/.exec(u.pathname);
  if (!m) return null;
  try {
    return { bucket: decodeURIComponent(m[1]), key: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}
const BUCKET: Record<string, string> = {
  files: "files", usign: "files", qualification: "qualification-documents", tenant: "worker-documents",
  pm_entity: "pm-invoices", platform: "compliance-docs",
};

describe("the shared cases (src/test/fixtures/storage-paths.json), which the SQL suite runs too", () => {
  it("cover every rule, the writers' file names and the verifier's encoded variants", () => {
    const ids = new Set(CASES.map((c) => c.id));
    expect(ids.size).toBe(CASES.length);
    for (const rule of ["files", "usign", "qualification", "tenant", "pm_entity", "platform"]) {
      expect(CASES.some((c) => c.rule === rule && c.ok), `${rule}: a writer's path`).toBe(true);
      expect(CASES.some((c) => c.rule === rule && !c.ok && c.id.includes("/encoded/")), `${rule}: an encoded variant`).toBe(true);
    }
    const paths = CASES.map((c) => c.path).join("\n");
    for (const variant of ["%2e%2e", ".%2e", "%2e.", "%2E%2E", "%2e%2E", "%252e", "%25252e", "%2f", "%2F", "%5c", "%c0%ae", "%00"]) {
      expect(paths, variant).toContain(variant);
    }
    for (const id of ["files/writer/spaces-and-brackets", "files/writer/unicode", "files/writer/percent-sign", "files/writer/escaped-space"]) {
      expect(CASES.find((c) => c.id === id)?.ok, id).toBe(true);
    }
  });

  it.each(CASES.map((c) => [c.id, c.rule, c.path, c.ok] as const))("%s", (_id, rule, path, ok) => {
    for (const got of judge(rule, fill(path))) expect(got).toBe(ok);
  });

  it("every accepted path opens an object inside the row's namespace, or nothing (as the storage service resolves it)", () => {
    for (const c of CASES.filter((x) => x.ok)) {
      const r = resolveLikeStorage(BUCKET[c.rule], fill(c.path));
      if (r === null) continue; // e.g. "50% off.pdf": the storage API refuses the malformed escape
      expect(r.bucket, c.id).toBe(BUCKET[c.rule]);
      for (const got of judge(c.rule, r.key)) expect(got, `${c.id} resolves to ${r.key}`).toBe(true);
    }
  });

  it("the verifier's variants did leave the namespace (why the decoded form is judged)", () => {
    const r = resolveLikeStorage("files", `${A}/usign/${ENV}/%2e%2e/%2e%2e/%2e%2e/${B}/client-docs/secret.pdf`);
    expect(r).toEqual({ bucket: "files", key: `${B}/client-docs/secret.pdf` });
    expect(resolveLikeStorage("pm-invoices", `${ENT}/%2e%2e/%2e%2e/files/${B}/x.pdf`)).toEqual({ bucket: "files", key: `${B}/x.pdf` });
    expect(resolveLikeStorage("files", `${A}/.%2e/${B}/x.pdf`)?.key).toBe(`${B}/x.pdf`);
    // a double escape survives the URL parser and is decoded once by the storage API: the key holds "%2e%2e" literally
    expect(resolveLikeStorage("files", `${A}/%252e%252e/${B}/x.pdf`)?.key).toBe(`${A}/%2e%2e/${B}/x.pdf`);
  });

  it("the SQL suite runs exactly these cases (the same list, inline)", () => {
    const sql = readFileSync(join(process.cwd(), "supabase", "tests", "storage_path_ties_regression.sql"), "utf8");
    const begin = sql.indexOf("-- storage-paths: begin");
    const end = sql.indexOf("-- storage-paths: end");
    expect(begin, "storage_path_ties_regression.sql has no '-- storage-paths: begin' block").toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
    expect(sql.lastIndexOf("-- storage-paths: begin")).toBe(begin);
    // Only rows that run: comments (-- ... and /* ... */) are dropped first, string literals kept whole.
    const code = sql.slice(begin, end).replace(/('(?:[^']|'')*')|--[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str?: string) => str ?? " ");
    const lit = "'((?:[^']|'')*)'";
    const un = (v: string) => v.replace(/''/g, "'");
    const rows = [...code.matchAll(new RegExp(`\\(\\s*${lit}\\s*,\\s*${lit}\\s*,\\s*${lit}\\s*,\\s*(true|false)\\s*\\)`, "g"))]
      .map((m) => ({ id: un(m[1]), rule: un(m[2]), path: un(m[3]), ok: m[4] === "true" }));
    expect(rows).toEqual(CASES);
    // the same uuids for the placeholders
    for (const [k, v] of Object.entries(IDS)) expect(sql, k).toContain(`'{${k}}', '${v}'`);
  });
});

describe("objectPathViews: the path as written and as resolved", () => {
  it("decodes escapes repeatedly and keeps a '%' that starts no escape", () => {
    expect(objectPathViews("a/My%20file.pdf")).toEqual({ written: ["a", "My%20file.pdf"], resolved: ["a", "My file.pdf"] });
    expect(objectPathSegments("a/%2541")).toEqual(["a", "A"]);
    expect(objectPathSegments("a/%4%41")).toEqual(["a", "J"]);
    expect(objectPathSegments("a/50% off")).toEqual(["a", "50% off"]);
    expect(objectPathSegments("a/100%")).toEqual(["a", "100%"]);
    expect(objectPathSegments("a/x%2")).toEqual(["a", "x%2"]);
    expect(objectPathSegments("a/%%41")).toEqual(["a", "%A"]);
  });
  it("refuses a decoded dot segment, slash, backslash, control character or non-ASCII byte", () => {
    for (const bad of ["a/%2e", "a/%2E%2e", "a/.%2e", "a/%2e.", "a/%252e%252e", "a/%%32%65", "a/%2f", "a/b%2Fc", "a/%5C", "a/%00",
      "a/%1f", "a/%7F", "a/%80", "a/%C3%A9", "a/%c0%ae", "a/%25%30%30"]) {
      expect(objectPathViews(bad), bad).toBeNull();
    }
  });
});

describe("the encoded variants on every edge helper", () => {
  const SUB = IDS.S;
  const climb = (n: number) => Array.from({ length: n }, () => "%2e%2e").join("/");
  it("usign: seal's source, verify's sealed copy and session's source", () => {
    const env = { id: ENV, tenant_id: A, business_entity_id: ENT };
    for (const v of ["%2e%2e", ".%2e", "%2e.", "%2E%2E", "%252e%252e"]) {
      const p = `${A}/usign/${ENV}/${v}/${v}/${v}/${B}/client-docs/secret.pdf`;
      expect(usignPathInEnvelope(p, env), p).toBe(false);
      expect(usignSourcePathOk(p, env), p).toBe(false);
    }
    expect(usignSourcePathOk(`agreements/${ENT}-1.pdf`, env)).toBe(true);
    expect(usignSourcePathOk(`agreements/${ENT}-1/%2e%2e/%2e%2e/${B}/x.pdf`, env)).toBe(false);
    expect(usignSourcePathOk(`agreements/${ENT}-%2e%2e%2f%2e%2e%2f${B}%2fx.pdf`, env)).toBe(false);
    expect(usignSourcePathOk(`agreements/%37${ENT.slice(1)}-1.pdf`, env)).toBe(false);
  });
  it("check-claim, participant-reports, the compliance logo", () => {
    expect(claimFilePathOk(`claims/${SUB}/%2e%2e`, SUB)).toBe(false);
    expect(claimFilePathOk(`claims/${SUB}/..%2f${IDS.Q}.pdf`, SUB)).toBe(false);
    expect(claimFilePathOk(`claims/${SUB}/${IDS.Q}%2epdf`, SUB)).toBe(true); // one segment that decodes to "<uuid>.pdf"
    expect(participantReportPathOk(`${A}/participant-reports/${IDS.C}/%2e%2e`, A, IDS.C)).toBe(false);
    expect(participantReportPathOk(`${A}/participant-reports/${IDS.C}/x%2f..%2f..%2f..%2f${B}%2fx.pdf`, A, IDS.C)).toBe(false);
    const mine = "jo@acme.com";
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/logo-%2e%2e%2f%2e%2e%2fother%2flogo-1.png`, mine)).toBe(false);
    expect(complianceLogoPathOk(`${complianceLogoFolder(mine)}/logo-1%2epng`, mine)).toBe(true);
  });
  it("qualifications, worker documents, pm intakes and the platform templates", () => {
    expect(qualificationPathOk(`${A}/${EMP}/${climb(2)}/${B}/${IDS.EMP_B}/cert.pdf`, A, EMP)).toBe(false);
    expect(tenantFolderPathOk(`${A}/${climb(1)}/${B}/doc.pdf`, A)).toBe(false);
    expect(pmIntakePathOk(`${ENT}/${climb(1)}/${IDS.ENT2}/inv.pdf`, "pm-invoices", ENT)).toBe(false);
    expect(pmIntakePathOk(`${ENT}/${climb(2)}/files/${B}/x.pdf`, null, ENT)).toBe(false);
    expect(compliancePlatformPathOk(`templates/${climb(1)}/${B}/doc.pdf`)).toBe(false);
    expect(compliancePlatformPathOk(`%3${B.slice(0, 1)}${B.slice(1)}/doc.pdf`)).toBe(false);
    expect(storedDocumentPathOk("client_document", `client-docs/${A}/${IDS.C}/${climb(3)}/${B}/x.pdf`, A)).toBe(false);
    expect(storedDocumentPathOk("document_compliance", `${A}/.%2E/${B}/x.pdf`, A)).toBe(false);
  });
});

// The edge functions that had their own prefix test (startsWith on the raw text) now use the helper.
const fn = (p: string) => readFileSync(join(process.cwd(), "supabase", "functions", p), "utf8");
function guardedBefore(src: string, guard: string, open: string) {
  const g = src.indexOf(guard);
  const o = src.indexOf(open);
  expect(g, `missing guard ${guard}`).toBeGreaterThanOrEqual(0);
  expect(o, `missing call ${open}`).toBeGreaterThanOrEqual(0);
  expect(g, `${guard} must come before ${open}`).toBeLessThan(o);
}
describe("edge call sites that judged the raw text", () => {
  it("usign-public/session: the envelope's own folder, through the helper", () => {
    const s = fn("usign-public/session.ts");
    expect(s).toMatch(/import \{ usignPathInEnvelope \} from "\.\.\/_shared\/storage-path\.ts"/);
    guardedBefore(s, 'if (!usignPathInEnvelope(envelope.source_document_path, envelope)) return json({ error: "bad_document_path" }',
      '.createSignedUrl(envelope.source_document_path');
    expect(s).not.toContain(".startsWith(prefix)");
  });
  it("mportal-document-url: a plain key once decoded, before the link is signed", () => {
    const s = fn("mportal-document-url/index.ts");
    expect(s).toMatch(/import \{ objectPathSegments \} from "\.\.\/_shared\/storage-path\.ts"/);
    guardedBefore(s, 'if (!objectPathSegments(doc.path)) return json({ error: "document_not_found" }, 404);', ".createSignedUrl(doc.path");
  });
  it("bulk-upload-compliance: the caller's tenant folder, as resolved, before the upload", () => {
    const s = fn("bulk-upload-compliance/index.ts");
    expect(s).toMatch(/import \{ tenantFolderPathOk \} from "\.\.\/_shared\/storage-path\.ts"/);
    guardedBefore(s, "!tenantFolderPathOk(storagePath, tenantId)", ".upload(storagePath");
  });
});
