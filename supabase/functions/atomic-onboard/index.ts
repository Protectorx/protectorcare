// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { isValidAbn, normalizeAbn } from "../_shared/abn.ts";

// Why a PRTCAS claim was refused (svc_platform_claim, 20261029100000), in words for the wizard.
const CLAIM_REFUSALS: Record<string, string> = {
  email_not_confirmed: "Confirm your email address first, using the link we sent you, then finish setting up.",
  not_prtcas_email: "That ABN belongs to Protector & Care Advocacy Services. Only its support login can join it this way. Check the ABN, or leave it blank to set up your own organisation.",
  invite_required: "Protector & Care Advocacy Services is on ProtectorCare. Ask support@prtcas.com.au to add you from Team instead of setting up a new organisation.",
  already_member: "This login belongs to an organisation or portal, so it can't join Protector & Care Advocacy Services this way.",
};
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// MUST mirror getDefaultModulesForPlan() / TIER_CONFIGS in
// src/lib/module-tiers.ts — that file is the single source of truth the
// pricing matrix advertises and the in-app gating (useTenantModules) enforces.
// This edge function can't import the frontend lib, so the care-module lists
// below are duplicated by hand; keep them in sync when module-tiers.ts changes.
const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];
const FREE_MODULES = ["client-management", "worker-portal", "discuss", "documents"];
// Pricing v3 tiers (14 / 24 / 36 / 53 non-platform modules), each a strict superset of the one
// below. Mirrors src/lib/module-tiers.ts and plan_default_modules() in the DB — keep all three in
// sync.
// Starter (14) — A$299/mo: deliver care, stay compliant, get paid.
const STARTER_MODULES = [
  "client-management", "worker-portal", "manager-dashboard", "family-portal",
  "compliance-docs", "planning", "timesheets", "attendances", "time-off",
  "finance", "documents", "discuss", "mcp", "ai-forms",
];
// Growth (24) — A$549/mo: + workforce & operations + U-Sign + SIL homes/RoC.
const PROFESSIONAL_MODULES = [
  ...STARTER_MODULES,
  "hr", "recruitment", "onboarding-approvals", "fleet", "expenses", "reporting", "communications",
  "funding-periods", "usign", "sil-homes",
];
// Business (36) — A$899/mo: + commercial, service desk, learning, automation.
const BUSINESS_MODULES = [
  ...PROFESSIONAL_MODULES,
  "crm", "contacts", "sales", "projects", "helpdesk", "appointments", "knowledge",
  "elearning", "live-chat", "workflows", "locations", "franchise",
];
// Enterprise-only add-ons (17). Business (36) + these = 53.
const PREMIUM_ADDON_IDS = [
  "payroll", "auditor-portal", "field-service",
  "ai", "agents", "sales-agent",
  "subscriptions", "appraisals", "referrals", "purchase", "inventory",
  "approvals", "marketing-automation", "sms-marketing", "social-marketing",
  "enterprise", "data-migration",
];

const PLAN_DEFAULTS: Record<string, { modules: string[]; maxModules: number }> = {
  free: {
    modules: [...PLATFORM_MODULES, ...FREE_MODULES],
    maxModules: 4,
  },
  starter: {
    modules: [...PLATFORM_MODULES, ...STARTER_MODULES],
    maxModules: 14,
  },
  professional: {
    modules: [...PLATFORM_MODULES, ...PROFESSIONAL_MODULES],
    maxModules: 24, // +1: SIL Homes & Roster of Care (Sep 2026 handoff program)
  },
  business: {
    modules: [...PLATFORM_MODULES, ...BUSINESS_MODULES],
    maxModules: -1, // unlimited
  },
  enterprise: {
    modules: [...PLATFORM_MODULES, ...BUSINESS_MODULES, ...PREMIUM_ADDON_IDS],
    maxModules: -1, // unlimited
  },
};

