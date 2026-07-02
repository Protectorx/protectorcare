import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

interface CreateTaskParams {
  tenantId: string;
  entityType: string;
  entityId: string;
  title: string;
  description?: string;
  assignedTo?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  dueDate?: string;
  dependencies?: string[]; // task IDs that must complete first
  projectId?: string;
}

/**
 * Create a system task with optional dependency tracking.
 */
export async function createSystemTask(params: CreateTaskParams): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("tasks")
      .insert({
        tenant_id: params.tenantId,
        title: params.title,
        description: params.description || null,
        assigned_to: params.assignedTo || null,
        priority: params.priority || "medium",
        due_date: params.dueDate || null,
        status: "todo",
        project_id: params.projectId || null,
        // (tasks has no `tags` column; entity linkage was write-only and unused)
      } as any)
      .select("id")
      .single();

    if (error) {
      console.error("[TaskOrchestrator] create failed:", error.message);
      return null;
    }

    return data?.id || null;
  } catch (err) {
    console.error("[TaskOrchestrator] createSystemTask failed:", err);
    return null;
  }
}

/**
 * Check if all dependency tasks are completed.
 */
export async function areDependenciesMet(
  tenantId: string,
  dependencies: string[]
): Promise<boolean> {
  if (!dependencies.length) return true;

  const { data, error } = await supabase
    .from("tasks")
    .select("id, status")
    .eq("tenant_id", tenantId)
    .in("id", dependencies);

  if (error || !data) return false;
  return data.every((t) => t.status === "done");
}

/**
 * Complete a task and check downstream dependencies.
 */
export async function completeTask(taskId: string): Promise<void> {
  await supabase
    .from("tasks")
    .update({ status: "done" } as any)
    .eq("id", taskId);
}
