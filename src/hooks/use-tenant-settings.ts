import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { isDemo } from "@/lib/demo-data";
import { toast } from "sonner";
import type { PayItemMapping, PayrollFormat } from "@/lib/payroll-export";

export interface TenantSettings {
  // Number format preferences
  invoice_prefix: string;
  order_prefix: string;
  currency: string;
  currency_symbol: string;
  date_format: string; // "MM/DD/YYYY" | "DD/MM/YYYY" | "YYYY-MM-DD"
  default_tax_rate: number;
  default_payment_terms_days: number;

  // Module field visibility — which columns/fields to show per module
  hidden_fields: Record<string, string[]>; // e.g. { "finance": ["tax_amount"], "hr": ["salary"] }

  // Custom fields per module
  custom_fields: Record<string, { label: string; type: "text" | "number" | "date" }[]>;

  // Module defaults
  default_deal_stage: string;
  default_project_status: string;
  default_task_priority: string;

  // Automations (read by the server): qualification-expiry emails to workers, and the hours an
  // approval request may wait before it escalates (default 48).
  expiry_reminders_enabled?: boolean;
  approval_sla_hours?: number;

  // Payroll export: each SCHADS pay category's pay item in the organisation's payroll system, per format.
  payroll_export_items?: Partial<Record<PayrollFormat, PayItemMapping>>;
  // Missed check-in alerts (sweep_missed_checkins): on unless switched off, and the minutes after a shift's
  // start before an unchecked-in worker is alerted (default 15; the server keeps it within 1 to 240).
  missed_checkin_alerts_enabled?: boolean;
  missed_checkin_grace_minutes?: number;
}

const DEFAULT_SETTINGS: TenantSettings = {
  invoice_prefix: "INV",
  order_prefix: "SO",
  currency: "AUD",
  currency_symbol: "$",
  date_format: "DD/MM/YYYY",
  default_tax_rate: 0,
  default_payment_terms_days: 30,
  hidden_fields: {},
  custom_fields: {},
  default_deal_stage: "new",
  default_project_status: "planning",
  default_task_priority: "medium",
};

const DEMO_SETTINGS: TenantSettings = { ...DEFAULT_SETTINGS };

export function useTenantSettings() {
  const { tenant } = useAuth();
  const queryClient = useQueryClient();
  const demo = isDemo();

  const { data: settings = DEFAULT_SETTINGS, isLoading, error: settingsError, isSuccess } = useQuery({
    queryKey: ["tenant_settings", tenant?.id],
    queryFn: async () => {
      if (!tenant) return DEFAULT_SETTINGS;
      const { data, error } = await supabase
        .from("tenant_settings")
        .select("settings")
        .eq("tenant_id", tenant.id)
        .maybeSingle();
      if (error) throw error;
      if (!data) return DEFAULT_SETTINGS;
      return { ...DEFAULT_SETTINGS, ...(data as any).settings } as TenantSettings;
    },
    enabled: !!tenant && !demo,
    staleTime: 60_000,
  });

  const updateSettings = useMutation({
    mutationFn: async (newSettings: Partial<TenantSettings>) => {
      if (!tenant) throw new Error("No tenant");
      // The whole settings object is written back, so writing on top of defaults after a failed
      // read would wipe every saved setting. Refuse until the real settings have loaded.
      if (!isSuccess) throw new Error("Your settings haven't loaded yet — nothing was saved. Refresh and try again.");
      const merged = { ...settings, ...newSettings };
      const { error } = await supabase
        .from("tenant_settings")
        .upsert({ tenant_id: tenant.id, settings: merged, updated_at: new Date().toISOString() } as any, { onConflict: "tenant_id" });
      if (error) throw error;
      return merged;
    },
    onSuccess: (merged) => {
      queryClient.setQueryData(["tenant_settings", tenant?.id], merged);
    },
    onError: (e: any) => toast.error(e?.message ?? "Something went wrong"),
  });

  const resolved = demo ? DEMO_SETTINGS : settings;

  // Helper: format currency
  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat("en-AU", {
      style: "currency",
      currency: resolved.currency,
    }).format(value);
  };

  // Helper: format date
  const formatDate = (dateStr: string) => {
    if (!dateStr) return "—";
    const d = new Date(dateStr);
    switch (resolved.date_format) {
      case "DD/MM/YYYY":
        return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
      case "YYYY-MM-DD":
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      default: // MM/DD/YYYY
        return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
    }
  };

  // Helper: generate next number
  const generateNumber = (prefix: string, existingCount: number) => {
    return `${prefix}-${String(existingCount + 1).padStart(4, "0")}`;
  };

  // Helper: check if a field is hidden
  const isFieldHidden = (module: string, field: string) => {
    return resolved.hidden_fields[module]?.includes(field) ?? false;
  };

  return {
    settings: resolved,
    isLoading,
    settingsError,
    updateSettings,
    formatCurrency,
    formatDate,
    generateNumber,
    isFieldHidden,
  };
}
