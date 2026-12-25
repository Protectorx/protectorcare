// Daily cron: run due saved-report schedules and email the result to recipients.
// Service-role-guarded (cron-only). Enqueues via the transactional email queue.
// Each schedule runs what staff saved with it (report_schedules.run_snapshot). A care report (one of the report_* views)
// runs through report_schedule_rows, as the member of staff who saved the schedule, only to recipients who are staff,
// and its email carries totals or a row count, never anyone's row. A business report may read only the builder's own
// tables and columns.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import {
  aggregate, BUSINESS_COLUMNS, businessEmailNotes, businessEmailSummary, businessSelect, CARE_TABLES, emailRows, groupColumns,
  MAX_ROWS_EMAILED, normaliseCfg, readBusinessRows, type BusinessPage, type ReportCfg,
} from "../_shared/report-sources.ts";

const SENDER_DOMAIN = "notify.prtcas.com.au";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const SOFT_DELETE_TABLES = new Set(["invoices", "crm_deals", "employees", "products", "leads"]);

type Cfg = ReportCfg;

function advance(from: Date, freq: string): string {
  const d = new Date(from);
  if (freq === "daily") d.setUTCDate(d.getUTCDate() + 1);
  else if (freq === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().split("T")[0];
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
    .select("id, tenant_id, report_definition_id, frequency, recipients, run_snapshot")
    .eq("active", true).lte("next_run_at", today);

  const results: unknown[] = [];
  for (const s of (due ?? []) as Record<string, unknown>[]) {
    const tenantId = s.tenant_id as string;
    const recipients = (s.recipients as string[]) ?? [];
    try {
      // What runs is what staff saved with the schedule (run_snapshot, 20261223182200), not the live definition,
      // which any member of the organisation may edit.
      // A deleted report, a schedule no member of staff saved, or one whose saver has left: not run.
      const { data: blocked, error: blockedErr } = await admin.rpc("report_schedule_blocked", { _schedule_id: s.id as string });
      if (blockedErr) { results.push({ schedule: s.id, error: blockedErr.message }); continue; }
      if (blocked) { results.push({ schedule: s.id, skipped: blocked }); continue; }
      const snapshot = (s.run_snapshot ?? null) as { config?: Cfg; name?: string } | null;
      const cfg = snapshot?.config ? normaliseCfg(snapshot.config) : null;
      const name = snapshot?.name || "Report";
      if (!cfg) { results.push({ schedule: s.id, skipped: "not_saved_by_staff" }); continue; }
      if (!cfg.table) { results.push({ schedule: s.id, skipped: "no_table" }); continue; }

      let rows: Record<string, unknown>[];
      let total: number | null = null;
      let read = 0;
      let sendTo = recipients;
      if (CARE_TABLES.has(cfg.table)) {
        const { data: run, error } = await admin.rpc("report_schedule_rows", { _schedule_id: s.id as string, _limit: 500 });
        if (error) { results.push({ schedule: s.id, error: error.message }); continue; }
        rows = ((run as { rows?: unknown[] } | null)?.rows ?? []) as Record<string, unknown>[];
        total = Number((run as { total?: number } | null)?.total ?? rows.length);
        sendTo = ((run as { recipients?: string[] } | null)?.recipients ?? []) as string[];
      } else if (Object.hasOwn(BUSINESS_COLUMNS, cfg.table)) {
        const sel = businessSelect(cfg);
        if ("problem" in sel) { results.push({ schedule: s.id, skipped: sel.problem }); continue; }
        // a grouped report reads only what it groups and adds up, ordered by it; a plain one the columns chosen
        const by = groupColumns(cfg);
        const source = cfg.table;
        // the exact count with the first page only (it is the same for every page, and each one costs a count)
        const got = await readBusinessRows(cfg, (from, to, withCount) => {
          let q = admin.from(source).select((by ?? sel.cols).join(","), withCount ? { count: "exact" } : undefined).eq("tenant_id", tenantId);
          for (const f of cfg.filters ?? []) {
            if (!f.value) continue;
            if (f.operator === "eq") q = q.eq(f.column, f.value);
            else if (f.operator === "neq") q = q.neq(f.column, f.value);
            else if (f.operator === "gt") q = q.gt(f.column, f.value);
            else if (f.operator === "lt") q = q.lt(f.column, f.value);
            else if (f.operator === "ilike") q = q.ilike(f.column, `%${f.value}%`);
          }
          if (SOFT_DELETE_TABLES.has(source)) q = q.is("deleted_at", null);
          for (const c of by ?? []) q = q.order(c);
          return q.range(from, to) as unknown as PromiseLike<BusinessPage>;
        });
        if ("error" in got) { results.push({ schedule: s.id, error: got.error }); continue; }
        rows = got.rows;
        total = got.total;
        read = got.read;
      } else {
        results.push({ schedule: s.id, skipped: "not_a_report_source" });
        continue;
      }
      const out = aggregate(rows, cfg);
      const isCare = CARE_TABLES.has(cfg.table);
      const shown = emailRows(isCare, out);
      const count = total ?? out.length;

      const { data: tenant } = await admin.from("tenants").select("name").eq("id", tenantId).maybeSingle();
      const tenantName = (tenant?.name as string) || "ProtectorCare";
      const headers = shown && shown.length ? Object.keys(shown[0]) : [];
      const esc = (v: unknown) => String(v ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
      const table = !shown
        ? `<p>This care report has <strong>${count}</strong> ${count === 1 ? "row" : "rows"} today. Care data is not sent by email: open Reporting in ${esc(tenantName)} to see it.</p>`
        : shown.length
        ? `<table style="border-collapse:collapse;font-size:12px"><thead><tr>${headers.map((h) => `<th style="border:1px solid #ddd;padding:6px 8px;background:#f4f4f5;text-align:left">${esc(h)}</th>`).join("")}</tr></thead><tbody>${shown.slice(0, MAX_ROWS_EMAILED).map((r) => `<tr>${headers.map((h) => `<td style="border:1px solid #ddd;padding:6px 8px">${esc(r[h])}</td>`).join("")}</tr>`).join("")}</tbody></table>`
        : "<p>No rows matched this report today.</p>";
      // a business report says what it covers: every matching row, or how many of how many (Q48)
      const grouped = groupColumns(cfg) !== null;
      const notes = shown ? businessEmailNotes({ grouped, read, total, shown: shown.length, app: tenantName }) : [];
      const moreNote = notes.map((t) => `<p style="color:#666">${esc(t)}</p>`).join("");
      const summary = shown ? businessEmailSummary({ grouped, read, total, groups: out.length }) : `${count} ${count === 1 ? "row" : "rows"}`;
      const html = `<p>Your scheduled report <strong>${esc(name)}</strong> (${today}):</p>${table}${moreNote}`;

      for (const to of sendTo) {
        if (!to) continue;
        await admin.rpc("enqueue_email", {
          queue_name: "transactional_emails",
          payload: {
            message_id: `sched-report-${s.id}-${today}-${to}`,
            to, from: `${tenantName} <noreply@${SENDER_DOMAIN}>`, sender_domain: SENDER_DOMAIN,
            subject: `${name} — ${today}`, html,
            text: `Your scheduled report "${name}" (${today}): ${summary}. Open ${tenantName} for the full data.`,
            purpose: "transactional", tenant_id: tenantId,
          },
        });
      }
      const next = advance(new Date(), s.frequency as string);
      const { error: advanceErr } = await admin.from("report_schedules").update({ last_run_at: new Date().toISOString(), next_run_at: next }).eq("id", s.id as string);
      if (advanceErr) { results.push({ schedule: s.id, rows: count, emailed: sendTo.length, error: `next run not saved: ${advanceErr.message}` }); continue; }
      results.push({ schedule: s.id, rows: count, emailed: sendTo.length, withheld: recipients.length - sendTo.length, next });
    } catch (e) {
      results.push({ schedule: s.id, error: (e as Error).message });
    }
  }

  return new Response(JSON.stringify({ processed: results.length, results }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
});
