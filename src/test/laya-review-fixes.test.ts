// @vitest-environment node
// PR #58 review fixes — one block per finding, each written so it fails on the code before the fix.
// The database side (confidential feedback, hourly caps, chat alert de-duplication, raise-only apply,
// failing-check counts, the agent-events refusal, the note author's name) is pinned in
// supabase/tests/laya_decisions_regression.sql.
import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import path from "node:path";
import {
  effectiveThresholds, isLayaAgentType, LAYA_SCHEMAS, LAYA_THRESHOLD_DEFAULTS, LAYA_THRESHOLD_NO_SIGNAL, mapDecision,
  minimiseForLaya, validateLayaResponse, type LayaAnswers,
} from "../../supabase/functions/_shared/laya";
import { layaConnectionStatus } from "../../supabase/functions/_shared/laya-engine-core";
import {
  chatPanelView, checkFailureNotice, LAYA_FEATURES, liveHelpdeskSuggestions, thresholdWarning,
  type LayaDecision, type LayaSuggestion,
} from "../lib/laya";
import { PROVIDER_EXTRA_LINKS } from "../lib/provider-workspace";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

// ── answers shaped like validated laya-serve output ──
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
function triageAnswers(dept: number[], urgency: number[], safety: number, churn: number): LayaAnswers {
  const deptKeys = Object.keys((LAYA_SCHEMAS.triage.department as { criteria: Record<string, string> }).criteria);
  const max = Math.max(...dept);
  const body = {
    model: "laya-rl-agent",
    answers: {
      department: { type: "choice", choice: deptKeys[dept.indexOf(max)], probabilities: Object.fromEntries(deptKeys.map((k, i) => [k, r4(dept[i])])), confidence: 0, answer_confidence: r4(max) },
      urgency: { type: "score", score: r4(urgency.reduce((s, x, i) => s + i * x, 0)), probabilities: Object.fromEntries(urgency.map((x, i) => [String(i), r4(x)])), confidence: 0, answer_confidence: r4(Math.max(...urgency)) },
      safety_concern: { type: "noul", noul: safety, confidence: Math.max(safety, 1 - safety), answer_confidence: Math.max(safety, 1 - safety) },
      churn_risk: { type: "noul", noul: churn, confidence: Math.max(churn, 1 - churn), answer_confidence: Math.max(churn, 1 - churn) },
    },
  };
  const v = validateLayaResponse(body, LAYA_SCHEMAS.triage);
  if (v.ok === false) throw new Error(v.detail);
  return v.answers;
}
function incidentAnswers(p: number): LayaAnswers {
  const body = {
    model: "laya-rl-agent",
    answers: {
      incident_detected: { type: "noul", noul: p, confidence: Math.max(p, 1 - p), answer_confidence: Math.max(p, 1 - p) },
    },
  };
  const v = validateLayaResponse(body, LAYA_SCHEMAS.worker_feedback);
  if (v.ok === false) throw new Error(v.detail);
  return v.answers;
}
const uniform = (n: number) => Array.from({ length: n }, () => 1 / n);

