// The help assistant's three ai-assistant modes, kept out of index.ts so vitest can run them against a fake
// service-role client (src/test/help-edge-modes.test.ts). No Deno APIs beyond Deno.env (read inside the
// shared AI modules), no URL imports.
//
//   help_answer  written answers from the captured screen library — every help persona (owner decision
//                2026-10-28: not gated on the AI module). 200 body: { answer, verdict, structured_answer }
//                — the model returns structure only and the server writes the sentences (help-answer-ai.ts)
//   help_guide   the guide picker — organisation staff whose organisation has the AI Assistant module on
//   help_status  what the two would run on right now, for Settings (no secrets)
//
// Errors — the contract with the browser (src/components/help/**): JSON { error: <code>, detail?,
// retry_after_seconds? } with exactly these codes:
//   ai_not_configured     no AI provider/key the call could run on (or the provider rejected the platform key)
//   ai_module_off         the organisation's AI Assistant module is off (guide picker only)
//   rate_limited          too many questions too quickly (per person for help_answer, per organisation
//                         for help_guide, or the provider throttling); retry_after_seconds when known
//   usage_limit           the ORGANISATION's monthly AI allowance is used up (check_billing_limit) — only
//                         that; retry_after_seconds = until the allowance resets
//   tenant_ai_unavailable the organisation's OWN AI connection can't be used (its key can't be read, or the
//                         provider refused it or has no credit) — never retried on ProtectorCare's key
//   platform_ai_unavailable  ProtectorCare's OWN AI provider refused the call in a way asking again can't
//                         fix: its account has no credit (HTTP 402), or it rejects what we send (400 / 404 /
//                         422: a model it doesn't offer, a bad request). Not the organisation's allowance.
//   ai_timeout            the AI didn't answer within HELP_AI_TIMEOUT_MS
//   ai_provider_error     a real transient failure (the provider errored, or one of our own checks
//                         couldn't run) — the only one where trying again later can help
//   persona_required      help_answer from an account with no help persona (no organisation role, worker
//                         record, provider login or membership of an APPROVED plan-management /
//                         support-coordination firm)
//   screens_not_captured  help_answer: none of the requested screens is in the captured screen library
//                         (screen-allowlist.ts — empty until the screens are captured, so today every
//                         help_answer gets this)
//   forbidden             read-only (auditor) access, or a mode this account can't use
// A malformed request body is 400 { error: "invalid_help_request" } (a client bug, not an AI outcome).
// index.ts sends every reply through serveHelpMode (below), so status and body reach the browser unchanged.

import { chatFor, platformAnthropic, resolveTenantAi, tenantAiFailureIsLasting } from "../_shared/tenant-ai.ts";
import { platformChatTarget, tenantChatModel } from "../_shared/ai.ts";
import { fetchHelpAnswerRejections } from "../_shared/ai-learning.ts";
import { redactPii } from "../_shared/pii-redact.ts";
import { HELP_SCREEN_ALLOWLIST, allowedScreens, type HelpScreenAllowlist } from "./screen-allowlist.ts";
import {
  HELP_AI_MAX_TOKENS, HELP_AI_MODEL, buildHelpAiMessages, parseHelpAiReply, redactForAi, sanitiseCatalogue,
} from "../_shared/help-guide-ai.ts";
import {
  HELP_ANSWER_MAX_TOKENS, buildHelpAnswerMessages, helpAnswerReplyBody, helpFeedbackSignal, redactHelpQuestion,
  sanitiseHelpHistory, sanitiseScreenContext,
} from "../_shared/help-answer-ai.ts";

export const HELP_MODES = ["help_answer", "help_guide", "help_status"] as const;
export type HelpMode = typeof HELP_MODES[number];
export const isHelpMode = (m: unknown): m is HelpMode => (HELP_MODES as readonly unknown[]).includes(m);

/** Every help LLM call is abandoned after this long (AI-9), and the person is told so (ai_timeout). */
export const HELP_AI_TIMEOUT_MS = 25_000;

/** help_answer: per person. */
export const HELP_ANSWER_RATE = { max: 20, windowSeconds: 300 };
/** help_guide: per organisation — the same counter the generic ai-assistant modes use. */
export const HELP_GUIDE_RATE = { key: "ai-assistant", max: 30, windowSeconds: 60 };

