// laya-engine's request handling, kept free of Deno globals and npm imports so vitest runs it against a
// stub Laya server and a fake database (src/test/laya-integration.test.ts). The edge function
// (supabase/functions/laya-engine/index.ts) only wires Deno.env, the service client and the auth check.
//
// Two ways in, both service-role only:
//   { decision_id }                    JOB. Posted by public.laya_enqueue (pg_net) after a source row is
//                                      written (family chat message, helpdesk request, shift / progress
//                                      note, feedback, uploaded document). The pending laya_decisions row
//                                      already exists; this loads the text server-side
//                                      (public.laya_job_input), asks Laya, and records the outcome —
//                                      a decision OR an error — with public.laya_complete_decision.
//   { mode: "decide", tenant_id,       AGENT. agent-trigger's fast path for a 'laya' agent. Loads the
//     event_type, payload }            event's source text (public.laya_agent_input), asks Laya and
//                                      returns {decisions} for agent-trigger to file as PENDING approvals.
//                                      Nothing is recorded here.
//
// Every failure is an error response with a code (laya_not_configured 503, laya_unavailable 502,
// laya_invalid_response 502, laya_rejected_request 502). There is no fallback decision anywhere.

import {
  callLaya, checkLayaHealth, exceedsModelBudget, effectiveThresholds, isLayaFeature, isLayaSchemaName,
  LAYA_PROBE_QUESTIONS, LAYA_PROBE_STATE, LAYA_SCHEMAS, layaAgentDecisions, mapDecision, minimiseForLaya,
  readLayaConfig, type LayaConfig, type LayaContext, type LayaHealth, type LayaSchemaName,
} from "./laya.ts";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LayaDb {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
}
export type LayaLog = (level: "info" | "warn" | "error", msg: string, ctx?: Record<string, unknown>) => void;
export interface LayaEngineDeps {
  db: LayaDb;
  env: (k: string) => string | undefined;
  isServiceRole: (req: Request) => boolean;
  fetchImpl?: FetchLike;
  log?: LayaLog;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const noLog: LayaLog = () => {};

export interface EngineResult { status: number; body: Record<string, unknown> }

function contextOf(raw: unknown): LayaContext {
  const c = isObj(raw) ? raw : {};
  const ctx: LayaContext = {};
  if ("current_priority" in c) ctx.current_priority = c.current_priority == null ? null : String(c.current_priority);
  if ("current_category" in c) ctx.current_category = c.current_category == null ? null : String(c.current_category);
  if ("filed_document_type" in c) ctx.filed_document_type = c.filed_document_type == null ? null : String(c.filed_document_type);
  if ("already_reported" in c) ctx.already_reported = c.already_reported === true;
  return ctx;
}
const namesOf = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim().length > 1).slice(0, 20) : [];

/** Record the outcome on the pending decision. Returns an error result when the write itself fails —
 *  the caller must not report success for a decision nobody can see. */
async function complete(db: LayaDb, decisionId: string, result: Record<string, unknown>, log: LayaLog): Promise<EngineResult | null> {
  const { error } = await db.rpc("laya_complete_decision", { _decision_id: decisionId, _result: result });
  if (error) {
    log("error", "laya_complete_failed", { decision_id: decisionId, message: error.message });
    return { status: 500, body: { error: "record_failed", detail: "the decision could not be recorded" } };
  }
  return null;
}

