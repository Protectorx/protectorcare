// @vitest-environment node
// Laya decisions: the client contract against a stub laya-serve (a real HTTP server on localhost speaking
// laya-serve's /v1/systemone and /health shapes, 0.3.20 and 0.3.21), the laya-engine handler against a fake
// database, the answer → suggestion mapping and its thresholds, and the rules that make this safe:
// no simulated decision on any failure path, raise-only priorities, and nothing that can mark a
// document verified or file a Laya action as done.
//
// Replaces the stub's test, which ended in expect(true).toBe(true).
import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import path from "node:path";
import {
  callLaya, checkLayaHealth, effectiveThresholds, FEATURE_SCHEMA, LAYA_AGENT_ACTIONS, LAYA_PROBE_QUESTIONS,
  LAYA_SCHEMAS, LAYA_THRESHOLD_DEFAULTS, layaAgentDecisions, mapDecision, minimiseForLaya, readLayaConfig,
  sanitiseLayaAgentDecision, validateLayaResponse,
  type LayaConfig, type LayaQuestion, type LayaQuestionSet,
} from "../../supabase/functions/_shared/laya";
import { handleLayaEngine, layaConnectionStatus, type LayaDb } from "../../supabase/functions/_shared/laya-engine-core";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

// ── a laya-serve-shaped answer, built exactly the way laya/agent.py _decode_answers formats one ──
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
function entropyConf(p: number[]) {
  if (p.length < 2) return 1;
  const h = -p.reduce((s, x) => s + x * Math.log(Math.max(x, 1e-12)), 0);
  return r4(Math.min(1, Math.max(0, 1 - h / Math.log(p.length))));
}
function wireAnswer(q: LayaQuestion, probs: number[] | number) {
  if (q.type === "noul") {
    const p = probs as number;
    return { type: "noul", noul: r4(p), confidence: r4(Math.max(p, 1 - p)), answer_confidence: r4(Math.max(p, 1 - p)), action: { act_probability: 0.5 } };
  }
  const p = probs as number[];
  const max = Math.max(...p);
  if (q.type === "choice") {
    const keys = Object.keys(q.criteria);
    return {
      type: "choice", choice: keys[p.indexOf(max)],
      probabilities: Object.fromEntries(keys.map((k, i) => [k, r4(p[i])])),
      confidence: entropyConf(p), answer_confidence: r4(max), action: { act_probability: 0.5 },
    };
  }
  return {
    type: "score", score: r4(p.reduce((s, x, i) => s + i * x, 0)),
    legend: Object.fromEntries(q.criteria.map((c, i) => [String(i), c])),
    probabilities: Object.fromEntries(p.map((x, i) => [String(i), r4(x)])),
    confidence: entropyConf(p), answer_confidence: r4(max), action: { act_probability: 0.5 },
  };
}
function wireBody(questions: LayaQuestionSet, picks: Record<string, number[] | number>, model = "multilingual") {
  return {
    model: "laya-rl-agent",
    answers: Object.fromEntries(Object.entries(questions).map(([id, q]) => [id, wireAnswer(q, picks[id])])),
    usage: { input_tokens: 118, output_tokens: 0 },
    routing: { model, repo: "convaiinnovations/laya", reason: "explicit", detection: null, workflow: null },
  };
}
const uniform = (n: number) => Array.from({ length: n }, () => 1 / n);
const peaked = (n: number, i: number, p: number) => Array.from({ length: n }, (_, j) => (j === i ? p : (1 - p) / (n - 1)));

// ── a stub laya-serve on localhost ──
type Seen = { method: string; url: string; auth: string | undefined; body: Record<string, unknown> | null };
type Reply = { status?: number; json?: unknown; text?: string; delayMs?: number; headers?: Record<string, string> };
const servers: http.Server[] = [];
async function stubLaya(reply: (seen: Seen) => Reply) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: Record<string, unknown> | null = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
      const s: Seen = { method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body };
      seen.push(s);
      const r = reply(s);
      const send = () => {
        res.writeHead(r.status ?? 200, { "Content-Type": "application/json", ...(r.headers ?? {}) });
        res.end(r.text ?? JSON.stringify(r.json ?? {}));
      };
      if (r.delayMs) setTimeout(send, r.delayMs); else send();
    });
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen };
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((ok) => { s.closeAllConnections?.(); s.close(() => ok(null)); })));
});

const cfgFor = (url: string, over: Partial<LayaConfig> = {}): LayaConfig =>
  ({ url, apiKey: "test-key", model: "multilingual", timeoutMs: 2_000, region: "local", local: true, ...over });
const T = effectiveThresholds({});

