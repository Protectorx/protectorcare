// @vitest-environment node
// Board task SEC6 (owner decision 25 Dec 2026): after its subscription ends an organisation keeps read-only access and
// export for 30 days, then access stops and a scheduled purge deletes its data and files. The database decides and
// is pinned by supabase/tests/tenant_lapse_purge_regression.sql; this pins what the app shows and the edge route that
// removes a purged organisation's stored files.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closedWallText, fromServerLapse, lapseLastDay, lapseLastDayText, readOnlyBannerText } from "@/lib/trial";
import { PURGE_REMOVE_CHUNK, purgeBatches } from "../../supabase/functions/_shared/tenant-purge-files";
import { crc32, zipStoreParts } from "@/lib/zip-store";
import { exportAllData, exportAllFiles, listAllFiles, zipEntryName, type ExportClient } from "@/lib/tenant-export";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const at = (text: string, needle: string) => {
  const i = text.indexOf(needle);
  if (i < 0) throw new Error(`not found: ${needle}`);
  return i;
};

describe("the read-only window in the app", () => {
  // the window closes at local midnight; the last readable day is the day before
  const closes = new Date(2027, 0, 25, 0, 0, 0);

  it("maps the server's answer, and an unknown access state reads as open", () => {
    expect(fromServerLapse({ access: "read_only", closes_at: closes.toISOString(), window_days: 30, last_day: "24 Jan 2027" }))
      .toEqual({ access: "read_only", closesAt: closes, lastDay: "24 Jan 2027", windowDays: 30 });
    expect(fromServerLapse({ access: "closed", closes_at: null })?.access).toBe("closed");
    expect(fromServerLapse({ access: "something else" })?.access).toBe("open");
    expect(fromServerLapse(null)).toBeNull();
    expect(fromServerLapse({ access: "read_only", closes_at: "not a date" })?.closesAt).toBeNull();
  });

  it("names the last readable day, what read-only means and what happens after it", () => {
    expect(lapseLastDay(closes).getDate()).toBe(24);
    const admin = readOnlyBannerText({ access: "read_only", closesAt: closes, windowDays: 30 }, true);
    expect(admin).toContain(`until the end of ${new Date(2027, 0, 24).toLocaleDateString("en-AU")}`);
    expect(admin).toContain("nothing can be created or changed");
    expect(admin).toContain("data and files will be deleted");
    expect(admin).toContain("Renew");
    const worker = readOnlyBannerText({ access: "read_only", closesAt: null, windowDays: 30 }, false);
    expect(worker).toContain("for 30 days");
    expect(worker).toContain("Ask your organisation's admin to renew");
    expect(worker).not.toContain("Download all your data");
    expect(admin).toContain("Download all your data");
  });

  it("gives the last day as the server does, in the organisation's time zone, when it has it", () => {
    const l = { access: "read_only" as const, closesAt: closes, lastDay: "24 Jan 2027", windowDays: 30 };
    expect(lapseLastDayText(l)).toBe("24 Jan 2027");
    expect(readOnlyBannerText(l, true)).toContain("until the end of 24 Jan 2027");
    expect(closedWallText({ ...l, access: "closed" }, false)).toContain("ended on 24 Jan 2027");
  });

  it("once closed, says the data is due to be deleted and how to stop it", () => {
    const text = closedWallText({ access: "closed", closesAt: closes, windowDays: 30 }, true);
    expect(text).toContain(`ended on ${new Date(2027, 0, 24).toLocaleDateString("en-AU")}`);
    expect(text).toContain("due to be deleted");
    expect(text).toContain("Renew now");
  });

  it("the gate shows the app with the banner while read-only, and the wall only once closed", () => {
    const s = src("src/components/TrialGate.tsx");
    expect(s).toContain('dbUntyped.rpc("tenant_lapse_status", { _tenant_id: tenantId })');
    const readOnly = at(s, 'if (status.state === "expired" && lapse?.access !== "closed") {');
    const wall = at(s, 'if (status.state === "expired" && !isTrialPathAllowed(location.pathname)) {');
    expect(readOnly).toBeLessThan(wall);
    expect(s.slice(readOnly, wall)).toContain("{children}");
    expect(s.slice(readOnly, wall)).toContain("<DownloadAllData />");
  });
});