export async function runLayaJob(decisionId: string, deps: LayaEngineDeps): Promise<EngineResult> {
  const log = deps.log ?? noLog;
  const { data, error } = await deps.db.rpc("laya_job_input", { _decision_id: decisionId });
  if (error) {
    log("error", "laya_job_unreadable", { decision_id: decisionId, message: error.message });
    return { status: 500, body: { error: "job_unreadable" } };
  }
  if (!isObj(data)) return { status: 404, body: { error: "decision_not_found" } };
  if (data.status !== "pending") return { status: 200, body: { skipped: true, reason: "already_processed", decision_id: decisionId } };

  const fail = async (code: string, detail: string, status: number, extra: Record<string, unknown> = {}) => {
    const rec = await complete(deps.db, decisionId, { status: "error", error_code: code, error_detail: detail.slice(0, 300), ...extra }, log);
    return rec ?? { status, body: { error: code, detail, decision_id: decisionId } };
  };

  if (data.active !== true) {
    // The tenant switched Laya (or this feature, or the AI module) off after the row was queued:
    // nothing is sent. Recorded as an error so the row never sits "pending".
    return await fail("laya_disabled", String(data.inactive_reason ?? "Laya is switched off for this organisation"), 200);
  }
  const schema = data.schema;
  if (!isLayaSchemaName(schema) || !isLayaFeature(data.feature)) return await fail("bad_job", "unknown schema or feature", 500);

  const cfg = readLayaConfig(deps.env);
  if (cfg.ok === false) return await fail(cfg.code, cfg.detail, 503);

  const min = minimiseForLaya(typeof data.state === "string" ? data.state : "", namesOf(data.names));
  if (min.text.length < 3) return await fail("no_text", "the record has no text to assess", 200);

  const questions = LAYA_SCHEMAS[schema];
  const res = await callLaya(cfg.config, min.text, questions, deps.fetchImpl);
  if (res.ok === false) {
    log("warn", "laya_call_failed", { decision_id: decisionId, code: res.code, upstream_status: res.upstream_status ?? null });
    return await fail(res.code, res.detail, res.status, { latency_ms: null, model: cfg.config.model });
  }

  let mapped;
  try {
    mapped = mapDecision(schema, res.answers, contextOf(data.context), effectiveThresholds(data.thresholds));
  } catch (e) {
    return await fail("laya_invalid_response", (e as Error).message, 502);
  }
  const rec = await complete(deps.db, decisionId, {
    status: "done",
    answers: res.answers,
    suggestions: mapped.suggestions,
    flags: mapped.flags,
    notes: mapped.notes,
    model: res.model,
    routing: res.routing,
    latency_ms: res.latency_ms,
    inference_ms: res.inference_ms,
    state_chars: min.chars,
    long_text: min.truncated || exceedsModelBudget(min.chars, cfg.config.model),
    redactions: min.redactions,
  }, log);
  if (rec) return rec;
  log("info", "laya_decision_recorded", { decision_id: decisionId, flags: mapped.flags.length, suggestions: mapped.suggestions.length, latency_ms: res.latency_ms });
  return { status: 200, body: { decision_id: decisionId, status: "done", flags: mapped.flags, suggestions: mapped.suggestions, model: res.model } };
}

export async function decideForAgent(body: Record<string, unknown>, deps: LayaEngineDeps): Promise<EngineResult> {
  const log = deps.log ?? noLog;
  const tenantId = typeof body.tenant_id === "string" && UUID_RE.test(body.tenant_id) ? body.tenant_id : null;
  const event = typeof body.event_type === "string" ? body.event_type.slice(0, 80) : null;
  if (!tenantId || !event) return { status: 400, body: { error: "bad_request", detail: "tenant_id and event_type are required" } };
  const { data, error } = await deps.db.rpc("laya_agent_input", {
    _tenant_id: tenantId, _event_name: event, _payload: isObj(body.payload) ? body.payload : {},
  });
  if (error) {
    log("error", "laya_agent_input_failed", { message: error.message });
    return { status: 500, body: { error: "input_unreadable" } };
  }
  if (!isObj(data) || data.active !== true) {
    return { status: 200, body: { decisions: [], skipped: true, reason: isObj(data) ? String(data.reason ?? "laya_disabled") : "laya_disabled" } };
  }
  if (data.no_source === true) return { status: 200, body: { decisions: [], skipped: true, reason: "no_source_text" } };
  const schema = data.schema as LayaSchemaName;
  if (!isLayaSchemaName(schema)) return { status: 200, body: { decisions: [], skipped: true, reason: "no_schema_for_event" } };

  const cfg = readLayaConfig(deps.env);
  if (cfg.ok === false) return { status: 503, body: { error: cfg.code, detail: cfg.detail } };
  const min = minimiseForLaya(typeof data.state === "string" ? data.state : "", namesOf(data.names));
  if (min.text.length < 3) return { status: 200, body: { decisions: [], skipped: true, reason: "no_source_text" } };
  const res = await callLaya(cfg.config, min.text, LAYA_SCHEMAS[schema], deps.fetchImpl);
  if (res.ok === false) return { status: res.status, body: { error: res.code, detail: res.detail } };
  let mapped;
  try {
    mapped = mapDecision(schema, res.answers, contextOf(data.context), effectiveThresholds(data.thresholds));
  } catch (e) {
    return { status: 502, body: { error: "laya_invalid_response", detail: (e as Error).message } };
  }
  const decisions = layaAgentDecisions({
    schema, mapped, answers: res.answers, model: res.model, routing: res.routing,
    entity_type: typeof data.entity_type === "string" ? data.entity_type : null,
    entity_id: typeof data.entity_id === "string" ? data.entity_id : null,
  });
  return { status: 200, body: { decisions, laya: { model: res.model, routing: res.routing, latency_ms: res.latency_ms } } };
}

