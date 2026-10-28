// Laya decisions — the client for a self-hosted `laya-serve` (Laya 0.3.21 from PyPI, pinned in
// laya-server/laya-pin.txt; Apache-2.0,
// https://github.com/NandhaKishorM/laya) and the mapping from its answers to suggestions and flags.
//
// What Laya is, in one paragraph: a 322M–421M-parameter encoder that answers typed questions about a
// piece of text in one pass — `choice` (pick a label), `score` (an ordered level) and `noul` (yes/no,
// returned as P(yes)). It cannot run inside an edge function (256 MB / 2 s CPU / 20 MB bundle; the
// weights alone are ~1.3 GB), so ProtectorCare calls a `laya-serve` container the operator hosts in
// Australia (docs/laya-hosting.md) at POST {LAYA_URL}/v1/systemone with a bearer key.
//
// RULES this module enforces, all deliberate:
//   1. No simulated output, ever. Not configured → `laya_not_configured`; unreachable, timed out, or an
//      HTTP error → `laya_unavailable`; an answer that doesn't match the questions we asked →
//      `laya_invalid_response`. A caller gets a decision or an error — never a made-up decision.
//   2. Laya only ever ADDS attention. A flag can raise a helpdesk priority suggestion, open a review
//      item or notify a manager; nothing here lowers a priority, closes anything, skips an incident step
//      or marks a document verified. The shipped checkpoints are close to chance on custom decisions
//      zero-shot, over-confident, and fail on negation ("no injuries sustained") — README "Honest
//      limits" — so the only safe use before fine-tuning on our own labels is add-only.
//   3. Thresholds gate on `answer_confidence` (choice), the top-level probability (score) or P(true)
//      (noul) — never on Laya's `confidence` field, which for choice/score is an entropy measure, not a
//      calibrated probability (laya/common.py `confidence_from_probs`).
//   4. Text is minimised before it leaves: emails, phone/ID/account numbers and links are replaced, and
//      the names we know are in the record (participant, worker, family member) become "[name]" in any
//      letter case — except a single first or last name that is also a common English word ("will",
//      "grace", "walker"), which is only taken for the name when it is capitalised.
//      Nothing sent to Laya is stored by ProtectorCare — only the answers.
//   5. Health data must stay in Australia: a non-local LAYA_URL must be https, must have an API key,
//      and the operator must declare the Australian region it runs in (LAYA_HOST_REGION).
//
// Pure module (no Deno globals, no imports) so vitest covers it directly.

// ─────────────────────────────────────────── questions ───────────────────────────────────────────

export type LayaQuestion =
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] }
  // `labels` changes only the option names the model reads (default "false" / "true"); the answer is
  // still P(true). Laya README "Honest limits" (#156): noul can follow those two words instead of the text.
  | { type: "noul"; instructions: string; criteria?: { true?: string; false?: string }; labels?: { true: string; false: string } };

export type LayaSchemaName = "triage" | "compliance" | "finance" | "worker_feedback" | "onboarding_guide";
export type LayaQuestionSet = Record<string, LayaQuestion>;

