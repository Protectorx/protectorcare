// Family Portal data endpoint.
//
// Branches on the verified portal user:
//   - client_id  set → existing NDIS / Aged Care payload (shifts, schedule, care plans, feedback).
//   - guardian_id set → childcare payload (enrolments, daily reports, health record, bookings,
//                       attendance, CCS claim queue, invoices).
//
// Auth: a logged-in family member's JWT (preferred), or a legacy access_token in the body. The
// function uses the service role and MUST scope every query by tenant_id + (client_id |
// guardian_id | enrolment_id) resolved from the authenticated portal user.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("family-portal-data", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({} as any));
    const access_token = body?.access_token;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const SEL = "id, tenant_id, client_id, guardian_id, name, relationship, access_scope, access_scope_set_at";
    let familyUser: any = null;

    // Primary: logged-in family member (unified login). Resolve their linked
    // record from the JWT user id. The anon/publishable key (sent by default) is
    // ignored — only a real user JWT identifies a person.
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (jwt && jwt !== anonKey) {
      const { data: userData } = await supabase.auth.getUser(jwt);
      const uid = userData?.user?.id;
      if (uid) {
        const { data: rows } = await supabase
          .from("family_portal_users").select(SEL)
          .eq("user_id", uid).eq("is_active", true)
          // Same validity as the phone portal (_mportal_viewer): a withdrawn, unapproved or expired
          // contact keeps no access just because their login still works.
          .is("revoked_at", null).eq("approval_status", "approved")
          .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
          .order("created_at", { ascending: false }).limit(1);
        familyUser = rows?.[0] || null;
      }
    }

    // Fallback: legacy access token. Resolve via family_portal_user_from_token,
    // which hash-matches the token AND enforces revoked_at/expires_at (the inline
    // is_active-only query here let revoked/expired tokens keep reading PII —
    // CSO #6 / P1-13, fixed in 20260703000100 but never adopted by this fn).
    if (!familyUser) {
      if (!access_token || typeof access_token !== "string" || access_token.length < 10) {
        return new Response(JSON.stringify({ error: "Missing authentication" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: resolved } = await supabase.rpc("family_portal_user_from_token", {
        _token: access_token,
      });
      const tokenUser = Array.isArray(resolved) ? resolved[0] : resolved;
      if (tokenUser?.user_id) {
        // The resolver already validated the token; fetch the display fields
        // (name/relationship) by the validated id.
        const { data: fu } = await supabase
          .from("family_portal_users")
          .select(SEL)
          .eq("id", tokenUser.user_id)
          .maybeSingle();
        familyUser = fu || null;
      }
    }

    if (!familyUser) {
      return new Response(JSON.stringify({ error: "Invalid or expired token" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Update last_login (best-effort).
    await supabase
      .from("family_portal_users")
      .update({ last_login: new Date().toISOString() })
      .eq("id", familyUser.id);

    const tenantId = familyUser.tenant_id as string;
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;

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

    const { data: clients, error: clientsErr } = await supabase
      .from("clients")
      // Family members receive only the MASKED NDIS number (last 3) — the plaintext is nulled at
      // rest and the family portal never needs the full value. Aliased to keep the response shape.
      .select("id, name, segment, status, ndis_number:ndis_number_mask, date_of_birth")
      .eq("id", clientId)
      .eq("tenant_id", tenantId);

    // The family portal is a "did the visit happen, and who came" view — deliberately NOT a
    // clinical record. `notes` on a completed shift is the worker's free-text progress note (may
    // carry clinical observations, incident detail, behaviours of concern, third-party names) and
    // `compliance_status` is an internal staff-supervision flag. Neither is family-safe, and a
    // guardian is not automatically entitled to the participant's clinical record. Select only the
    // whitelisted attendance fields so a future column can't widen this payload by accident.
    const { data: shifts, error: shiftsErr } = await supabase
      .from("client_shifts")
      .select("id, shift_date, start_time, end_time, status, employees(full_name)")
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
    const { data: schedule, error: scheduleErr } = await supabase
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

    // Same rule for care plans: the family sees that a plan exists and its dates/status (so they
    // know when a reassessment is due), not its clinical narrative. `notes` is the plan's
    // free-text clinical content — dropped.
    // Care information follows the participant's sharing choice, as in the phone portal: until the
    // participant (or staff recording their paper consent) has chosen, a family contact sees visit
    // times only.
    const shared = !!familyUser.access_scope_set_at;
    const { data: carePlans, error: plansErr } = shared
      ? await supabase
          .from("care_plans")
          .select("id, plan_type, status, plan_start_date, plan_end_date, segment")
          .eq("client_id", clientId)
          .eq("tenant_id", tenantId)
          .order("plan_start_date", { ascending: false })
          .limit(5)
      : { data: [], error: null };

    // Schema columns are portal_user_id + comments. Filter/select on those, then
    // alias comments -> comment so the portal UI (which reads f.comment) is unchanged.
    const { data: feedback, error: feedbackErr } = await supabase
      .from("family_portal_feedback")
      .select("id, rating, comments, created_at")
      .eq("portal_user_id", familyUser.id)
      .order("created_at", { ascending: false })
      .limit(20);

    // A failed read must never reach the portal as an empty list ("no visits", "no plans").
    const readErr = clientsErr || shiftsErr || scheduleErr || plansErr || feedbackErr;
    if (readErr) {
      console.error("family-portal-data read failed", readErr.message);
      return new Response(JSON.stringify({ error: "We couldn't load the portal right now — please try again." }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const formattedFeedback = (feedback || []).map((f: any) => ({
      id: f.id, rating: f.rating, comment: f.comments, created_at: f.created_at,
    }));

    return new Response(JSON.stringify({
      family_user: {
        family_name: familyUser.name, relationship: familyUser.relationship, tenant_id: tenantId, client_id: clientId,
        // The participant's consent choice: 'care' (visits, notes, wellbeing) or 'full' (plus money,
        // approvals and changes). access_decided=false → the participant hasn't chosen yet.
        access_scope: familyUser.access_scope ?? "care", access_decided: !!familyUser.access_scope_set_at,
      },
      kind: "client",
      clients: clients || [],
      shifts: formattedShifts,
      schedule: formattedSchedule,
      care_plans: carePlans || [],
      feedback: formattedFeedback,
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });

  } catch (_err) {
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