/** The whole edge function, minus wiring. */
export async function handleLayaEngine(req: Request, deps: LayaEngineDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!deps.isServiceRole(req)) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try { body = await req.json(); } catch { return json({ error: "bad_request", detail: "body must be JSON" }, 400); }
  if (!isObj(body)) return json({ error: "bad_request", detail: "body must be a JSON object" }, 400);
  let r: EngineResult;
  if (typeof body.decision_id === "string") {
    if (!UUID_RE.test(body.decision_id)) return json({ error: "bad_request", detail: "decision_id must be a uuid" }, 400);
    r = await runLayaJob(body.decision_id, deps);
  } else if (body.mode === "decide") {
    r = await decideForAgent(body, deps);
  } else {
    return json({ error: "bad_request", detail: "send { decision_id } or { mode: \"decide\", tenant_id, event_type, payload }" }, 400);
  }
  return json(r.body, r.status);
}

// ─────────────────────────────────────── connection status ───────────────────────────────────────

export interface LayaStatusReport {
  configured: boolean;
  detail: string | null;          // why not configured
  host: string | null;            // hostname only — never the key
  region: string | null;
  model: string | null;
  timeout_ms: number | null;
  health: LayaHealth | null;
  healthy: boolean;               // health answered "ok" AND the configured checkpoint is served
  model_loaded: boolean | null;   // the configured checkpoint is loaded (null when /health did not answer)
  /** Set when the server is up but cannot answer for LAYA_MODEL. The launcher
   *  (laya-server/protectorcare_laya.py) preloads every checkpoint it serves and refuses any other with a
   *  422, so a model missing from /health's `loaded` means every check would fail — never "loads on first
   *  use" (review fix, PR #58). */
  model_problem: string | null;
  probe: null | { ok: true; latency_ms: number; model: string; p_true: number } | { ok: false; code: string; detail: string };
  checked_at: string;
}

/** Settings → Laya decisions. `probe` additionally runs one fixed, person-free question end to end. */
export async function layaConnectionStatus(
  env: (k: string) => string | undefined, opts: { probe: boolean; fetchImpl?: FetchLike; now?: () => Date },
): Promise<LayaStatusReport> {
  const checked_at = (opts.now ?? (() => new Date()))().toISOString();
  const cfg = readLayaConfig(env);
  if (cfg.ok === false) {
    return { configured: false, detail: cfg.detail, host: null, region: null, model: null, timeout_ms: null, health: null, healthy: false, model_loaded: null, model_problem: null, probe: null, checked_at };
  }
  const c: LayaConfig = cfg.config;
  const health = await checkLayaHealth(c, opts.fetchImpl);
  const served: string[] | null = health.ok === true ? health.loaded : null;
  const model_loaded = served ? served.includes(c.model) : null;
  const model_problem = served && !model_loaded
    ? `LAYA_MODEL "${c.model}" is not served by this Laya server (it serves: ${served.join(", ") || "nothing"}). Every check would be refused — set LAYA_MODEL to a served checkpoint, or rebuild the image with LAYA_SERVED_MODELS including it.`
    : null;
  const healthy = health.ok === true && health.status === "ok" && model_loaded === true;
  let probe: LayaStatusReport["probe"] = null;
  if (opts.probe) {
    const r = await callLaya(c, LAYA_PROBE_STATE, LAYA_PROBE_QUESTIONS, opts.fetchImpl);
    probe = r.ok === true
      ? { ok: true, latency_ms: r.latency_ms, model: r.model, p_true: (r.answers.is_test as { p_true: number }).p_true }
      : { ok: false, code: r.code, detail: r.detail };
  }
  return {
    configured: true, detail: null, host: new URL(c.url).host, region: c.region, model: c.model, timeout_ms: c.timeoutMs,
    health, healthy, model_loaded, model_problem, probe, checked_at,
  };
}
