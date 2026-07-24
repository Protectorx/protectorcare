// Daily cron: run due saved-report schedules and email the result to recipients.
// Service-role-guarded (cron-only). Enqueues via the transactional email queue.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const SENDER_DOMAIN = "notify.prtcas.com.au";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const SOFT_DELETE_TABLES = new Set(["invoices", "crm_deals", "employees", "products", "leads"]);
const MAX_ROWS_EMAILED = 100;

type Cfg = {
  table?: string; selectedCols?: string[]; groupBy?: string;
  aggType?: "none" | "count" | "sum" | "avg"; aggColumn?: string;
  filters?: { column: string; operator: string; value: string }[];
};

function advance(from: Date, freq: string): string {
  const d = new Date(from);
  if (freq === "daily") d.setUTCDate(d.getUTCDate() + 1);
  else if (freq === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().split("T")[0];
}

function aggregate(rows: Record<string, unknown>[], cfg: Cfg): Record<string, unknown>[] {
  if (!cfg.groupBy || !cfg.aggType || cfg.aggType === "none" || !cfg.aggColumn) return rows;
  const groups: Record<string, number[]> = {};
  for (const r of rows) {
    const k = String(r[cfg.groupBy] ?? "Unknown");
    (groups[k] ??= []).push(Number(r[cfg.aggColumn!]) || 0);
  }
  return Object.entries(groups).map(([group, vals]) => {
    const v = cfg.aggType === "count" ? vals.length
      : cfg.aggType === "sum" ? vals.reduce((a, b) => a + b, 0)
      : vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
    return { group, [cfg.aggType!]: Math.round(v * 100) / 100 };
  });
}

serveWithSentry("run-scheduled-reports", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  // Service-role callers only. Shared verified-JWT claims check (verify_jwt=true) — the
  // previous exact-match against the env key 403'd every pg_cron run (vault key differs).
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const today = new Date().toISOString().split("T")[0];

  const { data: due } = await admin.from("report_schedules")
    .select("id, tenant_id, report_definition_id, frequency, recipients")
    .eq("active", true).lte("next_run_at", today);

  const results: unknown[] = [];
  for (const s of (due ?? []) as Record<string, unknown>[]) {
    const tenantId = s.tenant_id as string;
    const recipients = (s.recipients as string[]) ?? [];
    try {
      const { data: def } = await admin.from("report_definitions")
        .select("name, query_config").eq("id", s.report_definition_id as string).maybeSingle();
      const cfg = ((def?.query_config as Cfg) ?? {});
      const name = (def?.name as string) || "Report";
      if (!cfg.table) { results.push({ schedule: s.id, skipped: "no_table" }); continue; }

      const cols = (cfg.selectedCols && cfg.selectedCols.length ? cfg.selectedCols : ["*"]).join(",");
      let q = admin.from(cfg.table).select(cols).eq("tenant_id", tenantId).limit(500);
      for (const f of cfg.filters ?? []) {
        if (!f.value) continue;
        if (f.operator === "eq") q = q.eq(f.column, f.value);
        else if (f.operator === "neq") q = q.neq(f.column, f.value);
        else if (f.operator === "gt") q = q.gt(f.column, f.value);
        else if (f.operator === "lt") q = q.lt(f.column, f.value);
        else if (f.operator === "ilike") q = q.ilike(f.column, `%${f.value}%`);
      }
      if (SOFT_DELETE_TABLES.has(cfg.table)) q = q.is("deleted_at", null);
      const { data: rows, error } = await q;
      if (error) { results.push({ schedule: s.id, error: error.message }); continue; }
      const out = aggregate((rows ?? []) as Record<string, unknown>[], cfg);

      const { data: tenant } = await admin.from("tenants").select("name").eq("id", tenantId).maybeSingle();
      const tenantName = (tenant?.name as string) || "ProtectorCare";
      const headers = out.length ? Object.keys(out[0]) : [];
      const esc = (v: unknown) => String(v ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
      const table = out.length
        ? `<table style="border-collapse:collapse;font-size:12px"><thead><tr>${headers.map((h) => `<th style="border:1px solid #ddd;padding:6px 8px;background:#f4f4f5;text-align:left">${esc(h)}</th>`).join("")}</tr></thead><tbody>${out.slice(0, MAX_ROWS_EMAILED).map((r) => `<tr>${headers.map((h) => `<td style="border:1px solid #ddd;padding:6px 8px">${esc(r[h])}</td>`).join("")}</tr>`).join("")}</tbody></table>`
        : "<p>No rows matched this report today.</p>";
      const moreNote = out.length > MAX_ROWS_EMAILED ? `<p style="color:#666">Showing first ${MAX_ROWS_EMAILED} of ${out.length} rows — open ${tenantName} for the full export.</p>` : "";
      const html = `<p>Your scheduled report <strong>${esc(name)}</strong> (${today}):</p>${table}${moreNote}`;

      for (const to of recipients) {
        if (!to) continue;
        await admin.rpc("enqueue_email", {
          queue_name: "transactional_emails",
          payload: {
            message_id: `sched-report-${s.id}-${today}-${to}`,
            to, from: `${tenantName} <noreply@${SENDER_DOMAIN}>`, sender_domain: SENDER_DOMAIN,
            subject: `${name} — ${today}`, html,
            text: `Your scheduled report "${name}" (${today}): ${out.length} rows. Open ${tenantName} for the full data.`,
            purpose: "transactional", tenant_id: tenantId,
          },
        });
      }
      const next = advance(new Date(), s.frequency as string);
      await admin.from("report_schedules").update({ last_run_at: new Date().toISOString(), next_run_at: next }).eq("id", s.id as string);
      results.push({ schedule: s.id, rows: out.length, emailed: recipients.length, next });
    } catch (e) {
      results.push({ schedule: s.id, error: (e as Error).message });
    }
  }

  return new Response(JSON.stringify({ processed: results.length, results }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
});