// ═══════════════════════ thresholds: a chance-level answer never flags or notifies ═══════════════════════
describe("default thresholds sit above what a no-signal answer gives", () => {
  it("each default is above its no-signal probability (1/3, 2/3, 0.5)", () => {
    for (const k of Object.keys(LAYA_THRESHOLD_DEFAULTS) as Array<keyof typeof LAYA_THRESHOLD_DEFAULTS>) {
      expect(LAYA_THRESHOLD_DEFAULTS[k], k).toBeGreaterThan(LAYA_THRESHOLD_NO_SIGNAL[k]);
    }
    expect(LAYA_THRESHOLD_NO_SIGNAL).toMatchObject({ urgent: 1 / 3, high: 2 / 3, safety: 0.5, incident: 0.5, churn: 0.5 });
  });

  it("a uniform (no-signal) triage answer on a 'medium' ticket: no flag, no 'high' suggestion, no notification", () => {
    const m = mapDecision("triage", triageAnswers(uniform(9), uniform(3), 0.5, 0.5), { current_priority: "medium", current_category: "general" }, effectiveThresholds({}));
    expect(m.flags).toEqual([]);
    expect(m.suggestions).toEqual([]);
    expect(m.notify).toBe(false);
  });

  it("the finding's case — P(top) 0.34, P(top two) 0.67 — no longer suggests 'high'", () => {
    const m = mapDecision("triage", triageAnswers(uniform(9), [0.33, 0.33, 0.34], 0.1, 0.1), { current_priority: "medium", current_category: "general" }, effectiveThresholds({}));
    expect(m.suggestions.filter((s) => s.kind === "priority")).toEqual([]);
  });

  it("a yes/no answer at 0.5 is neither a safety flag in chat nor a possible incident on a note", () => {
    expect(mapDecision("triage", triageAnswers(uniform(9), uniform(3), 0.5, 0.1), {}, effectiveThresholds({})).flags).toEqual([]);
    expect(mapDecision("worker_feedback", incidentAnswers(0.5), { already_reported: false }, effectiveThresholds({})).flags).toEqual([]);
    // a real signal still flags
    expect(mapDecision("worker_feedback", incidentAnswers(0.8), { already_reported: false }, effectiveThresholds({})).flags).toEqual(["possible_incident"]);
  });

  it("the settings card warns when an admin sets a threshold at or below the no-signal level", () => {
    expect(thresholdWarning("incident", 0.35)).toMatch(/no signal/);
    expect(thresholdWarning("high", 0.6)).toMatch(/no signal/);
    expect(thresholdWarning("incident", 0.6)).toBeNull();
    expect(thresholdWarning("urgent", 0.5)).toBeNull();
  });
});

// ═══════════════════════ Helpdesk: never offer (or apply) a suggestion that lowers a priority ═══════════════════════
describe("Helpdesk suggestions are checked against the ticket as it is now", () => {
  const sugg: LayaSuggestion[] = [
    { kind: "priority", value: "high", current: "medium", confidence: 0.9, threshold: 0.75, question: "urgency" },
    { kind: "category", value: "care", current: "general", confidence: 0.7, threshold: 0.5, question: "department" },
  ];
  it("a stored 'high' on a ticket someone has since made 'urgent' is not offered", () => {
    const live = liveHelpdeskSuggestions(sugg, { priority: "urgent", category: "general" });
    expect(live.map((s) => s.kind)).toEqual(["category"]);
  });
  it("still offered while it is above the live priority, with 'now' taken from the live ticket", () => {
    expect(liveHelpdeskSuggestions(sugg, { priority: "low", category: "general" }).find((s) => s.kind === "priority")).toMatchObject({ value: "high", current: "low" });
    expect(liveHelpdeskSuggestions(sugg, { priority: "high", category: "care" })).toEqual([]);
  });
  it("the panel applies through laya_apply_helpdesk_suggestion (server re-checks), not a raw helpdesk_update", () => {
    const panel = code("src/components/laya/HelpdeskLayaPanel.tsx");
    expect(panel).toContain("liveHelpdeskSuggestions(");
    expect(panel).toContain("useApplyLayaHelpdeskSuggestion");
    expect(panel).not.toMatch(/s\.value !== ticket\.priority/);
    expect(read("src/hooks/use-laya.ts")).toContain('"laya_apply_helpdesk_suggestion"');
    const sql = read("supabase/migrations/20261019150000_laya_decisions.sql");
    expect(sql).toMatch(/function public\.laya_apply_helpdesk_suggestion[\s\S]*?suggestion_outdated[\s\S]*?Laya never lowers a priority/);
  });
});

// ═══════════════════════ Live Chat: an open flag survives a failed newest check ═══════════════════════
const dec = (over: Partial<LayaDecision>): LayaDecision => ({
  id: "d", tenant_id: "t", feature: "family_chat", schema_name: "triage", source_table: "chat_messages", source_id: "m",
  context_table: "chat_sessions", context_id: "s", mode: "suggest", status: "done", error_code: null, error_detail: null,
  suggestions: [], flags: [], notes: [], model: "multilingual", latency_ms: 100, long_text: false, review_status: null,
  review_note: null, reviewed_at: null, created_at: new Date().toISOString(), completed_at: new Date().toISOString(),
  ...over,
} as LayaDecision);

