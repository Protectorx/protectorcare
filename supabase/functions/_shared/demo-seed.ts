// @ts-nocheck
// Australian-localized end-to-end demo data seeder.
// Every row is tagged is_demo_data=true so it can be cleanly removed via
// the seed-demo-data edge function (action: "clear"). Per-table errors are
// returned AND the callers (atomic-onboard, seed-demo-data) report them and
// record the outcome (tenant_settings.settings.demo_seed) so the app never
// says "Demo workspace ready" over a workspace the seed could not fill.
//
// The demo rows go through the SAME database gates as real ones (E2E #3: every
// demo shift used to be refused by the roster qualification gate and the
// error was discarded):
//   * the active demo workers carry labelled DEMO qualifications (number
//     "DEMO-SAMPLE-…", a note saying it is not a real check) — removed with the
//     worker by "Clear demo data" (ON DELETE CASCADE);
//   * shifts are rostered only to ACTIVE workers; the two pending-onboarding
//     workers stay unrostered (and unqualified), as they would be for real;
//   * dates and times are the tenant's local wall clock, and attendance is
//     stamped at the rostered instant in the tenant's timezone (the check-in
//     window gate refused UTC-stamped check-ins);
//   * an invoice in a status that needs a source (sent / overdue) is linked to
//     a completed demo shift and priced from it; unlinked samples are draft or
//     paid (invoices_source_required).

/** Today's date (YYYY-MM-DD) on the wall clock of `tz`, shifted by `offsetDays`. */
export function localDateIn(tz: string, offsetDays = 0, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const d = new Date(Date.UTC(g("year"), g("month") - 1, g("day") + offsetDays));
  return d.toISOString().slice(0, 10);
}

/** The UTC instant (ISO string) of wall-clock `date` + `time` in `tz` (DST-correct). */
export function zonedIso(date: string, time: string, tz: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mi, ss] = time.split(":").map((x) => Number(x ?? 0));
  const wall = Date.UTC(y, m - 1, d, hh, mi || 0, ss || 0);
  const offsetAt = (instant: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(instant));
    const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second")) - instant;
  };
  let guess = wall - offsetAt(wall);
  guess = wall - offsetAt(guess); // second pass settles a DST boundary
  return new Date(guess).toISOString();
}

/** Plain-language names for the tables the seed fills (used in failure messages). */
export const DEMO_TABLE_LABELS: Record<string, string> = {
  partners: "partners", crm_contacts: "CRM contacts", crm_deals: "deals", clients: "clients",
  client_contacts: "client contacts", client_consents: "consents", referrals: "referrals",
  care_plans: "care plans", care_plan_goals: "care plan goals", care_plan_supports: "care plan supports",
  funding_buckets: "funding", budget_ledger: "budget ledger", client_intake_progress: "intake progress",
  employees: "workers", employee_qualifications: "worker qualifications", client_shifts: "shifts",
  client_notes: "client notes", client_attendance: "attendance", shift_completion_steps: "shift completion records",
  products: "products", invoices: "invoices", projects: "projects", tasks: "tasks", incidents: "incidents",
  knowledge_articles: "knowledge articles", notifications: "notifications",
  // also removed by "Clear demo data" (clear_demo_data)
  shift_pay: "shift pay", client_documents: "client documents", invoice_line_items: "invoice lines",
  payroll_entries: "payroll entries", payroll_runs: "pay runs", proda_claim_queue: "PRODA claims",
  tenant_settings: "the recorded seed outcome", audit: "the audit record",
};

/** The sample notifications the seed creates; seed-demo-data's "clear" removes exactly these titles. */
export const DEMO_NOTIFICATIONS: ReadonlyArray<{ title: string; message: string; type: string }> = [
  { title: "Welcome to your demo workspace", message: "Explore every module — your data is pre-filled with realistic sample records tagged DEMO.", type: "info" },
  { title: "Demo: 2 onboarding submissions awaiting review", message: "Two sample workers are waiting in HR → Onboarding Approvals.", type: "warning" },
  { title: "Demo: 1 invoice overdue", message: "A sample invoice is overdue — check Finance → Invoices.", type: "warning" },
];

export interface DemoSeedOutcome {
  status: "complete" | "partial" | "failed";
  failed: Record<string, string>;
  inserted: Record<string, number>;
  message: string | null;
  at: string;
}

/** What the seed run amounts to — never "complete" when any table failed. */
export function summariseDemoSeed(
  res: { inserted?: Record<string, number>; errors?: Record<string, string> } | null,
  thrown?: string | null,
): DemoSeedOutcome {
  const failed = { ...(res?.errors ?? {}) };
  const inserted = { ...(res?.inserted ?? {}) };
  const anyInserted = Object.values(inserted).some((n) => n > 0);
  if (thrown) failed._seed = thrown;
  const names = Object.keys(failed);
  const status = names.length === 0 ? "complete" : anyInserted ? "partial" : "failed";
  const message = names.length === 0
    ? null
    : (status === "failed" ? "The sample data couldn't be loaded" : "Some sample data couldn't be loaded") + ": " +
      names.map((t) => `${t === "_seed" ? "seeding stopped" : (DEMO_TABLE_LABELS[t] ?? t)} (${failed[t]})`).join("; ");
  return { status, failed, inserted, message, at: new Date().toISOString() };
}