// The owner's five schemas (commit a9382cc), made answerable. Changes from the stub, and why:
//   triage.department   options are the Helpdesk categories (20260930050000_helpdesk.sql) so a
//                       suggestion can be applied as-is; "sales" is gone (no participant, family or
//                       worker message is a sales lead).
//   triage.urgency      kept as the owner's 3-level score, worded for care. `score` is Laya's weakest
//                       primitive (SST-5 0.372), so flags lean on the top level's probability and on…
//   triage.safety_concern  …a yes/no question, the more reliable primitive.
//   compliance.is_valid REMOVED. Whether a document is valid and unexpired is a date comparison and a
//                       check against the issuing register — never a text classifier's call. Laya only
//                       suggests WHAT a document is; nothing here can mark one verified.
//   compliance.doc_type options are the platform's document codes (src/lib/compliance-docs.ts DOC_CATALOG
//                       + the worker-phone types), including the NDIS Worker Screening Check the stub
//                       left out.
//   finance             the stub asked a text model whether a billed rate differs from the price book —
//                       a numeric comparison the deterministic claiming gates already make
//                       (20260816140000_phase5_claiming_gates.sql). Replaced with what a text model CAN
//                       judge on plan-manager invoice email: payment-detail changes and phishing. NOT
//                       wired yet — pm-invoice-email-inbound does not store email bodies (PR notes).
//   worker_feedback     incident_detected spells out what counts as an incident, and shows the model
//                       the option names "A"/"B" instead of "true"/"false" (Laya #156: noul follows
//                       those words). Measured on laya-server/eval: 3 of 22 incidents flagged with the
//                       default names on multilingual, 10 of 22 with A/B on english, no false alarms
//                       either way. sentiment REMOVED: nothing read it, and it was right on 9 of 15
//                       test texts (it called "Lovely visit today…" negative).
//   onboarding_guide    unchanged; NOT wired — the help assistant picks from ~80 guides, past Laya's
//                       ~20-option budget, and its LLM picker stays.
// Any change to a question here is re-measured with laya-server/eval (README there) before it ships;
// wording effects differ by checkpoint (A/B names helped incident_detected and hurt safety_concern).
export const LAYA_SCHEMAS: Record<LayaSchemaName, LayaQuestionSet> = {
  triage: {
    department: {
      type: "choice",
      instructions: "Which team should handle this message?",
      criteria: {
        care: "the care or support someone receives: support workers, visits not delivered, care plans, health, wellbeing or clinical concerns",
        shift: "rostering: visit or shift times, changing, swapping or cancelling a visit",
        billing: "invoices, statements, payments, refunds, plan funding or prices",
        pay: "a worker's own pay: payslips, timesheets or superannuation",
        leave: "a worker's leave or time off",
        technical: "the app or website not working, error messages, something broken",
        access: "logging in, passwords, accounts or portal access",
        compliance: "documents, screening checks, certificates, policies or a formal complaint",
        general: "anything else or a general question",
      },
    },
    urgency: {
      type: "score",
      instructions: "How soon does this message need a person to respond?",
      criteria: [
        "it can wait: no time pressure",
        "it needs a reply today",
        "urgent: someone's safety, health or care is at risk now or today",
      ],
    },
    safety_concern: {
      type: "noul",
      instructions: "Does this message describe a risk to someone's safety, health or wellbeing?",
      criteria: {
        true: "yes: an injury, fall, abuse, neglect, missed medication, or someone unwell or at risk",
        false: "no: an ordinary request, update or question",
      },
    },
    churn_risk: {
      type: "noul",
      instructions: "Does the writer say they want to stop the service, cancel, or move to another provider?",
    },
  },
  compliance: {
    doc_type: {
      type: "choice",
      instructions: "What kind of document is this?",
      criteria: {
        worker_screening: "NDIS Worker Screening Check clearance",
        police_check: "national police check or police certificate",
        working_with_children: "Working with Children Check, WWCC or blue card",
        first_aid_cpr: "first aid or CPR certificate, e.g. HLTAID011 or HLTAID009",
        manual_handling: "manual handling training certificate",
        cert_iii: "Certificate III qualification, e.g. individual support",
        cert_iv: "Certificate IV qualification, e.g. disability",
        ahpra_registration: "AHPRA registration for a nurse or allied health professional",
        vaccination: "vaccination or immunisation record",
        drivers_licence: "driver's licence",
        car_insurance: "car or motor vehicle insurance",
        vehicle_registration: "vehicle registration (rego)",
        public_liability: "public liability insurance certificate",
        professional_indemnity: "professional indemnity insurance certificate",
        workcover: "WorkCover or workers compensation insurance",
        visa: "visa, passport or work rights evidence",
        employment_contract: "signed employment or contractor agreement",
        other: "anything else",
      },
    },
  },
  finance: {
    payment_details_change: {
      type: "noul",
      instructions: "Does this email ask to change bank account or payment details?",
    },
    phishing: {
      type: "noul",
      instructions: "Does this email look like phishing or a scam: pressure to pay urgently, unexpected links, or someone impersonating a provider?",
    },
    email_type: {
      type: "choice",
      instructions: "What is this email?",
      criteria: {
        invoice: "an invoice for supports delivered",
        statement: "a statement of account",
        remittance: "a remittance advice or payment confirmation",
        credit_note: "a credit note or adjustment",
        query: "a question or follow-up about a payment",
        other: "anything else",
      },
    },
  },
  worker_feedback: {
    incident_detected: {
      type: "noul",
      instructions: "Does this text describe an incident: something that harmed, or could have harmed, a person?",
      criteria: {
        true: "yes: an injury, fall, choking, assault, abuse, neglect, restraint or seclusion, a medication error, a missing person, self-harm, property damage or a near miss",
        false: "no: routine care or an ordinary update, with no harm or risk",
      },
      labels: { true: "A", false: "B" },
    },
  },
  onboarding_guide: {
    task_category: {
      type: "choice",
      instructions: "Which setup task is the user asking about?",
      criteria: {
        staff_creation: "adding staff, creating workers, employee onboarding, team invites",
        client_creation: "adding clients, creating participants, client onboarding",
        security_config: "2fa, two-factor authentication, passwords, security settings",
        billing_setup: "payment methods, invoicing settings, pricing books",
        other: "general questions, navigation, getting started",
      },
    },
    help_type: {
      type: "choice",
      instructions: "What kind of help does the user need?",
      criteria: {
        step_by_step: "how to, instructions, guide, walkthrough",
        explanation: "what is, why do I need, definition",
        troubleshooting: "error, not working, failed, problem",
      },
    },
  },
};

/** The integration points that run Laya, and the schema each asks. Mirrors laya_decisions.feature. */
export type LayaFeature = "family_chat" | "helpdesk" | "care_note" | "feedback" | "document";
export const LAYA_FEATURES: LayaFeature[] = ["family_chat", "helpdesk", "care_note", "feedback", "document"];
export const FEATURE_SCHEMA: Record<LayaFeature, LayaSchemaName> = {
  family_chat: "triage",
  helpdesk: "triage",
  care_note: "worker_feedback",
  feedback: "worker_feedback",
  document: "compliance",
};
/** Schemas that are defined but not reachable from any request path in this release: job mode only asks
 *  the schema of a wired feature (public._laya_feature_schema) and decide mode only the schemas
 *  public.laya_agent_input returns (triage, compliance, worker_feedback). See the comment on LAYA_SCHEMAS. */
export const UNWIRED_SCHEMAS: Partial<Record<LayaSchemaName, string>> = {
  finance: "Plan-manager invoice email bodies are not stored today; wiring needs an owner decision on storing them.",
  onboarding_guide: "The help assistant picks from ~80 guides — past Laya's ~20-option budget — so its LLM picker stays.",
};

export const isLayaSchemaName = (s: unknown): s is LayaSchemaName =>
  typeof s === "string" && Object.prototype.hasOwnProperty.call(LAYA_SCHEMAS, s);
export const isLayaFeature = (s: unknown): s is LayaFeature =>
  typeof s === "string" && (LAYA_FEATURES as string[]).includes(s);

// ─────────────────────────────────────────── configuration ───────────────────────────────────────