describe("Live Chat panel keeps an earlier open flag (and its buttons) when the newest check fails", () => {
  const flagged = dec({ id: "d1", flags: ["safety"], created_at: new Date(Date.now() - 60_000).toISOString() });
  it("newest failed with laya_unavailable: the safety flag stays, the failure is its own line", () => {
    const failed = dec({ id: "d2", status: "error", error_code: "laya_unavailable", error_detail: "busy", answers: undefined } as Partial<LayaDecision>);
    const v = chatPanelView([failed, flagged])!;
    expect(v.shown.status).toBe("done");
    expect(v.shown.flags).toContain("safety");
    expect(v.open.map((d) => d.id)).toEqual(["d1"]);
    expect(v.latest?.kind).toBe("error");
  });
  it("newest still pending or lost: same", () => {
    expect(chatPanelView([dec({ id: "d2", status: "pending", completed_at: null }), flagged])!.latest?.kind).toBe("pending");
    const lost = dec({ id: "d2", status: "pending", completed_at: null, created_at: new Date(Date.now() - 3_600_000).toISOString() });
    const v = chatPanelView([lost, flagged])!;
    expect(v.latest?.kind).toBe("lost");
    expect(v.shown.flags).toEqual(["safety"]);
  });
  it("nothing open: the newest check's own state is shown, as before", () => {
    const v = chatPanelView([dec({ id: "d2", status: "error", error_code: "laya_unavailable" })])!;
    expect(v.shown.id).toBe("d2");
    expect(v.latest).toBeNull();
    expect(chatPanelView([])).toBeNull();
  });
  it("the panel renders from chatPanelView (not only when the newest check is done)", () => {
    const panel = code("src/components/laya/ChatLayaPanel.tsx");
    expect(panel).toContain("chatPanelView(decisions)");
    expect(panel).not.toMatch(/latest\.status === "done" \? \{/);
  });
});

// ═══════════════════════ Review queue: failing checks are not an empty queue ═══════════════════════
describe("the review queue says when checks are failing", () => {
  it("no failures → no notice; failures → count, what, and the latest reason", () => {
    expect(checkFailureNotice(null)).toBeNull();
    expect(checkFailureNotice({ days: 7, failed: 0, lost: 0, by_feature: {}, last: null, last_done_at: null })).toBeNull();
    const n = checkFailureNotice({
      days: 7, failed: 3, lost: 1, by_feature: { care_note: 3, feedback: 1 },
      last: { feature: "care_note", status: "error", error_code: "laya_unavailable", error_detail: "no answer within 15000 ms", created_at: new Date().toISOString() },
      last_done_at: null,
    })!;
    expect(n).toMatch(/^4 Laya checks in the last 7 days could not run \(shift notes, feedback\)/);
    expect(n).toMatch(/not in this queue/);
    expect(n).toMatch(/Latest reason: /);
  });
  it("LayaReview does not show 'Nothing waiting for review.' while checks are failing", () => {
    const page = code("src/pages/LayaReview.tsx");
    expect(page).toContain("useLayaCheckFailures()");
    expect(page).toMatch(/failureNotice \|\| failures\.error[\s\S]*?"Nothing waiting for review\."/);
  });
});

// ═══════════════════════ Settings: a model the server does not serve is not "healthy" ═══════════════════════
const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((ok) => { s.closeAllConnections?.(); s.close(() => ok(null)); })));
});
async function healthServer(loaded: string[]) {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === "/health" ? 200 : 422, { "Content-Type": "application/json" });
    res.end(JSON.stringify(req.url === "/health" ? { status: "ok", loaded, device: "cpu" } : { detail: "model english is not served" }));
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("Settings → Laya connection: LAYA_MODEL must be one the server serves", () => {
  it("LAYA_MODEL=english on a multilingual-only server → not healthy, with the reason (never 'loads on first use')", async () => {
    const url = await healthServer(["multilingual"]);
    const r = await layaConnectionStatus((k) => ({ LAYA_URL: url, LAYA_MODEL: "english" } as Record<string, string>)[k], { probe: false });
    expect(r).toMatchObject({ configured: true, healthy: false, model_loaded: false });
    expect(r.model_problem).toMatch(/LAYA_MODEL "english" is not served by this Laya server \(it serves: multilingual\)/);
  });
  it("a served model is healthy, with no problem", async () => {
    const url = await healthServer(["english"]);
    const r = await layaConnectionStatus((k) => ({ LAYA_URL: url } as Record<string, string>)[k], { probe: false });
    expect(r).toMatchObject({ healthy: true, model_loaded: true, model_problem: null });
    const multi = await healthServer(["multilingual"]);
    const m = await layaConnectionStatus((k) => ({ LAYA_URL: multi, LAYA_MODEL: "multilingual" } as Record<string, string>)[k], { probe: false });
    expect(m).toMatchObject({ healthy: true, model_loaded: true, model_problem: null });
  });
  it("an image built before english became the default is Misconfigured until LAYA_MODEL=multilingual is set", async () => {
    const url = await healthServer(["multilingual"]);
    const r = await layaConnectionStatus((k) => ({ LAYA_URL: url } as Record<string, string>)[k], { probe: false });
    expect(r).toMatchObject({ healthy: false, model_loaded: false });
    expect(r.model_problem).toMatch(/LAYA_MODEL "english" is not served by this Laya server \(it serves: multilingual\)/);
  });
  it("the card has no 'loads on first use' wording and shows the problem as Misconfigured", () => {
    const card = code("src/components/laya/LayaSettingsCard.tsx");
    expect(card).not.toMatch(/loads on first use/);
    expect(card).toMatch(/st\.model_problem[\s\S]*?Misconfigured\./);
  });
});

