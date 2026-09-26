import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
// enqueue-ccs-claims — compute CCS subsidy & gap and enqueue rows in
// childcare_ccs_claim_queue. Two entry modes:
//
//   1. Weekly batch (admin-driven):
//        { centre_id, week_start }  → all bookings in that week
//
//   2. Single booking (real-time, fired by attendance sign-out trigger):
//        { booking_id, mode: 'single_booking' }
//
// Internal callers (the DB trigger) pass the X-Internal-Trigger header and a
// service-role bearer; admin/UI callers pass a normal user JWT and we resolve
// tenant via get_user_tenant_id.
//
// Idempotency: childcare_ccs_claim_queue.booking_id is UNIQUE — re-running for
// the same booking is safe; existing rows are upserted with refreshed values.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-internal-trigger",
};

// CCS rate code as stored in childcare_ccs_rate_table.service_type
// (e.g. "CBC_BELOW_SCHOOL"). Free-form string, not the old ldc/oshc enum.
type ServiceType = string;
type ActivityBand = "0-8" | "8-16" | "16-48" | "48+";

const ACTIVITY_BAND_HOURS: Record<ActivityBand, number> = {
  "0-8": 0, "8-16": 36, "16-48": 72, "48+": 100,
};

// A booking's CCS service type is derived from its session_type. Every session
// type currently offered (full/half day, casual) is centre-based care for
// below-school-age children, so all map to CBC_BELOW_SCHOOL — the only rate set
// seeded today. Extend this map (and the rate table) when school-age / OSHC /
// FDC / IHC bands are introduced.
const SESSION_TYPE_TO_SERVICE: Record<string, ServiceType> = {
  full_day: "CBC_BELOW_SCHOOL",
  half_day_am: "CBC_BELOW_SCHOOL",
  half_day_pm: "CBC_BELOW_SCHOOL",
  casual: "CBC_BELOW_SCHOOL",
};

function serviceTypeForSession(sessionType: string | null): ServiceType {
  const mapped = sessionType ? SESSION_TYPE_TO_SERVICE[sessionType] : undefined;
  // An UNMAPPED session type must NOT silently default to below-school CBC
  // rates — that would mis-bill OSHC/FDC/school-age care. Return a
  // non-matching sentinel so lookupBand yields `no_rate_band` (fail loud)
  // until the real service type + rate rows are added.
  return mapped ?? `UNMAPPED:${sessionType ?? "null"}`;
}

interface RateBand {
  income_lower_cents: number;
  income_upper_cents: number | null;
  ccs_percent: number;
  hourly_cap_cents: number;
  service_type: ServiceType;
  effective_from: string | null;
}