/** Record the outcome where the app reads it (DemoModeBanner): tenant_settings.settings.demo_seed. */
/** What public.clear_demo_data returns (one transaction: everything demo, or nothing and the reason). */
export interface DemoClearResult {
  success: boolean;
  reason?: "real_records_linked" | "delete_refused" | "rows_left" | string;
  deleted?: Record<string, number>;
  links?: Array<{ table: string; column: string; references: string; rows: number }>;
  step?: string | null;
  error?: string | null;
  left?: Record<string, number>;
}

/**
 * seed-demo-data "clear": the HTTP answer for a clear_demo_data result. Success only when the database
 * reports the workspace emptied; a refusal names what stopped it. clear_demo_data rolls a refused clear
 * back, so a refusal can say nothing was removed. A failed call can't, so it doesn't.
 */
export function describeDemoClear(res: DemoClearResult | null | undefined, rpcError?: string | null):
  { status: number; body: Record<string, unknown> } {
  const label = (t: string) => DEMO_TABLE_LABELS[t] ?? t.replace(/_/g, " ");
  if (rpcError || !res || typeof res.success !== "boolean") {
    return { status: 500, body: { success: false, error: `Demo data couldn't be cleared: ${rpcError || "the database gave no answer"}.` } };
  }
  if (res.success) return { status: 200, body: { success: true, cleared: res.deleted ?? {} } };
  let error: string;
  if (res.reason === "real_records_linked") {
    const parts = (res.links ?? []).map((l) => `${l.rows} ${label(l.table)} not tagged DEMO ${l.rows === 1 ? "is" : "are"} linked to demo ${label(l.references)}`);
    error = `Demo data wasn't cleared: ${parts.join("; ") || "real records are linked to demo records"}. ` +
      "Real records are never removed with the demo data: delete them or move them off the demo records, then clear again. Nothing was removed.";
  } else if (res.reason === "rows_left") {
    const left = Object.entries(res.left ?? {}).map(([t, n]) => `${n} ${label(t)}`).join(", ");
    error = `Demo data wasn't cleared: some demo records couldn't be removed (${left || "unknown"}). Nothing was removed.`;
  } else {
    error = `Demo data wasn't cleared: removing ${res.step ? label(res.step) : "the demo data"} was refused (${res.error || "no reason given"}). Nothing was removed.`;
  }
  return {
    status: 409,
    body: { success: false, error, reason: res.reason ?? "delete_refused", links: res.links ?? [], step: res.step ?? null, left: res.left ?? {} },
  };
}

/**
 * seed-demo-data's first check, before auth: which action, and is it offered here?
 *   * the action is "load" (the default) or "clear"; anything else is refused (400);
 *   * LOAD is hidden in production (404) unless ALLOW_DEMO_SEED is "true" — it inserts sample rows across
 *     20+ tables with the service role;
 *   * CLEAR is offered everywhere: onboarding seeds a demo workspace in production too, and "Clear demo
 *     data" must work there. The caller is still checked afterwards (signed in, company / platform admin).
 * `body` is the parsed request body, or null when there was none / it was not JSON.
 */
export function demoSeedRequestGate(body: unknown, environment: string, allowOverride: boolean):
  { ok: true; action: "load" | "clear" } | { ok: false; status: number; body: { error: string } } {
  const raw = body !== null && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>).action
    : undefined;
  const action = raw === undefined ? "load" : raw;
  if (action !== "load" && action !== "clear") return { ok: false, status: 400, body: { error: "invalid_action" } };
  if (action === "load" && environment === "production" && !allowOverride) {
    return { ok: false, status: 404, body: { error: "not_found" } };
  }
  return { ok: true, action };
}

export async function recordDemoSeedOutcome(supabase: any, tenantId: string, outcome: DemoSeedOutcome) {
  const { data, error } = await supabase.from("tenant_settings").select("settings").eq("tenant_id", tenantId).maybeSingle();
  if (error) return error.message;
  const settings = { ...((data?.settings as Record<string, unknown>) ?? {}), demo_seed: outcome };
  const { error: upErr } = await supabase.from("tenant_settings")
    .upsert({ tenant_id: tenantId, settings, updated_at: new Date().toISOString() }, { onConflict: "tenant_id" });
  return upErr ? upErr.message : null;
}

async function safeInsert(supabase: any, table: string, rows: any[], select: string | null = "id") {
  if (!rows.length) return { data: [], error: null };
  const q = supabase.from(table).insert(rows);
  const { data, error } = select ? await q.select(select) : await q;
  return { data: data ?? null, error };
}

