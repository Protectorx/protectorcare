import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Laya Decision Schemas
const SCHEMAS = {
  triage: {
    department: {
      type: "choice",
      instructions: "Which department should handle this request?",
      criteria: {
        billing: "invoices, payments, refunds, pricing",
        technical: "bugs, outages, system errors, login issues",
        care_management: "scheduling, worker issues, care plans, clinical concerns",
        sales: "new contracts, pricing enquiries",
        other: "everything else",
      },
    },
    urgency: {
      type: "score",
      instructions: "How urgent is this request?",
      criteria: ["not urgent", "soon", "blocking/critical"],
    },
    churn_risk: {
      type: "noul",
      instructions: "Does the user threaten to cancel or leave?",
    },
  },
  compliance: {
    doc_type: {
      type: "choice",
      instructions: "What type of compliance document is this?",
      criteria: {
        police_check: "national police check, criminal record check",
        first_aid: "first aid certificate, CPR, hltaid011",
        working_with_children: "wwcc, wwcc check, blue card",
        insurance: "professional indemnity, public liability",
        other: "everything else",
      },
    },
    is_valid: {
      type: "noul",
      instructions: "Is the document valid and not expired?",
    },
  },
  finance: {
    price_anomaly: {
      type: "noul",
      instructions: "Is there a significant discrepancy between the billed rate and the price book?",
    },
    risk_level: {
      type: "score",
      instructions: "How risky is this price deviation?",
      criteria: ["negligible", "minor", "major", "critical"],
    },
  },
  worker_feedback: {
    incident_detected: {
      type: "noul",
      instructions: "Does this feedback report a clinical or safety incident?",
    },
    sentiment: {
      type: "score",
      instructions: "Worker's sentiment toward the shift",
      criteria: ["negative", "neutral", "positive"],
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

serveWithSentry("laya-engine", async (req) => {
  const requestId = getOrCreateRequestId(req);
  const log = logger({ fn: "laya-engine", requestId });

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    if (!isServiceRoleAuth(req)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const { state, event_type, tenant_id } = body;

    if (!state) {
      return new Response(JSON.stringify({ error: "Missing state for decision" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    log.info("processing_decision", { event_type, tenant_id });

    // Route to the correct schema based on event type
    let activeSchema = SCHEMAS.triage;
    if (event_type === "document_uploaded") activeSchema = SCHEMAS.compliance;
    else if (event_type === "shift_completed" || event_type === "timesheet_logged") activeSchema = SCHEMAS.finance;
    else if (event_type === "compliance_check_submitted") activeSchema = SCHEMAS.worker_feedback;

    // In production, this would call the Laya model via HTTP or ONNX runtime.
    // For the initial implementation, we simulate the Laya response.

    const decisions = [
      {
        action_type: event_type === "document_uploaded" ? "compliance_verified" :
                     event_type === "shift_completed" ? "price_audit" : "triage_result",
        entity_type: event_type === "document_uploaded" ? "document" : "communication",
        priority: "medium",
        reason: `Automatically analyzed by Laya using ${Object.keys(activeSchema)[0]} schema`,
        payload: {
          answers: {}, // In real Laya, this is populated by the model
          routing: { model: "multilingual" },
        },
      },
    ];

    return new Response(JSON.stringify({ decisions }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (e) {
    log.error("fatal", { error: e instanceof Error ? e.message : String(e) });
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