/** Every error code a help mode can send (the browser's list is src/lib/help/ai-errors.ts HELP_AI_ERROR_CODES). */
export const HELP_ERROR_CODES = [
  "ai_not_configured", "ai_module_off", "rate_limited", "usage_limit", "tenant_ai_unavailable",
  "ai_timeout", "ai_provider_error", "persona_required", "forbidden",
  "platform_ai_unavailable", "screens_not_captured",
] as const;
export type HelpErrorCode = typeof HELP_ERROR_CODES[number];

export type HelpStatus = {
  configured: boolean;
  provider: "anthropic" | "ollama" | "tenant" | null;
  model: string | null;
  written_answers_available: boolean;
  guide_picker_available: boolean;
  reason: string | null;
};

export type HelpReply = { status: number; body: Record<string, unknown> };
/** The request body as parsed JSON; every field is checked before use. */
type HelpBody = Record<string, unknown>;

export type HelpDeps = {
  /** A SERVICE-ROLE client: get_ai_connection_secret, the rate-limit RPCs and the role lookups need it. */
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a supabase-js client; results are checked field by field
  admin: any;
  userId: string;
  tenantId: string | null;
  /** Injectable for tests; defaults to the real chatFor. */
  chat?: typeof chatFor;
  now?: () => Date;
  /** Injectable for tests; defaults to the generated copy of screens.json (screen-allowlist.ts). */
  screenLibrary?: HelpScreenAllowlist;
};

export function helpError(status: number, error: HelpErrorCode, detail?: string, retryAfterSeconds?: number): HelpReply {
  const body: Record<string, unknown> = { error };
  if (detail) body.detail = detail;
  if (typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    body.retry_after_seconds = Math.ceil(retryAfterSeconds);
  }
  return { status, body };
}

const ok = (body: Record<string, unknown>): HelpReply => ({ status: 200, body });
const invalid = (): HelpReply => ({ status: 400, body: { error: "invalid_help_request" } });
/** One of OUR checks couldn't run — transient, so the honest code is the "try again later" one. */
const checkFailed = (what: string) => helpError(503, "ai_provider_error", `Couldn't ${what} just now.`);

const MANAGER_ROLES = ["platform_admin", "company_admin", "manager"];
const STAFF_ROLES = [...MANAGER_ROLES, "employee", "viewer"];
const HELP_ENTITY_TYPES: Record<string, string> = { plan_management: "plan_manager", support_coordination: "support_coordinator" };

type Caller = { roles: string[]; auditor: boolean; staff: boolean };

async function callerOf(deps: HelpDeps): Promise<Caller | HelpReply> {
  const { data, error } = await deps.admin.from("user_roles").select("role").eq("user_id", deps.userId);
  if (error) return checkFailed("check your access");
  const roles = (Array.isArray(data) ? data : []).map((r: { role?: unknown } | null) => String(r?.role ?? ""));
  return {
    roles,
    auditor: roles.includes("auditor"),
    staff: !!deps.tenantId && roles.some((r) => STAFF_ROLES.includes(r)),
  };
}

const isReply = (x: unknown): x is HelpReply =>
  !!x && typeof x === "object" && "status" in (x as object) && "body" in (x as object);

/**
 * The help persona the SERVER can verify for this account — the same people the browser offers the
 * assistant to (src/lib/help/personas.ts): organisation staff, workers, provider-portal logins, and
 * members of a plan-management or support-coordination firm. Family and participant portal logins, and
 * accounts that never joined anything, have none. null = no persona.
 */
export async function helpPersonaOf(deps: HelpDeps, roles: string[]): Promise<string | null | HelpReply> {
  if (deps.tenantId && roles.some((r) => MANAGER_ROLES.includes(r))) return "staff_admin";
  if (deps.tenantId && roles.some((r) => r === "employee" || r === "viewer")) return "staff_employee";
  if (roles.includes("provider")) return "provider";
  const emp = await deps.admin.from("employees").select("id")
    .eq("user_id", deps.userId).is("deleted_at", null).not("is_active", "is", false).limit(1).maybeSingle();
  if (emp.error) return checkFailed("check your access");
  if (emp.data) return "worker";
  // Only a firm ProtectorCare has approved (status 'active', the same test index.ts's G9 gate uses): the
  // public register-business-entity form creates an 'invited' firm with an active owner membership, so
  // counting that would hand any self-registered account the platform's AI (RA-1). Filtered in the
  // query and checked again on the row.
  const ent = await deps.admin.from("business_entity_members").select("entity_id, business_entities!inner(entity_type, status)")
    .eq("user_id", deps.userId).eq("active", true)
    .in("business_entities.entity_type", Object.keys(HELP_ENTITY_TYPES))
    .eq("business_entities.status", "active").limit(1);
  if (ent.error) return checkFailed("check your access");
  const row = (Array.isArray(ent.data) ? ent.data : []).find((r: { business_entities?: { status?: unknown } } | null) =>
    r?.business_entities?.status === "active");
  const type = String(row?.business_entities?.entity_type ?? "");
  return Object.prototype.hasOwnProperty.call(HELP_ENTITY_TYPES, type) ? HELP_ENTITY_TYPES[type] : null;
}

