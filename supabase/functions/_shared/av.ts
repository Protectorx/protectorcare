// Anti-malware scan adapter for uploaded files. Provider is chosen at runtime by AV_PROVIDER, so the
// scanning tool is an operator config choice (like the AI provider), never hardcoded — critically,
// never a public-sharing scanner (e.g. VirusTotal public API) that would leak participant PII.
//
//   AV_PROVIDER = "clamav"       → POST bytes to AV_CLAMAV_URL (a self-hosted ClamAV HTTP wrapper;
//                                  the bundled one lives in /clamav — see clamav/README.md).
//                                  RECOMMENDED for NDIS PII: free, in-region, no sub-processor.
//                                  Set AV_CLAMAV_TOKEN to send a bearer token if the endpoint requires one.
//   AV_PROVIDER = "cloudmersive" → Cloudmersive Virus Scan API, AV_CLOUDMERSIVE_KEY (set no-retention).
//   AV_PROVIDER = "scanii"       → Scanii API, AV_SCANII_KEY:AV_SCANII_SECRET (basic auth).
//   AV_PROVIDER unset            → { status: "unconfigured" } → caller keeps the file QUARANTINED.
//
// FAIL-CLOSED: any provider error, timeout, or missing config resolves to a non-'clean' status, so an
// unscannable file is never treated as safe. Only an explicit clean verdict clears the quarantine.

export type ScanStatus = "clean" | "infected" | "error" | "unconfigured";
export interface ScanResult { status: ScanStatus; engine?: string; detail?: string }

const TIMEOUT_MS = 20_000;

async function withTimeout<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try { return await p; } finally { clearTimeout(t); }
}

export function avProvider(): string | null {
  const p = (Deno.env.get("AV_PROVIDER") || "").trim().toLowerCase();
  return p || null;
}

/** Scan a buffer. Returns a verdict; anything other than {status:'clean'} keeps the file quarantined. */
export async function scanBytes(bytes: Uint8Array, filename: string): Promise<ScanResult> {
  const provider = avProvider();
  if (!provider) return { status: "unconfigured", detail: "AV_PROVIDER not set" };
  try {
    switch (provider) {
      case "clamav":       return await scanClamav(bytes);
      case "cloudmersive": return await scanCloudmersive(bytes, filename);
      case "scanii":       return await scanScanii(bytes, filename);
      default:             return { status: "error", detail: `unknown AV_PROVIDER '${provider}'` };
    }
  } catch (e) {
    // Fail closed — an errored scan is NOT a clean file.
    return { status: "error", engine: provider, detail: (e as Error)?.message?.slice(0, 200) ?? "scan_failed" };
  }
}

// ── ClamAV over HTTP (self-hosted; e.g. clamav-rest / clamd-rest). ────────────
// Expects a JSON or text response indicating clean/infected. We support the common shapes.
async function scanClamav(bytes: Uint8Array): Promise<ScanResult> {
  const url = Deno.env.get("AV_CLAMAV_URL");
  if (!url) return { status: "error", engine: "clamav", detail: "AV_CLAMAV_URL not set" };
  const token = (Deno.env.get("AV_CLAMAV_TOKEN") || "").trim();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const form = new FormData();
  form.append("file", new Blob([bytes]), "upload.bin");
  const r = await withTimeout(fetch(url.replace(/\/+$/, "") + "/scan", { method: "POST", body: form, headers }));
  const text = await r.text();
  if (!r.ok) return { status: "error", engine: "clamav", detail: `http ${r.status}` };
  // clamav-rest returns e.g. {"Status":"OK"} / {"Status":"FOUND","Description":"Eicar-Test-Signature"}
  let status = "", detail = "";
  try { const j = JSON.parse(text); status = String(j.Status ?? j.status ?? ""); detail = String(j.Description ?? j.detail ?? ""); }
  catch { status = /clean|ok|not\s*infected/i.test(text) ? "OK" : (/found|infected|virus/i.test(text) ? "FOUND" : ""); }
  if (/ok|clean/i.test(status)) return { status: "clean", engine: "clamav" };
  if (/found|infected/i.test(status)) return { status: "infected", engine: "clamav", detail: detail || "signature match" };
  return { status: "error", engine: "clamav", detail: `unrecognised response: ${text.slice(0, 120)}` };
}

// ── Cloudmersive Virus Scan API ──────────────────────────────────────────────
async function scanCloudmersive(bytes: Uint8Array, filename: string): Promise<ScanResult> {
  const key = Deno.env.get("AV_CLOUDMERSIVE_KEY");
  if (!key) return { status: "error", engine: "cloudmersive", detail: "AV_CLOUDMERSIVE_KEY not set" };
  const form = new FormData();
  form.append("inputFile", new Blob([bytes]), filename || "upload.bin");
  const r = await withTimeout(fetch("https://api.cloudmersive.com/virus/scan/file", {
    method: "POST", headers: { Apikey: key }, body: form,
  }));
  if (!r.ok) return { status: "error", engine: "cloudmersive", detail: `http ${r.status}` };
  const j = await r.json();
  if (j?.CleanResult === true) return { status: "clean", engine: "cloudmersive" };
  const names = Array.isArray(j?.FoundViruses) ? j.FoundViruses.map((v: { VirusName?: string }) => v.VirusName).filter(Boolean).join(", ") : "";
  return { status: "infected", engine: "cloudmersive", detail: names || "threat detected" };
}

// ── Scanii API ───────────────────────────────────────────────────────────────
async function scanScanii(bytes: Uint8Array, filename: string): Promise<ScanResult> {
  const keyPair = Deno.env.get("AV_SCANII_KEY"); const secret = Deno.env.get("AV_SCANII_SECRET");
  if (!keyPair || !secret) return { status: "error", engine: "scanii", detail: "AV_SCANII_KEY/SECRET not set" };
  const auth = "Basic " + btoa(`${keyPair}:${secret}`);
  const form = new FormData();
  form.append("file", new Blob([bytes]), filename || "upload.bin");
  const r = await withTimeout(fetch("https://api.scanii.com/v2.2/files", { method: "POST", headers: { Authorization: auth }, body: form }));
  if (!r.ok) return { status: "error", engine: "scanii", detail: `http ${r.status}` };
  const j = await r.json();
  const findings = Array.isArray(j?.findings) ? j.findings : [];
  if (findings.length === 0) return { status: "clean", engine: "scanii" };
  return { status: "infected", engine: "scanii", detail: findings.join(", ").slice(0, 200) };
}
