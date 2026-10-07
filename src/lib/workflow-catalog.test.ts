import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Constants } from "@/integrations/supabase/types";
import { WORKFLOW_TRIGGERS, WORKFLOW_ACTIONS, validateWorkflowActions, actionLabel } from "./workflow-catalog";
import { triggerWorkflow } from "./workflow-trigger";

const migration = readFileSync(
  resolve(__dirname, "../../supabase/migrations/20260929020000_workflow_engine_server_dispatch.sql"),
  "utf8",
);
const engine = readFileSync(resolve(__dirname, "../../supabase/functions/execute-workflow/index.ts"), "utf8");

function sqlArray(fn: string): string[] {
  const m = migration.match(new RegExp(`function public\\.${fn}\\(\\)[\\s\\S]*?array\\[([^\\]]+)\\]`));
  if (!m) throw new Error(`${fn} not found`);
  return m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, "").replace(/'$/, ""));
}

describe("workflow catalog", () => {
  it("offers only enum triggers, exactly the set the database emits and save_workflow accepts", () => {
    const offered = WORKFLOW_TRIGGERS.map((t) => t.value).sort();
    for (const t of offered) expect(Constants.public.Enums.workflow_trigger).toContain(t);
    expect(offered).toEqual([...sqlArray("workflow_supported_triggers")].sort());
  });

  it("offers only actions execute-workflow implements, matching save_workflow", () => {
    const offered = WORKFLOW_ACTIONS.map((a) => a.value).sort();
    expect(offered).toEqual([...sqlArray("workflow_supported_actions")].sort());
    for (const a of offered) expect(engine).toContain(`action.action_type === "${a}"`);
    expect(offered).not.toContain("update_field");
    expect(offered).not.toContain("assign_user");
  });

  it("validates action config like the RPC", () => {
    expect(validateWorkflowActions([])).toMatch(/at least one/);
    expect(validateWorkflowActions([{ type: "call_webhook", config: { url: "http://x.test" } }])).toMatch(/https/);
    expect(validateWorkflowActions([{ type: "send_email", config: { to: "nope" } }])).toMatch(/recipient/);
    expect(validateWorkflowActions([{ type: "send_email", config: { to: "a@b.co" } }, { type: "create_task", config: {} }])).toBeNull();
    expect(actionLabel("update_field")).toMatch(/not supported/);
  });

  it("refuses internal webhook targets with the engine's SSRF rules", () => {
    expect(validateWorkflowActions([{ type: "call_webhook", config: { url: "https://127.0.0.1/hook" } }])).toMatch(/rejected/);
    expect(validateWorkflowActions([{ type: "call_webhook", config: { url: "https://169.254.169.254/latest" } }])).toMatch(/rejected/);
    expect(validateWorkflowActions([{ type: "call_webhook", config: { url: "https://hooks.example.com/x" } }])).toBeNull();
  });

  it("creates engine tasks through the depth-marking RPC (loop guard) and records the outbox id", () => {
    expect(engine).toContain('rpc("workflow_create_task"');
    expect(engine).not.toContain('from("tasks").insert');
    expect(engine).toContain("outbox_id: outboxId");
    expect(migration).toContain("'_depth', r.depth");
  });

  it("the browser no longer invokes the engine (the database emits every trigger)", async () => {
    await expect(triggerWorkflow("invoice_created", "t", {}, "u")).resolves.toEqual({ executed: 0, dispatched: "server" });
  });
});