describe("billing/purge-files", () => {
  it("groups claimed files by bucket, each path once, in remove() calls of at most 100", () => {
    const rows = [
      ...Array.from({ length: 150 }, (_, i) => ({ purge_id: "p", bucket_id: "files", name: `t/${String(i).padStart(3, "0")}`, attempts: 1 })),
      { purge_id: "p", bucket_id: "worker-documents", name: "t/a.pdf", attempts: 1 },
      { purge_id: "p", bucket_id: "files", name: "t/000", attempts: 1 },
    ];
    const batches = purgeBatches(rows);
    expect(PURGE_REMOVE_CHUNK).toBe(100);
    expect(batches.map(([b, n]) => [b, n.length])).toEqual([["files", 100], ["files", 50], ["worker-documents", 1]]);
    expect(new Set(batches.flatMap(([, n]) => n)).size).toBe(151);
    expect(purgeBatches([{ purge_id: "p", bucket_id: "", name: "x", attempts: 0 }])).toEqual([]);
  });

  it("is a service-role route that records every remove() call's outcome", () => {
    const s = src("supabase/functions/billing/purge-files.ts");
    const gate = at(s, 'if (!isServiceRoleAuth(req)) return json(403, { error: "forbidden" });');
    expect(gate).toBeLessThan(at(s, 'admin.rpc("tenant_purge_pending_files"'));
    const remove = at(s, "await admin.storage.from(bucket).remove(names)");
    const record = at(s, 'admin.rpc("record_tenant_purge_files"');
    expect(remove).toBeLessThan(record);
    expect(s).toContain("_removed: !rmErr");
    expect(s).toContain('return json(500, { error: "claim_failed"');
    expect(s).toContain('return json(500, { error: "record_failed"');
    const index = src("supabase/functions/billing/index.ts");
    expect(index).toContain('import { handler as purgeFiles } from "./purge-files.ts";');
    expect(index).toContain('"purge-files": purgeFiles,');
  });
});

// a stored-entry ZIP, read back the way an unzip tool does: end record, central directory, local headers
function readZip(bytes: Uint8Array): Array<{ name: string; data: Uint8Array; crc: number }> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(dv.getUint32(end, true)).toBe(0x06054b50);
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const out: Array<{ name: string; data: Uint8Array; crc: number }> = [];
  for (let i = 0; i < count; i++) {
    expect(dv.getUint32(p, true)).toBe(0x02014b50);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.slice(p + 46, p + 46 + nameLen));
    expect(dv.getUint32(local, true)).toBe(0x04034b50);
    const lName = dv.getUint16(local + 26, true);
    const data = bytes.slice(local + 30 + lName, local + 30 + lName + size);
    out.push({ name, data, crc });
    p += 46 + nameLen;
  }
  return out;
}
const concat = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) { all.set(x, o); o += x.length; }
  return all;
};