/** Seconds until the start of next month (UTC) — when check_billing_limit starts a new allowance. */
export function secondsToNextMonth(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/** A Retry-After header (seconds or an HTTP date) as seconds, or undefined. */
export function parseRetryAfter(v: string | null | undefined, now: Date): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  const at = Date.parse(v);
  return Number.isFinite(at) && at > now.getTime() ? (at - now.getTime()) / 1000 : undefined;
}

/**
 * A failed chatFor result as the contract's error. Reads the adapter's code (ai.ts AiAdapterErrorCode)
 * first, then the provider's HTTP status. `tenant` = the call ran on the organisation's own connection.
 */
export async function helpErrorFromAi(res: Response, opts: { tenant: boolean; now: Date }): Promise<HelpReply> {
  const text = await res.text().catch(() => "");
  let code: string | undefined;
  let message = "";
  try {
    const j = JSON.parse(text);
    code = typeof j?.error?.code === "string" ? j.error.code : undefined;
    message = typeof j?.error?.message === "string" ? j.error.message : "";
  } catch { /* a provider's own non-JSON body */ }
  const retryAfter = parseRetryAfter(res.headers.get("retry-after"), opts.now);

  if (code === "ai_not_configured") return helpError(503, "ai_not_configured", "AI answers aren't set up on ProtectorCare yet.");
  if (code === "tenant_ai_unavailable") {
    return helpError(503, "tenant_ai_unavailable", message || "Your organisation's own AI connection can't be used right now.");
  }
  if (code === "ai_timeout") return helpError(504, "ai_timeout", "The AI didn't answer in time.");
  if (res.status === 429) return helpError(429, "rate_limited", "The AI provider is busy with too many requests.", retryAfter);
  if (res.status === 402) {
    // Out of credit: the organisation's own account, or ProtectorCare's — never the organisation's
    // monthly allowance (that is check_billing_limit's usage_limit), and never fixed by asking again.
    return opts.tenant
      ? helpError(503, "tenant_ai_unavailable", "Your organisation's own AI account has no credit left. An admin can check it under Settings → AI connection.")
      : helpError(503, "platform_ai_unavailable", "ProtectorCare's AI provider account has no credit left, so AI answers aren't working until ProtectorCare tops it up.");
  }
  const refused = res.status === 400 || res.status === 404 || res.status === 422;
  if (opts.tenant && (refused || res.status === 401 || res.status === 403)) {
    return helpError(503, "tenant_ai_unavailable",
      `Your organisation's own AI connection refused the request (HTTP ${res.status}). An admin can check it under Settings → AI connection.`);
  }
  if (!opts.tenant && (res.status === 401 || res.status === 403)) {
    return helpError(503, "ai_not_configured", "ProtectorCare's AI key was refused by the provider, so AI answers aren't working until it is replaced.");
  }
  if (refused) {
    // A model the provider doesn't offer, or a request it won't take: a setup problem on our side that
    // fails the same way every time (UX-R2), not a passing outage.
    return helpError(503, "platform_ai_unavailable",
      `ProtectorCare's AI provider refused the request (HTTP ${res.status}), so AI answers aren't working until ProtectorCare fixes its AI setup.`);
  }
  return helpError(503, "ai_provider_error", "The AI service had a problem answering.", retryAfter);
}

/** Seconds until the oldest help_answer request in the window drops out (check_rate_limit_window is sliding). */
async function helpAnswerRetryAfter(deps: HelpDeps, now: Date): Promise<number> {
  const windowStart = new Date(now.getTime() - HELP_ANSWER_RATE.windowSeconds * 1000).toISOString();
  try {
    const { data, error } = await deps.admin.from("rate_limit_log").select("hit_at")
      .eq("identifier", deps.userId).eq("endpoint", "help-answer").gt("hit_at", windowStart)
      .order("hit_at", { ascending: true }).limit(1).maybeSingle();
    const oldest = !error && data?.hit_at ? Date.parse(String(data.hit_at)) : NaN;
    if (Number.isFinite(oldest)) {
      const s = (oldest + HELP_ANSWER_RATE.windowSeconds * 1000 - now.getTime()) / 1000;
      return Math.min(HELP_ANSWER_RATE.windowSeconds, Math.max(1, s));
    }
  } catch { /* fall through to the window, an upper bound */ }
  return HELP_ANSWER_RATE.windowSeconds;
}

