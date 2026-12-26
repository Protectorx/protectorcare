// The organisation's own export (SEC6): every row of every one of its tables, and every stored file, zipped in the
// browser. The server decides what may be read (tenant_export_tables, tenant_export_rows, tenant_export_files:
// administrators only, while the organisation is open or in its read-only window, credentials left out); this only
// pages through it and packs it.
import { zipStore, type ZipEntry, ZIP_MAX_ENTRIES } from "@/lib/zip-store";

type RpcResult<T> = { data: T | null; error: { message: string } | null };
export interface ExportClient {
  rpc: <T = unknown>(fn: string, args?: Record<string, unknown>) => PromiseLike<RpcResult<T>>;
  download: (bucket: string, name: string) => Promise<Blob | null>;
}

export interface ExportProgress {
  step: "tables" | "rows" | "files";
  done: number;
  total: number;
  label?: string;
}

const PAGE = 1000;
/** Files are zipped in parts of at most this many bytes (well under the format's 4 GB). */
export const FILE_PART_BYTES = 400 * 1024 * 1024;

const enc = new TextEncoder();

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function rpcOrThrow<T>(client: ExportClient, fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export interface FileRow { bucket_id: string; name: string; size: number | null }

/** Every stored file, page by page (the data API caps a single answer, so the list is never cut short). */
export async function listAllFiles(client: ExportClient): Promise<FileRow[]> {
  const out: FileRow[] = [];
  let after: string | null = null;
  for (;;) {
    const page: { files: FileRow[]; next: string | null } = await rpcOrThrow(client, "tenant_export_files", { _after: after, _limit: 1000 });
    out.push(...(page?.files ?? []));
    after = page?.next ?? null;
    if (!after) return out;
  }
}

/** A safe path inside the archive: no leading slash, no "." or ".." segments, forward slashes only. */
export function zipEntryName(...parts: string[]): string {
  const segs = parts.join("/").replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== "." && p !== "..");
  return segs.join("/") || "unnamed";
}

/** Every table's rows as data/<table>.json, the list of stored files as files.csv, and a README. */
export async function exportAllData(client: ExportClient, onProgress?: (p: ExportProgress) => void): Promise<{ blob: Blob; tables: number; rows: number }> {
  const tables = (await rpcOrThrow<Array<{ table_name: string }>>(client, "tenant_export_tables")) ?? [];
  const entries: ZipEntry[] = [];
  let totalRows = 0;
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i];
    onProgress?.({ step: "rows", done: i, total: tables.length, label: t.table_name });
    const rows: unknown[] = [];
    let after: string | null = null;
    for (;;) {
      const page: { rows: unknown[]; next: string | null } = await rpcOrThrow(client, "tenant_export_rows", { _table: t.table_name, _after: after, _limit: PAGE });
      rows.push(...(page?.rows ?? []));
      after = page?.next ?? null;
      if (!after) break;
    }
    totalRows += rows.length;
    entries.push({ name: zipEntryName("data", `${t.table_name}.json`), data: enc.encode(JSON.stringify(rows, null, 1)) });
  }
  const files = await listAllFiles(client);
  const csv = ["bucket,path,size_bytes", ...files.map((f) => [f.bucket_id, f.name, f.size ?? ""].map(csvCell).join(","))].join("\r\n");
  entries.push({ name: "files.csv", data: enc.encode(csv) });
  entries.push({
    name: "README.txt",
    data: enc.encode(
      [
        "Your organisation's records from ProtectorCare.",
        "",
        "data/<table>.json  every row of each of your tables, as JSON (one file per table), including the tables",
        "                   that hang off them, such as invoice lines and order items.",
        "files.csv          every stored file (bucket and path). Download them with \"Download your files\".",
        "",
        "Left out: sign-in tokens, passwords, keys and other credentials, sessions, and each login's own",
        "notifications and help chats.",
        "Encrypted values (clients' NDIS and aged care numbers, workers' bank and super details, firms' bank",
        "accounts) are included decrypted, under the column name without _enc. Tax file numbers are not: only",
        "their mask (tfn_mask) is included. Messages encrypted in the browser stay encrypted.",
        `Exported ${new Date().toISOString()}: ${tables.length} tables, ${totalRows} rows, ${files.length} files listed.`,
      ].join("\r\n"),
    ),
  });
  onProgress?.({ step: "rows", done: tables.length, total: tables.length });
  return { blob: zipStore(entries), tables: tables.length, rows: totalRows };
}

/** The stored files, zipped in parts; each finished part is handed to `onPart`. Files that cannot be read are listed
 *  in the part's not-downloaded.csv. */
export async function exportAllFiles(
  client: ExportClient,
  onPart: (blob: Blob, part: number) => void,
  onProgress?: (p: ExportProgress) => void,
  partBytes: number = FILE_PART_BYTES,
): Promise<{ parts: number; files: number; failed: number }> {
  const files = await listAllFiles(client);
  let part = 0;
  let entries: ZipEntry[] = [];
  let bytes = 0;
  let failedRows: string[] = [];
  let failed = 0;
  let saved = 0;
  const flush = () => {
    if (entries.length === 0 && failedRows.length === 0) return;
    if (failedRows.length) entries.push({ name: "not-downloaded.csv", data: enc.encode(["bucket,path", ...failedRows].join("\r\n")) });
    part += 1;
    onPart(zipStore(entries), part);
    entries = [];
    bytes = 0;
    failedRows = [];
  };
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    onProgress?.({ step: "files", done: i, total: files.length, label: f.name });
    let blob: Blob | null = null;
    try {
      blob = await client.download(f.bucket_id, f.name);
    } catch {
      blob = null;
    }
    if (!blob) {
      failed += 1;
      failedRows.push([f.bucket_id, f.name].map(csvCell).join(","));
      continue;
    }
    const data = new Uint8Array(await blob.arrayBuffer());
    if (entries.length > 0 && (bytes + data.length > partBytes || entries.length >= ZIP_MAX_ENTRIES - 2)) flush();
    entries.push({ name: zipEntryName(f.bucket_id, f.name), data });
    bytes += data.length;
    saved += 1;
  }
  flush();
  onProgress?.({ step: "files", done: files.length, total: files.length });
  return { parts: part, files: saved, failed };
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