// ═════════════════════════════════════════ configuration ═════════════════════════════════════════
describe("Laya configuration — health data stays in Australia", () => {
  const env = (o: Record<string, string>) => (k: string) => o[k];
  it("no LAYA_URL → laya_not_configured (never a simulated decision)", () => {
    const r = readLayaConfig(env({}));
    expect(r).toMatchObject({ ok: false, code: "laya_not_configured" });
  });
  it("a remote server must be https, have a key, and declare an Australian region", () => {
    expect(readLayaConfig(env({ LAYA_URL: "http://laya.example.com", LAYA_API_KEY: "k", LAYA_HOST_REGION: "ap-southeast-2" })))
      .toMatchObject({ ok: false, detail: expect.stringMatching(/https/) });
    expect(readLayaConfig(env({ LAYA_URL: "https://laya.example.com", LAYA_HOST_REGION: "ap-southeast-2" })))
      .toMatchObject({ ok: false, detail: expect.stringMatching(/LAYA_API_KEY/) });
    expect(readLayaConfig(env({ LAYA_URL: "https://laya.example.com", LAYA_API_KEY: "k" })))
      .toMatchObject({ ok: false, detail: expect.stringMatching(/LAYA_HOST_REGION/) });
    expect(readLayaConfig(env({ LAYA_URL: "https://laya.example.com", LAYA_API_KEY: "k", LAYA_HOST_REGION: "us-east-1" })))
      .toMatchObject({ ok: false, detail: expect.stringMatching(/not an Australian region/) });
    const ok = readLayaConfig(env({ LAYA_URL: "https://laya.example.com/", LAYA_API_KEY: "k", LAYA_HOST_REGION: "AP-SOUTHEAST-2" }));
    expect(ok).toEqual({ ok: true, config: { url: "https://laya.example.com", apiKey: "k", model: "english", timeoutMs: 15_000, region: "ap-southeast-2", local: false } });
  });
  it("a local dev server may be plain http without a key or region", () => {
    expect(readLayaConfig(env({ LAYA_URL: "http://host.docker.internal:8765" }))).toMatchObject({ ok: true, config: { local: true, apiKey: null, region: "local" } });
  });
  it("only the english / multilingual checkpoints, and a bounded timeout", () => {
    const base = { LAYA_URL: "http://127.0.0.1:1" };
    expect(readLayaConfig(env({ ...base, LAYA_MODEL: "typed-decisions" }))).toMatchObject({ ok: false });
    expect(readLayaConfig(env({ ...base, LAYA_MODEL: "English" }))).toMatchObject({ ok: true, config: { model: "english" } });
    expect(readLayaConfig(env({ ...base, LAYA_TIMEOUT_MS: "5" }))).toMatchObject({ config: { timeoutMs: 1_000 } });
    expect(readLayaConfig(env({ ...base, LAYA_TIMEOUT_MS: "999999" }))).toMatchObject({ config: { timeoutMs: 60_000 } });
  });
});