export type LayaModel = "english" | "multilingual";
export interface LayaConfig {
  url: string;               // base URL, no trailing slash
  apiKey: string | null;     // null only for a local URL
  model: LayaModel;          // always sent explicitly (an unpinned model field lets the server lazy-load others)
  timeoutMs: number;
  region: string;            // the operator's declaration of where the host runs ("local" for a local URL)
  local: boolean;
}
export type LayaConfigResult = { ok: true; config: LayaConfig } | { ok: false; code: "laya_not_configured"; detail: string };

export const LAYA_DEFAULT_TIMEOUT_MS = 15_000;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"]);

/** Region names accepted for LAYA_HOST_REGION: AWS, Google Cloud, Azure, Fly.io and Oracle Australian
 *  regions, plus "au-onprem" for an operator's own Australian data centre. It is a declaration the
 *  operator makes (and the ISMS supplier register records), not something this code can verify. */
export const AU_REGIONS = [
  "ap-southeast-2", "ap-southeast-4",                       // AWS Sydney, Melbourne
  "australia-southeast1", "australia-southeast2",           // Google Cloud Sydney, Melbourne
  "australiaeast", "australiasoutheast", "australiacentral", "australiacentral2", // Azure
  "syd", "mel",                                             // Fly.io
  "ap-sydney-1", "ap-melbourne-1",                          // Oracle Cloud
  "au-onprem",
];