serveWithSentry("atomic-onboard", async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const anonClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );
    const token = authHeader.replace("Bearer ", "");
    // Use getUser() — the reliable, repo-standard token check (every other edge
    // function uses it). The previous getClaims() call threw on the deployed
    // supabase-js build, hitting the outer catch and 500-ing every signup.
    const { data: { user }, error: userError } = await anonClient.auth.getUser(token);
    if (userError || !user?.id) {
      return new Response(JSON.stringify({ error: "Unauthorized", detail: userError?.message }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userId = user.id;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const {
      company_name,
      full_name,
      plan = "free",
      seed_demo_data = false,
      selected_capabilities,
      abn,
    } = await req.json();

    // Validate selected_capabilities (optional). Default = NDIS + Aged Care for backward compat.
    // care.aged_care_residential is a SUB-capability of care.aged_care (24/7 RN
    // coverage, AN-ACC funding, care minutes, Quality Indicators). It seeds
    // DISABLED for every new tenant — a Support at Home provider must never be
    // handed residential obligations at signup; the operator turns it on in
    // Settings → Care Services.
    const ALL_CAPS = [
      "care.ndis", "care.aged_care", "care.aged_care_residential",
    ] as const;
    const DEFAULT_DISABLED_CAPS: readonly string[] = ["care.aged_care_residential"];
    type Cap = typeof ALL_CAPS[number];
    let selectedCaps: Cap[];
    if (Array.isArray(selected_capabilities) && selected_capabilities.length > 0) {
      selectedCaps = selected_capabilities.filter((c: string): c is Cap =>
        (ALL_CAPS as readonly string[]).includes(c)
      );
      if (selectedCaps.length === 0) {
        return new Response(JSON.stringify({ error: "At least one valid capability required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    } else {
      selectedCaps = ["care.ndis", "care.aged_care"];
    }

    if (!company_name || company_name.length < 2) {
      return new Response(JSON.stringify({ error: "Company name required (min 2 chars)" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Map the billing tier code (subscription_plans.code: starter / professional
    // / multi_segment / enterprise) onto the entitlement plan that tenants.plan
    // and module-tiers.ts understand. This is one of exactly TWO places the
    // bridge exists — the other is tenantPlanForCode() in
    // supabase/functions/payments-webhook/index.ts (the paid Stripe path).
    // Change both together.
    //
    // starter has its OWN entitlement tier. It previously mapped to "free", so a
    // paying Starter customer received the free module set and could not reach
    // compliance docs, the family portal, claiming or rostering — all four
    // advertised on the tier.
    // multi_segment is RETIRED under pricing v3; legacy references resolve to the
    // nearest live tier, Business, which carries the module set Growth used to have.
    const PLAN_CODE_TO_TENANT_PLAN: Record<string, string> = {
      free: "free", starter: "starter", professional: "professional",
      business: "business", multi_segment: "business", enterprise: "enterprise",
    };
    const requestedTenantPlan = PLAN_CODE_TO_TENANT_PLAN[plan] ?? plan;
    // Enterprise (and its premium add-on modules: payroll, ai, agents,
    // field-service, ...) is sales-gated — Pricing.tsx routes Enterprise to a
    // contact-sales mailto, never self-serve checkout. Refuse to self-provision
    // it from the request body so a direct API caller can't mint a free
    // Enterprise workspace with every premium module enabled (client-chosen plan
    // → premium entitlements, no payment). Premium tiers must be granted by the
    // post-sale billing/upgrade path, not by unauthenticated-choice onboarding.
    const enterpriseBlocked = requestedTenantPlan === "enterprise";
    const effectivePlanCode = enterpriseBlocked ? "professional" : plan;
    const requestedPlan = enterpriseBlocked ? "professional" : requestedTenantPlan;
    const validPlan = PLAN_DEFAULTS[requestedPlan] ? requestedPlan : "free";
    const planConfig = PLAN_DEFAULTS[validPlan];

    // Cap enabled care segments to the plan's capability limit so a new
    // workspace is never born over-provisioned (free/professional = 1 segment,
    // enterprise = unlimited). Mirrors subscription_plans.max_capabilities and
    // CAPABILITY_LIMITS in src/lib/plan-schemas.ts. Excess selections are kept
    // as disabled rows the admin can enable after upgrading.
    // Capability (care-segment) limit is derived from the BILLING code, not the
    // entitlement plan. Pricing v3 gives every PAID tier 2 segments; free stays at
    // 1; retired multi_segment keeps its 3 for any legacy row.
    // undefined => unlimited (enterprise).
    const CAP_LIMIT_BY_CODE: Record<string, number> = {
      free: 1, starter: 2, professional: 2, business: 2, multi_segment: 3,
    };
    const capLimit = CAP_LIMIT_BY_CODE[effectivePlanCode];
    const enabledCaps = capLimit ? selectedCaps.slice(0, capLimit) : selectedCaps;

    // Check if user already has a tenant
    const { data: existingProfile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", userId)
      .single();

    if (existingProfile?.tenant_id) {
      return new Response(JSON.stringify({ error: "User already has a workspace", tenant_id: existingProfile.tenant_id }), {
        status: 409,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ROOT-CAUSE GUARD: a portal / subcontractor identity must NOT be able to self-provision a tenant
    // + company_admin via onboarding. Doing so let a tenant-less family/client/partner/provider user
    // (or an entity member) escape portal-only status and become company_admin of a fresh org — a
    // self-promotion that also spawned ~30 junk tenants in prod. A genuinely fresh signup has NO roles
    // and NO entity membership yet (company_admin is granted below, AFTER this check). Anyone who
    // already carries a role or is an entity member is a provisioned actor and is refused. This is the
    // authoritative server-side backstop to the per-role ProtectedRoute redirects (which are UX only).
    // Roles in any organisation: since MPW1 the user_roles view shows only the roles that apply now, so the
    // table itself (user_role_grants) is read.
    const [rolesCheck, memberCheck] = await Promise.all([
      supabase.from("user_role_grants").select("role").eq("user_id", userId).limit(1),
      supabase.from("business_entity_members").select("id").eq("user_id", userId).limit(1),
    ]);
    if ((rolesCheck.data && rolesCheck.data.length > 0) || (memberCheck.data && memberCheck.data.length > 0)) {
      return new Response(JSON.stringify({
        error: "portal_account_cannot_onboard",
        detail: "This account already belongs to a business or portal and can't create a new workspace.",
      }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // An ABN, when given (optional). PRTCAS's own ABN is a claim on the existing PRTCAS organisation, never
    // a second one: svc_platform_claim decides who may join — a public ABN alone never does. Any other
    // valid ABN is stored on the new organisation below.
    const abnDigits = normalizeAbn(abn);
    if (abnDigits && !isValidAbn(abnDigits)) {
      return new Response(JSON.stringify({
        error: "invalid_abn",
        detail: "That ABN fails the ATO checksum. Check for a mistyped or swapped digit.",
      }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (abnDigits) {
      const { data: claim, error: claimErr } = await supabase.rpc("svc_platform_claim", {
        _uid: userId, _abn: abnDigits, _full_name: full_name || null,
      });
      if (claimErr) {
        console.error("[atomic-onboard] platform claim failed:", claimErr.message);
        return new Response(JSON.stringify({ error: "claim_failed", detail: claimErr.message }), {
          status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (claim?.claim === "joined") {
        return new Response(JSON.stringify({
          success: true, tenant_id: claim.tenant_id, joined_platform: true, tenant_name: claim.tenant_name, role: claim.role,
        }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      if (claim?.claim === "refused") {
        return new Response(JSON.stringify({
          error: `platform_claim_${claim.reason}`,
          detail: CLAIM_REFUSALS[claim.reason] ?? "This ABN can't be used to set up an organisation here.",
        }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
    }

    const slug = company_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) + "-" + crypto.randomUUID().slice(0, 8);

    // Create tenant with plan info
    // trial_ends_at comes from the column default (now() + 30 days): every self-serve workspace
    // is a 30-day trial of whichever plan it picked. TrialGate + expire_trials() enforce it.
    const { data: tenant, error: tenantErr } = await supabase
      .from("tenants")
      .insert({ name: company_name, slug, plan: validPlan, max_modules: planConfig.maxModules, abn: abnDigits || null })
      .select("id, trial_ends_at")
      .single();

    if (tenantErr) {
      console.error("[atomic-onboard] tenant insert failed:", tenantErr);
      return new Response(JSON.stringify({ error: "Failed to create tenant", detail: tenantErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Link profile, assign role, enable modules
    const [profileRes, roleRes, modulesRes] = await Promise.all([
      supabase.from("profiles").update({ tenant_id: tenant.id, full_name: full_name || null }).eq("id", userId),
      // The role belongs to the new organisation (MPW1: organisation roles carry their tenant_id).
      supabase.from("user_roles").insert({ user_id: userId, role: "company_admin", tenant_id: tenant.id }),
      // Upsert (ignore duplicates): the tenant_plan_sync_modules trigger fires AFTER INSERT
      // on tenants and already seeds this plan's default modules, so a plain insert here
      // collides on UNIQUE(tenant_id, module_id). Upsert lets us additionally enable any
      // modules in our (superset) list without tripping the constraint. Set dedupe also
      // guards the enterprise list, which unions Professional + Premium (shared elearning/live-chat).
      supabase.from("tenant_modules").upsert(
        [...new Set(planConfig.modules)].map((m) => ({ tenant_id: tenant.id, module_id: m, is_enabled: true })),
        { onConflict: "tenant_id,module_id", ignoreDuplicates: true }
      ),
    ]);

    const errors = [profileRes.error, roleRes.error, modulesRes.error].filter(Boolean);
    if (errors.length > 0) {
      await Promise.all([
        supabase.from("tenant_modules").delete().eq("tenant_id", tenant.id),
        supabase.from("user_role_grants").delete().eq("user_id", userId).eq("tenant_id", tenant.id),
        supabase.from("profiles").update({ tenant_id: null }).eq("id", userId),
        supabase.from("tenants").delete().eq("id", tenant.id),
      ]);

      console.error("[atomic-onboard] post-tenant inserts failed:", errors.map((e) => e?.message));
      return new Response(JSON.stringify({ error: "Onboarding failed", detail: errors.map((e) => e?.message).join("; ") }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // The trial's subscription row: one per tenant, status 'trialing', mirrors the tenant clock so
    // Settings → Subscription, trial-set-plan and expire_trials() all read the same thing.
    // Non-fatal: the tenant clock on tenants.trial_ends_at is the enforcement truth.
    const { error: subErr } = await supabase.from("subscriptions").insert({
      tenant_id: tenant.id,
      is_platform_billing: true,
      plan_code: validPlan === "free" ? null : effectivePlanCode,
      status: "trialing",
      billing_cycle: "monthly",
      trial_ends_at: tenant.trial_ends_at ?? null,
      created_by: userId,
    });
    if (subErr) console.error("[atomic-onboard] trial subscription row failed:", subErr.message);

    // Seed tenant_capabilities for the new tenant
    const capRows = ALL_CAPS.map((cap) => ({
      tenant_id: tenant.id,
      capability: cap,
      enabled: enabledCaps.includes(cap) && !DEFAULT_DISABLED_CAPS.includes(cap),
      enabled_at: enabledCaps.includes(cap) && !DEFAULT_DISABLED_CAPS.includes(cap) ? new Date().toISOString() : null,
      enabled_by: enabledCaps.includes(cap) && !DEFAULT_DISABLED_CAPS.includes(cap) ? userId : null,
    }));
    const { error: capsError } = await supabase
      .from("tenant_capabilities")
      .insert(capRows);
    if (capsError) {
      console.error("[atomic-onboard] tenant_capabilities seed failed:", capsError.message);
      // Non-fatal — admin can fix from /settings/care-services. Don't roll back tenant.
    }

    // Demo workspace: the seed reports every table it could not fill. Report that to the caller and
    // record it on the tenant (the app's demo banner reads it) — "demo_seeded" is true only when the
    // whole sample set landed (E2E #3: per-table errors used to be discarded and the UI said "ready").
    let demo_seeded = false;
    let seed_error: string | null = null;
    let seed_status: "complete" | "partial" | "failed" | null = null;
    let seed_failed: Record<string, string> | null = null;
    if (seed_demo_data) {
      const { seedDemoData, summariseDemoSeed, recordDemoSeedOutcome } = await import("../_shared/demo-seed.ts");
      let outcome;
      try {
        outcome = summariseDemoSeed(await seedDemoData(supabase, tenant.id, userId));
      } catch (e) {
        outcome = summariseDemoSeed(null, (e as Error).message);
      }
      demo_seeded = outcome.status === "complete";
      seed_status = outcome.status;
      seed_error = outcome.message;
      seed_failed = Object.keys(outcome.failed).length ? outcome.failed : null;
      const recordErr = await recordDemoSeedOutcome(supabase, tenant.id, outcome);
      if (recordErr) console.error("[atomic-onboard] demo seed outcome not recorded:", recordErr);
      if (!demo_seeded) console.error("[atomic-onboard] demo seed incomplete:", seed_error);
    }

    return new Response(JSON.stringify({
      success: true,
      tenant_id: tenant.id,
      slug,
      plan: validPlan,
      // Signal to the client when a requested Enterprise plan was clamped, so it
      // can route the admin to contact-sales / billing instead of silently
      // showing a Professional workspace.
      plan_downgraded_from: enterpriseBlocked ? "enterprise" : null,
      modules_enabled: [...new Set(planConfig.modules)].length,
      capabilities_enabled: enabledCaps,
      demo_seeded,
      seed_status,
      seed_error,
      seed_failed,
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("[atomic-onboard] fatal:", err);
    return new Response(JSON.stringify({ error: "internal_error", detail: (err as Error)?.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