// ═════════════════════════════════════════ HTTP contract ═════════════════════════════════════════
describe("callLaya against a stub laya-serve", () => {
  const Q = LAYA_SCHEMAS.triage;
  const goodPicks = { department: peaked(9, 1, 0.7), urgency: [0.1, 0.2, 0.7], safety_concern: 0.82, churn_risk: 0.05 };

  it("POSTs {state, questions, model} to /v1/systemone with the bearer key, and returns validated answers", async () => {
    const laya = await stubLaya(() => ({ json: wireBody(Q, goodPicks), headers: { "X-Inference-Time-Ms": "193.40" } }));
    const r = await callLaya(cfgFor(laya.url), "Mum fell and is in pain", Q);
    expect(laya.seen).toHaveLength(1);
    expect(laya.seen[0]).toMatchObject({ method: "POST", url: "/v1/systemone", auth: "Bearer test-key" });
    expect(laya.seen[0].body).toEqual({ state: "Mum fell and is in pain", questions: Q, model: "multilingual" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.model).toBe("multilingual");
    expect(r.inference_ms).toBeCloseTo(193.4);
    expect(r.input_tokens).toBe(118);
    expect(r.answers.department).toMatchObject({ type: "choice", choice: "shift", answer_confidence: 0.7 });
    expect(r.answers.urgency).toMatchObject({ type: "score", probabilities: [0.1, 0.2, 0.7] });
    expect(r.answers.safety_concern).toMatchObject({ type: "noul", p_true: 0.82 });
  });

  it.each([
    [401, { detail: "invalid or missing bearer token" }, "laya_unavailable", /refused our key/],
    [500, { detail: "inference failed" }, "laya_unavailable", /HTTP 500: inference failed/],
    [503, { detail: "server busy, try again later" }, "laya_unavailable", /busy/],
    [422, { detail: "question 'x': a score question needs at least one level" }, "laya_rejected_request", /HTTP 422/],
    [413, { detail: "state too large (50001 > 50000 chars)" }, "laya_rejected_request", /HTTP 413/],
  ])("HTTP %i → %s, never a decision", async (status, json, code, detail) => {
    const laya = await stubLaya(() => ({ status, json }));
    const r = await callLaya(cfgFor(laya.url), "text", Q);
    expect(r).toMatchObject({ ok: false, code, status: 502, upstream_status: status, detail: expect.stringMatching(detail) });
  });

  it("a server that does not answer in time → laya_unavailable (timeout)", async () => {
    const laya = await stubLaya(() => ({ json: wireBody(Q, goodPicks), delayMs: 1_500 }));
    const r = await callLaya(cfgFor(laya.url, { timeoutMs: 150 }), "text", Q);
    expect(r).toMatchObject({ ok: false, code: "laya_unavailable", status: 502, detail: "no answer within 150 ms" });
  });

  it("nothing listening → laya_unavailable", async () => {
    const laya = await stubLaya(() => ({ json: {} }));
    const url = laya.url;
    await Promise.all(servers.splice(0).map((s) => new Promise((ok) => s.close(() => ok(null)))));
    const r = await callLaya(cfgFor(url), "text", Q);
    expect(r).toMatchObject({ ok: false, code: "laya_unavailable", detail: expect.stringMatching(/could not reach/) });
  });

  it.each([
    ["not JSON", { text: "<html>proxy error</html>" }, /not JSON/],
    ["no answers", { json: { model: "laya-rl-agent" } }, /no 'answers'/],
    ["a missing question", { json: { answers: {} } }, /no answer for 'department'/],
  ])("malformed answer (%s) → laya_invalid_response", async (_n, reply, detail) => {
    const laya = await stubLaya(() => reply as Reply);
    const r = await callLaya(cfgFor(laya.url), "text", Q);
    expect(r).toMatchObject({ ok: false, code: "laya_invalid_response", status: 502, detail: expect.stringMatching(detail) });
  });

  it("validation refuses wrong types, labels we did not offer, out-of-range and non-normalised probabilities", () => {
    const good = wireBody(Q, goodPicks);
    const mut = (f: (b: ReturnType<typeof wireBody>) => void) => { const b = structuredClone(good); f(b); return validateLayaResponse(b, Q); };
    expect(validateLayaResponse(good, Q).ok).toBe(true);
    expect(mut((b) => { (b.answers.urgency as { type: string }).type = "noul"; })).toMatchObject({ ok: false, detail: expect.stringMatching(/expected score/) });
    expect(mut((b) => { (b.answers.department as { choice: string }).choice = "sales"; })).toMatchObject({ ok: false, detail: expect.stringMatching(/did not offer/) });
    expect(mut((b) => { (b.answers.safety_concern as { noul: number }).noul = 1.3; })).toMatchObject({ ok: false });
    expect(mut((b) => { (b.answers.urgency as { probabilities: Record<string, number> }).probabilities["2"] = 0.2; })).toMatchObject({ ok: false, detail: expect.stringMatching(/sum to 1/) });
    expect(mut((b) => { delete (b.answers.department as { answer_confidence?: number }).answer_confidence; })).toMatchObject({ ok: false, detail: expect.stringMatching(/answer_confidence/) });
    expect(mut((b) => { (b.answers.urgency as { score: number }).score = 7; })).toMatchObject({ ok: false, detail: expect.stringMatching(/out of range/) });
  });

  it("/health: laya-serve 0.3.20's own shape (no revisions key) is healthy; anything else is not", async () => {
    const laya = await stubLaya((s) => (s.url === "/health" ? { json: { status: "ok", loaded: [], device: "cpu" } } : { status: 404 }));
    const h = await checkLayaHealth(cfgFor(laya.url));
    expect(h).toMatchObject({ ok: true, status: "ok", loaded: [], device: "cpu", revisions: {} });
    expect(laya.seen[0].auth).toBe("Bearer test-key");
    const other = await stubLaya(() => ({ json: { hello: "world" } }));
    expect(await checkLayaHealth(cfgFor(other.url))).toMatchObject({ ok: false, code: "laya_invalid_response" });
  });
});

// ═════════════════════════════════════════ minimisation ══════════════════════════════════════════
describe("minimiseForLaya", () => {
  it("replaces contact details, ID/account numbers, links and the record's known names; keeps dates and times", () => {
    const m = minimiseForLaya(
      "Rosa Participant (NDIS 431 234 567) fell at 10.30 - 11.45 on 08-10-2026. Call Fiona on 0412 345 678 or fiona@example.test, see https://x.example/a. Wendy will follow up; rosa is fine.",
      ["Rosa Participant", "Fiona Family", "Wendy Worker"]);
    expect(m.text).not.toMatch(/Rosa|Fiona|Wendy|431 234 567|0412|fiona@|https:/);
    expect(m.text).toContain("[name] (NDIS [number]) fell at 10.30 - 11.45 on 08-10-2026");
    expect(m.text).toContain("[email]");
    expect(m.text).toContain("see [link]. [name] will follow up");
    expect(minimiseForLaya("Ring (02) 9876 5432 now").text).toBe("Ring [number] now");
    // Known names are replaced in any letter case (notes typed on phones are often all lower case).
    expect(m.text).toContain("[name] is fine");
    expect(m.redactions).toBeGreaterThanOrEqual(7);
  });
  it("caps the text and says so", () => {
    const m = minimiseForLaya("x".repeat(5000), [], 4000);
    expect(m).toMatchObject({ chars: 4000, truncated: true });
  });
});

// ═════════════════════════════════════════ thresholds ════════════════════════════════════════════
describe("thresholds", () => {
  it("overrides are clamped to [0.05, 0.95]; unknown keys and non-numbers are ignored", () => {
    expect(effectiveThresholds({ urgent: 0.7, incident: 0, safety: 2, bogus: 0.1, churn: "0.2" })).toEqual({
      ...LAYA_THRESHOLD_DEFAULTS, urgent: 0.7, incident: 0.05, safety: 0.95,
    });
  });
  it("the TypeScript defaults equal public._laya_default_thresholds() in the migration", () => {
    const sql = read("supabase/migrations/20261019150000_laya_decisions.sql");
    const m = sql.match(/_laya_default_thresholds\(\)[\s\S]*?select '(\{[^']+\})'::jsonb/);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1])).toEqual(LAYA_THRESHOLD_DEFAULTS);
  });
});