// ═══════════════════════ Minimisation: known names in any case; dotted phone numbers ═══════════════════════
describe("minimiseForLaya — lower-case names and dotted numbers", () => {
  const names = ["Rosa Participant", "Wendy Worker", "Mary-Jane O'Brien"];
  it("replaces known names typed in lower case", () => {
    const m = minimiseForLaya("rosa had a fall in the shower, wendy helped her up", names);
    expect(m.text).toBe("[name] had a fall in the shower, [name] helped her up");
    expect(m.redactions).toBe(2);
    expect(minimiseForLaya("Mary-Jane O'Brien called; mary-jane said she is fine", names).text).toBe("[name] called; [name] said she is fine");
    expect(minimiseForLaya("rosa participant is ok", names).text).toBe("[name] is ok");
  });
  it("a part that is an everyday word is only taken for the name when capitalised; a full name always", () => {
    const n = ["Will Grace"];
    expect(minimiseForLaya("I will say grace before dinner", n).text).toBe("I will say grace before dinner");
    expect(minimiseForLaya("Will said Grace was out; will grace call?", n).text).toBe("[name] said [name] was out; [name] call?");
  });
  it("phone numbers written with dots are replaced; dotted dates and times are kept", () => {
    expect(minimiseForLaya("Call me on 0412.345.678").text).toBe("Call me on [number]");
    expect(minimiseForLaya("Office 02.9876.5432 today").text).toBe("Office [number] today");
    expect(minimiseForLaya("Fell on 08.10.2026 at 10.30").text).toBe("Fell on 08.10.2026 at 10.30");
  });
});

