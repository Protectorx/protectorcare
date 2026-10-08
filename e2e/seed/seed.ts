/* eslint-disable @typescript-eslint/no-explicit-any */
// E2E fixture seed — LOCAL stack only (assertLocal() refuses anything else).
//
// Every fixture is clearly labelled: emails end in @e2e.test (RFC 6761 reserved, undeliverable) and
// organisations/people carry an "E2E" prefix. Where the app has a real flow for creating something
// (public signup, onboarding, invites, business registration, approval RPCs, worker PIN setup,
// auditor creation, family-access consent, legal nominee) the seed drives THAT flow over HTTP so the
// flow itself is exercised; SQL is used only for prerequisites the app has no flow for, and each such
// step is logged with `via: "sql"` (see SEED_LOG in the fixtures file and e2e/report-summary.md).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  ANON_KEY, API_URL, APP_URL, E2E_PASSWORD, MAILPIT_URL, PLATFORM_TENANT_ID, SERVICE_KEY, assertLocal, sql, sqlJson,
} from "../support/env";
import { freshTotp } from "../support/totp";

export const FIXTURES_FILE = resolve(process.env.E2E_STATE_DIR || "e2e/.state", "fixtures.json");

type Via = "flow" | "rpc" | "sql" | "api";
const SEED_LOG: { step: string; via: Via; note?: string }[] = [];
const log = (step: string, via: Via, note?: string) => {
  SEED_LOG.push({ step, via, note });
  console.log(`[seed] ${via.padEnd(4)} ${step}${note ? ` — ${note}` : ""}`);
};