// ═════════════════════════════════════════ mapping ═══════════════════════════════════════════════
const answersOf = (schema: keyof typeof LAYA_SCHEMAS, picks: Record<string, number[] | number>) => {
  const v = validateLayaResponse(wireBody(LAYA_SCHEMAS[schema], picks), LAYA_SCHEMAS[schema]);
  if (v.ok === false) throw new Error(v.detail);
  return v.answers;
};

describe("mapping answers to suggestions and flags", () => {
  it("helpdesk: an urgent safety concern suggests raising priority and the category; nothing is changed", () => {
    const a = answersOf("triage", { department: peaked(9, 0, 0.66), urgency: [0.05, 0.15, 0.8], safety_concern: 0.9, churn_risk: 0.02 });
    const m = mapDecision("triage", a, { current_priority: "medium", current_category: "general" }, T);
    expect(m.flags).toEqual(["urgent", "safety"]);
    expect(m.notify).toBe(true);
    expect(m.suggestions).toEqual([
      { kind: "category", value: "care", current: "general", confidence: 0.66, threshold: 0.5, question: "department" },
      { kind: "priority", value: "urgent", current: "medium", confidence: 0.8, threshold: 0.5, question: "urgency" },
    ]);
  });

  it("priority suggestions only ever RAISE — never lower, never repeat the current one", () => {
    const levels = ["low", "medium", "high", "urgent"];
    for (const current of levels) {
      for (const top of [0, 0.2, 0.45, 0.55, 0.9]) {
        for (const mid of [0, 0.3, 0.5]) {
          for (const saf of [0.1, 0.5, 0.95]) {
            const lo = Math.max(0, 1 - top - mid);
            const urgency = [lo, mid, top].map((x) => x / (lo + mid + top || 1));
            const a = answersOf("triage", { department: uniform(9), urgency, safety_concern: saf, churn_risk: 0.1 });
            for (const s of mapDecision("triage", a, { current_priority: current, current_category: "general" }, T).suggestions) {
              if (s.kind === "priority") expect(levels.indexOf(s.value)).toBeGreaterThan(levels.indexOf(current));
            }
          }
        }
      }
    }
  });

  it("a confident 'general' or a category below threshold is not suggested; the same category is not re-suggested", () => {
    const calm = { urgency: [0.9, 0.08, 0.02], safety_concern: 0.05, churn_risk: 0.05 };
    expect(mapDecision("triage", answersOf("triage", { ...calm, department: peaked(9, 8, 0.9) }), { current_priority: "medium", current_category: "billing" }, T).suggestions).toEqual([]);
    expect(mapDecision("triage", answersOf("triage", { ...calm, department: peaked(9, 2, 0.4) }), { current_priority: "medium", current_category: "general" }, T).suggestions).toEqual([]);
    expect(mapDecision("triage", answersOf("triage", { ...calm, department: peaked(9, 2, 0.9) }), { current_priority: "medium", current_category: "billing" }, T).suggestions).toEqual([]);
  });

  it("family chat: a team suggestion and an advisory churn badge (churn never notifies)", () => {
    const a = answersOf("triage", { department: peaked(9, 2, 0.71), urgency: [0.7, 0.25, 0.05], safety_concern: 0.1, churn_risk: 0.77 });
    const m = mapDecision(FEATURE_SCHEMA.family_chat, a, {}, T);
    expect(m.flags).toEqual(["churn"]);
    expect(m.notify).toBe(false);
    expect(m.suggestions).toEqual([{ kind: "department", value: "billing", current: null, confidence: 0.71, threshold: 0.5, question: "department" }]);
  });

  it("shift notes: a possible incident is flagged for review — unless an incident is already lodged for the shift", () => {
    const a = answersOf("worker_feedback", { incident_detected: 0.62 });
    expect(mapDecision("worker_feedback", a, { already_reported: false }, T)).toMatchObject({ flags: ["possible_incident"], notify: true });
    expect(mapDecision("worker_feedback", a, { already_reported: true }, T)).toMatchObject({ flags: [], notify: false, notes: ["incident_already_lodged"] });
    const low = answersOf("worker_feedback", { incident_detected: 0.2 });
    expect(mapDecision("worker_feedback", low, {}, T).flags).toEqual([]);
    // a tenant that lowers the threshold gets more review items, never fewer
    expect(mapDecision("worker_feedback", low, {}, effectiveThresholds({ incident: 0.15 })).flags).toEqual(["possible_incident"]);
  });

  it("notes and feedback ask one question, shown to the model as A/B (Laya #156); sentiment is gone", () => {
    const q = LAYA_SCHEMAS.worker_feedback;
    expect(Object.keys(q)).toEqual(["incident_detected"]);
    expect(q.incident_detected).toMatchObject({ type: "noul", labels: { true: "A", false: "B" } });
    // the names change what the model reads, not the answer: P(true) still drives the flag
    expect(mapDecision("worker_feedback", answersOf("worker_feedback", { incident_detected: 0.61 }), {}, T).flags).toEqual(["possible_incident"]);
  });

  it("the settings probe gives the model criteria and A/B names (asked bare, multilingual said 'yes 48%')", () => {
    expect(LAYA_PROBE_QUESTIONS.is_test).toMatchObject({
      type: "noul", criteria: { true: expect.any(String), false: expect.any(String) }, labels: { true: "A", false: "B" },
    });
  });

  it("documents: Laya suggests a type — it never says a document is valid, verified or expired", () => {
    const keys = Object.keys((LAYA_SCHEMAS.compliance.doc_type as { criteria: Record<string, string> }).criteria);
    expect(Object.keys(LAYA_SCHEMAS.compliance)).toEqual(["doc_type"]); // the stub's is_valid question is gone
    expect(keys).toContain("worker_screening");
    for (let i = 0; i < keys.length; i++) {
      const a = answersOf("compliance", { doc_type: peaked(keys.length, i, 0.8) });
      const m = mapDecision("compliance", a, { filed_document_type: "car_insurance" }, T);
      for (const s of m.suggestions) expect(s.kind).toBe("document_type");
      for (const f of m.flags) expect(f).toBe("doc_type_mismatch");
      expect(JSON.stringify(m)).not.toMatch(/verif|valid|expir|approv/i);
      expect(m.flags.length).toBe(keys[i] === "car_insurance" ? 0 : 1);
    }
  });
});

