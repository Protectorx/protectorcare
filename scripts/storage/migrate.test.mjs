import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyOne, objectPath, pool, sha256 } from "./migrate.mjs";

test("CLI separates --execute from manifest and output paths", async () => {
  const directory = await mkdtemp(join(tmpdir(), "storage-migrate-cli-"));
  const manifestPath = join(directory, "manifest.json");
  const outputPath = join(directory, "results.json");
  try {
    await writeFile(manifestPath, JSON.stringify({ version: 1, objects: [] }));
    await writeFile(outputPath, "stale", { mode: 0o644 });
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("./migrate.mjs", import.meta.url)),
      "copy", "--execute", manifestPath, outputPath,
    ], {
      encoding: "utf8",
      env: {
        ...process.env,
        SOURCE_SUPABASE_URL: "https://source.example.test",
        SOURCE_SERVICE_ROLE_KEY: "source-key",
        TARGET_SUPABASE_URL: "https://target.example.test",
        TARGET_SERVICE_ROLE_KEY: "target-key",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { verified: 0, failed: 0, output: outputPath });
    assert.deepEqual(JSON.parse(await readFile(outputPath, "utf8")), {
      version: 1, direction: "source-to-target", results: [],
    });
    assert.equal((await stat(outputPath)).mode & 0o777, 0o600);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("object paths retain hierarchy and escape each segment", () => {
  assert.equal(objectPath("private bucket", "tenant/a file#1.pdf"), "private%20bucket/tenant/a%20file%231.pdf");
  assert.equal(sha256(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("pool bounds concurrency and preserves per-object failures", async () => {
  let active = 0;
  let maximum = 0;
  const result = await pool([1, 2, 3], async (value) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 15));
    active -= 1;
    if (value === 2) throw new Error("synthetic failure");
    return { status: "verified", value };
  }, 2);
  assert.equal(maximum, 2);
  assert.equal(result[0].status, "verified");
  assert.equal(result[1].status, "failed");
  assert.equal(result[2].status, "verified");
});

test("copy verifies bytes and quarantine state, and refuses a different existing object", async () => {
  const sourceBytes = new TextEncoder().encode("synthetic clean file");
  const targetObjects = new Map();
  let targetScan = null;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.url === "/storage/v1/object/docs/tenant/a.pdf" && req.method === "GET" && req.headers.authorization === "Bearer source-key") {
      res.writeHead(200); res.end(sourceBytes); return;
    }
    if (req.url === "/storage/v1/object/docs/tenant/a.pdf" && req.method === "GET" && req.headers.authorization === "Bearer target-key") {
      if (!targetObjects.has("row")) { res.writeHead(404); res.end("{}"); return; }
      res.writeHead(200); res.end(targetObjects.get("row")); return;
    }
    if (req.url === "/storage/v1/object/docs/tenant/a.pdf" && req.method === "POST") {
      targetObjects.set("row", body); res.writeHead(200); res.end("{}"); return;
    }
    if (req.url?.startsWith("/rest/v1/upload_scans") && req.method === "POST") {
      targetScan = JSON.parse(body.toString()); res.writeHead(201); res.end(); return;
    }
    if (req.url?.startsWith("/rest/v1/upload_scans") && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(targetScan ? [targetScan] : [])); return;
    }
    res.writeHead(500); res.end("unexpected test request");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const source = { url: base, key: "source-key" };
  const target = { url: base, key: "target-key" };
  const row = {
    bucket: "docs", path: "tenant/a.pdf", metadata: { size: sourceBytes.byteLength, mimetype: "application/pdf" },
    tenant_id: "00000000-0000-0000-0000-000000000001", submission_id: null,
    sha256: sha256(sourceBytes), declared_type: "application/pdf", detected_type: "application/pdf",
    size_bytes: sourceBytes.byteLength, scan_status: "infected", scan_engine: "clamav", scan_detail: "synthetic",
    scanned_at: "2026-07-01T00:00:00+00:00", created_at: "2026-07-01T00:00:00+00:00",
  };
  try {
    const copied = await copyOne(source, target, row);
    assert.equal(copied.status, "verified");
    assert.equal(targetScan.scan_status, "infected", "infected files must not become clean during migration");
    assert.equal(targetScan.scan_engine, row.scan_engine);
    assert.equal(targetScan.created_at, row.created_at);
    assert.equal(sha256(targetObjects.get("row")), row.sha256);
    await assert.rejects(copyOne(source, target, { ...row, sha256: "0".repeat(64) }), /source SHA-256/);
    targetObjects.set("row", new TextEncoder().encode("different"));
    await assert.rejects(copyOne(source, target, row), /refusing to overwrite/);
  } finally {
    server.close();
  }
});