function logAiFailure(mode: HelpMode, res: Response, reply: HelpReply) {
  // Status and code only: provider error bodies can echo request content.
  console.error(JSON.stringify({ level: "error", fn: "ai-assistant", mode, provider_status: res.status, code: reply.body.error }));
}

/** Does the call for this tenant run on its own connection? (Only used to word an error.) */
async function ranOnTenant(deps: HelpDeps): Promise<boolean> {
  if (!deps.tenantId) return false;
  // resolveTenantAi was just called by chatFor and recorded anything worth recording; this read only
  // decides wording, so a failure here is not an error.
  try {
    // Same test as resolveTenantAi: an active row with a key or an endpoint (a keyless row runs on ours).
    const { data, error } = await deps.admin.from("tenant_ai_connections").select("is_active")
      .eq("tenant_id", deps.tenantId).or("api_key_enc.not.is.null,endpoint_url.not.is.null").maybeSingle();
    return !error && data?.is_active === true;
  } catch {
    return false;
  }
}

async function helpAnswer(body: HelpBody, deps: HelpDeps, now: Date): Promise<HelpReply> {
  const caller = await callerOf(deps);
  if (isReply(caller)) return caller;
  if (caller.auditor) return helpError(403, "forbidden", "AI answers aren't available on read-only access.");
  const persona = await helpPersonaOf(deps, caller.roles);
  if (isReply(persona)) return persona;
  if (!persona) {
    return helpError(403, "persona_required", "Written answers are for people who work in ProtectorCare — join or finish setting up your organisation first.");
  }

  // Only screens, titles, routes and labels from the captured library reach the model and the gate
  // (RA-2). Checked before the rate limit: nothing is sent, so nothing is counted.
  const library = deps.screenLibrary ?? HELP_SCREEN_ALLOWLIST;
  if (library.screens.length === 0) {
    return helpError(422, "screens_not_captured", "Written answers come from captured screenshots of this app, and none have been captured yet.");
  }
  const sent = sanitiseScreenContext(body?.screens);
  const question = typeof body?.question === "string" ? redactHelpQuestion(body.question) : "";
  if (!sent || question.length < 2) return invalid();
  const screens = allowedScreens(sent, library);
  if (screens.length === 0) {
    return helpError(422, "screens_not_captured", "None of these screens are in the captured screen library, so there is nothing to write an answer from.");
  }

  const { data: allowed, error: rlErr } = await deps.admin.rpc("check_rate_limit_window", {
    p_identifier: deps.userId, p_endpoint: "help-answer", p_max: HELP_ANSWER_RATE.max, p_window_seconds: HELP_ANSWER_RATE.windowSeconds,
  });
  if (rlErr) return checkFailed("check the request limit");
  if (allowed !== true) {
    return helpError(429, "rate_limited", "You've asked a lot of questions in a few minutes.", await helpAnswerRetryAfter(deps, now));
  }

  // The learning signal is built HERE from structured counts; any `hint` in the request body is ignored.
  const feedback = helpFeedbackSignal(await fetchHelpAnswerRejections(deps.admin, deps.tenantId), screens);
  const chat = deps.chat ?? chatFor;
  const res = await chat(deps.admin, deps.tenantId, {
    model: HELP_AI_MODEL,
    max_tokens: HELP_ANSWER_MAX_TOKENS,
    response_format: { type: "json_object" },
    messages: buildHelpAnswerMessages(question, screens, sanitiseHelpHistory(body?.history), feedback),
    stream: false,
  }, { platformProvider: platformAnthropic() ? "anthropic" : undefined, timeoutMs: HELP_AI_TIMEOUT_MS });
  if (!res.ok) {
    const reply = await helpErrorFromAi(res, { tenant: await ranOnTenant(deps), now });
    logAiFailure("help_answer", res, reply);
    return reply;
  }
  const out = await res.json();
  // The model replies with structure only ({screen_id, steps: [{label, action}]}), checked strictly against
  // the allowlisted screens (help-answer-ai.ts helpAnswerReplyBody); anything else refuses the whole answer.
  // `answer` carries fixed-template sentences for pages older than written-answer.ts. The browser checks structured_answer again against its own library
  // and writes the sentences itself (src/lib/help/written-answer.ts readHelpAnswerReply).
  const { body: answerBody, refusal } = helpAnswerReplyBody(out?.choices?.[0]?.message?.content, screens);
  // The refusal reason only — never the model's text, which a steered reply could fill with anything.
  if (refusal) console.warn(JSON.stringify({ level: "warn", fn: "ai-assistant", mode: "help_answer", unverified: refusal }));
  return ok(answerBody);
}