interface BookingRow {
  id: string;
  tenant_id: string;
  centre_id: string;
  enrolment_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  fee_cents: number | null;
  fee_amount: number | null;
  session_type: string | null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function lookupBand(
  table: RateBand[],
  serviceType: ServiceType,
  incomeCents: number,
  onDate: string, // booking date (YYYY-MM-DD) — rates must be in effect
): RateBand | null {
  // Pick the income band whose rate version is the most recent one already in
  // effect on the booking date. Rows dated in the future (effective_from >
  // onDate) are ignored so we never apply not-yet-legal rates; if several
  // versions apply, the latest effective_from wins.
  let best: RateBand | null = null;
  for (const b of table) {
    if (b.service_type !== serviceType) continue;
    if (incomeCents < b.income_lower_cents) continue;
    if (b.income_upper_cents != null && incomeCents >= b.income_upper_cents) continue;
    if (b.effective_from && b.effective_from > onDate) continue; // not yet effective
    if (!best || (b.effective_from ?? "") > (best.effective_from ?? "")) best = b;
  }
  return best;
}

function sessionHours(b: BookingRow): number {
  const [sh, sm] = b.start_time.split(":").map(Number);
  const [eh, em] = b.end_time.split(":").map(Number);
  return Math.max(0, ((eh * 60 + em) - (sh * 60 + sm)) / 60);
}

/** Mondayise a date — week_start uses ISO week (Mon = day 1). */
function mondayOf(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00Z");
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

interface ProcessResult {
  enqueued: string[];
  skipped: Array<{ booking_id: string; reason: string }>;
}

async function processBookings(
  adminClient: ReturnType<typeof createClient>,
  tenantId: string,
  bookings: BookingRow[],
  bands: RateBand[],
): Promise<ProcessResult> {
  const enrolmentIds = Array.from(new Set(bookings.map(b => b.enrolment_id)));
  const { data: profiles } = await adminClient
    .from("childcare_family_ccs_profiles")
    .select("enrolment_id, family_income_cents, activity_hours_per_fortnight, activity_test_band, status")
    .in("enrolment_id", enrolmentIds.length > 0 ? enrolmentIds : ["00000000-0000-0000-0000-000000000000"]);
  const profileByEnrol = new Map<string, { income: number; band: ActivityBand; status: string }>();
  for (const p of (profiles ?? []) as Array<{ enrolment_id: string; family_income_cents: number; activity_test_band: string; status: string }>) {
    profileByEnrol.set(p.enrolment_id, {
      income: Number(p.family_income_cents),
      band: p.activity_test_band as ActivityBand,
      status: p.status,
    });
  }

  // Track fortnight hours used per enrolment within this batch.
  const fortnightHoursUsed = new Map<string, number>();
  const enqueued: string[] = [];
  const skipped: Array<{ booking_id: string; reason: string }> = [];

  // Sort by date for deterministic fortnight accumulation
  const sorted = [...bookings].sort((a, b) => a.booking_date.localeCompare(b.booking_date));

  for (const b of sorted) {
    const profile = profileByEnrol.get(b.enrolment_id);
    if (!profile || profile.status !== "active") {
      skipped.push({ booking_id: b.id, reason: "no_active_ccs_profile" });
      continue;
    }
    const hours = sessionHours(b);
    if (hours <= 0) { skipped.push({ booking_id: b.id, reason: "zero_hours" }); continue; }

    const feeCents = b.fee_cents ?? Math.round((Number(b.fee_amount ?? 0)) * 100);
    if (feeCents <= 0) { skipped.push({ booking_id: b.id, reason: "no_fee" }); continue; }

    const serviceType = serviceTypeForSession(b.session_type);
    const band = lookupBand(bands, serviceType, profile.income, b.booking_date);
    if (!band) { skipped.push({ booking_id: b.id, reason: "no_rate_band" }); continue; }

    const used = fortnightHoursUsed.get(b.enrolment_id) ?? 0;
    const cap = ACTIVITY_BAND_HOURS[profile.band];
    const subsidisedHours = Math.min(hours, Math.max(0, cap - used));
    const hourlyRate = Math.floor(feeCents / hours);
    const cappedHourly = Math.min(hourlyRate, band.hourly_cap_cents);
    const subsidyCents = Math.round(cappedHourly * subsidisedHours * (band.ccs_percent / 100));
    const gapCents = Math.max(0, feeCents - subsidyCents);
    fortnightHoursUsed.set(b.enrolment_id, used + subsidisedHours);

    const weekStart = mondayOf(b.booking_date);
    const { error: insErr } = await adminClient
      .from("childcare_ccs_claim_queue")
      .upsert({
        tenant_id: tenantId,
        centre_id: b.centre_id,
        booking_id: b.id,
        enrolment_id: b.enrolment_id,
        week_start: weekStart,
        hours_attended: hours,
        hourly_fee_cents: hourlyRate,
        ccs_percent: band.ccs_percent,
        ccs_subsidy_cents: subsidyCents,
        parent_gap_cents: gapCents,
        status: "pending",
      }, { onConflict: "booking_id" });

    if (insErr) skipped.push({ booking_id: b.id, reason: insErr.message });
    else enqueued.push(b.id);
  }

  return { enqueued, skipped };
}

serveWithSentry("enqueue-ccs-claims", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Missing Authorization" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const adminClient = createClient(supabaseUrl, serviceKey);
  const internalTrigger = req.headers.get("X-Internal-Trigger");
  // isServiceRoleAuth: shared verified-JWT claims check (verify_jwt=true) — the DB
  // attendance trigger sends the vault service-role key, which differs from the runtime
  // env key, so the previous exact-match rejected every trigger-driven enqueue.
  const isInternal = internalTrigger === "attendance_signed_out" && isServiceRoleAuth(req);

  let body: { centre_id?: string; week_start?: string; booking_id?: string; mode?: string };
  try { body = await req.json(); } catch { return jsonResponse({ error: "Invalid JSON" }, 400); }

  // Pull rate table once.
  const { data: rateTable, error: rateErr } = await adminClient
    .from("childcare_ccs_rate_table")
    .select("income_lower_cents, income_upper_cents, ccs_percent, hourly_cap_cents, service_type, effective_from")
    .order("service_type").order("income_lower_cents");
  if (rateErr) return jsonResponse({ error: rateErr.message }, 500);
  const bands = (rateTable ?? []) as RateBand[];

  // ── Mode A: single booking (trigger-driven or admin manual)
  if (body.mode === "single_booking" && body.booking_id) {
    const { data: booking, error: bookErr } = await adminClient
      .from("childcare_bookings")
      .select("id, tenant_id, centre_id, enrolment_id, booking_date, start_time, end_time, fee_cents, fee_amount, session_type")
      .eq("id", body.booking_id)
      .maybeSingle();
    if (bookErr) return jsonResponse({ error: bookErr.message }, 500);
    if (!booking) return jsonResponse({ error: "booking_not_found" }, 404);

    // Auth: internal callers skip user resolution; otherwise verify caller belongs to tenant.
    if (!isInternal) {
      const userClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: userData } = await userClient.auth.getUser();
      if (!userData?.user) return jsonResponse({ error: "Unauthenticated" }, 401);
      const { data: callerTenant } = await adminClient.rpc("get_user_tenant_id", { _user_id: userData.user.id });
      if (callerTenant !== booking.tenant_id) return jsonResponse({ error: "tenant_mismatch" }, 403);
      if (await callerIsAuditor(adminClient, userData.user.id)) return jsonResponse(AUDITOR_READ_ONLY_ERROR, 403);

      // Audit non-internal triggers.
      try {
        await adminClient.from("audit_logs").insert({
          tenant_id: booking.tenant_id,
          user_id: userData.user.id,
          action: "ccs_enqueue_single_booking",
          resource_type: "childcare_booking",
          resource_id: booking.id,
        });
      } catch { /* audit_logs may have a different shape; non-fatal */ }
    }

    const result = await processBookings(adminClient, booking.tenant_id, [booking as BookingRow], bands);
    await adminClient.from("system_events").insert({
      tenant_id: booking.tenant_id,
      event_name: "ccs_claim_enqueued_realtime",
      source_module: "childcare",
      payload: {
        booking_id: booking.id,
        triggered_by: isInternal ? "attendance_signout" : "manual",
        enqueued: result.enqueued.length,
        skipped: result.skipped,
      },
    });
    return jsonResponse({
      ok: true,
      mode: "single_booking",
      booking_id: booking.id,
      enqueued_count: result.enqueued.length,
      skipped_count: result.skipped.length,
      skipped: result.skipped,
    });
  }

  // ── Mode B: weekly batch (existing behaviour)
  if (!body.centre_id || !body.week_start) {
    return jsonResponse({ error: "centre_id and week_start required (or booking_id + mode='single_booking')" }, 400);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) return jsonResponse({ error: "Unauthenticated" }, 401);
  const { data: tenantId } = await adminClient.rpc("get_user_tenant_id", { _user_id: userData.user.id });
  if (!tenantId) return jsonResponse({ error: "No tenant" }, 403);

  if (await callerIsAuditor(adminClient, userData.user.id)) return jsonResponse(AUDITOR_READ_ONLY_ERROR, 403);

  const weekStart = body.week_start;
  const weekEnd = new Date(new Date(weekStart).getTime() + 7 * 86_400_000)
    .toISOString().slice(0, 10);

  const { data: bookings, error: bookErr } = await adminClient
    .from("childcare_bookings")
    .select("id, tenant_id, centre_id, enrolment_id, booking_date, start_time, end_time, fee_cents, fee_amount, session_type")
    .eq("tenant_id", tenantId)
    .eq("centre_id", body.centre_id)
    .gte("booking_date", weekStart)
    .lt("booking_date", weekEnd);
  if (bookErr) return jsonResponse({ error: bookErr.message }, 500);

  const result = await processBookings(adminClient, tenantId as string, (bookings ?? []) as BookingRow[], bands);

  await adminClient.from("system_events").insert({
    tenant_id: tenantId,
    event_name: "ccs_claims_enqueued",
    source_module: "childcare",
    source_user_id: userData.user.id,
    payload: { centre_id: body.centre_id, week_start: weekStart, enqueued: result.enqueued.length, skipped: result.skipped.length },
  });

  return jsonResponse({
    ok: true,
    mode: "weekly_batch",
    centre_id: body.centre_id,
    week_start: weekStart,
    enqueued_count: result.enqueued.length,
    skipped_count: result.skipped.length,
    skipped: result.skipped.slice(0, 20),
  });
});
