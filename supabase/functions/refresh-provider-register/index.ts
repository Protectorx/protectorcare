// Pull the OFFICIAL provider registers directly and load them into public.provider_register,
// so registration verification (validate_provider_registration) runs against live data.
//
// Sources are configured in public.provider_register_sources (program, url, format, is_active).
// For each active source this fetches the published file with a browser User-Agent (the NDIS
// Commission / ACQSC / data.gov.au endpoints 403 non-browser agents), parses CSV or XLSX,
// maps columns BY HEADER NAME (same tolerant logic as scripts/load-provider-register.mjs),
// and REPLACES that program+source's rows (staged, then swapped in one transaction). On failure it keeps the existing rows and alerts
// platform admins — a stale register is safer than an empty one. After a successful refresh it
// runs auto_validate_provider_registrations() so verifications update immediately.
//
// CSV is parsed natively; XLSX support is lazy-loaded (esm.sh) only when needed, so the
// function boots even though the edge bundler can't pull the SheetJS CDN.
//
// Invoked by the quarterly cron (service-role) or on demand by a platform admin. A body
// { source_id } refreshes one source; { program, url, format, source_label } runs an ad-hoc
// source without persisting config (used for testing).
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

const FIELD_MATCHERS: Record<string, Array<(h: string) => boolean>> = {
  registration_number: [
    (h) => h.includes("registrationnumber"),
    (h) => h.includes("providerregistration"),
    (h) => h.includes("approvedprovider") && h.includes("number"),
    (h) => h.includes("providernumber"),
    (h) => h.includes("napsid"),
    (h) => h === "providerid" || h.includes("providerid"),
  ],
  legal_name: [
    (h) => h.includes("legalname"),
    (h) => h.includes("entityname"),
    (h) => h.includes("providername") || h.includes("organisationname") || h.includes("organizationname"),
    (h) => h === "name",
  ],
  abn: [(h) => h === "abn" || h.includes("abn")],
  status: [(h) => h.includes("registrationstatus"), (h) => h === "status"],
  state: [(h) => h.includes("stateterritory"), (h) => h === "state" || h.includes("state")],
  effective_from: [(h) => h.includes("effectivefrom") || h.includes("registrationstart") || h.includes("startdate") || h.includes("dateofeffect")],
  effective_to: [(h) => h.includes("effectiveto") || h.includes("registrationend") || h.includes("enddate") || h.includes("expiry")],
};

function cleanStatus(s: unknown): string {
  const v = norm(s);
  if (!v) return "registered";
  if (v.includes("suspend")) return "suspended";
  if (v.includes("revoke") || v.includes("cancel")) return "revoked";
  if (v.includes("expire")) return "expired";
  return "registered";
}

function toISODate(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

// Minimal RFC-4180-ish CSV parser (quotes, escaped "", CRLF/LF). Returns rows of strings.
function parseCsv(text: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c === "\r") { /* skip */ }
    else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

async function toRows(bytes: Uint8Array, format: string): Promise<string[][]> {
  if (format === "xlsx") {
    const XLSX: any = await import("https://esm.sh/xlsx@0.18.5");
    const wb = XLSX.read(bytes, { type: "array", cellDates: false });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: "" }) as string[][];
  }
  return parseCsv(new TextDecoder().decode(bytes));
}

interface Rec {
  registration_number: string; legal_name: string | null; abn: string | null;
  status: string; state: string | null; effective_from: string | null; effective_to: string | null;
}

function mapRows(rows: string[][]): Rec[] {
  if (rows.length < 2) throw new Error("file has no data rows");
  const headers = rows[0].map((h) => norm(h));
  const mapping: Record<string, number> = {};
  for (const [field, matchers] of Object.entries(FIELD_MATCHERS)) {
    let idx = -1;
    for (const m of matchers) { idx = headers.findIndex(m); if (idx >= 0) break; }
    mapping[field] = idx;
  }
  if (mapping.registration_number < 0) {
    throw new Error("no registration-number column found (headers: " + rows[0].join(", ").slice(0, 200) + ")");
  }
  const cell = (r: string[], field: string) => (mapping[field] >= 0 ? r[mapping[field]] : "");
  const out: Rec[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const number = String(cell(r, "registration_number") ?? "").trim();
    if (!number) continue;
    out.push({
      registration_number: number,
      legal_name: String(cell(r, "legal_name") ?? "").trim() || null,
      abn: String(cell(r, "abn") ?? "").trim() || null,
      status: cleanStatus(cell(r, "status")),
      state: String(cell(r, "state") ?? "").trim() || null,
      effective_from: toISODate(cell(r, "effective_from")),
      effective_to: toISODate(cell(r, "effective_to")),
    });
  }
  return out;
}

