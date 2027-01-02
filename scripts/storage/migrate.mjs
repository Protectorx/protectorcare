import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const SCAN_FIELDS = ["tenant_id", "submission_id", "sha256", "declared_type", "detected_type", "size_bytes", "scan_status", "scan_engine", "scan_detail", "scanned_at", "created_at"];
const MAX_BYTES = Number(process.env.STORAGE_MIGRATION_MAX_BYTES ?? 100 * 1024 * 1024);
const CONCURRENCY = Math.min(4, Math.max(1, Number(process.env.STORAGE_MIGRATION_CONCURRENCY ?? 2)));

export const objectPath = (bucket, path) => `${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`;
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function pgEnvironment(connection) {
  const url = new URL(connection);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("database URL must be postgres/postgresql");
  return {
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.slice(1),
    PGSSLMODE: url.searchParams.get("sslmode") ?? "require",
    PGCONNECT_TIMEOUT: "10",
    PGOPTIONS: "-c default_transaction_read_only=on -c statement_timeout=60000",
  };
}

async function psql(connection, sql) {
  const child = spawn("psql", ["-X", "--no-psqlrc", "-v", "ON_ERROR_STOP=1", "-At", "-c", sql], {
    env: { ...process.env, ...pgEnvironment(connection) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  if (code !== 0) throw new Error(`psql failed (${code}): ${stderr.slice(0, 1000)}`);
  return stdout.trim();
}

async function snapshot(connection) {
  const sql = `select coalesce(json_agg(x order by x.bucket, x.path), '[]'::json) from (
      select o.id::text as object_id, o.bucket_id as bucket, o.name as path, o.metadata,
        s.tenant_id, s.submission_id, s.sha256, s.declared_type, s.detected_type,
        s.size_bytes, s.scan_status::text, s.scan_engine, s.scan_detail, s.scanned_at, s.created_at
      from storage.objects o
      left join public.upload_scans s on s.bucket = o.bucket_id and s.path = o.name
    ) x;`;
  const output = await psql(connection, sql);
  const objects = JSON.parse(output || "[]");
  return { version: 1, captured_at: new Date().toISOString(), objects };
}

function endpoint(env, prefix) {
  const url = env[`${prefix}_SUPABASE_URL`];
  const key = env[`${prefix}_SERVICE_ROLE_KEY`];
  if (!url || !key) throw new Error(`${prefix}_SUPABASE_URL and ${prefix}_SERVICE_ROLE_KEY are required`);
  return { url: url.replace(/\/$/, ""), key };
}

async function request(side, path, options = {}) {
  const response = await fetch(`${side.url}${path}`, {
    ...options,
    headers: { authorization: `Bearer ${side.key}`, apikey: side.key, ...options.headers },
    redirect: "manual",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    throw new Error(`storage API ${response.status}: ${body}`);
  }
  return response;
}

function verifyMetadata(row, bytes) {
  const digest = sha256(bytes);
  const size = Number(row.size_bytes ?? row.metadata?.size);
  if (Number.isFinite(size) && size !== bytes.byteLength) throw new Error(`size mismatch: expected ${size}, got ${bytes.byteLength}`);
  if (row.sha256 && row.sha256 !== digest) throw new Error("source SHA-256 differs from upload_scans");
  return { sha256: digest, size_bytes: bytes.byteLength };
}

async function readObject(side, row) {
  const response = await request(side, `/storage/v1/object/${objectPath(row.bucket, row.path)}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) throw new Error(`object exceeds ${MAX_BYTES}-byte migration limit`);
  return bytes;
}

async function readScan(side, row) {
  const query = new URLSearchParams({ bucket: `eq.${row.bucket}`, path: `eq.${row.path}`, select: SCAN_FIELDS.join(",") });
  const response = await request(side, `/rest/v1/upload_scans?${query}`);
  const rows = await response.json();
  return rows[0] ?? null;
}

function scanDifferences(expected, actual) {
  if (!actual) return ["upload_scans row is missing"];
  return SCAN_FIELDS.flatMap((field) => {
    const left = expected[field] ?? null;
    const right = actual[field] ?? null;
    return Object.is(left, right) || String(left) === String(right) ? [] : [`${field}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`];
  });
}

export async function copyOne(source, target, row) {
  if (!row.bucket || !row.path || row.path.startsWith("/") || row.path.split("/").includes("..")) throw new Error("unsafe or missing object path");
  const bytes = await readObject(source, row);
  const verified = verifyMetadata(row, bytes);
  const scan = row.scan_status ? Object.fromEntries(SCAN_FIELDS.map((field) => [field, row[field] ?? null])) : null;
  if (scan) {
    scan.sha256 = row.sha256 ?? verified.sha256;
    scan.size_bytes = row.size_bytes ?? verified.size_bytes;
    scan.bucket = row.bucket;
    scan.path = row.path;
  }

  let existing = null;
  try { existing = await readObject(target, row); } catch (error) {
    if (!/storage API (400|404)/.test(error.message)) throw error;
  }
  if (existing) {
    if (sha256(existing) !== verified.sha256) throw new Error("target already contains different bytes; refusing to overwrite");
  } else {
    await request(target, `/storage/v1/object/${objectPath(row.bucket, row.path)}`, {
      method: "POST",
      headers: {
        "content-type": row.metadata?.mimetype || row.declared_type || "application/octet-stream",
        "cache-control": row.metadata?.cacheControl || "max-age=3600",
        "x-upsert": "false",
      },
      body: bytes,
    });
  }
  const copied = await readObject(target, row);
  const targetVerification = verifyMetadata({ ...row, ...verified }, copied);
  if (targetVerification.sha256 !== verified.sha256) throw new Error("target SHA-256 verification failed");

  if (scan) {
    await request(target, "/rest/v1/upload_scans?on_conflict=bucket,path", {
      method: "POST",
      headers: { "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(scan),
    });
    const differences = scanDifferences(scan, await readScan(target, row));
    if (differences.length) throw new Error(`quarantine parity failed: ${differences.join("; ")}`);
  }
  return { bucket: row.bucket, path: row.path, ...verified, scan_status: scan?.scan_status ?? null, status: "verified" };
}

export async function pool(items, worker, concurrency = CONCURRENCY) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = await worker(items[index]); }
      catch (error) { results[index] = { bucket: items[index].bucket, path: items[index].path, status: "failed", error: error.message }; }
    }
  });
  await Promise.all(lanes);
  return results;
}

async function save(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  // writeFile's mode only applies when creating a file; tighten reused paths too.
  await chmod(path, 0o600);
}

async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const [command, manifestPath, outputPath, ...unexpected] = args.filter((arg) => arg !== "--execute");
  if (!manifestPath || unexpected.length || (execute && command !== "copy")) {
    throw new Error("usage: migrate.mjs snapshot OUT.json | copy [--execute] MANIFEST.json OUT.json | verify MANIFEST.json");
  }
  if (command === "snapshot") {
    if (!process.env.SOURCE_DATABASE_URL) throw new Error("SOURCE_DATABASE_URL is required");
    await save(manifestPath, await snapshot(process.env.SOURCE_DATABASE_URL));
    console.log(`Snapshot written with mode 0600: ${manifestPath}`);
    return;
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.version !== 1 || !Array.isArray(manifest.objects)) throw new Error("invalid migration manifest");
  const source = endpoint(process.env, "SOURCE");
  const target = endpoint(process.env, "TARGET");
  if (command === "copy") {
    if (!execute) {
      console.log(JSON.stringify({ dry_run: true, objects: manifest.objects.length, note: "no bytes or metadata written; rerun with --execute" }));
      return;
    }
    const results = await pool(manifest.objects, (row) => copyOne(source, target, row));
    if (!outputPath) throw new Error("copy requires an output result path");
    await save(outputPath, { version: 1, direction: "source-to-target", results });
    const failed = results.filter((r) => r.status !== "verified");
    console.log(JSON.stringify({ verified: results.length - failed.length, failed: failed.length, output: outputPath }));
    if (failed.length) process.exitCode = 1;
    return;
  }
  if (command === "verify") {
    const results = await pool(manifest.objects, async (row) => {
      const bytes = await readObject(target, row);
      verifyMetadata(row, bytes);
      const differences = row.scan_status ? scanDifferences(row, await readScan(target, row)) : [];
      if (differences.length) throw new Error(differences.join("; "));
      return { bucket: row.bucket, path: row.path, status: "verified" };
    });
    console.log(JSON.stringify({ verified: results.filter((r) => r.status === "verified").length, failed: results.filter((r) => r.status === "failed").length, failures: results.filter((r) => r.status === "failed") }, null, 2));
    if (results.some((r) => r.status === "failed")) process.exitCode = 1;
    return;
  }
  throw new Error(`unknown command ${command}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
