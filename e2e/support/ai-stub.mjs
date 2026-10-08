// Deterministic stand-in for the LLM provider, used ONLY by the E2E stack.
// The local edge runtime is configured with LLM_PROVIDER=ollama and OLLAMA_BASE_URL pointing here, so
// every AI call (_shared/ai.ts → ollamaChatCompletions) is answered with a fixed, OpenAI-shaped reply.
// Nothing in the app is changed: this only replaces the network peer.
import http from "node:http";

const PORT = Number(process.env.E2E_AI_STUB_PORT || 55690);

// Values printed on the fixture plan PDF (e2e/fixtures/ndis-plan.pdf) — the stub "extracts" exactly these.
export const STUB_PLAN = {
  participant_name: "Erin Extracted",
  ndis_number: "430123456",
  date_of_birth: "1990-04-12",
  plan_start: "2026-07-01",
  plan_end: "2027-06-30",
  plan_management: "plan_managed",
  budgets: [
    { category: "Assistance with Daily Life", amount: 42000 },
    { category: "Support Coordination", amount: 3800 },
  ],
  total_funding: 45800,
  confidence: 0.93,
  low_confidence_fields: ["date_of_birth"],
};

// What the stub "reads" off the fixture provider invoice image (e2e/specs/plan-manager.spec.ts).
export const STUB_INVOICE = {
  provider_name: "E2E Therapy Co", provider_abn: "51824753556", invoice_number: "E2E-INV-001",
  invoice_date: "2026-09-30", due_date: "2026-10-14", total: 193.99, tax_amount: 0,
  support_item_number: "15_056_0128_1_3", participant_name: "Erin Extracted",
  lines: [{ description: "Therapy session", support_item_number: "15_056_0128_1_3", service_date: "2026-09-29", quantity: 1, unit_price: 193.99 }],
  confidence: 0.95, notes: "",
};

function replyFor(body) {
  const text = JSON.stringify(body?.messages ?? body ?? "");
  if (/Extract the details of this Australian NDIS participant plan/i.test(text)) return JSON.stringify(STUB_PLAN);
  if (/tax invoice/i.test(text) && /JSON object/i.test(text)) return JSON.stringify(STUB_INVOICE);
  return "E2E stub answer: this is a deterministic reply from the test AI stub.";
}

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (req.method === "GET") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true,"stub":"e2e"}'); return; }
    let body = {};
    try { body = JSON.parse(raw || "{}"); } catch { /* keep {} */ }
    const content = replyFor(body);
    if (body.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "e2e", object: "chat.completion", model: "e2e-stub", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
});
server.listen(PORT, "0.0.0.0", () => console.log(`[ai-stub] listening on :${PORT}`));
