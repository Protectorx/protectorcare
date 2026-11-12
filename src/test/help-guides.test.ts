import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HELP_GUIDES, HELP_ROLES } from "@/lib/help/guides";
import { ALL_GUIDES, HELP_LIBRARY_VERSION } from "@/lib/help/library";
import { HELP_PORTAL_PERSONAS, type HelpGuide, type HelpPortalPersona, type HelpRole } from "@/lib/help/guide-types";
import { guidesFor, redactQuestion, searchGuides, tokenize, type GuidesForOptions } from "@/lib/help/search";
import { helpPersonasFor } from "@/lib/help/personas";
import { entitySections, type EntityCaps } from "@/lib/entity-sections";
import { FINANCE_TABS } from "@/lib/finance-tabs";
import { redactPii } from "../../supabase/functions/_shared/pii-redact";
import { HELP_ANSWER_MAX_QUESTION, redactHelpQuestion } from "../../supabase/functions/_shared/help-answer-ai";
import { helpAssistantVisibleOn } from "@/lib/help/surface";
import { MODULE_REGISTRY } from "@/lib/modules";
import { appRoutes, pathOf } from "./helpers/app-routes";
// The documentation parser the guide generator uses: its anchors and its message matching are the ones a
// generated guide's `doc` and `checks` were made with.
import { fragmentsOf, labelRegex, parsePage } from "../../scripts/docs/parse-docs.mjs";
import {
  buildHelpAiMessages, parseHelpAiReply, redactForAi, sanitiseCatalogue, HELP_AI_MODEL,
} from "../../supabase/functions/_shared/help-guide-ai";

const ROOT = resolve(__dirname, "../..");
const FILES = new Map<string, string>();
const read = (f: string) => {
  if (!FILES.has(f)) FILES.set(f, readFileSync(resolve(ROOT, f), "utf8"));
  return FILES.get(f)!;
};
const has = (f: string, text: string) => read(f).includes(text);

// ── Route table parsed from src/App.tsx (one parser, shared with platform-docs.test.ts) ─────────────
const ROUTES = appRoutes(ROOT);
const queryOf = (r: string) => new URLSearchParams(r.split("#")[0].split("?")[1] ?? "");
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
const CORE_MODULES = new Set(MODULE_REGISTRY.filter((m) => m.isCore).map((m) => m.id));
const links = (g: HelpGuide) => [g.route, ...g.steps.flatMap((s) => (s.route ? [s.route] : []))];

// ── Rules for the portal, PRTCAS, explainer, error and doc fields (§3.4). Each returns the problems
// it finds, so the same rule runs over the real library and over the fixture guides below. ─────────
const ADMIN_ROLES: readonly HelpRole[] = ["platform_admin", "company_admin"];
const FIRM_PERSONAS: readonly HelpPortalPersona[] = ["plan_manager", "support_coordinator"];

function schemaProblems(g: HelpGuide): string[] {
  const p: string[] = [];
  const personas = g.personas ?? [];
  if (g.roles.length + personas.length === 0) p.push(`${g.id}: no audience — give it roles or personas`);
  for (const x of personas) if (!HELP_PORTAL_PERSONAS.includes(x)) p.push(`${g.id}: unknown persona ${x}`);
  if (new Set(personas).size !== personas.length) p.push(`${g.id}: a persona is listed twice`);
  if (g.surface === "mobile" && (g.roles.length !== 1 || g.roles[0] !== "employee" || personas.length > 0)) {
    p.push(`${g.id}: a phone guide is for roles ["employee"] only, with no personas`);
  }
  if (g.entitySection) {
    if (!personas.some((x) => FIRM_PERSONAS.includes(x))) p.push(`${g.id}: entitySection needs the plan_manager or support_coordinator persona`);
    if (g.route !== `/entity?s=${g.entitySection}`) p.push(`${g.id}: entitySection ${g.entitySection} needs route /entity?s=${g.entitySection}`);
  }
  if (g.entityCap) {
    if (g.entityCap !== "pmAdmin" && g.entityCap !== "owner") p.push(`${g.id}: unknown entityCap ${g.entityCap}`);
    if (!under(pathOf(g.route), "/entity") && !under(pathOf(g.route), "/provider-portal")) p.push(`${g.id}: entityCap is only for /entity and /provider-portal guides`);
  }
  if (g.prtcasOnly && !g.roles.every((r) => ADMIN_ROLES.includes(r))) p.push(`${g.id}: a prtcasOnly guide is for platform_admin / company_admin only`);
  if (g.kind !== undefined && g.kind !== "task" && g.kind !== "explainer") p.push(`${g.id}: unknown kind ${g.kind}`);
  const minSteps = g.kind === "explainer" ? 1 : 2;
  if (g.steps.length < minSteps) p.push(`${g.id}: needs at least ${minSteps} ${g.kind === "explainer" ? "paragraph" : "steps"}`);
  for (const w of g.when ?? []) if (!w.trim()) p.push(`${g.id}: an empty "Before you start" line`);
  for (const e of g.errors ?? []) {
    if (!e.message.trim() || !e.meaning.trim() || !e.fix.trim()) p.push(`${g.id}: an error needs its message, meaning and fix`);
  }
  return p;
}

// Pages a portal persona's guide may link besides that persona's own portal (the worker sidebar's
// Team Chat and Knowledge Base, and Settings, which admits employees).
const PERSONA_EXTRA_PAGES: Record<HelpPortalPersona, readonly string[]> = {
  worker: ["/discuss", "/knowledge-base", "/settings"],
  provider: [],
  plan_manager: [],
  support_coordinator: [],
};

function personaRouteProblems(g: HelpGuide): string[] {
  const p: string[] = [];
  for (const l of links(g)) {
    const path = pathOf(l);
    for (const persona of g.personas ?? []) {
      if (PERSONA_EXTRA_PAGES[persona].includes(path)) continue;
      const on = helpPersonasFor({ pathname: path, roles: [], hasTenant: false, entityTypes: ["plan_management", "support_coordination"] });
      if (!on.includes(persona)) p.push(`${g.id}: ${l} is not a ${persona} page`);
    }
    // A staff page is one where a signed-in staff member with the guide's roles gets a staff persona.
    if (g.roles.length > 0) {
      const on = helpPersonasFor({ pathname: path, roles: g.roles, hasTenant: true, entityTypes: ["plan_management", "support_coordination"] });
      if (on.some((x) => (HELP_PORTAL_PERSONAS as readonly string[]).includes(x))) p.push(`${g.id}: a role-audience guide links the portal page ${l}`);
    }
  }
  return p;
}

