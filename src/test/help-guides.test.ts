import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HELP_GUIDES, HELP_LIBRARY_VERSION, HELP_ROLES, type HelpGuide } from "@/lib/help/guides";
import { guidesFor, redactQuestion, searchGuides, tokenize } from "@/lib/help/search";
import { redactPii } from "../../supabase/functions/_shared/pii-redact";
import { HELP_ANSWER_MAX_QUESTION, redactHelpQuestion } from "../../supabase/functions/_shared/help-answer-ai";
import { helpAssistantVisibleOn } from "@/lib/help/surface";
import { MODULE_REGISTRY } from "@/lib/modules";
import {
  buildHelpAiMessages, parseHelpAiReply, redactForAi, sanitiseCatalogue, HELP_AI_MODEL,
} from "../../supabase/functions/_shared/help-guide-ai";

const ROOT = resolve(__dirname, "../..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");

// ── Route table parsed from src/App.tsx ─────────────────────────────────────────────────────────
type RouteInfo = { roles: string[] | null; moduleId: string | null };
const MANAGER_ROLES = ["platform_admin", "company_admin", "manager"];
function appRoutes(): Map<string, RouteInfo> {
  const out = new Map<string, RouteInfo>();
  for (const line of read("src/App.tsx").split("\n")) {
    const m = line.match(/<Route path="([^"]+)"/);
    if (!m || m[1] === "*") continue;
    const path = m[1].startsWith("/") ? m[1] : `/m/${m[1]}`; // only the /m block nests relative paths
    let roles: string[] | null = null;
    if (/roles=\{MANAGER_ROLES\}/.test(line)) roles = MANAGER_ROLES;
    const rm = line.match(/(?:requiredRoles|roles)=\{\[([^\]]*)\]\}/);
    if (rm) roles = Array.from(rm[1].matchAll(/"([a-z_]+)"/g)).map((x) => x[1]);
    const mm = line.match(/moduleId="([a-z-]+)"/);
    out.set(path, { roles, moduleId: mm ? mm[1] : null });
  }
  return out;
}
const ROUTES = appRoutes();
const pathOf = (r: string) => r.split("?")[0];
const CORE_MODULES = new Set(MODULE_REGISTRY.filter((m) => m.isCore).map((m) => m.id));

describe("help guide library — schema", () => {
  it("has a library version and guides", () => {
    expect(HELP_LIBRARY_VERSION).toBeGreaterThanOrEqual(1);
    expect(HELP_GUIDES.length).toBeGreaterThanOrEqual(15);
  });

  it("every guide is well-formed", () => {
    const ids = new Set<string>();
    for (const g of HELP_GUIDES) {
      expect(g.id, g.id).toMatch(/^[a-z0-9][a-z0-9-]{1,79}$/); // matches help_guide_feedback_guide_chk
      expect(ids.has(g.id), `duplicate id ${g.id}`).toBe(false);
      ids.add(g.id);
      expect(Number.isInteger(g.version) && g.version >= 1, g.id).toBe(true);
      expect(g.title.trim().length, g.id).toBeGreaterThan(5);
      expect(g.summary.trim().length, g.id).toBeGreaterThan(10);
      expect(g.keywords.length, g.id).toBeGreaterThan(0);
      expect(g.roles.length, g.id).toBeGreaterThan(0);
      for (const r of g.roles) expect(HELP_ROLES, `${g.id} role ${r}`).toContain(r);
      expect(g.steps.length, g.id).toBeGreaterThanOrEqual(2);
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
    for (const g of HELP_GUIDES) for (const m of g.modules) expect(known.has(m), `${g.id}: ${m}`).toBe(true);
  });
});

describe("help guide library — steps match the real UI", () => {
  it.each(HELP_GUIDES.flatMap((g) => g.checks.map((c) => [g.id, c.file, c.text] as const)))(
    "%s: %s renders %s",
    (_id, file, text) => {
      expect(existsSync(resolve(ROOT, file)), `${file} exists`).toBe(true);
      expect(read(file)).toContain(text);
    },
  );
});

describe("help guide library — links resolve to real routes", () => {
  const links = (g: HelpGuide) => [g.route, ...g.steps.flatMap((s) => (s.route ? [s.route] : []))];

  it("every guide and step link is a route in App.tsx", () => {
    for (const g of HELP_GUIDES) {
      for (const l of links(g)) expect(ROUTES.has(pathOf(l)), `${g.id}: ${l}`).toBe(true);
    }
  });

  it("guide roles are all allowed by the route's role gate", () => {
    for (const g of HELP_GUIDES) {
      if (g.surface === "mobile") continue; // PIN-session worker app, no role gate
      for (const l of links(g)) {
        const info = ROUTES.get(pathOf(l))!;
        if (!info.roles) continue;
        for (const r of g.roles) expect(info.roles, `${g.id} → ${l} does not admit ${r}`).toContain(r);
      }
    }
  });

  it("a guide whose page needs a module declares that module", () => {
    for (const g of HELP_GUIDES) {
      for (const l of links(g)) {
        const m = ROUTES.get(pathOf(l))?.moduleId;
        if (m && !CORE_MODULES.has(m)) expect(g.modules, `${g.id} → ${l} needs ${m}`).toContain(m);
      }
    }
  });

  it("deep-linked tabs exist on the page they point at", () => {
    const settings = read("src/pages/Settings.tsx");
    const cm = read("src/pages/ClientManagement.tsx");
    for (const g of HELP_GUIDES) {
      for (const l of links(g)) {
        const tab = new URLSearchParams(l.split("?")[1] ?? "").get("tab");
        if (!tab) continue;
        if (pathOf(l) === "/settings") expect(settings, `${g.id}: ${l}`).toContain(`value="${tab}"`);
        if (pathOf(l) === "/client-management") expect(cm, `${g.id}: ${l}`).toContain(`id: "${tab}"`);
      }
    }
  });
});

describe("guidesFor — role, plan-module and surface filtering", () => {
  const ids = (gs: HelpGuide[]) => gs.map((g) => g.id);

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
    expect(g.length).toBe(HELP_GUIDES.filter((x) => x.surface === "desktop" && x.roles.includes("platform_admin")).length);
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