const admin = createClient(API_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

export const RUN = process.env.E2E_RUN_ID || new Date().toISOString().slice(0, 10).replace(/-/g, "");
const mail = (local: string) => `${local}@e2e.test`;

export const EMAILS = {
  prtcasAdmin: mail("prtcas.admin"),
  prtcasApprover: mail("prtcas.approver"),
  tenantAdmin: mail("harbour.admin"),
  tenantAdmin2: mail("harbour.admin2"),
  manager: mail("harbour.manager"),
  employeeUser: mail("harbour.coordinator"),
  worker1: mail("harbour.worker1"),
  worker2: mail("harbour.worker2"),
  workerNew: mail("harbour.worker.new"),
  pmUser: mail("pm.owner"),
  scUser: mail("sc.owner"),
  subOwner: mail("sub.owner"),
  subWorker: mail("sub.worker"),
  participant: mail("participant.pat"),
  familyFull: mail("family.full"),
  familyCare: mail("family.care"),
  auditor: mail("auditor"),
};

// ───────────────────────────── helpers ─────────────────────────────

async function signIn(email: string, password = E2E_PASSWORD): Promise<SupabaseClient> {
  const c = createClient(API_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in ${email}: ${error.message}`);
  return c;
}

async function fn<T = any>(client: SupabaseClient | null, name: string, body: unknown): Promise<T> {
  const session = client ? (await client.auth.getSession()).data.session : null;
  const res = await fetch(`${API_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: ANON_KEY,
      Authorization: `Bearer ${session?.access_token ?? ANON_KEY}`,
      Origin: APP_URL,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  if (!res.ok || json?.error) throw new Error(`${name} → ${res.status} ${text.slice(0, 400)}`);
  return json as T;
}

async function rpc<T = any>(client: SupabaseClient, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await (client as any).rpc(name, args);
  if (error) throw new Error(`rpc ${name}: ${error.message}`);
  return data as T;
}

async function userId(email: string): Promise<string | null> {
  const r = sql(`select id from auth.users where lower(email) = lower('${email}')`);
  return r || null;
}

/** Create a confirmed auth user through the Auth admin API (used only where the app has no signup flow). */
async function ensureAuthUser(email: string, fullName: string): Promise<string> {
  const existing = await userId(email);
  if (existing) return existing;
  const { data, error } = await admin.auth.admin.createUser({
    email, password: E2E_PASSWORD, email_confirm: true, user_metadata: { full_name: fullName },
  });
  if (error) throw new Error(`createUser ${email}: ${error.message}`);
  return data.user!.id;
}

/** Latest mail to `to` in the local Mailpit, optionally matching a subject regex. */
export async function latestMail(to: string, subject?: RegExp, timeoutMs = 20_000): Promise<{ ID: string; Subject: string; HTML: string; Text: string } | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=20`);
    if (res.ok) {
      const j: any = await res.json();
      const m = (j.messages ?? []).find((x: any) => !subject || subject.test(x.Subject));
      if (m) {
        const full: any = await (await fetch(`${MAILPIT_URL}/api/v1/message/${m.ID}`)).json();
        return { ID: m.ID, Subject: m.Subject, HTML: full.HTML ?? "", Text: full.Text ?? "" };
      }
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  return null;
}

/** Follow a GoTrue invite/recovery link exactly as the browser would and set the password with the
 *  session it hands back (the /reset-password page does the same with the hash tokens). */
export async function acceptInviteLink(email: string): Promise<void> {
  const m = await latestMail(email, /invit|confirm|magic|join/i);
  if (!m) throw new Error(`no invite mail for ${email}`);
  const link = (m.HTML + m.Text).match(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/)?.[0]?.replace(/&amp;/g, "&");
  if (!link) throw new Error(`no verify link in mail for ${email}`);
  const res = await fetch(link, { redirect: "manual" });
  const loc = res.headers.get("location") || "";
  const token = new URLSearchParams(loc.split("#")[1] || "").get("access_token");
  if (!token) throw new Error(`invite verify for ${email} returned no session (${res.status} ${loc.slice(0, 200)})`);
  const put = await fetch(`${API_URL}/auth/v1/user`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", apikey: ANON_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ password: E2E_PASSWORD }),
  });
  if (!put.ok) throw new Error(`set password for ${email}: ${put.status} ${await put.text()}`);
}

/** Enrol + verify a TOTP factor through the Auth MFA API (what Settings → Security does). Returns the secret. */
async function enrolTotp(client: SupabaseClient, label: string): Promise<{ secret: string; factorId: string }> {
  const { data: enrol, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: label });
  if (error) throw new Error(`mfa enroll: ${error.message}`);
  const secret = enrol.totp.secret;
  const { data: ch, error: chErr } = await client.auth.mfa.challenge({ factorId: enrol.id });
  if (chErr) throw new Error(`mfa challenge: ${chErr.message}`);
  const { error: vErr } = await client.auth.mfa.verify({ factorId: enrol.id, challengeId: ch.id, code: await freshTotp(secret) });
  if (vErr) throw new Error(`mfa verify: ${vErr.message}`);
  return { secret, factorId: enrol.id };
}

function q(v: string | null | undefined) { return v == null ? "null" : `'${String(v).replace(/'/g, "''")}'`; }

// ───────────────────────────── seed ─────────────────────────────

export async function seed() {
  assertLocal();
  const already = sql(`select count(*) from auth.users where email like '%@e2e.test'`);
  if (Number(already) > 0 && !process.env.E2E_RESEED) {
    console.log(`[seed] ${already} @e2e.test users already exist — wiping E2E fixtures first`);
  }
  wipe();
  const fx: any = { run: RUN, password: E2E_PASSWORD, emails: EMAILS, app: APP_URL };

  // ── 0. The PRTCAS umbrella tenant ships in the migrations but is_platform is a deployment setting ──
  sql(`update public.tenants set is_platform = true, plan = 'enterprise', max_modules = -1 where id = '${PLATFORM_TENANT_ID}';
       insert into public.tenant_modules (tenant_id, module_id, is_enabled)
         select '${PLATFORM_TENANT_ID}', m, true from unnest(array['dashboard','settings','admin','monitoring','client-management','manager-dashboard','crm','contacts','helpdesk','knowledge','discuss','reporting','finance','email-marketing','recruitment','hr']) m
       on conflict (tenant_id, module_id) do update set is_enabled = true;`);
  log("PRTCAS umbrella tenant flagged is_platform (deployment setting, not in migrations)", "sql");
  // Deployment secret every environment has: the vault copy of the service-role JWT that internal
  // function-to-function calls use (_shared/service-auth.ts). Local stacks don't ship it.
  sql(`do $$ begin
         if not exists (select 1 from vault.secrets where name = 'service_role_key') then
           perform vault.create_secret('${SERVICE_KEY}', 'service_role_key');
         end if;
       end $$;`);
  log("vault secret service_role_key (deployment config for internal function calls)", "sql");

  // ── 1. PRTCAS platform admin (no self-serve flow can mint one: SQL for the role grant) ──
  const prtcasId = await ensureAuthUser(EMAILS.prtcasAdmin, "E2E PRTCAS Admin");
  sql(`update public.profiles set tenant_id='${PLATFORM_TENANT_ID}', full_name='E2E PRTCAS Admin' where id='${prtcasId}';
       insert into public.user_roles (user_id, role) values ('${prtcasId}','platform_admin'),('${prtcasId}','company_admin') on conflict do nothing;`);
  log("PRTCAS platform admin (auth admin API + role grant)", "sql", "no in-app flow creates a platform admin");
  const prtcasApproverId = await ensureAuthUser(EMAILS.prtcasApprover, "E2E PRTCAS Approver");
  sql(`update public.profiles set tenant_id='${PLATFORM_TENANT_ID}', full_name='E2E PRTCAS Approver' where id='${prtcasApproverId}';
       insert into public.user_roles (user_id, role) values ('${prtcasApproverId}','platform_admin'),('${prtcasApproverId}','company_admin') on conflict do nothing;`);
  log("second PRTCAS admin (dual-approval / export approver)", "sql");
  const prtcas = await signIn(EMAILS.prtcasAdmin);
  fx.prtcasTotp = (await enrolTotp(prtcas, "E2E authenticator")).secret;
  const prtcasApprover = await signIn(EMAILS.prtcasApprover);
  fx.prtcasApproverTotp = (await enrolTotp(prtcasApprover, "E2E authenticator")).secret;
  log("PRTCAS admins enrol TOTP (Auth MFA API)", "api");
  // A published, open role in PRTCAS Recruitment (what /careers and /jobs/listings advertise).
  await rpc(prtcas, "recruitment_save_position", {
    _id: null, _title: "E2E Support Coordinator", _department: "Coordination", _description: "E2E fixture role — coordinate supports for NDIS participants.",
    _requirements: "Empathy; NDIS knowledge", _employment_type: "full_time", _location: "Sydney NSW", _closes_at: null, _is_published: true, _status: "open",
  });
  log("PRTCAS publishes an open role (recruitment_save_position)", "rpc");

  // ── 2. Provider tenant via the real public signup + onboarding (atomic-onboard) ──
  await fn(null, "public-signup", {
    email: EMAILS.tenantAdmin, password: E2E_PASSWORD, full_name: "E2E Harbour Admin", company_name: "E2E Harbour Care",
    terms_accepted: true, redirect_to: `${APP_URL}/login`,
  });
  log("tenant admin signs up (public-signup edge function, Turnstile unconfigured)", "flow");
  // Local auth runs with email confirmations off, so the account is usable immediately.
  const ta = await signIn(EMAILS.tenantAdmin);
  const onboard = await fn(ta, "atomic-onboard", {
    company_name: "E2E Harbour Care", full_name: "E2E Harbour Admin", plan: "business", seed_demo_data: true,
    selected_capabilities: ["care.ndis", "care.aged_care"],
  });
  const tenantId: string = onboard.tenant_id;
  fx.tenantId = tenantId;
  log("tenant onboarded with demo data (atomic-onboard, plan=business, seed_demo_data)", "flow", `tenant ${tenantId}`);
  // Enterprise is sales-gated (atomic-onboard refuses it); the post-sale upgrade is an operator action.
  sql(`update public.tenants set plan='enterprise', max_modules=-1, trial_ends_at = now() + interval '60 days' where id='${tenantId}';
       insert into public.tenant_modules (tenant_id, module_id, is_enabled)
         select '${tenantId}', m, true from unnest(array['payroll','auditor-portal','field-service','ai','agents','sales-agent','subscriptions','appraisals','referrals','purchase','inventory','approvals','marketing-automation','sms-marketing','social-marketing','enterprise','data-migration','email-marketing','monitoring','helpdesk','knowledge','discuss','live-chat','elearning','reporting','crm','contacts','sales','projects','appointments','workflows','locations','franchise','finance','timesheets','planning','hr','recruitment','expenses','communications','funding-periods','usign','sil-homes','manager-dashboard','family-portal','compliance-docs','attendances','time-off','documents','mcp','ai-forms','onboarding-approvals','fleet','client-management','worker-portal']) m
       on conflict (tenant_id, module_id) do update set is_enabled = true;`);
  log("tenant upgraded to Enterprise + all modules enabled (post-sale operator step)", "sql", "self-serve onboarding refuses enterprise by design");
  fx.tenantAdminTotp = (await enrolTotp(ta, "E2E authenticator")).secret;
  log("tenant admin enrols TOTP (Auth MFA API)", "api");

  // Second company admin (Tier 2 dual approval needs a different approver). No staff-invite flow exists
  // for desktop logins in a tenant, so the membership + role are prerequisites.
  const ta2Id = await ensureAuthUser(EMAILS.tenantAdmin2, "E2E Harbour Admin Two");
  const mgrId = await ensureAuthUser(EMAILS.manager, "E2E Harbour Manager");
  const coordId = await ensureAuthUser(EMAILS.employeeUser, "E2E Casey Coordinator");
  sql(`update public.profiles set tenant_id='${tenantId}', full_name='E2E Harbour Admin Two' where id='${ta2Id}';
       update public.profiles set tenant_id='${tenantId}', full_name='E2E Harbour Manager' where id='${mgrId}';
       update public.profiles set tenant_id='${tenantId}', full_name='E2E Casey Coordinator' where id='${coordId}';
       insert into public.user_roles (user_id, role) values ('${ta2Id}','company_admin'),('${mgrId}','manager'),('${coordId}','employee') on conflict do nothing;`);
  log("second company admin, manager and employee(coordinator) logins joined to tenant", "sql", "no in-app staff-login invite for tenant desktop users");
  fx.tenantAdmin2Totp = (await enrolTotp(await signIn(EMAILS.tenantAdmin2), "E2E authenticator")).secret;

  // ── 3. Staff records: employees (HR) created as the manager through PostgREST, like the HR screen ──
  const mgr = await signIn(EMAILS.manager);
  const mkEmp = async (full_name: string, email: string, extra: Record<string, unknown> = {}) => {
    const { data, error } = await (mgr as any).from("employees").insert({
      tenant_id: tenantId, full_name, email, position: "Support Worker", is_active: true,
      hire_date: "2025-01-06", schads_employment_type: "part_time", onboarding_status: "approved", phone: "0400000000", ...extra,
    }).select("id").single();
    if (error) throw new Error(`employee ${email}: ${error.message}`);
    return data.id as string;
  };
  const w1 = await mkEmp("E2E Wendy Worker", EMAILS.worker1);
  const w2 = await mkEmp("E2E Will Worker", EMAILS.worker2);
  const wNew = await mkEmp("E2E Nina Newstarter", EMAILS.workerNew);
  // The coordinator is deliberately NOT given an employees row: a pure coordinator (no shifts) lands on /coordination.
  fx.workers = { w1, w2, wNew };
  log("employees created by manager (PostgREST insert as manager)", "api");

  // Rostering requires current qualifications (client_shifts_regulatory_check): recorded as HR would.
  const quals = [w1, w2, wNew].flatMap((id) => ["first_aid", "police_check", "ndis_worker_screening"].map((t) => ({
    tenant_id: tenantId, employee_id: id, qualification_type: t, qualification_number: `E2E-${t}`, issue_date: "2026-01-05", expiry_date: "2028-01-05",
  })));
  { const { error } = await (mgr as any).from("employee_qualifications").insert(quals); if (error) throw new Error(`qualifications: ${error.message}`); }
  log("worker qualifications recorded by manager (employee_qualifications)", "api");

  // Worker phone app: issue the real invite (manager) and complete PIN setup through worker-mobile-setup.
  const pinFor: Record<string, string> = {};
  for (const [key, id, pin] of [["w1", w1, "2468"], ["w2", w2, "1357"]] as const) {
    const inv = await fn(mgr, "worker-mobile-issue-invite", { employee_id: id });
    const token = String(inv.setup_url).split("/").pop()!;
    const res = await fetch(`${API_URL}/functions/v1/worker-mobile-setup/complete`, {
      method: "POST", headers: { "Content-Type": "application/json", apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
      body: JSON.stringify({ token, pin, device_info: { e2e: true } }),
    });
    if (!res.ok) throw new Error(`worker setup ${key}: ${res.status} ${await res.text()}`);
    pinFor[key] = pin;
  }
  fx.pins = pinFor;
  log("workers 1+2 invited + PIN set (worker-mobile-issue-invite → worker-mobile-setup/complete)", "flow");
  const invNew = await fn(mgr, "worker-mobile-issue-invite", { employee_id: wNew });
  fx.newWorkerSetupUrl = invNew.setup_url;
  log("new-starter invite issued for the in-browser PIN setup test", "flow");

  // ── 4. Participant, family, coordinator assignment ──
  const { data: client, error: cErr } = await (mgr as any).from("clients").insert({
    tenant_id: tenantId, name: "E2E Pat Participant", email: EMAILS.participant, segment: "ndis", status: "active",
    plan_management_type: "plan_managed", ndis_number: "430999001", date_of_birth: "1988-02-14", phone: "0400111222",
  }).select("id").single();
  if (cErr) throw new Error(`client: ${cErr.message}`);
  fx.clientId = client.id;
  // Service-address pin (Client → Address) so the worker check-in geofence is exercised.
  { const { error } = await (mgr as any).from("clients").update({ address: "1 Macquarie St, Sydney NSW 2000", latitude: -33.8611, longitude: 151.2125, geofence_radius_meters: 150 }).eq("id", client.id);
    if (error) throw new Error(`client geo: ${error.message}`); }
  fx.clientGeo = { latitude: -33.8611, longitude: 151.2125 };
  const { data: client2 } = await (mgr as any).from("clients").insert({
    tenant_id: tenantId, name: "E2E Sam Second", email: "sam.second@e2e.test", segment: "ndis", status: "active", plan_management_type: "self_managed", ndis_number: "430999002",
  }).select("id").single();
  fx.client2Id = client2?.id;
  log("participants created by manager (PostgREST, like Client Management → New client)", "api");

  const famRows = [
    { tenant_id: tenantId, client_id: client.id, email: EMAILS.familyFull, name: "E2E Karen Fullaccess", relationship: "Mother", is_active: true },
    { tenant_id: tenantId, client_id: client.id, email: EMAILS.familyCare, name: "E2E Ben Careonly", relationship: "Brother", is_active: true },
    { tenant_id: tenantId, client_id: client2.id, email: "rita.removable@e2e.test", name: "E2E Rita Removable", relationship: "Friend", is_active: true },
  ];
  const { data: fams, error: fErr } = await (mgr as any).from("family_portal_users").insert(famRows).select("id, email");
  if (fErr) throw new Error(`family rows: ${fErr.message}`);
  fx.familyFullId = fams.find((f: any) => f.email === EMAILS.familyFull).id;
  fx.familyCareId = fams.find((f: any) => f.email === EMAILS.familyCare).id;
  fx.familyRitaId = fams.find((f: any) => f.email === "rita.removable@e2e.test").id;
  log("family contacts added by manager", "api");

  // Portal logins via the real staff invite (portal-invite → GoTrue invite mail → set password).
  await fn(mgr, "portal-invite", { kind: "client", record_id: client.id });
  await acceptInviteLink(EMAILS.participant);
  for (const id of [fx.familyFullId, fx.familyCareId]) await fn(mgr, "portal-invite", { kind: "family", record_id: id });
  await acceptInviteLink(EMAILS.familyFull);
  await acceptInviteLink(EMAILS.familyCare);
  await fn(mgr, "portal-invite", { kind: "family", record_id: fx.familyRitaId });
  log("participant + 2 family logins (portal-invite → invite mail in Mailpit → verify link → password)", "flow");

  // Participant grants full access to one family member (consent RPC as the participant).
  const part = await signIn(EMAILS.participant);
  await rpc(part, "mportal_context");
  await rpc(part, "mportal_set_family_access", { _family_id: fx.familyFullId, _scope: "full" });
  await rpc(part, "mportal_set_family_access", { _family_id: fx.familyCareId, _scope: "care" });
  log("participant consents: Karen full access, Ben care-only (mportal_set_family_access)", "rpc");

  // Coordinator: designate the employee, then assign two participants (the Coordination admin RPCs).
  await rpc(mgr, "set_coordinator_designation", { _user_id: coordId, _designated: true });
  await rpc(mgr, "assign_coordinator", { _client_id: client.id, _user_id: coordId, _start_date: "2026-07-01", _end_date: null, _notes: "E2E caseload" });
  await rpc(mgr, "assign_coordinator", { _client_id: client2.id, _user_id: coordId, _start_date: "2026-07-01", _end_date: null, _notes: "E2E caseload" });
  log("employee designated coordinator + assigned 2 participants (set_coordinator_designation / assign_coordinator)", "rpc");

  // ── Care plans through the manager approval chain ──
  // The coordinator (not an approver) files an AI-extracted plan → it lands in pending_review, exactly
  // as CarePlanUpload does; the manager approves participant 1's plan (approve_pending_care_plan), the
  // agreement is drafted from it and sent. Participant 2's plan stays pending for the in-browser approval test.
  const coord = await signIn(EMAILS.employeeUser);
  const mkPlan = async (clientId: string, label: string) => {
    const { data: plan, error } = await (coord as any).from("care_plans").insert({
      tenant_id: tenantId, client_id: clientId, plan_type: "ndis", segment: "ndis", status: "active", review_status: "pending_review",
      plan_start_date: "2026-07-01", plan_end_date: "2027-06-30", total_budget: 45800, notes: `E2E ${label} plan`,
      ai_extracted_data: { source: "e2e-fixture", confidence: 0.91, goals: ["Build confidence using public transport", "Join a weekly community group"] },
      extraction_confidence: 0.91,
    }).select("id").single();
    if (error) throw new Error(`care plan ${label}: ${error.message}`);
    const g = await (coord as any).from("care_plan_goals").insert([
      { tenant_id: tenantId, care_plan_id: plan.id, goal_text: "Build confidence using public transport", category: "general", status: "active", review_status: "pending_review" },
      { tenant_id: tenantId, care_plan_id: plan.id, goal_text: "Join a weekly community group", category: "general", status: "active", review_status: "pending_review" },
    ]);
    if (g.error) throw new Error(`goals ${label}: ${g.error.message}`);
    const sp = await (coord as any).from("care_plan_supports").insert([
      { tenant_id: tenantId, care_plan_id: plan.id, support_category: "Assistance with Daily Life", item_code: "01_011_0107_1_1", description: "Assistance with self-care — weekday daytime", allocated_hours: 120, unit_price: 67.56, review_status: "pending_review" },
      { tenant_id: tenantId, care_plan_id: plan.id, support_category: "Increased Social and Community Participation", item_code: "04_104_0125_6_1", description: "Access community, social and recreational activities", allocated_hours: 80, unit_price: 67.56, review_status: "pending_review" },
    ]);
    if (sp.error) throw new Error(`supports ${label}: ${sp.error.message}`);
    return plan.id as string;
  };
  fx.carePlan1 = await mkPlan(client.id, "Pat");
  fx.carePlan2 = await mkPlan(client2.id, "Sam");
  log("coordinator files 2 AI-extracted care plans → pending_review (PostgREST as coordinator)", "api");
  await rpc(mgr, "approve_pending_care_plan", { _care_plan_id: fx.carePlan1 });
  log("manager approves participant 1's plan (approve_pending_care_plan)", "rpc");
  // Funding set-up for participant 1 (the manager's Funding step): what the participant can request.
  { const { error } = await (mgr as any).from("funding_buckets").insert([
      { tenant_id: tenantId, client_id: client.id, segment: "ndis", category_name: "Community access", allocated_amount: 10000, spent_amount: 0, committed_amount: 0, is_active: true, effective_from: "2026-07-01", effective_until: "2027-06-30" },
      { tenant_id: tenantId, client_id: client.id, segment: "ndis", category_name: "Daily personal activities", allocated_amount: 35800, spent_amount: 0, committed_amount: 0, is_active: true, effective_from: "2026-07-01", effective_until: "2027-06-30" },
    ]);
    if (error) throw new Error(`funding buckets: ${error.message}`); }
  log("funding categories for participant 1 (funding_buckets as manager)", "api");
  // Engagement classification is what makes a plan's shifts billable. No screen or flow in the app sets
  // it (see report bug list), so the seed calls the RPC directly for participant 1's plan.
  await rpc(mgr, "set_engagement_classification", { _care_plan_id: fx.carePlan1, _program: "ndis", _management_type: "plan_managed", _effective_from: "2026-07-01", _reason: "E2E fixture" });
  log("engagement classification for participant 1's plan (set_engagement_classification)", "rpc", "no in-app flow sets it — bug #14");
  fx.agreementId = await rpc<string>(mgr, "draft_service_agreement_for_plan", { _care_plan_id: fx.carePlan1 });
  await rpc(mgr, "send_service_agreement", { _agreement_id: fx.agreementId });
  log("service agreement drafted from the plan and sent (draft_service_agreement_for_plan → send_service_agreement)", "rpc");

  // Legal nominee (staff marks the full-access contact).
  await rpc(mgr, "staff_set_legal_nominee", {
    _family_id: fx.familyFullId, _nominee_type: "ndis_plan_nominee", _legal_name: "Karen Anne Fullaccess", _evidence_note: "E2E: NDIA plan nominee letter on file",
  });
  log("Karen marked legal nominee (staff_set_legal_nominee)", "rpc");

  // ── 4b. Shifts: today (check-in), upcoming (roster/swap), past completed (timesheets/invoices), open (offers) ──
  const syd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const sydTime = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hour12: false }).format(d) + ":00";
  const now = new Date();
  const day = (n: number) => syd(new Date(now.getTime() + n * 86400_000));
  const startToday = new Date(now.getTime() - 15 * 60_000);
  const endToday = new Date(now.getTime() + 2 * 3600_000);
  const sameDay = syd(startToday) === syd(endToday);
  const shiftRows = [
    { key: "today", client_id: client.id, employee_id: w1, shift_date: syd(startToday), start_time: sydTime(startToday), end_time: sameDay ? sydTime(endToday) : "23:59:00", status: "scheduled" },
    { key: "w1Future", client_id: client.id, employee_id: w1, shift_date: day(3), start_time: "09:00:00", end_time: "12:00:00", status: "scheduled" },
    { key: "w2Future", client_id: client2.id, employee_id: w2, shift_date: day(4), start_time: "13:00:00", end_time: "16:00:00", status: "scheduled" },
    { key: "open", client_id: client.id, employee_id: null, shift_date: day(5), start_time: "10:00:00", end_time: "13:00:00", status: "draft" },
    { key: "past1", client_id: client.id, employee_id: w1, shift_date: day(-6), start_time: "09:00:00", end_time: "12:00:00", status: "scheduled" },
    { key: "past2", client_id: client.id, employee_id: w2, shift_date: day(-5), start_time: "13:00:00", end_time: "15:00:00", status: "scheduled" },
    // Last month's delivered service → a monthly statement for the participant / family portals.
    { key: "lastMonth", client_id: client.id, employee_id: w1, shift_date: syd(new Date(now.getFullYear(), now.getMonth() - 1, 15)), start_time: "10:00:00", end_time: "12:00:00", status: "scheduled" },
  ];
  fx.shifts = {};
  for (const r of shiftRows) {
    const { key, ...row } = r;
    const { data, error } = await (mgr as any).from("client_shifts").insert({
      tenant_id: tenantId, title: `E2E ${key} shift`, service_type: "Community access", segment: "ndis", unit_price: 67.56, ...row,
    }).select("id").single();
    if (error) throw new Error(`shift ${key}: ${error.message}`);
    fx.shifts[key] = data.id;
  }
  // Past shifts are completed the way a manager closes them off (status update), for timesheets/invoicing.
  for (const k of ["past1", "past2", "lastMonth"]) {
    const { error } = await (mgr as any).from("client_shifts").update({ status: "completed" }).eq("id", fx.shifts[k]);
    if (error) log(`complete ${k}`, "api", `refused: ${error.message}`);
  }
  log("shifts rostered by manager (today, upcoming, open, 2 completed past)", "api");

  // ── 5. Auditor with a live assignment (create-auditor as the tenant admin) ──
  const aud = await fn(ta, "create-auditor", { email: EMAILS.auditor, full_name: "E2E Audrey Auditor", password: E2E_PASSWORD, tenant_id: tenantId });
  fx.auditorPassword = aud.password ?? E2E_PASSWORD;
  log("auditor minted with live assignment (create-auditor)", "flow");

  // ── 6. PM firm, SC firm, subcontractor: public registration → PRTCAS activation + invite → approval ──
  const regs: Record<string, string> = {};
  for (const [key, type, legal, email] of [
    ["pm", "pm", "E2E ClearPlan Management Pty Ltd", EMAILS.pmUser],
    ["sc", "sc", "E2E Guiding Star Coordination Pty Ltd", EMAILS.scUser],
    ["sub", "provider", "E2E Sunrise Supports Pty Ltd", EMAILS.subOwner],
  ] as const) {
    await fn(null, "register-business-entity", { entity_type: type, legal_name: legal, trading_name: legal.replace(/ Pty Ltd$/, ""), contact_email: email, abn: "" });
    regs[key] = sql(`select id from public.business_entities where legal_name = ${q(legal)} order by created_at desc limit 1`);
  }
  fx.entities = regs;
  log("PM, SC and subcontractor register publicly (register-business-entity)", "flow");

  for (const [key, email, name] of [["pm", EMAILS.pmUser, "E2E Priya PlanManager"], ["sc", EMAILS.scUser, "E2E Sid Coordinator"], ["sub", EMAILS.subOwner, "E2E Sunny Subcontractor"]] as const) {
    const { error } = await (prtcas as any).from("business_entities").update({ status: "active", updated_at: new Date().toISOString() }).eq("id", regs[key]);
    if (error) throw new Error(`activate ${key}: ${error.message}`);
    await fn(prtcas, "invite-entity-member", { entity_id: regs[key], email, full_name: name, role: "owner" });
    await acceptInviteLink(email);
    await rpc(prtcas, "record_onboarding_review", { _entity_id: regs[key], _decision: "approve", _notes: "E2E approval" });
  }
  log("PRTCAS activates + invites owners (invite-entity-member) and approves (record_onboarding_review)", "flow");

  // An umbrella (PRTCAS) participant who has chosen the E2E PM and SC firms — Client Management →
  // Participant services records the choice with set_participant_engagement.
  { const { data: una, error } = await (prtcas as any).from("clients").insert({
      tenant_id: PLATFORM_TENANT_ID, name: "E2E Una Umbrella", segment: "ndis", status: "active", plan_management_type: "plan_managed", ndis_number: "430999009", date_of_birth: "1979-05-05",
    }).select("id").single();
    if (error) throw new Error(`umbrella client: ${error.message}`);
    fx.umbrellaClientId = una.id;
    await rpc(prtcas, "set_participant_engagement", { _participant_id: una.id, _entity_id: regs.pm, _service_kind: "pm" });
    await rpc(prtcas, "set_participant_engagement", { _participant_id: una.id, _entity_id: regs.sc, _service_kind: "sc" });
  }
  log("PRTCAS participant engaged with the PM and SC firms (set_participant_engagement)", "rpc");

  // Subcontractor's own worker (delegated invite by the subcontractor owner).
  const sub = await signIn(EMAILS.subOwner);
  await fn(sub, "invite-entity-worker", { entity_id: regs.sub, email: EMAILS.subWorker, full_name: "E2E Sol SubWorker", role: "worker" });
  await acceptInviteLink(EMAILS.subWorker).catch((e) => log("subcontractor worker invite mail", "flow", `not accepted: ${(e as Error).message}`));
  log("subcontractor owner invites its worker (invite-entity-worker)", "flow");

  mkdirSync(dirname(FIXTURES_FILE), { recursive: true });
  fx.seedLog = SEED_LOG;
  writeFileSync(FIXTURES_FILE, JSON.stringify(fx, null, 2));
  console.log(`[seed] wrote ${FIXTURES_FILE}`);
  return fx;
}

