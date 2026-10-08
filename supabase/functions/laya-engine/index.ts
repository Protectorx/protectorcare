// laya-engine — ProtectorCare's proxy to a self-hosted Laya decision server (laya-serve 0.3.21 behind
// laya-server/protectorcare_laya.py).
// verify_jwt=true; service-role callers only (pg_net jobs from public.laya_enqueue, and agent-trigger).
//
// This replaces the Oct 3 stub, which returned the same hard-coded "compliance_verified" /
// "price_audit" / "triage_result" decision for every request without calling any model. Now a request
// either gets Laya's real answer — validated against the questions asked — or an error with a code:
//   laya_not_configured   503  LAYA_URL / LAYA_API_KEY / LAYA_HOST_REGION missing or unsafe
//   laya_unavailable      502  unreachable, timed out, refused our key, busy, or an HTTP error
//   laya_invalid_response 502  the answer does not match the questions
//   laya_rejected_request 502  Laya refused our request (a bug on our side — the detail names it)
// Callers treat every error as "no decision". All logic: ../_shared/laya-engine-core.ts.
//
// Secrets (Supabase → Edge Functions → Secrets): LAYA_URL, LAYA_API_KEY, LAYA_HOST_REGION (an
// Australian region — health information stays in Australia), optional LAYA_MODEL (multilingual |
// english, default multilingual) and LAYA_TIMEOUT_MS (default 15000). See docs/laya-hosting.md.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { handleLayaEngine } from "../_shared/laya-engine-core.ts";

serveWithSentry("laya-engine", async (req) => {
  const log = logger({ fn: "laya-engine", requestId: getOrCreateRequestId(req) });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  return await handleLayaEngine(req, {
    db,
    env: (k) => Deno.env.get(k),
    isServiceRole: isServiceRoleAuth,
    // Logs ids, codes, counts and timings only — never the text sent to Laya or its answers.
    log: (level, msg, ctx) => log[level](msg, ctx),
  });
});