// ═════════════════════════════════════════ agent path ════════════════════════════════════════════
describe("agent-trigger's laya fast path", () => {
  it("nothing to flag or suggest → no decision at all (no empty approvals)", () => {
    const a = answersOf("worker_feedback", { incident_detected: 0.1 });
    expect(layaAgentDecisions({ schema: "worker_feedback", mapped: mapDecision("worker_feedback", a, {}, T), answers: a, entity_type: "feedback_submission", entity_id: "f1", model: "multilingual", routing: null })).toEqual([]);
  });
  it("a flag becomes one pending-approval decision with the answers attached", () => {
    const a = answersOf("worker_feedback", { incident_detected: 0.7 });
    const d = layaAgentDecisions({ schema: "worker_feedback", mapped: mapDecision("worker_feedback", a, {}, T), answers: a, entity_type: "feedback_submission", entity_id: "f1", model: "multilingual", routing: null });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ action_type: "laya_incident_review", requires_approval: true, priority: "high", entity_id: "f1" });
    expect(d[0].reason).toMatch(/machine suggestion/);
  });
  it("only Laya's suggestion types pass the guard, and always as approvals — the stub's actions are refused", () => {
    for (const bad of ["compliance_verified", "price_audit", "triage_result", "document_verified", "agent_suggestion", "", null]) {
      expect(sanitiseLayaAgentDecision({ action_type: bad, requires_approval: false })).toBeNull();
    }
    for (const ok of LAYA_AGENT_ACTIONS) {
      expect(sanitiseLayaAgentDecision({ action_type: ok, requires_approval: false, priority: "critical" }))
        .toMatchObject({ action_type: ok, requires_approval: true, priority: "medium" });
    }
  });
  it("agent-trigger files every laya decision through the guard as an approval, unbilled unless priced", () => {
    const src = read("supabase/functions/agent-trigger/index.ts");
    expect(src).toContain("sanitiseLayaAgentDecision(d)");
    expect(src).toContain("if (isLaya || decision.requires_approval");
    expect(src).toMatch(/isLaya\s*\n?\s*\? \(Number\.isFinite\(pricingMap\[actionType\]\) \? pricingMap\[actionType\] : 0\)/);
    expect(src).toContain('mode: "decide"');
    expect(src).toContain("laya: [...LAYA_AGENT_EVENTS]");
    // the stub's addition of communication_received to the LLM support agent is reverted
    expect(src).toMatch(/support: \["ticket_created", "ticket_updated", "ticket_escalated", "support_request", "feedback_received"\]/);
  });
});