export function readLayaConfig(env: (k: string) => string | undefined): LayaConfigResult {
  const no = (detail: string): LayaConfigResult => ({ ok: false, code: "laya_not_configured", detail });
  const rawUrl = (env("LAYA_URL") ?? "").trim();
  if (!rawUrl) return no("LAYA_URL is not set — no Laya server is connected.");
  let u: URL;
  try { u = new URL(rawUrl); } catch { return no("LAYA_URL is not a valid URL."); }
  if (u.protocol !== "https:" && u.protocol !== "http:") return no("LAYA_URL must be an http(s) URL.");
  const local = LOCAL_HOSTS.has(u.hostname);
  if (!local && u.protocol !== "https:") return no("LAYA_URL must use https — participant text must not travel unencrypted.");
  const apiKey = (env("LAYA_API_KEY") ?? "").trim() || null;
  if (!local && !apiKey) return no("LAYA_API_KEY is not set — a remote Laya server must require a key.");
  const region = (env("LAYA_HOST_REGION") ?? "").trim().toLowerCase();
  if (!local && !AU_REGIONS.includes(region)) {
    return no(region
      ? `LAYA_HOST_REGION "${region}" is not an Australian region — health information must stay in Australia.`
      : "LAYA_HOST_REGION is not set — declare the Australian region the Laya server runs in (e.g. ap-southeast-2).");
  }
  // english by default: on English care text the multilingual checkpoint put every message at the middle
  // urgency level (Laya #131, a position bias on `score`) and flagged 3 of 22 incidents; english ranks
  // both far better (laya-server/eval). multilingual stays an option for organisations whose people
  // write mostly in other languages, where english is confidently wrong.
  const m = (env("LAYA_MODEL") ?? "english").trim().toLowerCase();
  if (m !== "english" && m !== "multilingual") return no(`LAYA_MODEL "${m}" is not supported — use multilingual or english.`);
  const t = Number(env("LAYA_TIMEOUT_MS") ?? "");
  const timeoutMs = Number.isFinite(t) && t > 0 ? Math.min(60_000, Math.max(1_000, Math.round(t))) : LAYA_DEFAULT_TIMEOUT_MS;
  const base = `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  return { ok: true, config: { url: base, apiKey, model: m, timeoutMs, region: local ? "local" : region, local } };
}

// ─────────────────────────────────────────── errors ──────────────────────────────────────────────

export type LayaErrorCode = "laya_not_configured" | "laya_unavailable" | "laya_invalid_response" | "laya_rejected_request";
/** HTTP status laya-engine answers with for each error. Callers treat every one as "no decision". */
export const LAYA_ERROR_HTTP: Record<LayaErrorCode, number> = {
  laya_not_configured: 503,
  laya_unavailable: 502,
  laya_invalid_response: 502,
  laya_rejected_request: 502,
};
export type LayaFailure = { ok: false; code: LayaErrorCode; status: number; detail: string; upstream_status?: number };
const failure = (code: LayaErrorCode, detail: string, upstream?: number): LayaFailure =>
  ({ ok: false, code, status: LAYA_ERROR_HTTP[code], detail: detail.slice(0, 300), ...(upstream ? { upstream_status: upstream } : {}) });

// ─────────────────────────────────────────── answers ─────────────────────────────────────────────

export type LayaAnswer =
  | { type: "choice"; choice: string; probabilities: Record<string, number>; answer_confidence: number; confidence: number | null }
  | { type: "score"; score: number; probabilities: number[]; answer_confidence: number; confidence: number | null }
  | { type: "noul"; p_true: number; answer_confidence: number; confidence: number | null };
export type LayaAnswers = Record<string, LayaAnswer>;
export interface LayaRouting { model: string | null; repo: string | null; reason: string | null }

export type LayaValidation =
  | { ok: true; answers: LayaAnswers; routing: LayaRouting | null; input_tokens: number | null }
  | { ok: false; detail: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const prob = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, 200) : null);

/** Check a /v1/systemone body against the questions we sent. Every question must be answered with the
 *  type we asked, every probability must be a number in [0, 1], a choice must be one of our labels. */
export function validateLayaResponse(body: unknown, questions: LayaQuestionSet): LayaValidation {
  const bad = (detail: string): LayaValidation => ({ ok: false, detail });
  if (!isObj(body)) return bad("the answer is not a JSON object");
  const raw = body.answers;
  if (!isObj(raw)) return bad("the answer has no 'answers' object");
  const answers: LayaAnswers = {};
  for (const [qid, q] of Object.entries(questions)) {
    const a = raw[qid];
    if (!isObj(a)) return bad(`no answer for '${qid}'`);
    if (a.type !== q.type) return bad(`'${qid}' came back as ${String(a.type)}, expected ${q.type}`);
    const ac = prob(a.answer_confidence);
    if (ac === null) return bad(`'${qid}' has no valid answer_confidence`);
    const conf = a.confidence === undefined ? null : prob(a.confidence);
    if (a.confidence !== undefined && conf === null) return bad(`'${qid}' has an invalid confidence`);
    if (q.type === "choice") {
      const keys = Object.keys(q.criteria);
      if (typeof a.choice !== "string" || !keys.includes(a.choice)) return bad(`'${qid}' chose a label we did not offer`);
      if (!isObj(a.probabilities)) return bad(`'${qid}' has no probabilities`);
      const probs: Record<string, number> = {};
      let sum = 0;
      for (const k of keys) {
        const p = prob((a.probabilities as Record<string, unknown>)[k]);
        if (p === null) return bad(`'${qid}' has no valid probability for '${k}'`);
        probs[k] = p; sum += p;
      }
      if (Math.abs(sum - 1) > 0.02) return bad(`'${qid}' probabilities do not sum to 1`);
      answers[qid] = { type: "choice", choice: a.choice, probabilities: probs, answer_confidence: ac, confidence: conf };
    } else if (q.type === "score") {
      const k = q.criteria.length;
      if (!isObj(a.probabilities)) return bad(`'${qid}' has no probabilities`);
      const probs: number[] = [];
      let sum = 0;
      for (let i = 0; i < k; i++) {
        const p = prob((a.probabilities as Record<string, unknown>)[String(i)]);
        if (p === null) return bad(`'${qid}' has no valid probability for level ${i}`);
        probs.push(p); sum += p;
      }
      if (Math.abs(sum - 1) > 0.02) return bad(`'${qid}' probabilities do not sum to 1`);
      const s = a.score;
      if (typeof s !== "number" || !Number.isFinite(s) || s < -1e-6 || s > k - 1 + 1e-6) return bad(`'${qid}' score is out of range`);
      answers[qid] = { type: "score", score: s, probabilities: probs, answer_confidence: ac, confidence: conf };
    } else {
      const p = prob(a.noul);
      if (p === null) return bad(`'${qid}' has no valid yes/no probability`);
      answers[qid] = { type: "noul", p_true: p, answer_confidence: ac, confidence: conf };
    }
  }
  const r = body.routing;
  const routing: LayaRouting | null = isObj(r) ? { model: strOrNull(r.model), repo: strOrNull(r.repo), reason: strOrNull(r.reason) } : null;
  const usage = body.usage;
  const tokens = isObj(usage) && typeof usage.input_tokens === "number" && Number.isFinite(usage.input_tokens) ? usage.input_tokens : null;
  return { ok: true, answers, routing, input_tokens: tokens };
}

// ─────────────────────────────────────────── HTTP calls ──────────────────────────────────────────

export type LayaSuccess = {
  ok: true;
  answers: LayaAnswers;
  model: string;                 // the checkpoint that answered (routing.model), else the one we asked for
  routing: LayaRouting | null;
  latency_ms: number;
  inference_ms: number | null;   // X-Inference-Time-Ms, when the server sends it
  input_tokens: number | null;
};
export type LayaResult = LayaSuccess | LayaFailure;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function upstreamDetail(text: string): string {
  try {
    const j = JSON.parse(text);
    if (isObj(j) && typeof j.detail === "string") return j.detail.slice(0, 200);
  } catch { /* not JSON */ }
  return "";
}
const errName = (e: unknown) => (e instanceof Error ? e.name || "error" : "error");

async function timedFetch(fetchImpl: FetchLike, url: string, init: RequestInit, timeoutMs: number):
  Promise<{ ok: true; res: Response; text: string } | { ok: false; detail: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    } catch (e) {
      return { ok: false, detail: ctrl.signal.aborted ? `no answer within ${timeoutMs} ms` : `could not reach the Laya server (${errName(e)})` };
    }
    try {
      return { ok: true, res, text: await res.text() };
    } catch (_e) {
      return { ok: false, detail: ctrl.signal.aborted ? `no answer within ${timeoutMs} ms` : "the connection dropped while reading the answer" };
    }
  } finally {
    clearTimeout(timer);
  }
}

const authHeaders = (cfg: LayaConfig): Record<string, string> => (cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {});

/** POST /v1/systemone. Returns a validated decision or a typed failure — never a guess. */
export async function callLaya(
  cfg: LayaConfig, state: string, questions: LayaQuestionSet, fetchImpl: FetchLike = fetch,
): Promise<LayaResult> {
  const started = Date.now();
  const r = await timedFetch(fetchImpl, `${cfg.url}/v1/systemone`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(cfg) },
    body: JSON.stringify({ state, questions, model: cfg.model }),
  }, cfg.timeoutMs);
  if (r.ok === false) return failure("laya_unavailable", r.detail);
  const { res, text } = r;
  if (!res.ok) {
    const d = upstreamDetail(text);
    if (res.status === 401 || res.status === 403) {
      return failure("laya_unavailable", `the Laya server refused our key (HTTP ${res.status}) — check LAYA_API_KEY`, res.status);
    }
    if (res.status === 400 || res.status === 413 || res.status === 422) {
      return failure("laya_rejected_request", `the Laya server rejected the request (HTTP ${res.status})${d ? `: ${d}` : ""}`, res.status);
    }
    if (res.status === 503) return failure("laya_unavailable", "the Laya server is busy (HTTP 503)", 503);
    return failure("laya_unavailable", `the Laya server answered HTTP ${res.status}${d ? `: ${d}` : ""}`, res.status);
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { return failure("laya_invalid_response", "the Laya server's answer is not JSON"); }
  const v = validateLayaResponse(body, questions);
  if (v.ok === false) return failure("laya_invalid_response", v.detail);
  const inf = Number.parseFloat(res.headers.get("x-inference-time-ms") ?? "");
  return {
    ok: true,
    answers: v.answers,
    model: v.routing?.model ?? cfg.model,
    routing: v.routing,
    latency_ms: Date.now() - started,
    inference_ms: Number.isFinite(inf) ? inf : null,
    input_tokens: v.input_tokens,
  };
}

export type LayaHealth =
  | { ok: true; status: string; loaded: string[]; revisions: Record<string, string | null>; device: string | null; latency_ms: number }
  | LayaFailure;

/** GET /health. laya-serve answers {status, loaded, revisions, device}; the gateway in
 *  docs/laya-hosting.md also wants the key here, so it is sent. */
export async function checkLayaHealth(cfg: LayaConfig, fetchImpl: FetchLike = fetch): Promise<LayaHealth> {
  const started = Date.now();
  const r = await timedFetch(fetchImpl, `${cfg.url}/health`, { method: "GET", headers: authHeaders(cfg) }, Math.min(cfg.timeoutMs, 5_000));
  if (r.ok === false) return failure("laya_unavailable", r.detail);
  if (!r.res.ok) {
    return failure("laya_unavailable", r.res.status === 401 || r.res.status === 403
      ? `the Laya server refused our key (HTTP ${r.res.status}) — check LAYA_API_KEY`
      : `the health check answered HTTP ${r.res.status}`, r.res.status);
  }
  let j: unknown;
  try { j = JSON.parse(r.text); } catch { return failure("laya_invalid_response", "the health check did not answer JSON"); }
  if (!isObj(j) || typeof j.status !== "string" || !Array.isArray(j.loaded)) {
    return failure("laya_invalid_response", "the health check answer is not laya-serve's {status, loaded}");
  }
  const revisions: Record<string, string | null> = {};
  if (isObj(j.revisions)) for (const [k, v] of Object.entries(j.revisions)) revisions[k.slice(0, 40)] = typeof v === "string" ? v.slice(0, 64) : null;
  return {
    ok: true,
    status: j.status.slice(0, 40),
    loaded: j.loaded.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 40)),
    revisions,
    device: typeof j.device === "string" ? j.device.slice(0, 40) : null,
    latency_ms: Date.now() - started,
  };
}

/** A fixed, person-free sentence for Settings → "Test a decision". Its answer is shown as what it is —
 *  a connectivity check — and is never stored as a decision about anyone. */
export const LAYA_PROBE_STATE = "ProtectorCare connection test. This is a test message and is not about any person.";
// Criteria and A/B names: asked bare, multilingual answered this sentence "yes 48%" (laya-server/eval),
// which reads as a broken connection. With them it is 0.89 on multilingual and 0.85 on english.
export const LAYA_PROBE_QUESTIONS: LayaQuestionSet = {
  is_test: {
    type: "noul",
    instructions: "Is this a test message?",
    criteria: { true: "yes, it is a test message", false: "no, it is a real message about a person" },
    labels: { true: "A", false: "B" },
  },
};

// ─────────────────────────────────────────── minimisation ────────────────────────────────────────

/** Laya reads roughly this many tokens of state (the rest is silently dropped by the model — strings
 *  keep their beginning). ~4 characters a token. Used to tell staff when a long note was only partly
 *  read. README "Token limits": english 512 (≈320 for state), multilingual 1024 (≈768). */
export const LAYA_STATE_TOKEN_BUDGET: Record<LayaModel, number> = { english: 320, multilingual: 768 };
export const LAYA_MAX_STATE_CHARS = 4_000;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+/gi;
// Runs of 7+ digits (single spaces, dashes or brackets allowed between groups): phone, NDIS (9 digits),
// Medicare, TFN, BSB + account numbers. Dates are kept — "fell on 08-10-2026" matters to an incident
// question — and so are times ("10.30 - 11.45": the dot and the spaced dash end a run).
const NUMBER_RE = /\+?(?:\(\d{1,4}\)\s?)?\d(?:\d|[ -](?=\d))+/g;
// Three or more digit groups joined by dots ("0412.345.678", "02.9876.5432"). A dotted date
// ("08.10.2026") is kept by DATE_RE; a time ("10.30") has one dot and is never matched.
const DOTTED_NUMBER_RE = /(?<![\d.])\d{1,4}(?:\.\d{1,4}){2,}(?![\d.])/g;
const DATE_RE = /^(\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{2,4})$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Single first or last names that are also everyday English words. One of these is replaced only when
 *  it is capitalised ("Grace said…", not "said grace"); every other known name, and every full name, is
 *  replaced in any letter case — notes and chats typed on phones are often all lower case. */
export const COMMON_WORD_NAMES: ReadonlySet<string> = new Set([
  "will", "grace", "may", "june", "april", "august", "rose", "mark", "bill", "pat", "dot", "sue", "art",
  "faith", "hope", "joy", "dawn", "summer", "autumn", "frank", "rich", "jack", "ray", "rob", "bob", "don",
  "ben", "guy", "max", "nick", "terry", "kitty", "lily", "daisy", "ivy", "holly", "heather", "robin",
  "ruby", "amber", "pearl", "jade", "olive", "violet", "hazel", "iris", "fern", "sage", "basil", "ginger",
  "pepper", "honey", "sugar", "candy", "cherry", "sandy", "rusty", "chase", "hunter", "wade", "reed",
  "lane", "dale", "glen", "cliff", "drew", "gene", "carol", "penny", "sterling", "brown", "green", "white",
  "black", "grey", "gray", "young", "king", "long", "short", "bell", "hall", "wood", "hill", "rice",
  "price", "cook", "baker", "walker", "mason", "carter", "porter", "miller", "banks", "burns", "cross",
  "fox", "wolf", "bird", "lamb", "swan", "crane", "drake", "best", "good", "ward", "page", "stone",
  "marsh", "field", "fields", "lake", "bay", "shore", "west", "north", "south", "east", "major", "sharp",
  "strong", "little", "small", "love", "power", "nurse", "pope", "march", "case", "bishop", "church",
]);

export interface MinimisedText { text: string; chars: number; truncated: boolean; redactions: number }

/** Replace contact details, ID/account numbers, links and the known names in a record before the text
 *  goes to Laya. `names` are the people we know the record is about or by (participant, worker, family
 *  member) — free-text names of anyone else are NOT detectable and stay; the Laya host being in
 *  Australia under the same controls (docs/laya-hosting.md) is what covers them. */
export function minimiseForLaya(text: string, names: Array<string | null | undefined> = [], maxChars = LAYA_MAX_STATE_CHARS): MinimisedText {
  let n = 0;
  let out = String(text ?? "");
  out = out.replace(EMAIL_RE, () => { n++; return "[email]"; });
  out = out.replace(URL_RE, (m) => { n++; return "[link]" + (m.match(/[.,;:!?)]+$/)?.[0] ?? ""); });
  out = out.replace(DOTTED_NUMBER_RE, (m) => {
    if (m.replace(/\D/g, "").length < 7 || DATE_RE.test(m)) return m;
    n++; return "[number]";
  });
  out = out.replace(NUMBER_RE, (m) => {
    const digits = m.replace(/\D/g, "").length;
    if (digits < 7 || DATE_RE.test(m.trim())) return m;
    n++; return "[number]";
  });
  // Full names first, then each part of three or more letters. Every match is replaced whatever its
  // case, except a single part that is a common English word written in lower case ("will", "grace").
  const parts = new Map<string, boolean>(); // name or part → only when capitalised
  const add = (p: string, capsOnly: boolean) => { if (!parts.has(p) || parts.get(p)) parts.set(p, capsOnly); };
  const letters = (p: string) => p.replace(/[^\p{L}]/gu, "").length;
  for (const full of names) {
    const f = String(full ?? "").trim();
    if (f.length < 2) continue;
    const pieces = f.split(/[\s,]+/).filter(Boolean);
    // A one-word name is treated like a part: a common word ("Grace") or a very short name ("Al")
    // is only replaced when capitalised.
    add(f, pieces.length === 1 && (letters(f) < 3 || COMMON_WORD_NAMES.has(f.toLowerCase())));
    if (pieces.length > 1) for (const p of pieces) if (letters(p) >= 3) add(p, COMMON_WORD_NAMES.has(p.toLowerCase()));
  }
  for (const [p, capsOnly] of [...parts].sort((a, b) => b[0].length - a[0].length)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(p)}(?![\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, (m) => {
      if (capsOnly && m[0] === m[0].toLowerCase() && m[0] !== m[0].toUpperCase()) return m;
      n++; return "[name]";
    });
  }
  out = out.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const truncated = out.length > maxChars;
  if (truncated) out = out.slice(0, maxChars);
  return { text: out, chars: out.length, truncated, redactions: n };
}

/** True when the text is longer than the model reads — staff are told only the start was considered. */
export const exceedsModelBudget = (chars: number, model: LayaModel) => chars > LAYA_STATE_TOKEN_BUDGET[model] * 4;

// ─────────────────────────────────────────── thresholds ──────────────────────────────────────────

/** Default thresholds. There is no calibration data for ProtectorCare text yet (neither checkpoint is
 *  fitted to it; the multilingual one ships with no fitted temperatures at all). On laya-server/eval,
 *  10 of the 12 incidents english misses at 0.6 score 0.37–0.55, so a lower incident threshold would
 *  catch more; the shadow period on real notes settles that, not a few dozen synthetic ones. Every
 *  default sits ABOVE what an answer with no signal gives, so a chance-level output never flags or
 *  notifies: 1/3 for the top of three urgency
 *  levels, 2/3 for the top two, 0.5 for a yes/no question. The flags that notify every manager (safety,
 *  incident) sit just above 0.5 — a false alarm costs a review and a notification each, a miss costs
 *  more. Refit after the shadow period. Mirrored in public._laya_default_thresholds() — a test keeps
 *  the two equal, and another that each default is above its no-signal value. */
export const LAYA_THRESHOLD_DEFAULTS = {
  urgent: 0.5,      // P(top urgency level; no signal 1/3) → "possibly urgent" flag; helpdesk "urgent" suggestion
  high: 0.75,       // P(top two urgency levels; no signal 2/3) → helpdesk "high" suggestion
  safety: 0.6,      // P(safety concern; no signal 0.5) → flag + notify
  churn: 0.6,       // P(wants to cancel / leave; no signal 0.5) → advisory badge, no notification
  incident: 0.6,    // P(describes an incident; no signal 0.5) → coordinator review item + notify
  department: 0.5,  // answer_confidence of the 9-way team / category choice (no signal 1/9) → suggestion shown
  doc_type: 0.6,    // answer_confidence of the 18-way document type (no signal 1/18) → "filed as X, looks like Y"
} as const;
/** What each threshold's probability is when Laya has no signal at all (a uniform answer). */
export const LAYA_THRESHOLD_NO_SIGNAL: Record<keyof typeof LAYA_THRESHOLD_DEFAULTS, number> = {
  urgent: 1 / 3, high: 2 / 3, safety: 0.5, churn: 0.5, incident: 0.5, department: 1 / 9, doc_type: 1 / 18,
};
export type LayaThresholdKey = keyof typeof LAYA_THRESHOLD_DEFAULTS;
export type LayaThresholds = Record<LayaThresholdKey, number>;
export const LAYA_THRESHOLD_MIN = 0.05;
export const LAYA_THRESHOLD_MAX = 0.95;

/** Defaults overlaid with a tenant's overrides. Unknown keys and non-numbers are ignored; values are
 *  clamped to [0.05, 0.95] (a 0 threshold would flag everything, a 1 would silently flag nothing). */
export function effectiveThresholds(overrides: unknown): LayaThresholds {
  const t: LayaThresholds = { ...LAYA_THRESHOLD_DEFAULTS };
  if (isObj(overrides)) {
    for (const k of Object.keys(LAYA_THRESHOLD_DEFAULTS) as LayaThresholdKey[]) {
      const v = overrides[k];
      if (typeof v === "number" && Number.isFinite(v)) t[k] = Math.min(LAYA_THRESHOLD_MAX, Math.max(LAYA_THRESHOLD_MIN, v));
    }
  }
  return t;
}

// ─────────────────────────────────────────── mapping ─────────────────────────────────────────────

export type LayaFlag = "urgent" | "safety" | "churn" | "possible_incident" | "doc_type_mismatch";
/** Flags that notify the tenant's managers (in Suggest mode). Churn and document-type are badges only. */
export const NOTIFY_FLAGS: ReadonlySet<LayaFlag> = new Set<LayaFlag>(["urgent", "safety", "possible_incident"]);

export type LayaSuggestionKind = "priority" | "category" | "department" | "document_type";
export interface LayaSuggestion {
  kind: LayaSuggestionKind;
  value: string;
  current: string | null;
  confidence: number;     // the probability the threshold was compared with
  threshold: number;
  question: string;       // which Laya question it came from
}
export interface LayaContext {
  current_priority?: string | null;   // helpdesk: suggest a priority, raise-only
  current_category?: string | null;   // helpdesk: suggest a category (vs the department suggestion)
  filed_document_type?: string | null;
  already_reported?: boolean | null;  // care note: an incident is already lodged for the shift
}
export interface LayaMapped {
  flags: LayaFlag[];
  suggestions: LayaSuggestion[];
  notify: boolean;
  notes: string[];                    // non-flag observations, e.g. "incident_already_lodged"
}

export const HELPDESK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
const rank = (p: string | null | undefined) => {
  const i = (HELPDESK_PRIORITIES as readonly string[]).indexOf(String(p ?? "medium"));
  return i < 0 ? 1 : i;
};

function need<T extends LayaAnswer["type"]>(answers: LayaAnswers, qid: string, type: T): Extract<LayaAnswer, { type: T }> {
  const a = answers[qid];
  if (!a || a.type !== type) throw new Error(`laya mapping: '${qid}' missing or not ${type}`);
  return a as Extract<LayaAnswer, { type: T }>;
}

/** Turn validated answers into suggestions and flags. Raise-only by construction: a priority
 *  suggestion is only ever ABOVE the current priority; there is no "lower", "close" or "verified". */
export function mapDecision(schema: LayaSchemaName, answers: LayaAnswers, ctx: LayaContext, t: LayaThresholds): LayaMapped {
  const flags: LayaFlag[] = [];
  const suggestions: LayaSuggestion[] = [];
  const notes: string[] = [];

  if (schema === "triage") {
    const dep = need(answers, "department", "choice");
    const urg = need(answers, "urgency", "score");
    const saf = need(answers, "safety_concern", "noul");
    const churn = need(answers, "churn_risk", "noul");
    const k = urg.probabilities.length;
    const pTop = urg.probabilities[k - 1] ?? 0;
    const pTopTwo = pTop + (urg.probabilities[k - 2] ?? 0);
    if (pTop >= t.urgent) flags.push("urgent");
    if (saf.p_true >= t.safety) flags.push("safety");
    if (churn.p_true >= t.churn) flags.push("churn");

    const helpdesk = ctx.current_category !== undefined || ctx.current_priority !== undefined;
    if (dep.answer_confidence >= t.department) {
      if (helpdesk) {
        if (ctx.current_category !== undefined && dep.choice !== ctx.current_category && dep.choice !== "general") {
          suggestions.push({ kind: "category", value: dep.choice, current: ctx.current_category ?? null, confidence: dep.answer_confidence, threshold: t.department, question: "department" });
        }
      } else if (dep.choice !== "general") {
        suggestions.push({ kind: "department", value: dep.choice, current: null, confidence: dep.answer_confidence, threshold: t.department, question: "department" });
      }
    }
    if (ctx.current_priority !== undefined) {
      let value: string | null = null; let confidence = 0; let threshold = 0; let question = "urgency";
      if (pTop >= t.urgent) { value = "urgent"; confidence = pTop; threshold = t.urgent; }
      else if (saf.p_true >= t.safety) { value = "urgent"; confidence = saf.p_true; threshold = t.safety; question = "safety_concern"; }
      else if (pTopTwo >= t.high) { value = "high"; confidence = pTopTwo; threshold = t.high; }
      if (value && rank(value) > rank(ctx.current_priority)) {
        suggestions.push({ kind: "priority", value, current: ctx.current_priority ?? null, confidence, threshold, question });
      }
    }
  } else if (schema === "worker_feedback") {
    const inc = need(answers, "incident_detected", "noul");
    if (inc.p_true >= t.incident) {
      if (ctx.already_reported) notes.push("incident_already_lodged");
      else flags.push("possible_incident");
    }
  } else if (schema === "compliance") {
    const d = need(answers, "doc_type", "choice");
    if (d.answer_confidence >= t.doc_type && d.choice !== (ctx.filed_document_type ?? null)) {
      suggestions.push({ kind: "document_type", value: d.choice, current: ctx.filed_document_type ?? null, confidence: d.answer_confidence, threshold: t.doc_type, question: "doc_type" });
      if (ctx.filed_document_type) flags.push("doc_type_mismatch");
    }
  }
  // finance / onboarding_guide: answers are returned to the caller as-is; no flags until they are wired.
  return { flags, suggestions, notify: flags.some((f) => NOTIFY_FLAGS.has(f)), notes };
}

// ─────────────────────────────────────────── agent path ──────────────────────────────────────────

/** The only action types a Laya agent may record. All of them are PENDING approvals for a person —
 *  there is deliberately no "verified", "approved", "completed" or "resolved" in this list. */
export const LAYA_AGENT_ACTIONS = ["laya_triage_suggestion", "laya_document_type_suggestion", "laya_incident_review"] as const;
export type LayaAgentAction = (typeof LAYA_AGENT_ACTIONS)[number];
/** Events a Laya agent listens for (agent-trigger AGENT_EVENT_MAP.laya) — mirrored in the agent's
 *  allowed_actions by public.tg_agents_laya_scope. */
export const LAYA_AGENT_EVENTS = ["communication_received", "document_uploaded", "feedback_received"] as const;

export const isLayaAgentAction = (a: unknown): a is LayaAgentAction =>
  typeof a === "string" && (LAYA_AGENT_ACTIONS as readonly string[]).includes(a);

/** agents.type of the Laya agent. It runs no LLM, so it has no chat: agent-engine refuses it (rather
 *  than answering with the Support agent's LLM prompt under Laya's name) and Agents hides the Chat tab
 *  for it (review fix, PR #58). */
export const LAYA_AGENT_TYPE = "laya";
export const isLayaAgentType = (t: unknown): boolean => t === LAYA_AGENT_TYPE;
export const LAYA_AGENT_NO_CHAT =
  "The Laya agent does not chat: it answers typed questions with your organisation's Laya server and files suggestions in Approvals. Ask another agent, or review its suggestions.";

const SCHEMA_ACTION: Partial<Record<LayaSchemaName, LayaAgentAction>> = {
  triage: "laya_triage_suggestion",
  compliance: "laya_document_type_suggestion",
  worker_feedback: "laya_incident_review",
};

export interface LayaAgentDecision {
  action_type: LayaAgentAction;
  entity_type: string | null;
  entity_id: string | null;
  priority: "low" | "medium" | "high";
  requires_approval: true;
  reason: string;
  payload: Record<string, unknown>;
}

const pct = (p: number) => `${Math.round(p * 100)}%`;
const FLAG_TEXT: Record<LayaFlag, string> = {
  urgent: "may be urgent",
  safety: "may describe a safety concern",
  churn: "may mention cancelling or leaving",
  possible_incident: "may describe an incident that has not been reported",
  doc_type_mismatch: "may be filed under the wrong document type",
};

/** Plain-language summary for a person reviewing the suggestion. Always says it is a machine suggestion. */
export function describeMapped(m: LayaMapped): string {
  const bits: string[] = m.flags.map((f) => FLAG_TEXT[f]);
  for (const s of m.suggestions) bits.push(`suggested ${s.kind.replace("_", " ")}: ${s.value} (${pct(s.confidence)})`);
  const body = bits.length ? bits.join("; ") : "nothing to flag";
  return `Laya: ${body}. This is a machine suggestion — check it before acting.`;
}

/** Decisions for agent-trigger's laya fast path. Nothing to flag or suggest → no decision at all. */
export function layaAgentDecisions(input: {
  schema: LayaSchemaName; mapped: LayaMapped; answers: LayaAnswers; entity_type: string | null; entity_id: string | null;
  model: string; routing: LayaRouting | null;
}): LayaAgentDecision[] {
  const action = SCHEMA_ACTION[input.schema];
  if (!action) return [];
  if (input.mapped.flags.length === 0 && input.mapped.suggestions.length === 0) return [];
  const high = input.mapped.flags.some((f) => NOTIFY_FLAGS.has(f));
  return [{
    action_type: action,
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    priority: high ? "high" : "medium",
    requires_approval: true,
    reason: describeMapped(input.mapped),
    payload: {
      laya: {
        schema: input.schema, flags: input.mapped.flags, suggestions: input.mapped.suggestions,
        answers: input.answers, model: input.model, routing: input.routing,
      },
    },
  }];
}

/** agent-trigger's guard on whatever laya-engine returned: only Laya's own suggestion types pass, and
 *  every one is forced to a pending approval. A "compliance_verified"-style action can never be
 *  recorded as done by this path. */
export function sanitiseLayaAgentDecision(d: unknown): LayaAgentDecision | null {
  if (!isObj(d) || !isLayaAgentAction(d.action_type)) return null;
  const pr = d.priority === "high" || d.priority === "low" ? d.priority : "medium";
  return {
    action_type: d.action_type,
    entity_type: d.entity_type != null ? String(d.entity_type).slice(0, 80) : null,
    entity_id: d.entity_id != null ? String(d.entity_id).slice(0, 80) : null,
    priority: pr,
    requires_approval: true,
    reason: (typeof d.reason === "string" && d.reason.trim()) ? d.reason.slice(0, 1000) : "Laya suggestion — check it before acting.",
    payload: isObj(d.payload) ? d.payload : {},
  };
}
