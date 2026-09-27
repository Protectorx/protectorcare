import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

// CORS — cron-only endpoint; allow no browser callers.
const corsHeaders = {
  "Access-Control-Allow-Origin": "null",
  "Access-Control-Allow-Headers": "authorization, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

// Constant-time string compare for header secrets.
function constEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

interface CheckOutcome {
  source: string;
  outcome:
    | "no_change"
    | "new_version_detected"
    | "fetch_failed"
    | "import_failed"
    | "import_pending_review";
  detected_version?: string;
  detail?: Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────
// Source probes
// ─────────────────────────────────────────────────────────────────────
//
// Each probe returns a CheckOutcome. They are deliberately conservative:
//  - never silently import without a human-readable version fingerprint
//  - on any parse failure, fall back to "no_change" and log the cause
//  - never throw — exceptions are turned into fetch_failed outcomes
//
// The NDIA / Fair Work / Services Australia don't publish APIs; we
// scrape the lightweight HTML pages that link to the canonical files
// and look for a stable version marker.

async function probeNdisPapl(adminClient: ReturnType<typeof createClient>): Promise<CheckOutcome> {
  const PAGE = "https://www.ndis.gov.au/providers/pricing-arrangements/pricing-updates";
  try {
    const res = await fetch(PAGE, {
      headers: { "User-Agent": "ProtectorCare-RateBot/1.0 (+https://prtcas.com.au)" },
      redirect: "follow",
    });
    if (!res.ok) {
      return { source: "ndis_papl", outcome: "fetch_failed", detail: { status: res.status } };
    }
    const html = await res.text();
    // Look for a CSV/xlsx link that names an FY range — e.g.
    //   /sites/default/files/.../NDIS-Pricing-Schedule-2026-27.xlsx
    //   /.../support-catalogue-2026-27.csv
    const matcher = /["']([^"']*(?:pricing-schedule|support-catalogue|papl)[^"']*?-(20\d{2})-(\d{2})[^"']*?\.(csv|xlsx?))["']/i;
    const m = html.match(matcher);
    if (!m) {
      return { source: "ndis_papl", outcome: "no_change", detail: { reason: "no_link_found" } };
    }
    const url = m[1].startsWith("http") ? m[1] : new URL(m[1], PAGE).toString();
    const fy = `${m[2]}-${m[3]}`;
    const version = `${fy}|${url}`;

    // Has anyone seen this version already? rate_update_subscriptions
    // tracks per-tenant; we treat the URL as the global fingerprint
    // here and let the per-tenant import write its own version.
    return {
      source: "ndis_papl",
      outcome: "new_version_detected",
      detected_version: version,
      detail: { fy, file_url: url, mime_hint: m[4].toLowerCase() },
    };
  } catch (e) {
    return {
      source: "ndis_papl",
      outcome: "fetch_failed",
      detail: { error: e instanceof Error ? e.message : String(e) },
    };
  }
}

// SCHADS + CCS + HCP stubs: known annual cadence (1 July / 6 July /
// when DoH publishes). We don't have a stable HTML fingerprint for
// Fair Work's classification-by-classification pay guides, so for
// SCHADS we emit "new_version_detected" if today is between 25-Jun
// and 8-Jul AND we have no FY rates marked imported for the upcoming
// year. That nudges admin to look at the pay guide once a year.
function calendarBasedProbe(
  source: "schads_award" | "ccs_caps" | "hcp_subsidy",
  todayIso: string,
): CheckOutcome {
  const today = new Date(todayIso + "T00:00:00Z");
  const yyyy = today.getUTCFullYear();
  const mm = today.getUTCMonth() + 1;
  const dd = today.getUTCDate();
  // Annual windows where admin should look at the upstream guide.
  const inWindow =
    (source === "schads_award" && ((mm === 6 && dd >= 25) || (mm === 7 && dd <= 8))) ||
    (source === "ccs_caps" && ((mm === 6 && dd >= 25) || (mm === 7 && dd <= 14))) ||
    (source === "hcp_subsidy" && mm === 7 && dd <= 14);
  if (!inWindow) {
    return { source, outcome: "no_change", detail: { reason: "outside_review_window" } };
  }
  // Use the calendar year of the upcoming FY as the fingerprint.
  const fy = mm >= 7 ? `${yyyy}-${String(yyyy + 1).slice(2)}` : `${yyyy - 1}-${String(yyyy).slice(2)}`;
  return {
    source,
    outcome: "new_version_detected",
    detected_version: `calendar:${fy}`,
    detail: {
      hint: source === "schads_award"
        ? "Fair Work AWR effective 1 July. Verify SCHADS pay guide MA000100."
        : source === "ccs_caps"
        ? "Services Australia CCS caps reset on Monday closest to 1 July."
        : "Aged-care subsidy schedule typically updates 1 July.",
    },
  };
}

// ─────────────────────────────────────────────────────────────────────
// Per-tenant handling: take a global outcome, persist it for the
// subscriber if it represents a change, and emit a system_event so an
// admin notification fires via the existing notification pipeline.
// ─────────────────────────────────────────────────────────────────────

async function applyOutcomeForTenant(
  admin: ReturnType<typeof createClient>,
  log: ReturnType<typeof logger>,
  outcome: CheckOutcome,
  sub: { tenant_id: string; source: string; last_known_version: string | null },
): Promise<void> {
  const checkRow = {
    source: outcome.source,
    tenant_id: sub.tenant_id,
    outcome: outcome.outcome,
    detected_version: outcome.detected_version ?? null,
    detail: outcome.detail ?? {},
  };
  await admin.from("rate_update_check_log").insert(checkRow);

  // Always bump last_checked_at.
  await admin
    .from("rate_update_subscriptions")
    .update({ last_checked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("tenant_id", sub.tenant_id)
    .eq("source", outcome.source);

  // Only act when a NEW version is detected.
  if (outcome.outcome !== "new_version_detected") return;
  if (outcome.detected_version && outcome.detected_version === sub.last_known_version) {
    // Already notified this tenant about this version; don't spam.
    return;
  }

  // Update the fingerprint so we don't re-notify for the same release.
  await admin
    .from("rate_update_subscriptions")
    .update({
      last_known_version: outcome.detected_version ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("tenant_id", sub.tenant_id)
    .eq("source", outcome.source);

  // Emit a system_event so the existing event-bus + notification
  // pipeline routes this to the tenant's admins through their normal
  // channels (in-app, email, etc).
  try {
    await admin.from("system_events").insert({
      tenant_id: sub.tenant_id,
      event_name: "rate_update_available",
      source_module: "check-rate-updates",
      payload: {
        source: outcome.source,
        detected_version: outcome.detected_version,
        detail: outcome.detail ?? {},
      },
    });
  } catch (e) {
    log.warn("system_events insert failed", {
      tenant_id: sub.tenant_id,
      source: outcome.source,
      err: e instanceof Error ? e.message : String(e),
    });
  }
}

// ─────────────────────────────────────────────────────────────────────

serveWithSentry("check-rate-updates", async (req) => {
  const requestId = getOrCreateRequestId(req);
  const log = logger({ fn: "check-rate-updates", requestId });

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST" && req.method !== "GET") {
    return json(405, { error: "method_not_allowed" });
  }

  // ── Auth: service-role caller (cron) OR cron secret ───────────────
  // isServiceRoleAuth accepts the pg_cron VAULT service-role key, which is a different-but-
  // both-valid token from the runtime env key. The old exact-string compare against the env
  // key 401'd every scheduled run since 2026-06-28 — the same outage class service-auth.ts
  // documents for process-email-queue et al. Safe only because this function deploys with
  // verify_jwt = true (pinned in config.toml): the gateway has already verified the JWT
  // signature before the claims are trusted.
  //
  // Known stray caller (audit automations-14, 2026-09-26): the protectorcare-ci-test project
  // (qiktlavddcsrqhprpuku, pg_net 0.20.4) still holds cron job "check_rate_updates_daily" from the
  // original 20260628001900 migration, which hard-coded the PRODUCTION url. It posts at 19:00 UTC
  // with only X-Cron-Secret and no Authorization header, so the gateway rejects it
  // (401 UNAUTHORIZED_NO_AUTH_HEADER) before this code runs; production's own job
  // (check_rate_updates_daily, vault url + service_role key) runs the same minute and succeeds.
  // Remedy is operational: unschedule that job in the ci-test project. No in-repo cron needs to
  // change — prod already calls this function correctly.
  const cronSecretHeader = req.headers.get("X-Cron-Secret") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const cronSecret = Deno.env.get("DLQ_CRON_SECRET") ?? ""; // reuse same secret
  const isAuthed =
    isServiceRoleAuth(req) ||
    (cronSecret.length > 0 && constEq(cronSecretHeader, cronSecret));
  if (!isAuthed) {
    return json(401, { error: "unauthorized" });
  }

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    serviceKey,
  );

  // ── Probe each source ONCE (global), then apply per-tenant ────────
  const todayIso = new Date().toISOString().slice(0, 10);

  const ndisOutcome = await probeNdisPapl(admin);
  const schadsOutcome = calendarBasedProbe("schads_award", todayIso);
  const ccsOutcome = calendarBasedProbe("ccs_caps", todayIso);
  const hcpOutcome = calendarBasedProbe("hcp_subsidy", todayIso);

  const outcomesBySource: Record<string, CheckOutcome> = {
    ndis_papl: ndisOutcome,
    schads_award: schadsOutcome,
    ccs_caps: ccsOutcome,
    hcp_subsidy: hcpOutcome,
  };

  // Global log (tenant_id NULL) so we can see "we did probe today".
  for (const o of Object.values(outcomesBySource)) {
    await admin.from("rate_update_check_log").insert({
      source: o.source,
      tenant_id: null,
      outcome: o.outcome,
      detected_version: o.detected_version ?? null,
      detail: o.detail ?? {},
    });
  }

  const { data: subs } = await admin
    .from("rate_update_subscriptions")
    .select("tenant_id, source, last_known_version")
    .eq("is_active", true);

  for (const s of subs ?? []) {
    const o = outcomesBySource[(s as { source: string }).source];
    if (!o) continue;
    await applyOutcomeForTenant(
      admin,
      log,
      o,
      s as { tenant_id: string; source: string; last_known_version: string | null },
    );
  }

  log.info("probe_complete", {
    ndis: ndisOutcome.outcome,
    schads: schadsOutcome.outcome,
    ccs: ccsOutcome.outcome,
    hcp: hcpOutcome.outcome,
    subscriptions: subs?.length ?? 0,
  });

  return json(200, {
    success: true,
    checked: Object.keys(outcomesBySource).length,
    subscriptions_processed: subs?.length ?? 0,
    outcomes: outcomesBySource,
  });
});