// ═════════════════════════════════════════ laya-engine handler ═══════════════════════════════════
type Call = { fn: string; args: Record<string, unknown> | undefined };
function fakeDb(rpcs: Record<string, (args: Record<string, unknown> | undefined) => { data?: unknown; error?: { message: string } | null }>) {
  const calls: Call[] = [];
  const db: LayaDb = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      const h = rpcs[fn];
      const r = h ? h(args) : { error: { message: `unexpected rpc ${fn}` } };
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    },
  };
  return { db, calls };
}
const DECISION = "6f1c2a0e-1111-4222-8333-944455556666";
const TENANT = "0b6f8a8c-2222-4333-8444-955566667777";
const job = (over: Record<string, unknown> = {}) => ({
  decision_id: DECISION, tenant_id: TENANT, feature: "care_note", schema: "worker_feedback", status: "pending", mode: "suggest",
  active: true, thresholds: { incident: 0.3 }, context: { already_reported: false },
  state: "Rosa Participant slipped in the shower and bruised her arm. Wendy Worker helped her up. Call 0412 345 678.",
  names: ["Rosa Participant", "Wendy Worker"], ...over,
});
const post = (body: unknown, auth = true) =>
  new Request("http://edge/laya-engine", { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer service" } : {}) }, body: JSON.stringify(body) });
const deps = (db: LayaDb, env: Record<string, string>) => ({ db, env: (k: string) => env[k], isServiceRole: (r: Request) => r.headers.get("Authorization") === "Bearer service" });
const completed = (calls: Call[]) => calls.filter((c) => c.fn === "laya_complete_decision").map((c) => c.args?._result as Record<string, unknown>);

describe("laya-engine (job mode)", () => {
  it("refuses anyone but the service role", async () => {
    const { db, calls } = fakeDb({});
    const res = await handleLayaEngine(post({ decision_id: DECISION }, false), deps(db, {}));
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("success: minimised text goes to Laya; the decision is recorded with answers, flags and model — and no text", async () => {
    const Q = LAYA_SCHEMAS.worker_feedback;
    const laya = await stubLaya(() => ({ json: wireBody(Q, { incident_detected: 0.64 }, "english") }));
    const { db, calls } = fakeDb({ laya_job_input: () => ({ data: job() }), laya_complete_decision: () => ({ data: { ok: true } }) });
    const res = await handleLayaEngine(post({ decision_id: DECISION }), deps(db, { LAYA_URL: laya.url, LAYA_API_KEY: "test-key" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "done", flags: ["possible_incident"], model: "english" });
    const sent = laya.seen[0].body as { state: string; model: string };
    expect(sent.model).toBe("english"); // the default when LAYA_MODEL is not set
    expect(sent.state).toBe("[name] slipped in the shower and bruised her arm. [name] helped her up. Call [number].");
    const [rec] = completed(calls);
    expect(rec).toMatchObject({ status: "done", flags: ["possible_incident"], model: "english", redactions: 3, long_text: false });
    expect((rec.answers as Record<string, { p_true: number }>).incident_detected.p_true).toBe(0.64);
    expect(JSON.stringify(rec)).not.toMatch(/Rosa|Wendy|0412|shower/);
  });

  it("not configured: records laya_not_configured and answers 503 — Laya is never called, nothing is 'done'", async () => {
    const { db, calls } = fakeDb({ laya_job_input: () => ({ data: job() }), laya_complete_decision: () => ({ data: { ok: true } }) });
    const res = await handleLayaEngine(post({ decision_id: DECISION }), deps(db, {}));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "laya_not_configured" });
    expect(completed(calls)).toEqual([expect.objectContaining({ status: "error", error_code: "laya_not_configured" })]);
  });

  it("timeout: records laya_unavailable and answers 502", async () => {
    const laya = await stubLaya(() => ({ json: {}, delayMs: 1_500 }));
    const { db, calls } = fakeDb({ laya_job_input: () => ({ data: job() }), laya_complete_decision: () => ({ data: { ok: true } }) });
    const res = await handleLayaEngine(post({ decision_id: DECISION }), deps(db, { LAYA_URL: laya.url, LAYA_TIMEOUT_MS: "1000" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "laya_unavailable", detail: "no answer within 1000 ms" });
    expect(completed(calls)).toEqual([expect.objectContaining({ status: "error", error_code: "laya_unavailable" })]);
  });

  it("malformed answer: records laya_invalid_response and answers 502", async () => {
    const laya = await stubLaya(() => ({ json: { answers: { incident_detected: { type: "choice" } } } }));
    const { db, calls } = fakeDb({ laya_job_input: () => ({ data: job() }), laya_complete_decision: () => ({ data: { ok: true } }) });
    const res = await handleLayaEngine(post({ decision_id: DECISION }), deps(db, { LAYA_URL: laya.url }));
    expect(res.status).toBe(502);
    expect(completed(calls)).toEqual([expect.objectContaining({ status: "error", error_code: "laya_invalid_response" })]);
  });

  it("switched off since it was queued: nothing is sent; recorded as laya_disabled", async () => {
    const laya = await stubLaya(() => ({ json: {} }));
    const { db, calls } = fakeDb({ laya_job_input: () => ({ data: job({ active: false, inactive_reason: "Laya is not switched on for this feature" }) }), laya_complete_decision: () => ({ data: { ok: true } }) });
    await handleLayaEngine(post({ decision_id: DECISION }), deps(db, { LAYA_URL: laya.url }));
    expect(laya.seen).toHaveLength(0);
    expect(completed(calls)).toEqual([expect.objectContaining({ status: "error", error_code: "laya_disabled" })]);
  });

  it("already processed: skipped, Laya not called again", async () => {
    const laya = await stubLaya(() => ({ json: {} }));
    const { db, calls } = fakeDb({ laya_job_input: () => ({ data: job({ status: "done" }) }) });
    const res = await handleLayaEngine(post({ decision_id: DECISION }), deps(db, { LAYA_URL: laya.url }));
    expect(await res.json()).toMatchObject({ skipped: true, reason: "already_processed" });
    expect(laya.seen).toHaveLength(0);
    expect(completed(calls)).toEqual([]);
  });

  it("if the outcome cannot be recorded, it says so (500) instead of reporting success", async () => {
    const laya = await stubLaya(() => ({ json: wireBody(LAYA_SCHEMAS.worker_feedback, { incident_detected: 0.1 }) }));
    const { db } = fakeDb({ laya_job_input: () => ({ data: job() }), laya_complete_decision: () => ({ error: { message: "permission denied" } }) });
    const res = await handleLayaEngine(post({ decision_id: DECISION }), deps(db, { LAYA_URL: laya.url }));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "record_failed" });
  });

  it("rejects a malformed request", async () => {
    const { db } = fakeDb({});
    expect((await handleLayaEngine(post({ decision_id: "not-a-uuid" }), deps(db, {}))).status).toBe(400);
    expect((await handleLayaEngine(post({ state: "the stub's old body" }), deps(db, {}))).status).toBe(400);
  });
});

describe("laya-engine (decide mode, for agent-trigger)", () => {
  const input = (over: Record<string, unknown> = {}) => ({ active: true, schema: "triage", state: "Urgent: no worker arrived and Dad needs his medication",
    names: [], context: {}, thresholds: {}, entity_type: "communication", entity_id: "c-1", ...over });
  const body = { mode: "decide", tenant_id: TENANT, event_type: "communication_received", payload: { communication_id: "c-1" } };

  it("returns pending-approval decisions only", async () => {
    const laya = await stubLaya(() => ({ json: wireBody(LAYA_SCHEMAS.triage, { department: peaked(9, 0, 0.8), urgency: [0.05, 0.1, 0.85], safety_concern: 0.9, churn_risk: 0.05 }) }));
    const { db } = fakeDb({ laya_agent_input: () => ({ data: input() }) });
    const res = await handleLayaEngine(post(body), deps(db, { LAYA_URL: laya.url }));
    const out = await res.json() as { decisions: Array<Record<string, unknown>> };
    expect(res.status).toBe(200);
    expect(out.decisions).toHaveLength(1);
    expect(out.decisions[0]).toMatchObject({ action_type: "laya_triage_suggestion", requires_approval: true, priority: "high", entity_id: "c-1" });
  });
  it("switched off / no text → skipped with a reason, Laya not called", async () => {
    const laya = await stubLaya(() => ({ json: {} }));
    for (const data of [{ active: false, reason: "Laya is switched off for this organisation" }, { active: true, no_source: true }]) {
      const { db } = fakeDb({ laya_agent_input: () => ({ data }) });
      const out = await (await handleLayaEngine(post(body), deps(db, { LAYA_URL: laya.url }))).json();
      expect(out).toMatchObject({ decisions: [], skipped: true });
    }
    expect(laya.seen).toHaveLength(0);
  });
  it("not configured → 503, no decisions", async () => {
    const { db } = fakeDb({ laya_agent_input: () => ({ data: input() }) });
    const res = await handleLayaEngine(post(body), deps(db, {}));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "laya_not_configured" });
  });
});

