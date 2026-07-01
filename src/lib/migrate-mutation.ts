import { supabase } from "@/integrations/supabase/client";
import { executeModuleAction } from "@/lib/module-action";
import { isReadOnlyMode, READ_ONLY_MESSAGE } from "@/lib/readonly-mode";

/**
 * Table-to-module mapping for automatic module inference.
 */
const TABLE_MODULE_MAP: Record<string, string> = {
  clients: "client_management",
  client_notes: "client_management",
  client_shifts: "client_management",
  client_assignments: "client_management",
  care_plans: "client_management",
  incidents: "client_management",
  carer_skills: "client_management",
  compliance_checklists: "client_management",

  invoices: "finance",
  payments: "finance",
  invoice_items: "finance",
  invoice_line_items: "finance",
  invoice_adjustments: "finance",
  invoice_references: "finance",
  bank_accounts: "finance",
  bank_transactions: "finance",

  crm_deals: "crm",
  crm_contacts: "crm",
  crm_leads: "crm",

  employees: "hr",
  attendances: "hr",
  appraisals: "hr",
  time_off_requests: "hr",

  products: "inventory",
  stock_movements: "inventory",

  sales_orders: "sales",
  sales_order_items: "sales",

  purchase_orders: "purchase",
  purchase_order_items: "purchase",

  partners: "contacts",
  activities: "activities",
  tasks: "projects",
  projects: "projects",
  timesheets: "timesheets",

  manufacturing_orders: "manufacturing",
  bill_of_materials: "manufacturing",

  approval_requests: "approvals",
  automation_rules: "workflows",
  workflow_rules: "workflows",

  communications: "communications",
  notification_rules: "notifications",
  booking: "appointments",
  bookings: "appointments",

  blog_posts: "blog",
  knowledge_articles: "knowledge",
  applicants: "recruitment",
  job_positions: "recruitment",

  ndis_claims: "ndis",
  ndis_service_bookings: "ndis",

  leave_requests: "hr",
  payslips: "payroll",
  payroll_runs: "payroll",
  payroll_entries: "payroll",
  super_records: "payroll",
  super_batches: "payroll",
  shift_pay: "payroll",
  expenses: "finance",
  reconciliations: "finance",
  subscriptions: "finance",
  profile_change_requests: "hr",
  leads: "crm",
  crm_activities: "crm",

  client_documents: "client_management",
  client_attendance: "client_management",
  worker_referrals: "referrals",
  compliance_doc_purchases: "compliance",
  warehouses: "inventory",
  reorder_rules: "purchase",
  workflows: "workflows",
  workflow_actions: "workflows",
  field_tasks: "field_service",
  web_pages: "website",
  sign_requests: "sign",
  surveys: "surveys",
  document_folders: "documents",
  vehicles: "fleet",
  vehicle_costs: "fleet",
  report_definitions: "reporting",
  notifications: "notifications",
};

/**
 * Infer the module name from a table name.
 */
function inferModule(table: string): string {
  return TABLE_MODULE_MAP[table] || table.split("_")[0];
}

/**
 * Standardize action names.
 */
function standardizeAction(action: "insert" | "update" | "delete" | "upsert"): string {
  const map: Record<string, string> = {
    insert: "created",
    update: "updated",
    delete: "deleted",
    upsert: "upserted",
  };
  return map[action] || action;
}

/**
 * Unified mutation wrapper that routes ALL database writes through executeModuleAction.
 *
 * Usage:
 *   const result = await migrateMutation("clients", "insert", payload);
 *   const result = await migrateMutation("invoices", "update", payload, { id: invoiceId });
 *   const result = await migrateMutation("crm_deals", "delete", { deleted_at: new Date().toISOString() }, { id: dealId });
 */
export async function migrateMutation<T = any>(
  table: string,
  action: "insert" | "update" | "delete" | "upsert",
  payload: Record<string, any>,
  options?: {
    id?: string;
    match?: Record<string, any>;
    select?: string;
    single?: boolean;
    tenantId?: string;
    userId?: string;
    onConflict?: string;
  }
): Promise<T> {
  // Global read-only (auditor) guard: block every write that flows through the
  // mutation chokepoint, regardless of which screen triggered it.
  if (isReadOnlyMode()) {
    throw new Error(READ_ONLY_MESSAGE);
  }
  const module = inferModule(table);
  const standardAction = standardizeAction(action);
  const entityType = table;

  return executeModuleAction<T>(
    module,
    standardAction,
    entityType,
    async () => {
      let query: any;

      switch (action) {
        case "insert":
          query = supabase.from(table as any).insert(payload as any);
          break;
        case "update":
          query = supabase.from(table as any).update(payload as any);
          if (options?.id) query = query.eq("id", options.id);
          if (options?.match) {
            for (const [key, val] of Object.entries(options.match)) {
              query = query.eq(key, val);
            }
          }
          break;
        case "delete":
          query = supabase.from(table as any).delete();
          if (options?.id) query = query.eq("id", options.id);
          if (options?.match) {
            for (const [key, val] of Object.entries(options.match)) {
              query = query.eq(key, val);
            }
          }
          break;
        case "upsert":
          query = supabase.from(table as any).upsert(
            payload as any,
            options?.onConflict ? { onConflict: options.onConflict } : undefined,
          );
          break;
      }

      if (options?.select) query = query.select(options.select);
      if (options?.single) query = query.single();

      const { data, error } = await query;
      // Surface DB errors instead of silently returning null. Swallowing them
      // turned failures (e.g. a rejected insert) into confusing downstream
      // null-dereferences and let writes appear to succeed when they hadn't.
      if (error) throw error;
      return data as T;
    },
    {
      tenantId: options?.tenantId,
      userId: options?.userId,
      entityId: options?.id,
      entityData: payload,
    }
  );
}

/**
 * Convenience: insert through the pipeline.
 */
export function insertMutation<T = any>(
  table: string,
  payload: Record<string, any>,
  options?: { select?: string; single?: boolean; tenantId?: string; userId?: string }
) {
  return migrateMutation<T>(table, "insert", payload, options);
}

/**
 * Convenience: update through the pipeline.
 */
export function updateMutation<T = any>(
  table: string,
  id: string,
  payload: Record<string, any>,
  options?: { tenantId?: string; userId?: string }
) {
  return migrateMutation<T>(table, "update", payload, { id, ...options });
}

/**
 * Convenience: soft-delete through the pipeline.
 */
export function softDeleteMutation<T = any>(
  table: string,
  id: string,
  options?: { tenantId?: string; userId?: string }
) {
  return migrateMutation<T>(table, "update", { deleted_at: new Date().toISOString() }, { id, ...options });
}