describe("the export's ZIP writer", () => {
  it("computes CRC-32 as the format defines it", () => {
    expect(crc32(new TextEncoder().encode("hello"))).toBe(0x3610a686);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("writes stored entries an unzip tool reads back, names in UTF-8", () => {
    const enc = new TextEncoder();
    const zip = concat(zipStoreParts([
      { name: "data/clients.json", data: enc.encode('[{"name":"Zoë"}]') },
      { name: "files/ü/a.pdf", data: new Uint8Array([1, 2, 3, 255]) },
    ], new Date(2027, 0, 24, 10, 30)));
    const back = readZip(zip);
    expect(back.map((e) => e.name)).toEqual(["data/clients.json", "files/ü/a.pdf"]);
    expect(new TextDecoder().decode(back[0].data)).toBe('[{"name":"Zoë"}]');
    expect(Array.from(back[1].data)).toEqual([1, 2, 3, 255]);
    expect(back.every((e) => e.crc === crc32(e.data))).toBe(true);
  });
});

describe("the organisation's own export", () => {
  const fake = (pages: Record<string, Array<{ rows: unknown[]; next: string | null }>>, files: Array<{ bucket_id: string; name: string; size: number }>, unreadable = new Set<string>()) => {
    const calls: Array<[string, Record<string, unknown> | undefined]> = [];
    const client: ExportClient = {
      rpc: async <T,>(fn: string, args?: Record<string, unknown>) => {
        calls.push([fn, args]);
        if (fn === "tenant_export_tables") return { data: Object.keys(pages).map((t) => ({ table_name: t })) as T, error: null };
        if (fn === "tenant_export_rows") {
          const list = pages[String(args?._table)];
          const i = args?._after == null ? 0 : Number(String(args._after).replace("p", ""));
          return { data: list[i] as T, error: null };
        }
        if (fn === "tenant_export_files") {
          // pages of two, as the server pages them (by 1,000)
          const i = args?._after == null ? 0 : Number(args._after);
          const page = files.slice(i, i + 2);
          return { data: { files: page, next: i + 2 < files.length ? String(i + 2) : null } as T, error: null };
        }
        return { data: null, error: { message: "unexpected " + fn } };
      },
      download: async (bucket, name) => (unreadable.has(name) ? null : new Blob([`${bucket}:${name}`])),
    };
    return { client, calls };
  };

  it("pages every table to its end and zips each as JSON, with the file list and a README", async () => {
    const { client, calls } = fake({
      clients: [{ rows: [{ id: 1 }, { id: 2 }], next: "p1" }, { rows: [{ id: 3 }], next: null }],
      shifts: [{ rows: [{ id: "s" }], next: null }],
    }, [{ bucket_id: "files", name: "t/a.pdf", size: 4 }]);
    const { blob, tables, rows } = await exportAllData(client);
    expect([tables, rows]).toEqual([2, 4]);
    expect(calls.filter(([fn]) => fn === "tenant_export_rows").map(([, a]) => [a?._table, a?._after])).toEqual([["clients", null], ["clients", "p1"], ["shifts", null]]);
    const entries = readZip(new Uint8Array(await blob.arrayBuffer()));
    expect(entries.map((e) => e.name)).toEqual(["data/clients.json", "data/shifts.json", "files.csv", "README.txt"]);
    expect(JSON.parse(new TextDecoder().decode(entries[0].data))).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(new TextDecoder().decode(entries[2].data)).toBe("bucket,path,size_bytes\r\nfiles,t/a.pdf,4");
  });

  it("zips the stored files in parts, and lists the ones it could not read", async () => {
    const { client } = fake({}, [
      { bucket_id: "files", name: "t/1.pdf", size: 10 }, { bucket_id: "files", name: "t/2.pdf", size: 10 },
      { bucket_id: "worker-documents", name: "t/3.pdf", size: 10 },
    ], new Set(["t/2.pdf"]));
    const blobs: Blob[] = [];
    const res = await exportAllFiles(client, (b) => { blobs.push(b); }, undefined, 15);
    const parts: string[][] = [];
    for (const b of blobs) parts.push(readZip(new Uint8Array(await b.arrayBuffer())).map((e) => e.name));
    expect(res).toEqual({ parts: 2, files: 2, failed: 1 });
    expect(parts).toEqual([["files/t/1.pdf", "not-downloaded.csv"], ["worker-documents/t/3.pdf"]]);
  });
});

describe("edge functions that write with the service role ask whether the organisation is open first", () => {
  const WRITE = /\.(insert|upsert|update|delete)\(|inviteUserByEmail|createUser\(|generateLink|enqueueTrackedEmail\(/;
  const fns = [
    "invite-entity-member", "portal-invite", "send-family-access", "seed-demo-data", "worker-mobile-issue-invite",
    "create-auditor", "basiq-connect", "proda-activate-device", "tenant-email-domain", "invite-entity-worker",
    // SEC6F
    "auto-reorder", "submit-form", "participant-reports",
  ];
  it.each(fns)("%s checks before its first write", (fn) => {
    const s = src(`supabase/functions/${fn}/index.ts`);
    expect(s).toMatch(/import \{ checkTenantWritable \} from ["']\.\.\/_shared\/tenant-access\.ts["']/);
    const check = at(s, "await checkTenantWritable(");
    // seed-demo-data writes through its RPCs and the shared seeder
    const firstWrite = fn === "seed-demo-data" ? s.search(/\.rpc\("clear_demo_data"/) : s.search(WRITE);
    expect(firstWrite).toBeGreaterThan(check);
    expect(s.slice(check, check + 400)).toMatch(/if \(!writable\.ok\)/);
  });

  it("deliver-webhooks parks a closed organisation's deliveries before sending any (SEC6F)", () => {
    const s = src("supabase/functions/deliver-webhooks/index.ts");
    const check = at(s, 'db.rpc("tenant_read_open", { _tenant_id: d.tenant_id })');
    expect(check).toBeLessThan(at(s, "await fetch("));
    // a failed check sends nothing now; closed is parked with its reason
    expect(s).toContain("readOpen.set(d.tenant_id, openErr ? null : open === true);");
    expect(s).toContain("if (tenantOpen === null) continue;");
    expect(s.slice(check, check + 700)).toMatch(/status: "dead", last_error: ORGANISATION_CLOSED/);
    // and a closed organisation's whole queue is parked in one step before the batch is taken
    const bulk = at(s, '.eq("tenant_id", w.tenant_id).eq("status", "pending");');
    expect(bulk).toBeLessThan(at(s, 'const { data: due, error } = await db.from("webhook_deliveries")'));
    expect(s.slice(bulk - 400, bulk)).toContain('if (openErr || open !== false) continue;');
  });

  it("the accounting routes check through their owner resolver", () => {
    const s = src("supabase/functions/_shared/accounting/owner.ts");
    const check = at(s, "await checkTenantWritable(admin, tenantId)");
    expect(check).toBeLessThan(at(s, 'return { kind: "tenant", ownerId: tenantId, tenantId };'));
    for (const r of ["connect", "sync"]) {
      expect(src(`supabase/functions/accounting/${r}.ts`)).toContain("await resolveAccountingOwner(admin, user.id);");
    }
    // disconnecting stays possible while read-only, so the provider's access can be revoked before the purge
    expect(src("supabase/functions/accounting/disconnect.ts")).toContain("await resolveAccountingOwner(admin, user.id, { allowReadOnly: true });");
    expect(s).toContain('admin.rpc("tenant_read_open", { _tenant_id: tenantId })');
  });

  it("the check fails closed and names the refusal", () => {
    const s = src("supabase/functions/_shared/tenant-access.ts");
    expect(s).toContain('admin.rpc("tenant_access_open", { _tenant_id: tenantId })');
    expect(s).toContain('if (error) {');
    expect(s).toContain('error: "entitlement_check_failed"');
    expect(s).toContain('if (data !== true) return { ok: false, status: 403, body: { error: "organisation_read_only"');
  });
});

describe("the export's file list and names", () => {
  it("pages the file list to its end", async () => {
    const files = Array.from({ length: 5 }, (_, i) => ({ bucket_id: "files", name: `t/${i}.pdf`, size: 1 }));
    const client: ExportClient = {
      rpc: async <T,>(fn: string, args?: Record<string, unknown>) => {
        const i = args?._after == null ? 0 : Number(args._after);
        return { data: { files: files.slice(i, i + 2), next: i + 2 < files.length ? String(i + 2) : null } as T, error: fn === "tenant_export_files" ? null : { message: fn } };
      },
      download: async () => null,
    };
    expect((await listAllFiles(client)).map((f) => f.name)).toEqual(files.map((f) => f.name));
  });

  it("keeps every entry inside the archive", () => {
    expect(zipEntryName("files", "../../etc/passwd")).toBe("files/etc/passwd");
    expect(zipEntryName("files", "/abs/./x.pdf")).toBe("files/abs/x.pdf");
    expect(zipEntryName("files", "a\\..\\b.pdf")).toBe("files/a/b.pdf");
    expect(zipEntryName("", "")).toBe("unnamed");
  });
});