// ═════════════════════════════════════════ connection status ═════════════════════════════════════
describe("Settings → Laya connection status", () => {
  it("not configured says exactly why", async () => {
    const r = await layaConnectionStatus(() => undefined, { probe: false });
    expect(r).toMatchObject({ configured: false, healthy: false, detail: expect.stringMatching(/LAYA_URL is not set/) });
  });
  it("healthy + a probe that really runs inference; never returns the key", async () => {
    const laya = await stubLaya((s) => (s.url === "/health"
      ? { json: { status: "ok", loaded: ["english"], device: "cpu" } }
      : { json: wireBody(LAYA_PROBE_QUESTIONS, { is_test: 0.97 }, "english") }));
    const r = await layaConnectionStatus((k) => ({ LAYA_URL: laya.url, LAYA_API_KEY: "secret-key" } as Record<string, string>)[k], { probe: true });
    expect(r).toMatchObject({ configured: true, healthy: true, model_loaded: true, region: "local", probe: { ok: true, p_true: 0.97 } });
    expect(JSON.stringify(r)).not.toContain("secret-key");
    expect(laya.seen.map((s) => s.url)).toEqual(["/health", "/v1/systemone"]);
  });
  it("unreachable is reported as unhealthy, not as 'no data'", async () => {
    const r = await layaConnectionStatus((k) => ({ LAYA_URL: "http://127.0.0.1:9", LAYA_TIMEOUT_MS: "1000" } as Record<string, string>)[k], { probe: false });
    expect(r).toMatchObject({ configured: true, healthy: false, health: { ok: false, code: "laya_unavailable" } });
  });
});