async function ingestSource(sb: any, src: { program: string; source_label: string; url: string; format: string }): Promise<number> {
  if (!/^https?:\/\//i.test(src.url)) throw new Error("url must be http(s)");
  const res = await fetch(src.url, {
    headers: { "User-Agent": BROWSER_UA, "Accept": "text/csv,application/vnd.ms-excel,application/octet-stream,*/*" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`fetch failed: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const records = mapRows(await toRows(bytes, src.format));

  const seen = new Set<string>();
  const deduped = records.filter((r) => { const k = norm(r.registration_number); if (!k || seen.has(k)) return false; seen.add(k); return true; });
  if (deduped.length === 0) throw new Error("no rows with a registration number");

  // Stage every row first, then swap in ONE transaction (provider_register_swap). The live register
  // is only touched after all chunks landed; a failed chunk discards the staged run and leaves the
  // previous register intact. (It used to delete first and insert in chunks, so a failure mid-way
  // left the register truncated or empty for the daily revalidation to act on.)
  const version = new Date().toISOString().slice(0, 10);
  const runId = crypto.randomUUID();
  try {
    for (let i = 0; i < deduped.length; i += 500) {
      const chunk = deduped.slice(i, i + 500).map((r) => ({
        run_id: runId, program: src.program, registration_number: r.registration_number, legal_name: r.legal_name,
        abn: r.abn, status: r.status, state: r.state, source: src.source_label, source_version: version,
        effective_from: r.effective_from, effective_to: r.effective_to,
      }));
      const { error } = await sb.from("provider_register_staging").insert(chunk);
      if (error) throw new Error(`staging insert failed: ${error.message}`);
    }
    const { data: loaded, error: swapErr } = await sb.rpc("provider_register_swap", {
      p_run_id: runId, p_program: src.program, p_source: src.source_label, p_expected: deduped.length,
    });
    if (swapErr) throw new Error(`register swap failed: ${swapErr.message}`);
    return Number(loaded ?? deduped.length);
  } catch (e) {
    const { error: discardErr } = await sb.rpc("provider_register_discard_run", { p_run_id: runId });
    if (discardErr) console.error("could not discard staged provider-register run", runId, discardErr.message);
    throw e;
  }
}

async function notifyPlatformAdmins(sb: any, title: string, message: string) {
  const { data: platform } = await sb.from("tenants").select("id").eq("is_platform", true).order("created_at").limit(1).maybeSingle();
  if (!platform?.id) return;
  const { data: roleRows } = await sb.from("user_roles").select("user_id").eq("role", "platform_admin");
  for (const uid of (roleRows ?? []).map((r: any) => r.user_id)) {
    await sb.from("notifications").insert({
      tenant_id: platform.id, user_id: uid, title, message, type: "warning", is_read: false, link: "/admin/ndis-providers",
    });
  }
}

serveWithSentry("refresh-provider-register", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceKey);

  let authorized = isServiceRoleAuth(req);
  if (!authorized) {
    const bearer = (req.headers.get("Authorization") || "").replace(/^bearer\s+/i, "").trim();
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (bearer && bearer !== anonKey) {
      const { data: { user } } = await sb.auth.getUser(bearer);
      if (user) {
        const { data: roleRow } = await sb.from("user_roles").select("user_id").eq("user_id", user.id).eq("role", "platform_admin").maybeSingle();
        authorized = !!roleRow;
      }
    }
  }
  if (!authorized) return json({ error: "Unauthorized" }, 401);

  const body = await req.json().catch(() => ({} as any));

  let sources: Array<{ id?: string; program: string; source_label: string; url: string; format: string }> = [];
  if (body?.program && body?.url) {
    sources = [{ program: String(body.program), source_label: String(body.source_label || "ad-hoc"), url: String(body.url), format: String(body.format || "csv") }];
  } else {
    let q = sb.from("provider_register_sources").select("id, program, source_label, url, format, is_active");
    if (body?.source_id) q = q.eq("id", body.source_id);
    else q = q.eq("is_active", true);
    const { data, error } = await q;
    if (error) return json({ error: error.message }, 500);
    sources = (data ?? []).map((s: any) => ({ id: s.id, program: s.program, source_label: s.source_label, url: s.url, format: s.format || "csv" }));
  }

  // Nothing configured: say so explicitly (the quarterly cron otherwise "succeeds" doing nothing).
  if (sources.length === 0) {
    return json({
      ran: 0, results: [], revalidated: false, status: "skipped", reason: "no_active_source",
      detail: "No official register source is active. Configure one with set_provider_register_source (Admin → Registration workflow).",
    });
  }

  const results: any[] = [];
  let anySuccess = false;
  for (const src of sources) {
    if (!src.url) { results.push({ program: src.program, source: src.source_label, ok: false, error: "no url configured" }); continue; }
    try {
      const rows = await ingestSource(sb, src);
      anySuccess = true;
      results.push({ program: src.program, source: src.source_label, ok: true, rows });
      if (src.id) await sb.from("provider_register_sources").update({ last_run_at: new Date().toISOString(), last_status: "ok", last_error: null, last_rows: rows }).eq("id", src.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      results.push({ program: src.program, source: src.source_label, ok: false, error: msg });
      // Only alert on a real configured source (not ad-hoc test runs).
      if (src.id) {
        await sb.from("provider_register_sources").update({ last_run_at: new Date().toISOString(), last_status: "error", last_error: msg }).eq("id", src.id);
        await notifyPlatformAdmins(sb, `Provider register refresh failed (${src.program})`, `Could not refresh the ${src.program} register from ${src.source_label}: ${msg}. The previous register data is unchanged.`);
      }
    }
  }

  let revalidated = false;
  let revalidateError: string | null = null;
  if (anySuccess) {
    const { error: rvErr } = await sb.rpc("auto_validate_provider_registrations");
    if (rvErr) { revalidateError = rvErr.message; console.error("auto_validate_provider_registrations failed", rvErr.message); }
    else revalidated = true;
  }

  const anyFailure = results.some((r) => !r.ok);
  return json({ ran: sources.length, results, revalidated, revalidate_error: revalidateError,
    status: anySuccess ? (anyFailure || revalidateError ? "partial" : "ran") : "failed" }, anyFailure || revalidateError ? 207 : 200);
});