function prtcasProblems(g: HelpGuide): string[] {
  const p: string[] = [];
  for (const l of links(g)) {
    const info = ROUTES.get(pathOf(l));
    if (!info) continue; // "every link is a route" reports it
    if (info.prtcasOnly && !g.prtcasOnly) p.push(`${g.id}: ${l} is a PrtcasOnly page — mark the guide prtcasOnly`);
    if (info.roles?.length === 1 && info.roles[0] === "platform_admin" && !(g.roles.length === 1 && g.roles[0] === "platform_admin")) {
      p.push(`${g.id}: ${l} is for platform_admin only — the guide's roles must be ["platform_admin"]`);
    }
  }
  return p;
}

// Where each page's deep-link parameter values are found. A page that reads ?tab= (or ?s=, ?sec=,
// ?view=) must be registered here before a guide may deep-link into it.
type TabSource = { route: string; param: string; file: string; where: string; accepts: (value: string) => boolean; readsParam?: false };
const tabsTrigger = (file: string) => (v: string) => has(file, `<TabsTrigger value="${v}"`);
const ALL_ENTITY_SECTIONS = new Set<string>(entitySections({ hasSC: true, hasPM: true, pmAdmin: true, owner: true }).map((s) => s.id));
const TAB_SOURCES: TabSource[] = [
  { route: "/settings", param: "tab", file: "src/pages/Settings.tsx", where: '<TabsTrigger value="…"> in Settings.tsx', accepts: tabsTrigger("src/pages/Settings.tsx") },
  { route: "/client-management", param: "tab", file: "src/pages/ClientManagement.tsx", where: 'id: "…" in ClientManagement.tsx', accepts: (v) => has("src/pages/ClientManagement.tsx", `id: "${v}"`) },
  { route: "/admin", param: "tab", file: "src/pages/Admin.tsx", where: '<TabsTrigger value="…"> in Admin.tsx', accepts: tabsTrigger("src/pages/Admin.tsx") },
  { route: "/worker", param: "tab", file: "src/pages/WorkerPortal.tsx", where: '<TabsTrigger value="…"> in WorkerPortal.tsx', accepts: tabsTrigger("src/pages/WorkerPortal.tsx") },
  {
    route: "/finance", param: "tab", file: "src/pages/Finance.tsx", where: "FINANCE_TABS (finance-tabs.ts), with a <TabsTrigger> in Finance.tsx",
    accepts: (v) => (FINANCE_TABS as readonly string[]).includes(v) && tabsTrigger("src/pages/Finance.tsx")(v),
  },
  { route: "/portals", param: "tab", file: "src/pages/Portals.tsx", where: 'key: "…" in Portals.tsx', accepts: (v) => has("src/pages/Portals.tsx", `key: "${v}"`) },
  { route: "/payroll", param: "tab", file: "src/pages/Payroll.tsx", where: '<TabsTrigger value="…"> in Payroll.tsx', accepts: tabsTrigger("src/pages/Payroll.tsx") },
  // Reporting keeps its tab in component state and never reads the URL, so no ?tab= link can work there.
  { route: "/reporting", param: "tab", file: "src/pages/Reporting.tsx", where: "nowhere: Reporting.tsx does not read ?tab=", accepts: () => false, readsParam: false },
  { route: "/m/work", param: "tab", file: "src/pages/mobile/Work.tsx", where: 'the ["…", "…"] TABS in Work.tsx', accepts: (v) => has("src/pages/mobile/Work.tsx", `["${v}", "`) },
  { route: "/m/profile", param: "sec", file: "src/pages/mobile/Profile.tsx", where: 'the ["…", "…"] MENU in Profile.tsx', accepts: (v) => has("src/pages/mobile/Profile.tsx", `["${v}", "`) },
  { route: "/entity", param: "s", file: "src/pages/EntityPortal.tsx", where: "a section id in entity-sections.ts", accepts: (v) => ALL_ENTITY_SECTIONS.has(v) },
  { route: "/admin/support-inbox", param: "view", file: "src/pages/admin/SupportInbox.tsx", where: 'key: "…" in SupportInbox.tsx', accepts: (v) => has("src/pages/admin/SupportInbox.tsx", `key: "${v}"`) },
];

function tabProblems(g: HelpGuide): string[] {
  const p: string[] = [];
  for (const l of links(g)) {
    const path = pathOf(l);
    for (const [key, value] of queryOf(l)) {
      const src = TAB_SOURCES.find((s) => s.route === path && s.param === key);
      if (src) {
        if (!src.accepts(value)) p.push(`${g.id}: ${l} — ?${key}=${value} does not exist on ${path} (looked in ${src.where})`);
      } else if (key === "tab") {
        p.push(`${g.id}: ${l} deep-links ?tab= on ${path}, which is not in TAB_SOURCES — register it`);
      }
    }
  }
  return p;
}

/**
 * Each error message is backed by the guide's checks: every fixed part around its {placeholders} is
 * found in one of the check texts, matched the way the generator matched it in the source (entities,
 * curly quotes and JSX spacing tolerated), so the test that checks are in their files covers it too.
 */
function errorProblems(g: HelpGuide): string[] {
  const p: string[] = [];
  for (const e of g.errors ?? []) {
    const fragments: string[] = fragmentsOf(e.message);
    if (fragments.length === 0) p.push(`${g.id}: error "${e.message}" has no fixed text a check can pin`);
    for (const f of fragments) {
      const re: RegExp = labelRegex(f);
      if (!g.checks.some((c) => re.test(c.text))) p.push(`${g.id}: error "${e.message}" — "${f}" is in none of the guide's checks`);
    }
  }
  return p;
}

/** The heading anchors of a documentation page, as the generator computes a guide's `doc`. */
const docAnchors = (markdown: string): Set<string> => new Set(parsePage(markdown).headings.map((h: { slug: string }) => h.slug));