async function helpGuide(body: HelpBody, deps: HelpDeps, now: Date): Promise<HelpReply> {
  if (!deps.tenantId) return helpError(403, "forbidden", "The guide picker is for organisation staff.");
  const caller = await callerOf(deps);
  if (isReply(caller)) return caller;
  if (caller.auditor) return helpError(403, "forbidden", "AI answers aren't available on read-only access.");
  const { data: aiModule, error: modErr } = await deps.admin
    .from("tenant_modules").select("is_enabled").eq("tenant_id", deps.tenantId).eq("module_id", "ai").maybeSingle();
  if (modErr) return checkFailed("check whether AI is switched on for your organisation");
  if (!aiModule?.is_enabled) return helpError(403, "ai_module_off", "AI answers are switched off for your organisation (the AI Assistant module).");

  const catalogue = sanitiseCatalogue(body?.catalogue);
  const question = typeof body?.question === "string" ? redactForAi(body.question) : "";
  if (!catalogue || question.length < 2) return invalid();

  const { data: billing, error: billingErr } = await deps.admin.rpc("check_billing_limit", { _tenant_id: deps.tenantId });
  if (billingErr) return checkFailed("check your organisation's AI allowance");
  if (!billing?.allowed) {
    return helpError(429, "usage_limit", "Your organisation's monthly AI allowance is used up.", secondsToNextMonth(now));
  }
  const { data: rate, error: rateErr } = await deps.admin.rpc("atomic_rate_check", {
    _key: HELP_GUIDE_RATE.key, _tenant_id: deps.tenantId, _window_seconds: HELP_GUIDE_RATE.windowSeconds, _max_count: HELP_GUIDE_RATE.max,
  });
  if (rateErr) return checkFailed("check the request limit");
  if (!rate?.allowed) return helpError(429, "rate_limited", "Your organisation is asking the AI a lot right now.", HELP_GUIDE_RATE.windowSeconds);

  // The tenant's own AI connection (if any) is used as-is; otherwise ProtectorCare's Anthropic key runs
  // Claude Haiku 4.5 (falling back to the platform's default provider only when no Anthropic key is set).
  const chat = deps.chat ?? chatFor;
  const res = await chat(deps.admin, deps.tenantId, {
    model: HELP_AI_MODEL,
    max_tokens: HELP_AI_MAX_TOKENS,
    response_format: { type: "json_object" },
    messages: buildHelpAiMessages(question, catalogue),
    stream: false,
  }, { platformProvider: platformAnthropic() ? "anthropic" : undefined, timeoutMs: HELP_AI_TIMEOUT_MS });
  if (!res.ok) {
    const reply = await helpErrorFromAi(res, { tenant: await ranOnTenant(deps), now });
    logAiFailure("help_guide", res, reply);
    return reply;
  }
  const out = await res.json();
  return ok({ guide_ids: parseHelpAiReply(out?.choices?.[0]?.message?.content, catalogue) });
}

/**
 * What help_answer and help_guide would run on for this caller right now, decided by the same functions the
 * calls use: resolveTenantAi (the organisation's own connection first), then platformChatTarget with the
 * same forced provider. Nothing secret is returned. written_answers_available means the SERVER's access and
 * AI checks for help_answer pass for this caller; whether screens are captured is screens.json, which the
 * server's allowlist is pinned equal to, so the browser's own screens check is the same answer.
 *
 * An organisation connection whose last recorded call failed in a way that lasts (tenant_ai_connections
 * .last_error, written by every real call — chatFor / visionRead / resolveTenantAi — and read by
 * tenantAiFailureIsLasting: an auth / permission refusal or a setup problem) is reported as reason
 * tenant_ai_unavailable with nothing available (UX-R4): configured stays true (it is set up, and the next
 * real call still tries it — a success clears last_error), but Settings must not say "AI in use" for a key
 * the provider is refusing. A passing failure (429, 5xx, 529, a timeout, the provider unreachable) is
 * ignored (N1): the help panel only asks the guide picker when this says it is available, so treating one
 * busy moment as an outage would keep the picker off for every staff member until some other AI call
 * happened to succeed.
 */
