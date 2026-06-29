// Family Portal data endpoint.
//
// Branches on the verified portal user:
//   - client_id  set → existing NDIS / Aged Care payload (shifts, schedule, care plans, feedback).
//   - guardian_id set → childcare payload (enrolments, daily reports, health record, bookings,
//                       attendance, CCS claim queue, invoices).
//
// Token is the only auth surface. The function uses the service role and MUST scope every
// query by tenant_id + (client_id | guardian_id | enrolment_id) returned by the token RPC.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
// CORS allowlist. PHI endpoint — never `*`.
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://protectorcare.com.au")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function buildCors(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? "";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

serveWithSentry("family-portal-data", async (req) => {
  const corsHeaders = buildCors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({} as any));
    const access_token: string | undefined = body?.access_token;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const SELECT_COLS = "id, tenant_id, client_id, guardian_id, name, relationship, expires_at, revoked_at, is_active";

    type FamilyRow = {
      id: string; tenant_id: string; client_id: string | null;
      guardian_id: string | null; name: string | null; relationship: string | null;
      expires_at?: string | null; revoked_at?: string | null; is_active?: boolean | null;
    };
    let familyUser: FamilyRow | null = null;

    const acceptRow = (row: FamilyRow | null): FamilyRow | null => {
      if (!row || row.is_active === false) return null;
      if (row.revoked_at) return null;
      if (row.expires_at && new Date(row.expires_at) < new Date()) return null;
      return row;
    };

    // Primary path: a logged-in family member (unified login). Resolve their
    // linked family_portal_users row from the JWT user id. The anon/publishable
    // key (sent by default) is ignored — only a real user JWT identifies a person.
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (jwt && jwt !== anonKey) {
      const { data: userData } = await supabase.auth.getUser(jwt);
      const uid = userData?.user?.id;
      if (uid) {
        const { data: rows } = await supabase
          .from("family_portal_users").select(SELECT_COLS)
          .eq("user_id", uid).order("created_at", { ascending: false }).limit(1);
        familyUser = acceptRow((rows?.[0] as any) ?? null);
      }
    }

    // Fallback path: legacy token access (hashed, or plaintext for pre-rollout rows).
    if (!familyUser) {
      if (!access_token || typeof access_token !== "string" || access_token.length < 10) {
        return new Response(JSON.stringify({ error: "Missing authentication" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const tokenHash = await sha256Hex(access_token);
      const { data: byHash } = await supabase
        .from("family_portal_users").select(SELECT_COLS)
        .eq("access_token_hash", tokenHash).maybeSingle();
      familyUser = acceptRow(byHash as any);
      if (!familyUser) {
        const { data: byPlain } = await supabase
          .from("family_portal_users").select(SELECT_COLS)
          .eq("access_token", access_token).maybeSingle();
        familyUser = acceptRow(byPlain as any);
      }
    }

    if (!familyUser) {
      return new Response(JSON.stringify({ error: "Invalid or expired token" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Update last_login + last_used_at (best-effort).
    await supabase
      .from("family_portal_users")
      .update({
        last_login: new Date().toISOString(),
        last_used_at: new Date().toISOString(),
      })
      .eq("id", familyUser.id);

    const tenantId = familyUser.tenant_id as string;
    const ip =
      req.headers.get("cf-connecting-ip") ??
      req.headers.get("x-real-ip") ??
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      null;

    // ─── Childcare branch ────────────────────────────────────────────────────
    if (familyUser.guardian_id) {
      const guardianId = familyUser.guardian_id as string;
      const today = new Date().toISOString().split("T")[0];
      const in14 = new Date(Date.now() + 14 * 86_400_000).toISOString().split("T")[0];
      const last14 = new Date(Date.now() - 14 * 86_400_000).toISOString().split("T")[0];
      const last30 = new Date(Date.now() - 30 * 86_400_000).toISOString().split("T")[0];
      const last90 = new Date(Date.now() - 90 * 86_400_000).toISOString().split("T")[0];
      const last365 = new Date(Date.now() - 365 * 86_400_000).toISOString().split("T")[0];

      // Resolve guardian's enrolments (scoped strictly).
      const { data: enrolmentsRaw } = await supabase
        .from("childcare_enrolments")
        .select(`
          id, centre_id, room_id, child_first_name, child_last_name,
          child_date_of_birth, start_date, end_date, days_of_week, status,
          ccs_eligible, ccs_percentage,
          centre:childcare_centres(id, name),
          room:childcare_rooms(id, name)
        `)
        .eq("guardian_id", guardianId)
        .eq("tenant_id", tenantId)
        .is("deleted_at", null)
        .order("start_date", { ascending: false });

      const enrolments = (enrolmentsRaw || []).map((e: any) => ({
        id: e.id,
        centre_id: e.centre_id,
        centre_name: e.centre?.name || null,
        room_id: e.room_id,
        room_name: e.room?.name || null,
        child_first_name: e.child_first_name,
        child_last_name: e.child_last_name,
        child_date_of_birth: e.child_date_of_birth,
        start_date: e.start_date,
        end_date: e.end_date,
        days_of_week: e.days_of_week,
        status: e.status,
        ccs_eligible: e.ccs_eligible,
        ccs_percentage: e.ccs_percentage,
      }));

      const enrolmentIds = enrolments.map((e) => e.id);

      // If guardian has no enrolments, return an empty childcare payload.
      let dailyReports: any[] = [];
      let healthRecords: any[] = [];
      let bookings: any[] = [];
      let attendance: any[] = [];
      let ccsClaims: any[] = [];

      if (enrolmentIds.length > 0) {
        // Daily reports — published only, last 30 days.
        const { data: drs } = await supabase
          .from("childcare_daily_reports")
          .select(`
            id, enrolment_id, report_date, status, meals, sleeps, nappies,
            toileting, activities, mood, photo_urls, educator_notes,
            published_at, parent_viewed_at
          `)
          .in("enrolment_id", enrolmentIds)
          .eq("tenant_id", tenantId)
          .eq("status", "published")
          .gte("report_date", last30)
          .order("report_date", { ascending: false })
          .limit(60);
        dailyReports = drs || [];

        // Mark unread reports as viewed (best-effort, don't block on failure).
        const unreadIds = dailyReports.filter((r: any) => !r.parent_viewed_at).map((r: any) => r.id);
        if (unreadIds.length > 0) {
          const nowIso = new Date().toISOString();
          await supabase
            .from("childcare_daily_reports")
            .update({ parent_viewed_at: nowIso })
            .in("id", unreadIds)
            .eq("tenant_id", tenantId);
          // Reflect locally so the response matches DB.
          dailyReports = dailyReports.map((r: any) =>
            unreadIds.includes(r.id) ? { ...r, parent_viewed_at: nowIso } : r,
          );
        }

        // Health records — full row per enrolment.
        const { data: hrs } = await supabase
          .from("childcare_child_health_records")
          .select("*")
          .in("enrolment_id", enrolmentIds)
          .eq("tenant_id", tenantId);
        // Strip operator-identity fields.
        healthRecords = (hrs || []).map((h: any) => {
          const { updated_by: _ub, ...rest } = h;
          return rest;
        });

        // Bookings — next 14 days.
        const { data: bks } = await supabase
          .from("childcare_bookings")
          .select("id, enrolment_id, booking_date, session_type, start_time, end_time, status, fee_cents")
          .in("enrolment_id", enrolmentIds)
          .eq("tenant_id", tenantId)
          .gte("booking_date", today)
          .lte("booking_date", in14)
          .order("booking_date", { ascending: true });
        bookings = bks || [];

        // Attendance — last 14 days.
        const { data: atts } = await supabase
          .from("childcare_attendance")
          .select("id, enrolment_id, attendance_date, sign_in_at, sign_out_at, is_absent, absence_code")
          .in("enrolment_id", enrolmentIds)
          .eq("tenant_id", tenantId)
          .gte("attendance_date", last14)
          .order("attendance_date", { ascending: false });
        attendance = atts || [];

        // CCS claim queue — last 90 days.
        const { data: ccs } = await supabase
          .from("childcare_ccs_claim_queue")
          .select("id, enrolment_id, week_start, hours_attended, hourly_fee_cents, ccs_percent, ccs_subsidy_cents, parent_gap_cents, status, submitted_at, ccs_error_message")
          .in("enrolment_id", enrolmentIds)
          .eq("tenant_id", tenantId)
          .gte("week_start", last90)
          .order("week_start", { ascending: false });
        ccsClaims = ccs || [];
      }

      // Invoices for this guardian (last 12 months).
      const { data: invs } = await supabase
        .from("invoices")
        .select("id, invoice_number, status, subtotal, tax_amount, total, due_date, issued_date, invoice_type, reference")
        .eq("guardian_id", guardianId)
        .eq("tenant_id", tenantId)
        .is("deleted_at", null)
        .gte("issued_date", last365)
        .order("issued_date", { ascending: false, nullsFirst: false });
      const invoices = invs || [];

      // Audit-log the read.
      try {
        await supabase.from("audit_logs").insert({
          tenant_id: tenantId,
          user_id: guardianId,
          action: "guardian_data_read",
          entity_type: "family_portal",
          new_data: {
            sections: ["enrolments", "daily_reports", "health_record", "bookings", "attendance", "ccs", "invoices"],
            enrolment_count: enrolments.length,
            source: "family_portal",
          },
          ip_address: ip,
        });
      } catch (_) { /* never block on audit */ }

      return new Response(JSON.stringify({
        family_user: { family_name: familyUser.name, relationship: familyUser.relationship, tenant_id: tenantId, client_id: familyUser.client_id },
        kind: "childcare",
        enrolments,
        daily_reports: dailyReports,
        health_records: healthRecords,
        bookings,
        attendance,
        ccs_claims: ccsClaims,
        invoices,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // ─── NDIS / Aged Care branch (existing behaviour) ───────────────────────
    const clientId = familyUser.client_id;
    if (!clientId) {
      // Defensive: token exists but has no subject (should be impossible due to CHECK).
      return new Response(JSON.stringify({ error: "Portal user has no subject" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: clients } = await supabase
      .from("clients")
      .select("id, name, segment, status, ndis_number, date_of_birth")
      .eq("id", clientId)
      .eq("tenant_id", tenantId);

    const { data: shifts } = await supabase
      .from("client_shifts")
      .select("id, shift_date, start_time, end_time, status, notes, compliance_status, employees(full_name)")
      .eq("client_id", clientId)
      .eq("tenant_id", tenantId)
      .eq("status", "completed")
      .order("shift_date", { ascending: false })
      .limit(30);

    const formattedShifts = (shifts || []).map((s: any) => ({
      ...s, worker_name: s.employees?.full_name || null, employees: undefined,
    }));

    const today = new Date().toISOString().split("T")[0];
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().split("T")[0];
    const { data: schedule } = await supabase
      .from("client_shifts")
      .select("id, shift_date, start_time, end_time, status, employees(full_name)")
      .eq("client_id", clientId)
      .eq("tenant_id", tenantId)
      .in("status", ["scheduled", "approved"])
      .gte("shift_date", today)
      .lte("shift_date", nextWeek)
      .order("shift_date", { ascending: true });

    const formattedSchedule = (schedule || []).map((s: any) => ({
      ...s, worker_name: s.employees?.full_name || null, employees: undefined,
    }));

    const { data: carePlans } = await supabase
      .from("care_plans")
      .select("id, plan_type, status, plan_start_date, plan_end_date, notes, segment")
      .eq("client_id", clientId)
      .eq("tenant_id", tenantId)
      .order("plan_start_date", { ascending: false })
      .limit(5);

    const { data: feedback } = await supabase
      .from("family_portal_feedback")
      .select("id, rating, comment, created_at")
      .eq("family_user_id", familyUser.id)
      .order("created_at", { ascending: false })
      .limit(20);

    return new Response(JSON.stringify({
      family_user: { family_name: familyUser.name, relationship: familyUser.relationship, tenant_id: tenantId, client_id: clientId },
      kind: "client",
      clients: clients || [],
      shifts: formattedShifts,
      schedule: formattedSchedule,
      care_plans: carePlans || [],
      feedback: feedback || [],
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });

  } catch (_err) {
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
