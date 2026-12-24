import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";

// Programs a provider registers for.
export const REGISTRABLE_PROGRAMS = [
  { key: "ndis", label: "NDIS", registrar: "NDIS Commission", numberLabel: "NDIS registration number" },
  // Aged Care Act 2024 (in force 1 Nov 2025): the Aged Care Quality and Safety Commission registers providers; the
  // old Act's "approved provider" is gone. Categories: src/components/admin/AgedCareRegistrationCategories.tsx.
  { key: "aged_care", label: "Aged Care", registrar: "Aged Care Quality and Safety Commission", numberLabel: "Provider registration number" },
] as const;

export type ProgramKey = (typeof REGISTRABLE_PROGRAMS)[number]["key"];

export const PROGRAM_LABEL: Record<string, string> = Object.fromEntries(
  REGISTRABLE_PROGRAMS.map((p) => [p.key, p.label]),
);
export const PROGRAM_NUMBER_LABEL: Record<string, string> = Object.fromEntries(
  REGISTRABLE_PROGRAMS.map((p) => [p.key, p.numberLabel]),
);
export const PROGRAM_REGISTRAR: Record<string, string> = Object.fromEntries(
  REGISTRABLE_PROGRAMS.map((p) => [p.key, p.registrar]),
);

export interface RegisterMatch {
  register_loaded: boolean;
  found: boolean;
  status: string | null;
  legal_name: string | null;
  abn: string | null;
  source: string | null;
  source_version: string | null;
}

export interface ClaimingContext {
  program: string;
  declared: boolean;
  status: "registered" | "unregistered" | null;
  can_claim_directly: boolean;
  verification_pending: boolean;
  verification_method: string | null;   // 'register_auto' | 'manual' | 'platform_admin' | null
  register_match: RegisterMatch | null;
  registration_number: string | null;
  umbrella_tenant_id: string | null;
  umbrella_name: string | null;
}

/**
 * Whether the current tenant may claim a program directly (registered) or must go through its umbrella
 * (unregistered), plus who the umbrella is. Undeclared → fail closed (cannot claim directly). The claim
 * UIs gate their build/submit actions on `can_claim_directly`.
 */
export function useClaimingContext(program: ProgramKey, enabled = true) {
  return useQuery({
    queryKey: ["claiming_context", program],
    queryFn: async () => {
      const { data, error } = await dbRpc<ClaimingContext | null>("get_claiming_context", { _program: program });
      if (error) throw new Error(error.message);
      return (data ?? null) as ClaimingContext | null;
    },
    enabled,
  });
}