export async function seedDemoData(supabase: any, tenantId: string, userId: string) {
  const T = { tenant_id: tenantId, is_demo_data: true };
  const inserted: Record<string, number> = {};
  const errors: Record<string, string> = {};

  const track = async (table: string, rows: any[], select: string | null = "id") => {
    const { data, error } = await safeInsert(supabase, table, rows, select);
    if (error) {
      errors[table] = errors[table] ? `${errors[table]}; ${error.message}` : error.message;
      console.error(`[demo-seed] ${table}:`, error.message);
      return [];
    }
    // Without a select the insert returns no rows: count what was sent (it all landed).
    inserted[table] = (inserted[table] ?? 0) + (select ? (data?.length ?? 0) : rows.length);
    return data ?? [];
  };

  // Dates and times on the tenant's wall clock (tenant_tz() defaults to Australia/Sydney too).
  const { data: tz } = await supabase.from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
  const TZ = (tz?.timezone as string) || "Australia/Sydney";
  const dateOnly = (n: number) => localDateIn(TZ, n);
  const daysFromNow = (n: number) => zonedIso(dateOnly(n), "09:00:00", TZ);

  // ---------- Partners (customers + vendors) ----------
  const partnerRows = [
    { ...T, name: "Sunrise Aged Care", email: "ops@sunrisecare.com.au", phone: "+61 2 9555 1100", partner_type: "customer", is_customer: true, is_vendor: false, city: "Sydney", state: "NSW", country: "Australia" },
    { ...T, name: "Bayside Community Services", email: "admin@bayside.org.au", phone: "+61 3 9555 2200", partner_type: "customer", is_customer: true, is_vendor: false, city: "Melbourne", state: "VIC", country: "Australia" },
    { ...T, name: "NDIS Direct Pty Ltd", email: "billing@ndisdirect.com.au", phone: "+61 7 3555 3300", partner_type: "customer", is_customer: true, is_vendor: false, city: "Brisbane", state: "QLD", country: "Australia" },
    { ...T, name: "MedSupply Australia", email: "sales@medsupply.com.au", phone: "+61 8 8555 4400", partner_type: "vendor", is_customer: false, is_vendor: true, city: "Adelaide", state: "SA", country: "Australia" },
    { ...T, name: "CarePlus Equipment", email: "orders@careplus.com.au", phone: "+61 8 9555 5500", partner_type: "vendor", is_customer: false, is_vendor: true, city: "Perth", state: "WA", country: "Australia" },
  ];
  const partners = await track("partners", partnerRows, "id, name");
  const partnerIds = partners.map((p: any) => p.id);

  // ---------- CRM contacts ----------
  await track("crm_contacts", [
    { ...T, name: "Sarah Mitchell", email: "sarah.mitchell@sunrisecare.com.au", phone: "+61 412 555 101", company: "Sunrise Aged Care", lead_status: "qualified", lead_source: "referral" },
    { ...T, name: "James Patel", email: "j.patel@bayside.org.au", phone: "+61 412 555 102", company: "Bayside Community Services", lead_status: "new", lead_source: "website" },
    { ...T, name: "Emma Thompson", email: "emma.t@ndisdirect.com.au", phone: "+61 412 555 103", company: "NDIS Direct", lead_status: "qualified", lead_source: "event" },
    { ...T, name: "Liam O'Brien", email: "liam@medsupply.com.au", phone: "+61 412 555 104", company: "MedSupply Australia", lead_status: "converted", lead_source: "referral" },
    { ...T, name: "Ava Nguyen", email: "ava.n@careplus.com.au", phone: "+61 412 555 105", company: "CarePlus Equipment", lead_status: "high_intent", lead_source: "cold_call" },
  ], null);

  // ---------- CRM deals ----------
  if (partnerIds.length) {
    const dealStages = ["new", "qualified", "proposal", "negotiation", "won", "lost"];
    const titles = ["NDIS rollout", "HCP package", "SIL property", "Group home", "Respite contract", "STA expansion"];
    const values = [12500, 28000, 45000, 18750, 62000, 9500];
    await track("crm_deals", dealStages.map((stage, i) => ({
      ...T,
      title: titles[i],
      value: values[i],
      stage,
      partner_id: partnerIds[i % partnerIds.length],
    })), null);
  }

  // ---------- Clients (matches actual schema: name, segment, status) ----------
  const clientRows = [
    { ...T, name: "Margaret Wilson", email: "m.wilson@example.com.au", phone: "+61 412 600 101", segment: "ndis", status: "active", ndis_number: "430123456", date_of_birth: "1968-04-12", address: "12 Bondi Road", city: "Bondi", state: "NSW", zip_code: "2026", country: "Australia", primary_disability: "Physical", support_level: "high" },
    { ...T, name: "Robert Hayes", email: "r.hayes@example.com.au", phone: "+61 412 600 102", segment: "ndis", status: "active", ndis_number: "430123457", date_of_birth: "1985-09-23", address: "47 Smith Street", city: "Fitzroy", state: "VIC", zip_code: "3065", country: "Australia", primary_disability: "Cognitive", support_level: "medium" },
    { ...T, name: "Patricia Lee", email: "p.lee@example.com.au", phone: "+61 412 600 103", segment: "aged_care", status: "active", aged_care_number: "AC-2024-001", date_of_birth: "1940-02-05", address: "8 Queen Street", city: "Brisbane", state: "QLD", zip_code: "4000", country: "Australia", support_level: "high" },
    { ...T, name: "Daniel Kowalski", email: "d.kowalski@example.com.au", phone: "+61 412 600 104", segment: "ndis", status: "pending", ndis_number: "430123458", date_of_birth: "1992-11-30", address: "23 King William St", city: "Adelaide", state: "SA", zip_code: "5000", country: "Australia" },
    { ...T, name: "Helen Mahmoud", email: "h.mahmoud@example.com.au", phone: "+61 412 600 105", segment: "aged_care", status: "active", aged_care_number: "AC-2024-002", date_of_birth: "1945-07-18", address: "104 St Georges Tce", city: "Perth", state: "WA", zip_code: "6000", country: "Australia" },
    { ...T, name: "Thomas Anderson", email: "t.anderson@example.com.au", phone: "+61 412 600 106", segment: "ndis", status: "active", ndis_number: "430123459", date_of_birth: "1978-12-01", address: "55 Chapel Street", city: "South Yarra", state: "VIC", zip_code: "3141", country: "Australia" },
  ];
  const clients = await track("clients", clientRows, "id, name");
  const clientIds = clients.map((c: any) => c.id);

  // ---------- Client contacts (primary contact for each active client) ----------
  if (clientIds.length) {
    await track("client_contacts", clientIds.slice(0, 4).map((cid: string, i: number) => ({
      ...T,
      client_id: cid,
      name: ["Linda Wilson", "Mary Hayes", "John Lee", "Anna Kowalski"][i],
      relationship: ["Daughter", "Spouse", "Son", "Sister"][i],
      phone: `+61 412 700 ${200 + i}`,
      email: `family${i}@example.com.au`,
      is_primary: true,
      is_emergency: true,
    })), null);
  }

  // ---------- Client consents ----------
  if (clientIds.length) {
    await track("client_consents", clientIds.map((cid: string) => ({
      ...T,
      client_id: cid,
      consent_type: "service_delivery",
      granted_by: "Client (verbal + written)",
      granted_at: daysFromNow(-30),
      expires_at: daysFromNow(335),
    })), null);
  }

  // ---------- Referrals (3: new, in-progress, converted) ----------
  await track("referrals", [
    { ...T, candidate_name: "Jordan Reed", candidate_email: "jordan.r@example.com.au", candidate_phone: "+61 412 800 101", referral_type: "client", funding_type: "ndis", urgency: "high", presenting_needs: "Daily personal care, community access support", ndis_number: "430999001", status: "new", pipeline_stage: "new", requested_start_date: dateOnly(7), sla_due_at: daysFromNow(2) },
    { ...T, candidate_name: "Casey Morgan", candidate_email: "casey.m@example.com.au", candidate_phone: "+61 412 800 102", referral_type: "client", funding_type: "ndis", urgency: "medium", presenting_needs: "Weekly domestic assistance", ndis_number: "430999002", status: "in_progress", pipeline_stage: "intake", requested_start_date: dateOnly(14) },
    { ...T, candidate_name: "Pat Singh", candidate_email: "pat.s@example.com.au", candidate_phone: "+61 412 800 103", referral_type: "client", funding_type: "aged_care", urgency: "low", presenting_needs: "Social support, transport", status: "converted", pipeline_stage: "converted", client_id: clientIds[0] ?? null },
  ], null);

  // ---------- Care plans + goals + supports for first 2 clients ----------
  const carePlans: any[] = [];
  if (clientIds.length >= 2) {
    const planRows = clientIds.slice(0, 2).map((cid: string, i: number) => ({
      ...T,
      client_id: cid,
      plan_type: i === 0 ? "ndis" : "ndis",
      segment: "ndis",
      ndis_number: i === 0 ? "430123456" : "430123457",
      plan_start_date: dateOnly(-60),
      plan_end_date: dateOnly(305),
      status: "active",
      total_budget: i === 0 ? 85000 : 62000,
      extraction_status: "confirmed",
      extraction_confidence: 0.95,
      extracted_at: daysFromNow(-58),
      plan_manager: "Self-managed",
      // The plan says self-managed, so its engagement classification can be recorded (billing reads it).
      management_type: "self_managed",
      created_by: userId,
    }));
    const created = await track("care_plans", planRows, "id, client_id");
    carePlans.push(...created);

    if (created.length) {
      const goals: any[] = [];
      const supports: any[] = [];
      created.forEach((p: any, i: number) => {
        goals.push(
          { ...T, care_plan_id: p.id, goal_text: "Maintain independence with daily living tasks", category: "Daily Living", status: "active", target_date: dateOnly(180) },
          { ...T, care_plan_id: p.id, goal_text: "Increase community participation by 2 outings/week", category: "Social", status: "active", target_date: dateOnly(90) },
        );
        supports.push(
          { ...T, care_plan_id: p.id, support_category: "Core - Daily Activities", item_code: "01_011_0107_1_1", description: "Assistance with self-care activities - standard", allocated_amount: 24000, allocated_hours: 360, unit_price: 66.78 },
          { ...T, care_plan_id: p.id, support_category: "Core - Social/Community", item_code: "04_104_0125_6_1", description: "Access community, social and recreational activities", allocated_amount: 12000, allocated_hours: 180, unit_price: 66.78 },
        );
      });
      await track("care_plan_goals", goals, null);
      await track("care_plan_supports", supports, null);
    }
  }

  // ---------- Funding buckets ----------
  if (carePlans.length) {
    const buckets: any[] = [];
    carePlans.forEach((p: any) => {
      buckets.push(
        { ...T, client_id: p.client_id, care_plan_id: p.id, segment: "ndis", category_name: "Core - Daily Activities", category_code: "core_daily", allocated_amount: 24000, spent_amount: 0, committed_amount: 0, effective_from: dateOnly(-60), effective_until: dateOnly(305), is_active: true },
        { ...T, client_id: p.client_id, care_plan_id: p.id, segment: "ndis", category_name: "Core - Social/Community", category_code: "core_social", allocated_amount: 12000, spent_amount: 0, committed_amount: 0, effective_from: dateOnly(-60), effective_until: dateOnly(305), is_active: true },
      );
    });
    const createdBuckets = await track("funding_buckets", buckets, "id, client_id");

    // ---------- Budget ledger: opening allocation entries ----------
    if (createdBuckets.length) {
      await track("budget_ledger", createdBuckets.map((b: any, i: number) => ({
        ...T,
        client_id: b.client_id,
        funding_bucket_id: b.id,
        entry_type: "allocation",
        amount: i % 2 === 0 ? 24000 : 12000,
        balance_after: i % 2 === 0 ? 24000 : 12000,
        source_type: "plan_start",
        description: "Opening allocation from approved NDIS plan",
        created_by: userId,
      })), null);
    }
  }

  // ---------- Client intake progress (one fully-onboarded client) ----------
  if (clientIds.length) {
    const steps = ["identity", "contact", "consent", "care_plan", "budget", "agreement", "activation"];
    await track("client_intake_progress", steps.map((step) => ({
      ...T,
      client_id: clientIds[0],
      step,
      status: "completed",
      completed_at: daysFromNow(-30),
      completed_by: userId,
    })), null);
  }

  // ---------- Employees ----------
  const employeeRows = [
    { ...T, full_name: "Jessica Roberts", email: "j.roberts@demo.local", phone: "+61 412 700 101", department: "Care Staff", position: "Support Worker", schads_level: 2, schads_pay_point: 1, is_active: true, hire_date: dateOnly(-380), onboarding_status: "approved", super_fund_name: "AustralianSuper", bank_bsb: "062-000", bank_account_name: "J Roberts" },
    { ...T, full_name: "Michael Tran", email: "m.tran@demo.local", phone: "+61 412 700 102", department: "Care Staff", position: "Senior Support Worker", schads_level: 3, schads_pay_point: 2, is_active: true, hire_date: dateOnly(-720), onboarding_status: "approved" },
    { ...T, full_name: "Sophia Russo", email: "s.russo@demo.local", phone: "+61 412 700 103", department: "Coordination", position: "Service Coordinator", schads_level: 4, schads_pay_point: 1, is_active: true, hire_date: dateOnly(-1100), onboarding_status: "approved" },
    { ...T, full_name: "Ethan Khan", email: "e.khan@demo.local", phone: "+61 412 700 104", department: "Care Staff", position: "Support Worker", schads_level: 2, is_active: false, onboarding_status: "submitted", onboarding_submitted_at: daysFromNow(-2), hire_date: dateOnly(-30) },
    { ...T, full_name: "Mia Stewart", email: "m.stewart@demo.local", phone: "+61 412 700 105", department: "Care Staff", position: "Disability Support Worker", schads_level: 2, is_active: false, onboarding_status: "submitted", onboarding_submitted_at: daysFromNow(-1), hire_date: dateOnly(-14) },
  ];
  const employees = await track("employees", employeeRows, "id, full_name, is_active");
  // Only ACTIVE workers are rostered; the two pending-onboarding workers stay unrostered.
  const empIds = employees.filter((e: any) => e.is_active).map((e: any) => e.id);

  // ---------- Demo qualifications (labelled, so the roster gate passes legitimately) ----------
  // The roster qualification gate requires first aid + police check (+ NDIS worker screening for an
  // NDIS provider). These rows are SAMPLE data: the number and note say so, and they are deleted with
  // the demo worker by "Clear demo data".
  if (empIds.length) {
    const QUALS = ["first_aid", "cpr", "police_check", "manual_handling", "ndis_worker_screening"];
    await track("employee_qualifications", empIds.flatMap((eid: string, w: number) => QUALS.map((q, k) => ({
      tenant_id: tenantId,
      employee_id: eid,
      qualification_type: q,
      qualification_number: `DEMO-SAMPLE-${w + 1}${k + 1}`,
      issue_date: dateOnly(-200),
      expiry_date: dateOnly(500),
      notes: "Demo sample data — not a real check. Removed with \"Clear demo data\".",
      created_by: userId,
    }))), null);
  }

  // ---------- Shifts ----------
  const createdShifts: any[] = [];
  if (clientIds.length && empIds.length) {
    const shifts: any[] = [];
    const offsets = [-7, -5, -3, -1, 0, 0, 1, 2, 3, 5, 7, 10];
    offsets.forEach((off, i) => {
      shifts.push({
        ...T,
        title: ["Morning personal care", "Community access", "Domestic assistance", "Social support"][i % 4],
        client_id: clientIds[i % clientIds.length],
        employee_id: empIds[i % empIds.length],
        shift_date: dateOnly(off),
        // Two shifts today: the second one in the afternoon so no worker is double-booked.
        start_time: off === 0 && i % 2 === 1 ? "14:00:00" : "09:00:00",
        end_time: off === 0 && i % 2 === 1 ? "18:00:00" : "13:00:00",
        status: off < 0 ? "completed" : "scheduled",
        segment: "ndis",
        unit_price: 66.78,
        schads_level: 2,
      });
    });
    // 2 unassigned drafts
    for (let i = 0; i < 2; i++) {
      shifts.push({
        ...T,
        title: "Unassigned community access",
        client_id: clientIds[i % clientIds.length],
        employee_id: null,
        shift_date: dateOnly(4 + i),
        start_time: "14:00:00",
        end_time: "17:00:00",
        status: "draft",
        segment: "ndis",
        unit_price: 66.78,
      });
    }
    const created = await track("client_shifts", shifts, "id, status, client_id, employee_id, start_time, end_time, shift_date");
    createdShifts.push(...created);

    // ---------- Client notes (with required fields) ----------
    await track("client_notes", clientIds.slice(0, 4).map((cid: string, i: number) => ({
      ...T,
      client_id: cid,
      author_id: userId,
      note_type: "progress",
      content: ["Client appeared in good spirits today, completed all ADLs independently with minimal prompting.",
                "Family meeting held — discussed updated goals for Q2. All parties aligned on focus areas.",
                "Medication review completed with GP. No changes required at this stage. Continuing current regime.",
                "New behaviour support strategy implemented; monitoring response across multiple shifts."][i],
    })), null);

    // ---------- Attendance for completed shifts ----------
    const completedShifts = createdShifts.filter((s: any) => s.status === "completed");
    if (completedShifts.length) {
      await track("client_attendance", completedShifts.map((s: any) => ({
        tenant_id: tenantId,
        is_demo_data: true,
        client_id: s.client_id,
        employee_id: s.employee_id,
        shift_id: s.id,
        // The rostered instants in the tenant's timezone (the check-in window gate compares them).
        check_in: zonedIso(s.shift_date, s.start_time, TZ),
        check_out: zonedIso(s.shift_date, s.end_time, TZ),
        check_in_lat: -33.8915,
        check_in_lng: 151.2767,
        check_out_lat: -33.8915,
        check_out_lng: 151.2767,
        is_within_geofence: true,
        worked_hours: 4,
      })), null);

      // ---------- 7-step shift completion wizard for completed shifts ----------
      const stepNames = [
        "Pre-shift check-in", "Tasks completed", "Medication (eMAR)", "Progress note",
        "Incidents recorded", "Receipts/expenses", "Sign-off",
      ];
      const stepRows: any[] = [];
      completedShifts.forEach((s: any) => {
        stepNames.forEach((name, idx) => {
          const step_number = idx + 1;
          let data: any = { auto_seeded: true };
          if (step_number === 1) data = { lat: -33.8915, lng: 151.2767, on_time: true };
          if (step_number === 3) data = { medications: [], emar_complete: true };
          if (step_number === 5) data = { incidents: 0 };
          if (step_number === 7) data = { worker_signature: "demo-sig-w", client_signature: "demo-sig-c", signed_at: new Date().toISOString() };
          stepRows.push({
            ...T, shift_id: s.id, step_number, step_name: name,
            completed: true, completed_at: new Date().toISOString(), completed_by: userId, data,
          });
        });
      });
      await track("shift_completion_steps", stepRows, null);
    }
  }

  // ---------- Products ----------
  await track("products", [
    { ...T, name: "Disposable gloves (box 100)", sku: "PPE-GLV-100", price: 18.50, cost: 9.20, stock_qty: 240, category: "PPE" },
    { ...T, name: "Surgical masks (box 50)", sku: "PPE-MSK-50", price: 14.00, cost: 6.50, stock_qty: 180, category: "PPE" },
    { ...T, name: "Hand sanitiser 500ml", sku: "HYG-SAN-500", price: 8.95, cost: 3.40, stock_qty: 95, category: "Hygiene" },
    { ...T, name: "Continence pads (pack 28)", sku: "CON-PAD-28", price: 32.00, cost: 14.80, stock_qty: 60, category: "Continence" },
    { ...T, name: "Wheelchair cushion", sku: "MOB-CSH-01", price: 145.00, cost: 78.00, stock_qty: 12, category: "Mobility" },
    { ...T, name: "Walking frame", sku: "MOB-WLK-01", price: 220.00, cost: 125.00, stock_qty: 8, category: "Mobility" },
    { ...T, name: "Blood pressure monitor", sku: "MED-BPM-01", price: 89.00, cost: 42.00, stock_qty: 15, category: "Medical" },
    { ...T, name: "Pulse oximeter", sku: "MED-PLS-01", price: 45.00, cost: 18.00, stock_qty: 22, category: "Medical" },
  ], null);

  // ---------- Invoices ----------
  // One per completed demo shift, priced from it (4 h × unit price, NDIS supports are GST-free); these
  // may be sent / overdue because they carry their source. The other samples are manual draft / paid
  // invoices, the only statuses an unsourced invoice may hold (invoices_source_required).
  if (partnerIds.length) {
    const completedForInvoice = createdShifts.filter((s: any) => s.status === "completed");
    const shiftStatuses = ["paid", "sent", "paid", "overdue"];
    const manualStatuses = ["draft", "paid", "draft", "paid"];
    const invoiceRows: any[] = [];
    completedForInvoice.slice(0, shiftStatuses.length).forEach((shift: any, i: number) => {
      const status = shiftStatuses[i];
      const subtotal = Math.round(4 * 66.78 * 100) / 100;
      invoiceRows.push({
        ...T,
        partner_id: partnerIds[i % partnerIds.length],
        invoice_number: `INV-DEMO-${String(1000 + invoiceRows.length)}`,
        subtotal,
        tax_amount: 0,
        total: subtotal,
        status,
        issued_date: dateOnly(-6 + i),
        due_date: dateOnly(status === "overdue" ? -1 : 14 + i),
        created_by: userId,
        invoice_type: "customer_invoice",
        funding_source: "ndis",
        source_type: "client_shift",
        source_id: shift.id,
      });
    });
    while (invoiceRows.length < 8) {
      const i = invoiceRows.length;
      const status = manualStatuses[i % manualStatuses.length];
      const subtotal = 450 + i * 175;
      invoiceRows.push({
        ...T,
        partner_id: partnerIds[i % partnerIds.length],
        invoice_number: `INV-DEMO-${String(1000 + i)}`,
        subtotal,
        tax_amount: Math.round(subtotal * 0.10 * 100) / 100,
        total: Math.round(subtotal * 1.10 * 100) / 100,
        status,
        issued_date: dateOnly(-30 + i * 3),
        due_date: dateOnly(14 + i),
        created_by: userId,
        invoice_type: "customer_invoice",
        funding_source: "private",
        source_type: null,
        source_id: null,
      });
    }
    const createdInvoices = await track("invoices", invoiceRows, "id, status, total, source_id");

    // ---------- Budget ledger debits for paid invoices linked to a shift ----------
    if (createdInvoices.length) {
      // Need bucket lookup: pull demo buckets by client
      const { data: bucketsByClient } = await supabase
        .from("funding_buckets")
        .select("id, client_id")
        .eq("tenant_id", tenantId)
        .eq("is_demo_data", true);
      const bucketByClient = new Map<string, string>();
      (bucketsByClient ?? []).forEach((b: any) => {
        if (!bucketByClient.has(b.client_id)) bucketByClient.set(b.client_id, b.id);
      });
      const shiftMap = new Map(createdShifts.map((s: any) => [s.id, s]));
      const debits: any[] = [];
      createdInvoices.forEach((inv: any) => {
        if (inv.status !== "paid" || !inv.source_id) return;
        const sh = shiftMap.get(inv.source_id);
        if (!sh) return;
        const bucketId = bucketByClient.get(sh.client_id);
        if (!bucketId) return;
        debits.push({
          ...T,
          client_id: sh.client_id,
          funding_bucket_id: bucketId,
          entry_type: "debit",
          amount: Number(inv.total),
          balance_after: 0, // recalculated by trigger
          source_type: "invoice",
          source_id: inv.id,
          description: `Service delivery — invoice ${inv.id.slice(0, 8)}`,
          created_by: userId,
        });
      });
      if (debits.length) await track("budget_ledger", debits, null);
    }
  }

  // ---------- Projects + tasks ----------
  const projectRows = [
    { ...T, name: "Q2 Compliance Audit Prep", status: "active", description: "Prepare documentation and shift notes for upcoming NDIS quality audit." },
    { ...T, name: "Worker Onboarding Refresh", status: "active", description: "Update induction modules and certification tracking." },
    { ...T, name: "New Brisbane SIL Property", status: "planning", description: "Set up rostering and budgets for new shared living property." },
  ];
  const projects = await track("projects", projectRows, "id");
  const projectIds = projects.map((p: any) => p.id);

  if (projectIds.length) {
    const titles = [
      "Collect 30 days of shift notes", "Review medication charts", "Update client care plans",
      "Refresh first-aid certifications", "Run worker compliance report", "Schedule team meeting",
      "Draft new induction module", "Order welcome packs", "Approve new shift templates",
      "Site inspection checklist", "Confirm furniture delivery", "Roster staff for opening week",
    ];
    await track("tasks", titles.map((title, i) => ({
      ...T,
      project_id: projectIds[i % projectIds.length],
      title,
      status: ["todo", "in_progress", "done"][i % 3],
      priority: ["low", "medium", "high"][i % 3],
      due_date: dateOnly(7 + i),
      assigned_to: null,
    })), null);
  }

  // ---------- Incidents (correct schema: incident_type, description, reported_at) ----------
  if (clientIds.length) {
    await track("incidents", [
      { ...T, client_id: clientIds[0], incident_type: "fall", description: "Client slipped while transferring from chair. No injury sustained. Reviewed transfer technique with worker.", severity: "low", status: "resolved", reported_at: daysFromNow(-12), resolution_notes: "Reviewed transfer technique with worker. Updated risk assessment in care plan to include transfer protocol.", immediate_action_taken: "Assisted client back to chair, performed welfare check, documented vitals." },
      { ...T, client_id: clientIds[1], incident_type: "medication", description: "Evening medication was not administered due to worker handover error. GP notified, no clinical impact recorded.", severity: "medium", status: "resolved", reported_at: daysFromNow(-8), resolution_notes: "Implemented updated handover checklist requiring sign-off. GP notified. No clinical impact.", immediate_action_taken: "Notified GP, contacted next shift worker, reviewed handover process." },
      { ...T, client_id: clientIds[2], incident_type: "behaviour", description: "Client became distressed during community outing. De-escalation strategies applied successfully.", severity: "high", status: "open", reported_at: daysFromNow(-3), immediate_action_taken: "Removed client from triggering environment, applied positive behaviour support plan." },
      { ...T, client_id: clientIds[3], incident_type: "equipment", description: "Hoist alarm sounded mid-transfer; client safely lowered. Equipment removed from service for inspection.", severity: "medium", status: "open", reported_at: daysFromNow(-1), immediate_action_taken: "Lowered client safely, removed hoist from service, contacted maintenance." },
    ], null);
  }

  // ---------- Knowledge articles ----------
  await track("knowledge_articles", [
    { ...T, title: "Welcome to ProtectorCare", category: "Getting Started", body: "This is your operations hub. Use the sidebar to navigate between Clients, Rostering, Finance, and HR." },
    { ...T, title: "Completing a shift the right way", category: "Workforce", body: "The 7-step shift completion wizard ensures every shift meets NDIS quality standards." },
    { ...T, title: "Raising an incident report", category: "Compliance", body: "Incidents must be raised within 24 hours. Critical incidents auto-flag for review." },
    { ...T, title: "Generating an NDIS claim", category: "Finance", body: "Claims are generated automatically when a shift is completed and approved." },
    { ...T, title: "Inviting your team", category: "Admin", body: "Use the invitation system in HR to onboard new workers — they receive a secure setup link by email." },
  ], null);

  // ---------- Notifications ----------
  // For the admin who created the workspace. They describe the demo rows above (two onboarding
  // submissions, one overdue invoice) and say so. The text goes in `message`, the column the app reads:
  // this insert used to write a `body` column that does not exist, and the refusal was discarded, so no
  // demo notification ever landed while the seed still counted as complete. "Clear demo data" deletes
  // them by these exact titles (notifications carry no is_demo_data flag).
  await track("notifications", DEMO_NOTIFICATIONS.map((n) => ({ tenant_id: tenantId, user_id: userId, ...n })), null);

  return { ok: Object.keys(errors).length === 0, inserted, errors };
}

export default seedDemoData;