/** Remove every E2E fixture (labelled @e2e.test / "E2E " names) so the seed is repeatable. */
export function wipe() {
  assertLocal();
  sql(`do $$
  declare t uuid; tr record;
  begin
    -- Retention / append-only guards (audit_logs, incidents, claims, payroll locks …) rightly refuse
    -- deletes; the LOCAL fixture wipe suspends them inside this transaction only.
    for tr in select t2.tgrelid::regclass::text rel, t2.tgname from pg_trigger t2 join pg_proc p on p.oid = t2.tgfoid
              where not t2.tgisinternal and (t2.tgtype & 8) = 8
                and (p.prosrc ilike '%append-only%' or p.prosrc ilike '%immutable%' or p.prosrc ilike '%cannot be deleted%'
                     or t2.tgname ~ '(no_mutate|append_only|immutable|retention|run_lock|close_only)') loop
      execute format('alter table %s disable trigger %I', tr.rel, tr.tgname);
    end loop;
    -- Not every FK to tenants cascades: clear referencing rows in passes, then the tenant itself.
    for t in select id from public.tenants where name like 'E2E %' loop
      for pass in 1..10 loop
        begin delete from public.tenants where id = t; exit; exception when others then null; end;
        declare r record; begin
          for r in select c.conrelid::regclass::text tbl, a.attname col from pg_constraint c
                   join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
                   where c.contype = 'f' and c.confrelid = 'public.tenants'::regclass loop
            begin execute format('delete from %s where %I = %L', r.tbl, r.col, t); exception when others then null; end;
          end loop;
        end;
      end loop;
      if exists (select 1 from public.tenants where id = t) then raise notice 'tenant % could not be removed', t; end if;
    end loop;
    for t in select distinct p.tenant_id from public.profiles p join auth.users u on u.id = p.id
             where u.email like '%@e2e.test' and p.tenant_id is not null and p.tenant_id <> '${PLATFORM_TENANT_ID}'
    loop
      begin delete from public.tenants where id = t; exception when others then raise notice 'tenant % not deleted: %', t, sqlerrm; end;
    end loop;
    -- Rows in other tenants (e.g. the PRTCAS space) that point at an E2E business: clear every FK first.
    for pass in 1..3 loop
      declare r record; begin
        for r in select c.conrelid::regclass::text tbl, a.attname col from pg_constraint c
                 join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
                 where c.contype = 'f' and c.confrelid = 'public.business_entities'::regclass loop
          begin execute format('delete from %s where %I in (select id from public.business_entities where legal_name like ''E2E %%'')', r.tbl, r.col);
          exception when others then null; end;
        end loop;
      end;
    end loop;
    -- Records the tests create inside the PRTCAS platform tenant through the PM workspace (stub-read invoice
    -- E2E-INV-…, the stub-read participant "Erin Extracted"): clear their referencing rows, then the records.
    declare tgt record; r record; begin
      for tgt in select * from (values
          ('public.invoices', $q$tenant_id = '${PLATFORM_TENANT_ID}' and invoice_number like 'E2E-%'$q$),
          ('public.pm_invoice_intake', $q$tenant_id = '${PLATFORM_TENANT_ID}' and (invoice_number like 'E2E-%' or provider_name like 'E2E %')$q$),
          ('public.clients', $q$tenant_id = '${PLATFORM_TENANT_ID}' and name in ('Erin Extracted')$q$)) v(tbl, cond) loop
        for pass in 1..3 loop
          for r in select c.conrelid::regclass::text rtbl, a.attname col from pg_constraint c
                   join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
                   where c.contype = 'f' and c.confrelid = tgt.tbl::regclass loop
            begin execute format('delete from %s where %I in (select id from %s where %s)', r.rtbl, r.col, tgt.tbl, tgt.cond);
            exception when others then null; end;
          end loop;
        end loop;
        begin execute format('delete from %s where %s', tgt.tbl, tgt.cond);
        exception when others then raise notice 'E2E cleanup of % failed: %', tgt.tbl, sqlerrm; end;
      end loop;
    end;
    delete from public.participant_engagements where participant_id in (select id from public.clients where name like 'E2E %' and tenant_id = '${PLATFORM_TENANT_ID}');
    delete from public.clients where name like 'E2E %' and tenant_id = '${PLATFORM_TENANT_ID}';
    delete from public.business_entities where legal_name like 'E2E %';
    -- Provisioned PM/SC/subcontractor workspaces can only go once their business entity has gone.
    for t in select id from public.tenants where name like 'E2E %' loop
      begin delete from public.tenants where id = t; exception when others then raise notice 'tenant % still not removed: %', t, sqlerrm; end;
    end loop;
    delete from public.applicants where job_position_id in (select id from public.job_positions where title like 'E2E %');
    delete from public.job_positions where title like 'E2E %';
    delete from public.demo_requests where email like '%@e2e.test';
    delete from auth.users where email like '%@e2e.test';
    -- Public endpoints rate-limit per IP; every E2E request comes from 127.0.0.1, so start each run clean (local DB only).
    delete from public.rate_limit_log; delete from public.rate_limit_counters;
    for tr in select t2.tgrelid::regclass::text rel, t2.tgname from pg_trigger t2 where not t2.tgisinternal and t2.tgenabled = 'D' loop
      execute format('alter table %s enable trigger %I', tr.rel, tr.tgname);
    end loop;
  end $$;`);
}


export { sqlJson };