// ═══════════════════════ The Laya agent: no chat, and no switch for unwired events ═══════════════════════
describe("the Laya agent runs no LLM and its events are not wired", () => {
  it("agent-engine refuses agent_type 'laya' before any prompt fallback", () => {
    expect(isLayaAgentType("laya")).toBe(true);
    expect(isLayaAgentType("support")).toBe(false);
    const src = code("supabase/functions/agent-engine/index.ts");
    const refuse = src.indexOf("isLayaAgentType(agent_type)");
    expect(refuse).toBeGreaterThan(-1);
    const fallback = src.indexOf("AGENT_PROMPTS.support");
    expect(fallback === -1 || refuse < fallback).toBe(true);
  });
  it("Agents hides the Chat tab and never posts a chat for an agent without one", () => {
    const page = code("src/pages/AgentsApp.tsx");
    expect(page).toMatch(/agentHasChat\(selectedAgent\.type\) && <TabsTrigger value="chat"/);
    expect(page).toMatch(/isStreaming \|\| !agentHasChat\(selectedAgent\.type\)\) return;/);
    expect(code("src/lib/agent-engine.ts")).toMatch(/agentHasChat = \(type[^)]*\)[^=]*=> !isLayaAgentType\(type\)/);
  });
  it("the 'Agent events' switch is shown unavailable, saved off, and refused by laya_update_settings", () => {
    const f = LAYA_FEATURES.find((x) => x.key === "agent_events")!;
    expect(f.unavailable).toMatch(/Not wired yet/);
    expect(code("src/components/laya/LayaSettingsCard.tsx")).toMatch(/disabled=\{!canManage \|\| !!f\.unavailable\}/);
    const sql = read("supabase/migrations/20261019150000_laya_decisions.sql");
    expect(sql).toMatch(/k = 'agent_events' and v = 'true'::jsonb then\s*raise exception 'feature_not_available'/);
    expect(sql).not.toMatch(/insert into public\.agents \(tenant_id, name, type, status, config, created_by\)\s*values \(v_tenant, 'Laya decisions', 'laya', 'active'/);
  });
  it("nothing on the platform emits the Laya agent's events yet — if that changes, re-enable the switch", () => {
    // communication-service's logInboundCommunication is the only emitter of communication_received and
    // has no callers; no code emits document_uploaded or feedback_received.
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name);
        if (e.isDirectory()) { if (!["node_modules", "test"].includes(e.name)) walk(rel); continue; }
        if (!/\.(ts|tsx|sql)$/.test(e.name)) continue;
        const txt = read(rel);
        const EV = "(document_uploaded|feedback_received)";
        if (new RegExp(`emitEvent\\(\\s*["']${EV}["']|event_name:\\s*["']${EV}["']`).test(txt)) hits.push(rel);
        if (new RegExp(`insert into (public\\.)?system_events[\\s\\S]{0,400}'(${EV.slice(1, -1)}|communication_received)'`, "i").test(txt)) hits.push(rel);
        if (/logInboundCommunication\(/.test(txt) && !rel.endsWith("communication-service.ts")) hits.push(rel);
      }
    };
    walk("src"); walk("supabase/functions"); walk("supabase/migrations");
    expect(hits).toEqual([]);
  });
});

// ═══════════════════════ Public feedback form: counted by the per-IP limit ═══════════════════════
describe("submit-form counts feedback towards its per-IP limit", () => {
  it("the feedback branch checks a rate window before it inserts into feedback_submissions", () => {
    const src = code("supabase/functions/submit-form/index.ts");
    const branch = src.slice(src.indexOf('if (formType === "feedback")'));
    const limit = branch.indexOf('"check_rate_limit_window"');
    const insert = branch.indexOf('from("feedback_submissions").insert');
    expect(limit).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(limit);
    expect(branch.slice(limit, insert)).toMatch(/rate_limited/);
  });
});

// ═══════════════════════ /laya-review has a way in ═══════════════════════
describe("the review queue has a sidebar entry while Laya is on", () => {
  it("provider (manager) sidebar and the main sidebar both link /laya-review, gated on Laya", () => {
    expect(PROVIDER_EXTRA_LINKS.ai).toEqual([{ id: "laya-review", label: "Laya review queue", route: "/laya-review", moduleId: "ai", requiresLaya: true }]);
    expect(code("src/components/AppSidebar.tsx")).toMatch(/id: "laya-review"[^\n]*route: "\/laya-review"[^\n]*c\.showLayaReview/);
    expect(code("src/components/provider/ProviderSidebarBody.tsx")).toMatch(/!e\.requiresLaya \|\| layaOn/);
  });
});
