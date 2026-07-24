import { serveWithSentry } from "../_shared/sentry-edge.ts";
// childcare-compliance-daily-checks
// Idempotent within a UTC day via daily_run_id.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

// Constant-time string compare (avoids timing oracles on secret checks).
function constEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

interface Tenant { id: string }

function todayInSydney(): string {
  // YYYY-MM-DD in Australia/Sydney (handles AEST/AEDT)
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric", month: "2-digit", day: "2-digit",
  });
  return fmt.format(new Date()); // en-CA gives ISO-style YYYY-MM-DD
}

async function emitEventOnce(
  supa: any,
  tenantId: string,
  eventName: string,
  identKey: string,
  identValue: string,
  payload: Record<string, unknown>,
  dailyRunId: string,
) {
  // Dedup: look for existing row with same event+tenant+daily_run_id+ident
  const { data: existing } = await supa
    .from("system_events")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("event_name", eventName)
    .contains("payload", { daily_run_id: dailyRunId, [identKey]: identValue })
    .limit(1);
  if (existing && existing.length > 0) return false;
  await supa.from("system_events").insert({
    tenant_id: tenantId,
    event_name: eventName,
    source_module: "childcare_compliance",
    payload: { ...payload, daily_run_id: dailyRunId, [identKey]: identValue },
    status: "pending",
  });
  return true;
}

async function runForTenant(supa: any, tenantId: string, dailyRunId: string) {
  const today = new Date().toISOString().slice(0, 10);
  const in90 = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10);

  // Sweep auto-expire safety net
  await supa
    .from("childcare_educator_qualifications")
    .update({ status: "expired" })
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .lt("expiry_date", today);

  let qualCount = 0, immunCount = 0, planCount = 0, qipCount = 0;

  // 1. Quals expiring within 90d (still active)
  const { data: quals } = await supa
    .from("childcare_educator_qualifications")
    .select("id,employee_id,qualification_type,expiry_date")
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .is("deleted_at", null)
    .lte("expiry_date", in90)
    .gte("expiry_date", today);
  for (const q of quals ?? []) {
    const days = Math.ceil((+new Date(q.expiry_date) - +new Date(today)) / 86400_000);
    await emitEventOnce(
      supa, tenantId, "qualification_expiring",
      "qualification_id", q.id,
      { employee_id: q.employee_id, qualification_type: q.qualification_type,
        expiry_date: q.expiry_date, days_until: days },
      dailyRunId,
    );
    qualCount++;
  }

  // 2. Overdue immunisations
  const { data: health } = await supa
    .from("childcare_child_health_records")
    .select("id,enrolment_id,immunisation_status,immunisation_next_due,asthma_action_plan_expiry,anaphylaxis_action_plan_expiry")
    .eq("tenant_id", tenantId);
  for (const h of health ?? []) {
    const overdue =
      h.immunisation_status === "overdue" ||
      h.immunisation_status === "unknown" ||
      (h.immunisation_next_due && h.immunisation_next_due < today);
    if (overdue) {
      await emitEventOnce(
        supa, tenantId, "immunisation_overdue",
        "enrolment_id", h.enrolment_id,
        { health_record_id: h.id, status: h.immunisation_status, next_due: h.immunisation_next_due },
        dailyRunId,
      );
      immunCount++;
    }
    // 3. Action plans expiring
    if (h.asthma_action_plan_expiry && h.asthma_action_plan_expiry <= in90) {
      await emitEventOnce(
        supa, tenantId, "action_plan_expiring",
        "enrolment_id_asthma", h.enrolment_id,
        { plan_type: "asthma", expiry: h.asthma_action_plan_expiry },
        dailyRunId,
      );
      planCount++;
    }
    if (h.anaphylaxis_action_plan_expiry && h.anaphylaxis_action_plan_expiry <= in90) {
      await emitEventOnce(
        supa, tenantId, "action_plan_expiring",
        "enrolment_id_anaphylaxis", h.enrolment_id,
        { plan_type: "anaphylaxis", expiry: h.anaphylaxis_action_plan_expiry },
        dailyRunId,
      );
      planCount++;
    }
  }

  // 4. QIP overdue
  const { data: qips } = await supa
    .from("childcare_qip_actions")
    .select("id,centre_id,owner_employee_id,due_date,status")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .lt("due_date", today);
  for (const q of qips ?? []) {
    if (q.status === "complete" || q.status === "cancelled") continue;
    await emitEventOnce(
      supa, tenantId, "qip_overdue",
      "qip_action_id", q.id,
      { centre_id: q.centre_id, owner_employee_id: q.owner_employee_id, due_date: q.due_date },
      dailyRunId,
    );
    qipCount++;
  }

  // 5. Snapshot
  const snapshot = {
    daily_run_id: dailyRunId,
    qualifications_expiring: qualCount,
    immunisations_overdue: immunCount,
    action_plans_expiring: planCount,
    qip_actions_overdue: qipCount,
    computed_at: new Date().toISOString(),
  };
  // Upsert snapshot via emit-once pattern (snapshot id = tenant+date)
  await emitEventOnce(
    supa, tenantId, "childcare_compliance_snapshot",
    "snapshot_for", dailyRunId, snapshot, dailyRunId,
  );

  return snapshot;
}

serveWithSentry("childcare-compliance-daily-checks", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  // Auth (L3): this runs the global childcare compliance sweep under the service
  // role over ALL tenants (bulk-expires qualifications, fans out system_events).
  // It is a cron job, not a user action — require the service-role key or the
  // cron secret so any logged-in user can't trigger the sweep on demand.
  const cronSecret = Deno.env.get("DLQ_CRON_SECRET") ?? ""; // shared cron secret
  const cronSecretHeader = req.headers.get("X-Cron-Secret") ?? "";
  // isServiceRoleAuth: shared verified-JWT claims check (verify_jwt=true) — the previous
  // exact-match against the env key 401'd every cron run since the vault/env keys diverged.
  const isAuthed =
    isServiceRoleAuth(req) ||
    (cronSecret.length > 0 && constEq(cronSecretHeader, cronSecret));
  if (!isAuthed) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const dailyRunId = todayInSydney();

    // Active tenants with childcare capability
    const { data: caps, error } = await supa
      .from("tenant_capabilities")
      .select("tenant_id")
      .eq("capability", "care.childcare")
      .eq("enabled", true);
    if (error) throw error;

    const summaries: Record<string, unknown> = {};
    for (const row of (caps ?? []) as Array<{ tenant_id: string }>) {
      try {
        summaries[row.tenant_id] = await runForTenant(supa, row.tenant_id, dailyRunId);
      } catch (e) {
        summaries[row.tenant_id] = { error: (e as Error).message };
      }
    }

    return new Response(
      JSON.stringify({ ok: true, daily_run_id: dailyRunId, tenants: summaries }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ ok: false, error: (e as Error).message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