const readRepoFile = (f: string) => (existsSync(resolve(ROOT, f)) ? read(f) : null);
function docProblems(g: HelpGuide, readDoc: (file: string) => string | null = readRepoFile): string[] {
  if (g.doc === undefined) return [];
  const m = g.doc.match(/^(docs\/platform\/[^#\s]+\.md)#([^#\s]+)$/);
  if (!m) return [`${g.id}: doc "${g.doc}" is not docs/platform/<page>.md#<task heading>`];
  const text = readDoc(m[1]);
  if (text === null) return [`${g.id}: doc ${m[1]} does not exist`];
  if (!docAnchors(text).has(m[2])) return [`${g.id}: doc ${m[1]} has no heading #${m[2]}`];
  return [];
}

const libraryProblems = (g: HelpGuide) => [
  ...schemaProblems(g), ...personaRouteProblems(g), ...prtcasProblems(g), ...tabProblems(g), ...errorProblems(g), ...docProblems(g),
];

describe("help guide library — schema", () => {
  it("has a library version and guides", () => {
    expect(HELP_LIBRARY_VERSION).toBeGreaterThanOrEqual(1);
    expect(HELP_GUIDES.length).toBeGreaterThanOrEqual(15);
    for (const g of HELP_GUIDES) expect(ALL_GUIDES, g.id).toContain(g);
  });

  it("every guide is well-formed", () => {
    const ids = new Set<string>();
    for (const g of ALL_GUIDES) {
      expect(g.id, g.id).toMatch(/^[a-z0-9][a-z0-9-]{1,79}$/); // matches help_guide_feedback_guide_chk
      expect(ids.has(g.id), `duplicate id ${g.id}`).toBe(false);
      ids.add(g.id);
      expect(Number.isInteger(g.version) && g.version >= 1, g.id).toBe(true);
      expect(g.title.trim().length, g.id).toBeGreaterThan(5);
      expect(g.summary.trim().length, g.id).toBeGreaterThan(10);
      expect(g.keywords.length, g.id).toBeGreaterThan(0);
      expect(g.roles.length + (g.personas?.length ?? 0), `${g.id} needs roles or personas`).toBeGreaterThan(0);
      for (const r of g.roles) expect(HELP_ROLES, `${g.id} role ${r}`).toContain(r);
      expect(g.steps.length, g.id).toBeGreaterThanOrEqual(g.kind === "explainer" ? 1 : 2);
      for (const s of g.steps) expect(s.text.trim().length, g.id).toBeGreaterThan(5);
      expect(["desktop", "mobile"]).toContain(g.surface);
      if (g.surface === "mobile") {
        expect(g.route.startsWith("/m/"), g.id).toBe(true);
        expect(g.roles, g.id).toEqual(["employee"]);
      } else {
        expect(g.route.startsWith("/m/"), g.id).toBe(false);
      }
      expect(g.checks.length, `${g.id} must list the UI text its steps rely on`).toBeGreaterThan(0);
    }
  });

  it("module ids are real modules", () => {
    const known = new Set(MODULE_REGISTRY.map((m) => m.id));
    for (const g of ALL_GUIDES) for (const m of g.modules) expect(known.has(m), `${g.id}: ${m}`).toBe(true);
  });

  it("personas, portal sections and caps, PRTCAS flags, explainers, errors and doc links follow the rules", () => {
    expect(ALL_GUIDES.flatMap(schemaProblems)).toEqual([]);
    expect(ALL_GUIDES.flatMap(errorProblems)).toEqual([]);
    expect(ALL_GUIDES.flatMap((g) => docProblems(g))).toEqual([]);
  });
});

describe("help guide library — steps match the real UI", () => {
  it.each(ALL_GUIDES.flatMap((g) => g.checks.map((c) => [g.id, c.file, c.text] as const)))(
    "%s: %s renders %s",
    (_id, file, text) => {
      expect(existsSync(resolve(ROOT, file)), `${file} exists`).toBe(true);
      expect(read(file)).toContain(text);
    },
  );
});

describe("help guide library — links resolve to real routes", () => {
  it("every guide and step link is a route in App.tsx", () => {
    for (const g of ALL_GUIDES) {
      for (const l of links(g)) expect(ROUTES.has(pathOf(l)), `${g.id}: ${l}`).toBe(true);
    }
  });

  it("guide roles are all allowed by the route's role gate", () => {
    for (const g of ALL_GUIDES) {
      if (g.surface === "mobile") continue; // PIN-session worker app, no role gate
      for (const l of links(g)) {
        const info = ROUTES.get(pathOf(l))!;
        if (!info.roles) continue;
        for (const r of g.roles) expect(info.roles, `${g.id} → ${l} does not admit ${r}`).toContain(r);
      }
    }
  });

  it("a guide whose page needs a module declares that module", () => {
    for (const g of ALL_GUIDES) {
      for (const l of links(g)) {
        const m = ROUTES.get(pathOf(l))?.moduleId;
        if (m && !CORE_MODULES.has(m)) expect(g.modules, `${g.id} → ${l} needs ${m}`).toContain(m);
      }
    }
  });

  it("deep-linked tabs and sections exist on the page they point at (TAB_SOURCES)", () => {
    expect(ALL_GUIDES.flatMap(tabProblems)).toEqual([]);
  });

  it("TAB_SOURCES itself is true: each page is a real route and reads that parameter", () => {
    for (const s of TAB_SOURCES) {
      expect(ROUTES.has(s.route), s.route).toBe(true);
      expect(existsSync(resolve(ROOT, s.file)), s.file).toBe(true);
      const reads = read(s.file).includes(`.get("${s.param}")`);
      // A page registered as not reading its parameter fails here the day it starts to, so its values get registered.
      expect(reads, `${s.file} ${s.readsParam === false ? "now reads" : "does not read"} ?${s.param}=`).toBe(s.readsParam !== false);
    }
  });

  it("a portal persona's guide links only that persona's pages; a staff guide never links a portal", () => {
    expect(ALL_GUIDES.flatMap(personaRouteProblems)).toEqual([]);
  });

  it("a guide to a PrtcasOnly page is prtcasOnly; a guide to a platform_admin-only page is for platform_admin only", () => {
    expect(ALL_GUIDES.flatMap(prtcasProblems)).toEqual([]);
  });
});

// ── Fixture guides: the audiences WP3–WP14 add, here so the rules and the filtering are tested before
// any of those guides exist. Ids, titles, summaries and keywords are the planned ones (design §3.6);
// "fixture-…" ids exist only to exercise one rule. Never shown to anyone. ─────────────────────────
const MGRS: HelpRole[] = ["platform_admin", "company_admin", "manager"];
const STAFF: HelpRole[] = ["platform_admin", "company_admin", "manager", "employee", "viewer"];
const ACCOUNT_GUIDE_IDS = ["turn-on-mfa", "turn-off-mfa", "update-my-details", "change-password", "notification-preferences", "dark-mode"];

function fixture(g: Partial<HelpGuide> & Pick<HelpGuide, "id" | "title" | "summary" | "route">): HelpGuide {
  return {
    version: 1, keywords: [g.id], roles: [], modules: [], surface: "desktop",
    steps: [{ text: "Fixture step one." }, { text: "Fixture step two." }],
    checks: [{ file: "src/App.tsx", text: "<Route path=" }],
    ...g,
  };
}

const FX = {
  pmEnterInvoice: fixture({
    id: "pm-enter-invoice", title: "Check and enter a provider invoice", summary: "Participant, provider, lines that add up before GST, Enter invoice.",
    keywords: ["invoice", "enter", "check", "provider invoice", "lines", "gst", "duplicate"],
    personas: ["plan_manager"], entitySection: "invoices", entityCap: "pmAdmin", route: "/entity?s=invoices",
  }),
  pmApproveInvoice: fixture({
    id: "pm-approve-invoice", title: "Approve, query or reject an invoice", summary: "Claims board decisions; affiliated disclosure; send back PRTCAS subcontractor invoices.",
    keywords: ["approve invoice", "query", "reject", "affiliated", "disclosure", "claims board"],
    personas: ["plan_manager"], entitySection: "claims", entityCap: "pmAdmin", route: "/entity?s=claims",
  }),
  pmSendStatement: fixture({
    id: "pm-send-statement", title: "Send a participant statement", summary: "Build statement, Email to participant.",
    keywords: ["statement", "participant statement", "email statement"], personas: ["plan_manager"], entitySection: "statements", route: "/entity?s=statements",
  }),
  pmClaimsNoCap: fixture({
    id: "fixture-pm-claims-no-cap", title: "Fixture: a Claims board task with no cap", summary: "Exercises a claims-section guide any member may follow.",
    personas: ["plan_manager"], entitySection: "claims", route: "/entity?s=claims",
  }),
  firmInvite: fixture({
    id: "firm-invite-team-member", title: "Invite a worker to your firm's portal", summary: "Invite worker; existing accounts accept from their own login.",
    keywords: ["invite", "team", "staff", "add worker", "colleague"], personas: ["plan_manager", "support_coordinator"], entitySection: "team", entityCap: "owner", route: "/entity?s=team",
  }),
  firmContact: fixture({
    id: "firm-update-contact-details", title: "Update your business contact details", summary: "Trading name, contact email, address; legal name/ABN are read-only.",
    keywords: ["business details", "email", "address", "abn", "legal name"], personas: ["plan_manager", "support_coordinator"], entitySection: "organisation", route: "/entity?s=organisation",
  }),
  scAcceptRequest: fixture({
    id: "sc-accept-request", title: "Accept or decline a request for service", summary: "Accept — start onboarding, or Decline with a reason.",
    keywords: ["request for service", "rfs", "referral", "accept", "decline"], personas: ["support_coordinator"], entitySection: "rfs", route: "/entity?s=rfs",
  }),
  workerSubmitTimesheet: fixture({
    id: "worker-submit-timesheet", title: "Submit your weekly timesheet", summary: "Submit week; resubmit after a rejection.",
    keywords: ["timesheet", "submit week", "hours", "rejected timesheet"], personas: ["worker"], route: "/worker?tab=timesheets",
  }),
  providerBookVisit: fixture({
    id: "provider-book-visit", title: "Book a service visit for your client", summary: "Client, date, start, duration, cleared worker, repeats.",
    keywords: ["book", "visit", "shift", "schedule", "roster worker"], personas: ["provider"], entityCap: "owner", route: "/provider-portal/shifts",
  }),
  providerNoCap: fixture({
    id: "fixture-provider-no-cap", title: "Fixture: a provider task with no cap", summary: "Exercises a provider guide every member of the space may follow.",
    personas: ["provider"], route: "/provider-portal/care-notes",
  }),
  opReplySupport: fixture({
    id: "op-reply-support-question", title: "Answer a question sent to ProtectorCare", summary: "Open, reply (they see it in their help assistant), Send reply.",
    keywords: ["support inbox", "reply", "question", "ticket", "ps-"], roles: ["platform_admin", "company_admin"], prtcasOnly: true, route: "/admin/support-inbox",
  }),
  fixCannotRoster: fixture({
    id: "fix-cannot-roster", title: "Fix \"Cannot roster …\": add the missing checks", summary: "Which checks rostering needs and how to clear the block.",
    keywords: ["cannot roster", "blocked", "roster gate", "required qualifications", "override"], roles: MGRS, modules: ["hr"], route: "/hr",
    errors: [
      { message: "Cannot roster {name}: missing qualifications: {list}", meaning: "Fixture meaning.", fix: "Fixture fix." },
      { message: "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)", meaning: "Fixture meaning.", fix: "Fixture fix." },
    ],
    checks: [
      { file: "supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql", text: "MESSAGE = 'Cannot roster '" },
      { file: "supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql", text: "': missing qualifications: '" },
      { file: "supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql", text: "Cannot roster this worker: % (screening gate — no role may override; renew the document or choose another worker)" },
    ],
  }),
  requestTimeOff: fixture({
    id: "request-time-off", title: "Request leave from the back office", summary: "New Request on Time Off.",
    keywords: ["leave", "time off", "annual leave", "sick"], roles: STAFF, modules: ["time-off"], route: "/time-off",
  }),
} satisfies Record<string, HelpGuide>;
const FIXTURES: HelpGuide[] = Object.values(FX);
/** The six account guides as they are once they carry personas: ["worker"] (whatever guides.ts has today). */
const ACCOUNT_GUIDES_FOR_WORKERS: HelpGuide[] = HELP_GUIDES.filter((g) => ACCOUNT_GUIDE_IDS.includes(g.id)).map((g): HelpGuide => ({ ...g, personas: ["worker"] }));

const capsOf = (c: Partial<EntityCaps>): EntityCaps => ({ hasSC: false, hasPM: false, pmAdmin: false, owner: false, ...c });
/** What the panel passes for someone in a firm on /entity. */
function firmCaller(caps: EntityCaps, guides: readonly HelpGuide[]): GuidesForOptions {
  const entityTypes = [...(caps.hasPM ? ["plan_management"] : []), ...(caps.hasSC ? ["support_coordination"] : [])];
  return {
    personas: helpPersonasFor({ pathname: "/entity", roles: [], hasTenant: false, entityTypes }),
    roles: [], enabledModules: null, surface: "desktop",
    entitySections: entitySections(caps).map((s) => s.id), entityCaps: caps, guides,
  };
}
const ids = (gs: readonly HelpGuide[]) => gs.map((g) => g.id);

describe("fixture guides follow the same rules as the library", () => {
  it("each planned audience's fixture passes every rule, and its checks are real", () => {
    for (const g of [...FIXTURES, ...ACCOUNT_GUIDES_FOR_WORKERS]) {
      expect(libraryProblems(g), g.id).toEqual([]);
      for (const l of links(g)) expect(ROUTES.has(pathOf(l)), `${g.id}: ${l}`).toBe(true);
      for (const c of g.checks) expect(read(c.file), `${g.id}: ${c.file}`).toContain(c.text);
    }
  });

  it.each([
    ["no audience", { roles: [], personas: [] }, /no audience/],
    ["an unknown persona", { personas: ["family" as HelpPortalPersona] }, /unknown persona family/],
    ["a phone guide with a persona", { surface: "mobile" as const, route: "/m/today", roles: ["employee" as HelpRole], personas: ["worker" as HelpPortalPersona] }, /phone guide/],
    ["a section guide without a firm persona", { personas: ["provider" as HelpPortalPersona], entitySection: "claims" as const, route: "/entity?s=claims" }, /entitySection needs the plan_manager/],
    ["a section guide on the wrong route", { personas: ["plan_manager" as HelpPortalPersona], entitySection: "claims" as const, route: "/entity?s=statements" }, /needs route \/entity\?s=claims/],
    ["a cap outside the portals", { roles: MGRS, entityCap: "owner" as const, route: "/hr", modules: ["hr"] }, /entityCap is only for/],
    ["a PRTCAS guide for managers", { roles: MGRS, prtcasOnly: true, route: "/hr", modules: ["hr"] }, /prtcasOnly guide is for platform_admin/],
    ["an explainer with no paragraph", { kind: "explainer" as const, steps: [] }, /at least 1 paragraph/],
    ["a task with one step", { steps: [{ text: "Only one step here." }] }, /at least 2 steps/],
    ["an error with no fix", { errors: [{ message: "Something failed", meaning: "It failed.", fix: " " }] }, /message, meaning and fix/],
  ])("the schema rule catches %s", (_name, over, problem) => {
    const g = fixture({ id: "fixture-bad", title: "Fixture: a broken guide", summary: "Breaks one rule.", route: "/worker?tab=timesheets", personas: ["worker"], ...over });
    expect(schemaProblems(g).join("\n")).toMatch(problem);
  });

  it("the persona ↔ route rule: portal guides stay on their portal (worker extras allowed); staff guides stay off portals", () => {
    const base = { title: "Fixture: a route rule", summary: "Exercises the persona route rule." };
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-a", personas: ["worker"], route: "/worker?tab=today", steps: [{ text: "Open Team Chat.", route: "/discuss" }, { text: "Open Settings.", route: "/settings?tab=security" }] }))).toEqual([]);
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-b", personas: ["worker"], route: "/hr" })).join()).toMatch(/\/hr is not a worker page/);
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-c", personas: ["provider"], route: "/entity?s=organisation" })).join()).toMatch(/is not a provider page/);
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-d", personas: ["plan_manager"], route: "/provider-portal" })).join()).toMatch(/is not a plan_manager page/);
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-e", roles: ["employee"], route: "/worker?tab=today" })).join()).toMatch(/role-audience guide links the portal page \/worker/);
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-f", roles: MGRS, route: "/entity?s=team" })).join()).toMatch(/portal page \/entity/);
    expect(personaRouteProblems(fixture({ ...base, id: "fixture-g", roles: MGRS, route: "/provider-portal/shifts" })).join()).toMatch(/portal page \/provider-portal/);
  });

  it("the PRTCAS rule: PrtcasOnly pages need prtcasOnly; platform_admin-only pages need roles [platform_admin]", () => {
    const base = { title: "Fixture: a PRTCAS rule", summary: "Exercises the PRTCAS route rule." };
    expect(prtcasProblems({ ...FX.opReplySupport, prtcasOnly: undefined }).join()).toMatch(/PrtcasOnly page — mark the guide prtcasOnly/);
    expect(prtcasProblems(fixture({ ...base, id: "fixture-h", roles: ["platform_admin", "company_admin"], route: "/admin/ndis-providers" })).join()).toMatch(/platform_admin only/);
    expect(prtcasProblems(fixture({ ...base, id: "fixture-i", roles: ["platform_admin"], route: "/admin/ndis-providers" }))).toEqual([]);
    // A prtcasOnly guide may still link an ordinary page (the PRTCAS sign-off happens on a managers' page).
    expect(prtcasProblems(fixture({ ...base, id: "fixture-j", roles: ["platform_admin", "company_admin"], prtcasOnly: true, route: "/admin/subcontractor-claims" }))).toEqual([]);
  });

  it("the tab rule: registered pages check the value; an unregistered page carrying ?tab= says register it", () => {
    const base = { title: "Fixture: a tab rule", summary: "Exercises the deep-link rule.", roles: MGRS };
    const t = (id: string, route: string, extra: Partial<HelpGuide> = {}) => tabProblems(fixture({ ...base, id, route, ...extra }));
    expect(t("fixture-k", "/payroll?tab=award-cutover", { modules: ["payroll"] })).toEqual([]);
    expect(t("fixture-l", "/finance?tab=shifts", { modules: ["finance"] })).toEqual([]);
    expect(t("fixture-m", "/portals?tab=requests")).toEqual([]);
    expect(t("fixture-n", "/admin/support-inbox?view=insights", { roles: ["platform_admin", "company_admin"], prtcasOnly: true })).toEqual([]);
    expect(t("fixture-o", "/payroll?tab=not-a-tab").join()).toMatch(/\?tab=not-a-tab does not exist on \/payroll/);
    expect(t("fixture-p", "/entity?s=not-a-section").join()).toMatch(/\?s=not-a-section does not exist on \/entity/);
    expect(t("fixture-q", "/hr?tab=anything").join()).toMatch(/not in TAB_SOURCES — register it/);
    expect(t("fixture-r", "/reporting?tab=builder").join()).toMatch(/Reporting.tsx does not read \?tab=/);
  });

  it("the error rule: every fixed part of an error message is pinned by one of the guide's checks", () => {
    expect(errorProblems(FX.fixCannotRoster)).toEqual([]);
    const unpinned = { ...FX.fixCannotRoster, errors: [{ message: "Insufficient funding: {amount} exceeds the {person}'s remaining {budget} for this category.", meaning: "m", fix: "f" }] };
    expect(errorProblems(unpinned).join("\n")).toMatch(/"Insufficient funding:" is in none of the guide's checks/);
    const pinned = { ...unpinned, checks: [{ file: "src/lib/schedule-actions.ts", text: "Insufficient funding: $${gate.cost.toFixed(2)} exceeds the ${t.person}'s remaining ${t.budget} for this category." }] };
    expect(errorProblems(pinned)).toEqual([]);
    expect(errorProblems({ ...FX.fixCannotRoster, errors: [{ message: "{reason}", meaning: "m", fix: "f" }] }).join()).toMatch(/no fixed text/);
  });

  it("the doc rule: the page exists and has the task heading", () => {
    const docs: Record<string, string> = {
      "docs/platform/worker/timesheets.md": "# Timesheets\n\n## Submit your weekly timesheet\n\n~~~\n## Not a heading\n~~~\n\n## Submit your weekly timesheet\n",
    };
    const readDoc = (f: string) => docs[f] ?? null;
    const g = (doc: string) => docProblems({ ...FX.workerSubmitTimesheet, doc }, readDoc);
    expect(g("docs/platform/worker/timesheets.md#submit-your-weekly-timesheet")).toEqual([]);
    expect(g("docs/platform/worker/timesheets.md#submit-your-weekly-timesheet-1")).toEqual([]);
    expect(g("docs/platform/worker/timesheets.md#not-a-heading").join()).toMatch(/has no heading/);
    expect(g("docs/platform/worker/missing.md#x").join()).toMatch(/does not exist/);
    expect(g("docs/business-rules.md#x").join()).toMatch(/is not docs\/platform/);
    expect(Array.from(docAnchors("## Approve a worker's onboarding — or ask for **changes** (`/hr`)"))).toEqual(["approve-a-workers-onboarding--or-ask-for-changes-hr"]);
  });
});

describe("guidesFor — role, plan-module and surface filtering", () => {
  it("a worker on desktop sees account guides, not manager tasks", () => {
    const g = ids(guidesFor({ roles: ["employee"], enabledModules: ["client-management", "hr"], surface: "desktop" }));
    expect(g).toContain("turn-on-mfa");
    expect(g).toContain("update-my-details");
    expect(g).not.toContain("add-prices");
    expect(g).not.toContain("invite-team-member");
    expect(g).not.toContain("mobile-change-bank");
  });

  it("a manager sees module guides only for modules that are switched on", () => {
    const on = ids(guidesFor({ roles: ["manager"], enabledModules: ["client-management"], surface: "desktop" }));
    expect(on).toContain("add-prices");
    expect(on).toContain("create-client");
    expect(on).not.toContain("add-employee"); // hr is off
    expect(on).not.toContain("invite-team-member"); // admins only
    const off = ids(guidesFor({ roles: ["manager"], enabledModules: [], surface: "desktop" }));
    expect(off).not.toContain("add-prices");
  });

  it("unknown module state hides module guides rather than showing dead ends", () => {
    const g = ids(guidesFor({ roles: ["company_admin"], enabledModules: null, surface: "desktop" }));
    expect(g).not.toContain("add-prices");
    expect(g).toContain("invite-team-member");
  });

  it("platform admins see every desktop guide", () => {
    const g = guidesFor({ roles: ["platform_admin"], enabledModules: [], surface: "desktop" });
    expect(g.length).toBe(ALL_GUIDES.filter((x) => x.surface === "desktop" && x.roles.includes("platform_admin")).length);
  });

  it("auditors, participants and family get no guides", () => {
    for (const r of ["auditor", "client", "family"]) {
      expect(guidesFor({ roles: [r], enabledModules: ["client-management"], surface: "desktop" })).toEqual([]);
    }
  });

  it("the phone app gets only phone guides", () => {
    const g = guidesFor({ roles: ["employee"], enabledModules: [], surface: "mobile" });
    expect(g.length).toBeGreaterThan(3);
    expect(g.every((x) => x.surface === "mobile")).toBe(true);
  });

  it("the phone Help screen (src/pages/mobile/Help.tsx's call) lists exactly the mobile guides", () => {
    expect(has("src/pages/mobile/Help.tsx", 'guidesFor({ roles: ["employee"], enabledModules: [], surface: "mobile" })')).toBe(true);
    const listed = ids(guidesFor({ roles: ["employee"], enabledModules: [], surface: "mobile" }));
    expect(listed).toEqual(ids(ALL_GUIDES.filter((g) => g.surface === "mobile")));
  });

  it("with no personas given, callers are treated as staff (as before personas existed)", () => {
    const before = ids(guidesFor({ roles: ["manager"], enabledModules: ["client-management"], surface: "desktop" }));
    const staff = ids(guidesFor({ roles: ["manager"], enabledModules: ["client-management"], surface: "desktop", personas: ["staff_admin"] }));
    expect(staff).toEqual(before);
    expect(guidesFor({ roles: ["manager"], enabledModules: ["client-management"], surface: "desktop", personas: [] })).toEqual([]);
  });
});

describe("guidesFor — personas, firm sections and caps, PRTCAS (fixture guides)", () => {
  const library = [...HELP_GUIDES, ...FIXTURES];

  it("a plain PM member sees claims and statements guides but not invoices (pmAdmin)", () => {
    const g = ids(guidesFor(firmCaller(capsOf({ hasPM: true }), library)));
    expect(g).toContain(FX.pmClaimsNoCap.id);
    expect(g).toContain(FX.pmSendStatement.id);
    expect(g).toContain(FX.firmContact.id);
    expect(g).not.toContain(FX.pmEnterInvoice.id); // invoices section and pmAdmin
    expect(g).not.toContain(FX.pmApproveInvoice.id); // claims section, but pmAdmin
    expect(g).not.toContain(FX.firmInvite.id); // owner
    expect(g.filter((id) => HELP_GUIDES.some((x) => x.id === id))).toEqual([]); // no staff guides on /entity
    const admin = ids(guidesFor(firmCaller(capsOf({ hasPM: true, pmAdmin: true, owner: true }), library)));
    expect(admin).toEqual(expect.arrayContaining([FX.pmEnterInvoice.id, FX.pmApproveInvoice.id, FX.firmInvite.id]));
  });

  it("an SC member sees no PM guides", () => {
    for (const owner of [false, true]) {
      const g = ids(guidesFor(firmCaller(capsOf({ hasSC: true, owner }), library)));
      expect(g).toContain(FX.scAcceptRequest.id);
      expect(g).toContain(FX.firmContact.id);
      for (const pm of [FX.pmEnterInvoice, FX.pmApproveInvoice, FX.pmSendStatement, FX.pmClaimsNoCap]) expect(g).not.toContain(pm.id);
      expect(g.includes(FX.firmInvite.id)).toBe(owner);
    }
  });

  it("a worker on /worker sees worker guides and the six account guides marked personas: [\"worker\"]", () => {
    const guides = [...HELP_GUIDES.filter((g) => !ACCOUNT_GUIDE_IDS.includes(g.id)), ...ACCOUNT_GUIDES_FOR_WORKERS, ...FIXTURES];
    const personas = helpPersonasFor({ pathname: "/worker", roles: ["employee"], hasTenant: true, entityTypes: [] });
    expect(personas).toEqual(["worker"]);
    const g = ids(guidesFor({ personas, roles: ["employee"], enabledModules: ["client-management", "hr", "time-off"], surface: "desktop", guides }));
    expect([...g].sort()).toEqual([...ACCOUNT_GUIDE_IDS, FX.workerSubmitTimesheet.id].sort());
    // The same person on a back-office page gets the staff guides instead, and not the worker portal's.
    const office = ids(guidesFor({ personas: ["staff_employee"], roles: ["employee"], enabledModules: ["time-off"], surface: "desktop", guides }));
    expect(office).toEqual(expect.arrayContaining([...ACCOUNT_GUIDE_IDS, FX.requestTimeOff.id]));
    expect(office).not.toContain(FX.workerSubmitTimesheet.id);
  });

  it("portal guides have no module gate", () => {
    const gated = { ...FX.workerSubmitTimesheet, modules: ["client-management"] };
    expect(ids(guidesFor({ personas: ["worker"], roles: [], enabledModules: null, surface: "desktop", guides: [gated] }))).toEqual([gated.id]);
  });

  it("a provider who is not a space owner sees no entityCap \"owner\" guides", () => {
    const personas = helpPersonasFor({ pathname: "/provider-portal/shifts", roles: [], hasTenant: false, entityTypes: [] });
    expect(personas).toEqual(["provider"]);
    const member = ids(guidesFor({ personas, roles: [], enabledModules: null, surface: "desktop", entityCaps: { owner: false }, guides: library }));
    expect(member).toEqual([FX.providerNoCap.id]);
    const noCaps = ids(guidesFor({ personas, roles: [], enabledModules: null, surface: "desktop", guides: library }));
    expect(noCaps).toEqual([FX.providerNoCap.id]);
    const owner = ids(guidesFor({ personas, roles: [], enabledModules: null, surface: "desktop", entityCaps: { owner: true }, guides: library }));
    expect([...owner].sort()).toEqual([FX.providerBookVisit.id, FX.providerNoCap.id].sort());
  });

  it("a company_admin of an ordinary tenant sees no prtcasOnly guides", () => {
    const tenantAdmin = ids(guidesFor({ personas: ["staff_admin"], roles: ["company_admin"], enabledModules: [], surface: "desktop", isPrtcasOperator: false, guides: library }));
    expect(tenantAdmin).not.toContain(FX.opReplySupport.id);
    expect(tenantAdmin).toContain("invite-team-member");
    const unflagged = ids(guidesFor({ personas: ["staff_admin"], roles: ["company_admin"], enabledModules: [], surface: "desktop", guides: library }));
    expect(unflagged).not.toContain(FX.opReplySupport.id);
    const prtcasAdmin = ids(guidesFor({ personas: ["staff_admin"], roles: ["company_admin"], enabledModules: [], surface: "desktop", isPrtcasOperator: true, guides: library }));
    expect(prtcasAdmin).toContain(FX.opReplySupport.id);
  });

  it("a platform admin sees every desktop staff guide, PRTCAS ones included, and no portal-only guides", () => {
    // The panel's AI catalogue is capped at 40 of these (WP1b, HelpAssistant.tsx); this is the list it ranks from.
    const g = ids(guidesFor({ personas: ["staff_admin"], roles: ["platform_admin"], enabledModules: [], surface: "desktop", guides: library }));
    expect(g).toEqual(ids(library.filter((x) => x.surface === "desktop" && x.roles.includes("platform_admin"))));
    expect(g).toContain(FX.opReplySupport.id);
    expect(g).toContain(FX.fixCannotRoster.id); // hr is off, but platform admins see every module's guides
    expect(g).not.toContain(FX.workerSubmitTimesheet.id);
    expect(g).not.toContain(FX.pmEnterInvoice.id);
  });

  it("a section or cap guide is hidden from callers who pass no sections or caps", () => {
    const g = ids(guidesFor({ personas: ["plan_manager"], roles: [], enabledModules: null, surface: "desktop", guides: library }));
    expect(g).toEqual([]);
  });
});

describe("searchGuides", () => {
  const all = guidesFor({ roles: ["platform_admin"], enabledModules: [], surface: "desktop" });
  const top = (q: string) => searchGuides(q, all)[0]?.guide.id;

  it.each([
    ["How do I add prices?", "add-prices"],
    ["how to add rates", "add-prices"],
    ["How do I create a client", "create-client"],
    ["add a new participant", "create-client"],
    ["how do I turn on MFA", "turn-on-mfa"],
    ["activate two-factor", "turn-on-mfa"],
    ["turn off 2fa", "turn-off-mfa"],
    ["how do I edit or update my details", "update-my-details"],
    ["change my password", "change-password"],
    ["invite a colleague", "invite-team-member"],
    ["approve timesheets", "approve-timesheets"],
    ["dark mode", "dark-mode"],
  ])("%s → %s", (q, id) => {
    expect(top(q)).toBe(id);
  });

  // One pin per persona. Each runs on what that persona is shown; until the planned guide lands in the
  // library its fixture stands in, and from then on the pin holds the real guide to the same question.
  const withFixtures = [...ALL_GUIDES, ...FIXTURES.filter((f) => !ALL_GUIDES.some((g) => g.id === f.id))];
  const accountForWorkers = withFixtures.map((g) => (ACCOUNT_GUIDE_IDS.includes(g.id) && !g.personas ? { ...g, personas: ["worker" as const] } : g));
  it.each<[string, string, string, GuidesForOptions]>([
    ["staff_admin", "why can't I roster this worker", "fix-cannot-roster",
      { personas: ["staff_admin"], roles: ["manager"], enabledModules: ["client-management", "hr"], surface: "desktop", guides: withFixtures }],
    ["staff_employee", "request time off", "request-time-off",
      { personas: ["staff_employee"], roles: ["employee"], enabledModules: ["time-off"], surface: "desktop", guides: withFixtures }],
    ["worker", "submit my timesheet", "worker-submit-timesheet",
      { personas: ["worker"], roles: ["employee"], enabledModules: ["client-management"], surface: "desktop", guides: accountForWorkers }],
    ["plan_manager", "enter an invoice", "pm-enter-invoice", firmCaller(capsOf({ hasPM: true, pmAdmin: true, owner: true }), withFixtures)],
    ["support_coordinator", "accept a request for service", "sc-accept-request", firmCaller(capsOf({ hasSC: true, owner: true }), withFixtures)],
    ["provider", "book a visit for my client", "provider-book-visit",
      { personas: ["provider"], roles: [], enabledModules: null, surface: "desktop", entityCaps: { owner: true }, guides: withFixtures }],
  ])("%s: %s → %s", (_persona, q, id, caller) => {
    expect(searchGuides(q, guidesFor(caller))[0]?.guide.id).toBe(id);
  });

  it("returns nothing for questions no guide covers", () => {
    expect(searchGuides("what is the weather in Perth", all)).toEqual([]);
    expect(searchGuides("   ", all)).toEqual([]);
  });

  it("tokenize drops filler words and maps synonyms", () => {
    expect(tokenize("How do I add prices?")).toEqual(["add", "price"]);
    expect(tokenize("two-factor")).toEqual(["mfa"]);
  });

  it("redacts personal data before a question leaves the browser", () => {
    const r = redactQuestion("email jane.doe@example.com about NDIS 430123456, call 0412 345 678");
    expect(r).not.toMatch(/jane|430123456|0412/);
    expect(r).toContain("[email]");
    expect(r).toContain("[number]");
  });

  it("redacts with the server's one scrubber — dates of birth and BSBs too, redacted before it is shortened", () => {
    const q = "how do I add notes for a client born 12/03/1980, BSB 062-000 acct 12345678";
    expect(redactQuestion(q)).toBe(redactPii(q).trim());
    expect(redactQuestion(q)).not.toMatch(/1980|062-000|12345678/);
    // A number straddling the 300-character cut is still redacted whole.
    expect(redactQuestion(`${"x".repeat(290)} 0412 345 678`)).not.toMatch(/\d/);
  });

  it("is the server's own question scrubber, not a copy: same output, same length cap", () => {
    const samples = [
      "DOB 12-Mar-1980, Acc No: 123456, email zoë@example.com",
      `  ${"how do I export claims ".repeat(20)} call +61 412 345 678  `,
      "Medicare 2123 45670 1 and NDIS #43-012-3456 on 3rd of March, 1980",
    ];
    for (const q of samples) expect(redactQuestion(q), q).toBe(redactHelpQuestion(q));
    expect(redactQuestion("y".repeat(400))).toHaveLength(HELP_ANSWER_MAX_QUESTION);
  });
});

describe("help assistant visibility", () => {
  it.each([
    ["/dashboard", true], ["/client-management", true], ["/settings", true], ["/worker", true],
    ["/knowledge-base", true], ["/contacts", true], ["/provider-portal/clients", true],
    ["/", false], ["/login", false], ["/mfa", false], ["/m/today", false], ["/m", false],
    ["/sign/abc", false], ["/knowledge", false], ["/knowledge/some-article", false], ["/careers", false], ["/contact", false],
  ])("%s → %s", (p, v) => {
    expect(helpAssistantVisibleOn(p)).toBe(v);
  });
});

describe("AI answer mode (ai-assistant help_guide)", () => {
  // guides.ts's 26 guides: a real catalogue under the server's 80-entry cap (the panel sends at most 40).
  const cat = sanitiseCatalogue(HELP_GUIDES.map((g) => ({ id: g.id, title: g.title, summary: g.summary, keywords: g.keywords })))!;

  it("defaults to Claude Haiku 4.5 (owner decision, PR #47)", () => {
    expect(HELP_AI_MODEL).toBe("claude-haiku-4-5-20251001");
  });

  it("accepts the real catalogue and rejects malformed ones", () => {
    expect(cat.length).toBe(HELP_GUIDES.length);
    expect(sanitiseCatalogue([])).toBeNull();
    expect(sanitiseCatalogue([{ id: "Bad Id" }])).toBeNull();
    expect(sanitiseCatalogue([{ id: "a-b" }, { id: "a-b" }])).toBeNull();
    expect(sanitiseCatalogue("x")).toBeNull();
  });

  it("only returns ids that are in the catalogue, at most three", () => {
    expect(parseHelpAiReply('{"guide_ids":["add-prices","made-up-guide","create-client"]}', cat)).toEqual(["add-prices", "create-client"]);
    expect(parseHelpAiReply('```json\n{"guide_ids":["turn-on-mfa"]}\n```', cat)).toEqual(["turn-on-mfa"]);
    expect(parseHelpAiReply('{"guide_ids":["add-prices","create-client","turn-on-mfa","dark-mode"]}', cat)).toHaveLength(3);
    expect(parseHelpAiReply('{"guide_ids":[]}', cat)).toEqual([]);
    expect(parseHelpAiReply("Click the Prices button in the top bar.", cat)).toEqual([]);
    expect(parseHelpAiReply(null, cat)).toEqual([]);
  });

  it("sends only guide metadata and a redacted question", () => {
    const msgs = buildHelpAiMessages("how do I add prices for jane@x.com 0412 345 678", cat);
    const all = JSON.stringify(msgs);
    expect(all).not.toContain("jane@x.com");
    expect(all).not.toContain("0412 345 678");
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toMatch(/Do not write instructions or steps yourself/);
    expect(redactForAi("x".repeat(500)).length).toBe(300);
  });
});
