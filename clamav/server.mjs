// HTTP scan API in front of a local clamd. Contract matches supabase/functions/_shared/av.ts
// (AV_PROVIDER=clamav): POST /scan with a multipart `file` field → JSON
//   { "Status": "OK" }                              (clean)
//   { "Status": "FOUND", "Description": "<sig>" }   (infected)
//   { "Status": "ERROR", "Description": "<why>" }   (anything else → the caller keeps the file QUARANTINED)
// GET /health → 200 only when clamd is actually reachable (used by the platform health check).
//
// FAIL-CLOSED by construction: any path that can't produce a definite clean verdict returns a
// non-OK status, so an unscannable file is never reported as safe.

import http from "node:http";
import Busboy from "busboy";
import NodeClam from "clamscan";

const PORT = Number(process.env.PORT || 8080);
const CLAMD_HOST = process.env.CLAMD_HOST || "127.0.0.1";
const CLAMD_PORT = Number(process.env.CLAMD_PORT || 3310);
const AUTH_TOKEN = (process.env.AV_AUTH_TOKEN || "").trim();
const MAX_BYTES = Number(process.env.MAX_SCAN_BYTES || 100 * 1024 * 1024); // 100 MB

let clam = null;
let clamError = "initialising";

async function initClam() {
  try {
    clam = await new NodeClam().init({
      removeInfected: false,
      debugMode: false,
      clamdscan: {
        host: CLAMD_HOST,
        port: CLAMD_PORT,
        timeout: 60_000,
        localFallback: false,
        active: true,
      },
      preference: "clamdscan",
    });
    clamError = null;
    console.log(`[av] connected to clamd ${CLAMD_HOST}:${CLAMD_PORT}`);
  } catch (e) {
    clam = null;
    clamError = e?.message || String(e);
    console.error("[av] clamd init failed:", clamError);
  }
}

function send(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function authorised(req) {
  if (!AUTH_TOKEN) return true;
  return (req.headers["authorization"] || "") === `Bearer ${AUTH_TOKEN}`;
}

async function handleScan(req, res) {
  if (!authorised(req)) return send(res, 401, { Status: "ERROR", Description: "unauthorised" });
  if (!clam) await initClam();
  if (!clam) return send(res, 503, { Status: "ERROR", Description: `clamd unavailable: ${clamError}` });

  let bb;
  try {
    bb = Busboy({ headers: req.headers, limits: { files: 1, fileSize: MAX_BYTES } });
  } catch {
    return send(res, 400, { Status: "ERROR", Description: "invalid multipart request" });
  }

  let gotFile = false;
  let tooBig = false;

  bb.on("file", async (_name, stream, _info) => {
    gotFile = true;
    // Exceeding the size cap truncates the stream — a truncated scan could false-clean a large
    // infected file, so treat the overflow as an error (fail closed) instead of scanning a prefix.
    stream.on("limit", () => { tooBig = true; stream.unpipe?.(); });
    try {
      const { isInfected, viruses } = await clam.scanStream(stream);
      if (tooBig) return send(res, 413, { Status: "ERROR", Description: `file exceeds ${MAX_BYTES} byte scan limit` });
      if (isInfected === true) return send(res, 200, { Status: "FOUND", Description: (viruses || []).join(", ") || "signature match" });
      if (isInfected === false) return send(res, 200, { Status: "OK" });
      return send(res, 502, { Status: "ERROR", Description: "clamd could not scan the stream" });
    } catch (e) {
      stream.resume(); // drain so the socket closes cleanly
      return send(res, 502, { Status: "ERROR", Description: String(e?.message || "scan failed").slice(0, 200) });
    }
  });

  bb.on("error", (e) => send(res, 400, { Status: "ERROR", Description: String(e?.message || "upload error").slice(0, 200) }));
  bb.on("close", () => { if (!gotFile) send(res, 400, { Status: "ERROR", Description: "no file field in request" }); });

  req.pipe(bb);
}

async function handleHealth(res) {
  if (!clam) await initClam();
  if (!clam) return send(res, 503, { status: "unavailable", detail: clamError });
  try {
    const clamd = await clam.getVersion();
    return send(res, 200, { status: "ok", clamd });
  } catch (e) {
    clam = null; // force re-init on next request
    return send(res, 503, { status: "unavailable", detail: String(e?.message || "clamd unreachable") });
  }
}

const server = http.createServer((req, res) => {
  const path = (req.url || "/").split("?")[0];
  if (req.method === "GET" && (path === "/health" || path === "/")) return void handleHealth(res);
  if (req.method === "POST" && path === "/scan") return void handleScan(req, res);
  send(res, 404, { Status: "ERROR", Description: "not found" });
});

server.listen(PORT, () => console.log(`[av] scan API listening on :${PORT}`));
initClam();