// ═════════════════════════════════════════ the stub is gone ══════════════════════════════════════
describe("the Oct 3 stub's behaviour cannot come back", () => {
  it("laya-engine has no simulated or hard-coded decisions", () => {
    const code = (p: string) => read(p).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    const src = code("supabase/functions/laya-engine/index.ts") + code("supabase/functions/_shared/laya-engine-core.ts");
    expect(src).not.toMatch(/simulate the Laya response|"compliance_verified"|"price_audit"|"triage_result"|answers: \{\}/);
    expect(src).toContain("handleLayaEngine");
  });
  it("family-portal-chat no longer calls laya-engine inline (no wait, no raw service key, no 'urgent' status)", () => {
    const src = read("supabase/functions/family-portal-chat/index.ts");
    expect(src).not.toMatch(/functions\/v1\/laya-engine|status: "urgent"/);
  });
  it("laya-engine and laya-status are pinned verify_jwt = true", () => {
    const toml = read("supabase/config.toml");
    expect(toml).toMatch(/\[functions\.laya-engine\]\s*\n\s*verify_jwt = true/);
    expect(toml).toMatch(/\[functions\.laya-status\]\s*\n\s*verify_jwt = true/);
  });
  it("the regression suite is registered in CI", () => {
    expect(read(".github/workflows/db-regression.yml")).toContain("laya_decisions_regression.sql");
  });
});

// ═════════════════════════════════════════ hosting kit ═══════════════════════════════════════════
describe("laya-server hosting kit stays pinned and consistent", () => {
  it("one laya version everywhere, pinned by sha256, no vendored Laya source", () => {
    const pin = read("laya-server/laya-pin.txt");
    const m = pin.match(/^laya==(\d+\.\d+\.\d+) --hash=sha256:([0-9a-f]{64})$/m);
    expect(m).not.toBeNull();
    const v = m![1];
    expect(read("laya-server/protectorcare_laya.py")).toContain(`LAYA_VERSION = "${v}"`);
    expect(read("laya-server/Dockerfile")).toContain(`laya-${v}.dist-info/licenses/LICENSE`);
    expect(read("laya-server/Dockerfile")).toMatch(/--require-hashes -r \/tmp\/laya-pin\.txt/);
    expect(fs.existsSync(path.join(root, "laya"))).toBe(false);
    expect(fs.existsSync(path.join(root, "laya-server/laya"))).toBe(false);
  });
  it("weights are fetched at a full commit SHA and the runtime is offline", () => {
    expect(read("laya-server/Dockerfile")).toMatch(/ARG LAYA_WEIGHTS_REVISION=[0-9a-f]{40}\n/);
    expect(read("laya-server/Dockerfile")).toMatch(/HF_HUB_OFFLINE=1/);
    expect(read("laya-server/fetch_weights.py")).toMatch(/len\(revision\) != 40/);
  });
  it("the launcher keys every route but /livez, refuses auto-routing, and serves only checkpoints the client may ask for", () => {
    const py = read("laya-server/protectorcare_laya.py");
    expect(py).toMatch(/if api_key and request\.url\.path != "\/livez":/);
    expect(py).toMatch(/does not auto-route/);
    expect(py).toMatch(/ALLOWED_MODELS = \("multilingual", "english"\)/);
    const cfg = readLayaConfig((k) => ({ LAYA_URL: "http://localhost:8000", LAYA_MODEL: "typed-decisions" } as Record<string, string>)[k]);
    expect(cfg.ok).toBe(false);
  });
  it("by default the image serves the checkpoint the client asks for by default (english)", () => {
    const cfg = readLayaConfig((k) => ({ LAYA_URL: "http://localhost:8000" } as Record<string, string>)[k]);
    expect(cfg).toMatchObject({ ok: true, config: { model: "english" } });
    const args = [...read("laya-server/Dockerfile").matchAll(/^ARG LAYA_SERVED_MODELS=(\w+)/gm)].map((m) => m[1]);
    expect(args).toEqual(["english", "english"]); // build stage and runtime stage
    expect(read("laya-server/fetch_weights.py")).toContain('os.environ.get("LAYA_SERVED_MODELS", "english")');
    expect(read("laya-server/protectorcare_laya.py")).toContain('os.environ.get("LAYA_SERVED_MODELS", "english")');
  });
  it("fly.toml runs in Sydney with a warm machine", () => {
    const fly = read("laya-server/fly.toml");
    expect(fly).toMatch(/primary_region = "syd"/);
    expect(fly).toMatch(/min_machines_running = 1/);
  });
});

vi.setConfig({ testTimeout: 20_000 });