async function helpStatus(deps: HelpDeps): Promise<HelpReply> {
  const caller = await callerOf(deps);
  if (isReply(caller)) return caller;
  if (!deps.tenantId || !(caller.staff || caller.auditor)) return helpError(403, "forbidden", "Help assistant status is for organisation staff.");

  let configured: boolean;
  let provider: HelpStatus["provider"];
  let model: string | null;
  let reason: string | null = null;
  let tenantFailing = false;
  const conn = await resolveTenantAi(deps.admin, deps.tenantId);
  if (conn?.unreadable) {
    configured = false; provider = "tenant"; model = null; reason = "tenant_ai_unavailable";
  } else if (conn) {
    configured = true; provider = "tenant"; model = tenantChatModel(conn, HELP_AI_MODEL);
    const { data: health, error: healthErr } = await deps.admin
      .from("tenant_ai_connections").select("last_error").eq("tenant_id", deps.tenantId).maybeSingle();
    if (healthErr) return checkFailed("check your organisation's AI connection");
    tenantFailing = tenantAiFailureIsLasting(health?.last_error);
    if (tenantFailing) reason = "tenant_ai_unavailable";
  } else {
    const t = platformChatTarget(HELP_AI_MODEL, platformAnthropic() ? "anthropic" : undefined);
    configured = t.configured;
    provider = t.configured ? t.provider : null;
    model = t.configured ? t.model : null;
    if (!t.configured) reason = "ai_not_configured";
  }

  const readOnly = caller.auditor;
  const usable = configured && !tenantFailing;
  const { data: aiModule, error: modErr } = await deps.admin
    .from("tenant_modules").select("is_enabled").eq("tenant_id", deps.tenantId).eq("module_id", "ai").maybeSingle();
  if (modErr) return checkFailed("check whether AI is switched on for your organisation");
  const moduleOn = aiModule?.is_enabled === true;
  let allowanceLeft = true;
  if (usable && !readOnly && moduleOn) {
    const { data: billing, error: billingErr } = await deps.admin.rpc("check_billing_limit", { _tenant_id: deps.tenantId });
    if (billingErr) return checkFailed("check your organisation's AI allowance");
    allowanceLeft = billing?.allowed === true;
  }

  if (!reason && readOnly) reason = "forbidden";
  if (!reason && !moduleOn) reason = "ai_module_off";
  if (!reason && !allowanceLeft) reason = "usage_limit";
  const status: HelpStatus = {
    configured,
    provider,
    model,
    written_answers_available: usable && !readOnly,
    guide_picker_available: usable && !readOnly && moduleOn && allowanceLeft,
    reason,
  };
  return ok(status);
}

/** Run one help mode. Never throws: an unexpected failure is ai_provider_error, never a raw exception message. */
export async function handleHelpMode(mode: HelpMode, body: unknown, deps: HelpDeps): Promise<HelpReply> {
  const now = (deps.now ?? (() => new Date()))();
  const b: HelpBody = body && typeof body === "object" ? (body as HelpBody) : {};
  try {
    if (mode === "help_answer") return await helpAnswer(b, deps, now);
    if (mode === "help_guide") return await helpGuide(b, deps, now);
    return await helpStatus(deps);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", fn: "ai-assistant", mode, msg: redactPii(String((e as Error)?.message ?? e)).slice(0, 200) }));
    return helpError(503, "ai_provider_error", "Something went wrong answering that.");
  }
}

/** A help reply as the HTTP response the browser gets: the same status, the body as JSON, CORS headers. */
export function helpHttpResponse(reply: HelpReply, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(reply.body), {
    status: reply.status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

/**
 * index.ts's whole help branch (C-2), here so it is tested: `tenantLookupError` is get_user_tenant_id's
 * error — then the mode can't know whose organisation it is, which is a transient 503 ai_provider_error, not
 * a refusal — and otherwise `run` (handleHelpMode) decides. Status and body go out unchanged.
 */
export async function serveHelpMode(
  tenantLookupError: unknown, run: () => Promise<HelpReply>, cors: Record<string, string>,
): Promise<Response> {
  const reply = tenantLookupError
    ? helpError(503, "ai_provider_error", "Couldn't check your organisation just now.")
    : await run();
  return helpHttpResponse(reply, cors);
}
