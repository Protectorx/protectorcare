import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";

export type QualificationType =
  | "first_aid" | "cpr" | "police_check" | "manual_handling"
  | "ndis_worker_screening" | "mental_health_first_aid"
  | "wwcc_nsw" | "wwvp_act" | "blue_card_qld" | "wwcc_vic" | "wwcc_sa" | "wwcc_tas" | "wwcc_nt" | "wwcc_wa"
  | "mandatory_reporter" | "child_protection" | "anaphylaxis_management" | "asthma_first_aid"
  | "identifying_children_at_risk" | "ect_cert3" | "ect_diploma" | "ect_bachelor"
  | "aged_care_quality_standards" | "dementia_training" | "medication_management" | "palliative_care";

export interface EmployeeQualification {
  id: string;
  qualification_type: QualificationType;
  qualification_number: string | null;
  issuing_state: string | null;
  issue_date: string | null;
  expiry_date: string;
  document_url: string | null;
  notes: string | null;
  created_at: string;
  is_expired: boolean;
  days_until_expiry: number;
}

export const QUALIFICATION_LABELS: Record<QualificationType, string> = {
  first_aid: "First Aid",
  cpr: "CPR",
  police_check: "Police Check",
  manual_handling: "Manual Handling",
  ndis_worker_screening: "NDIS Worker Screening",
  mental_health_first_aid: "Mental Health First Aid",
  wwcc_nsw: "Working with Children Check (NSW)",
  wwvp_act: "Working with Vulnerable People (ACT)",
  blue_card_qld: "Blue Card (QLD)",
  wwcc_vic: "Working with Children Check (VIC)",
  wwcc_sa: "Working with Children Check (SA)",
  wwcc_tas: "Working with Children Check (TAS)",
  wwcc_nt: "Ochre Card (NT)",
  wwcc_wa: "Working with Children Card (WA)",
  mandatory_reporter: "Mandatory Reporter Training",
  child_protection: "Child Protection",
  anaphylaxis_management: "Anaphylaxis Management",
  asthma_first_aid: "Asthma First Aid",
  identifying_children_at_risk: "Identifying Children at Risk",
  ect_cert3: "Cert III in Early Childhood Education",
  ect_diploma: "Diploma in Early Childhood Education",
  ect_bachelor: "Bachelor in Early Childhood Education",
  aged_care_quality_standards: "Aged Care Quality Standards",
  dementia_training: "Dementia Training",
  medication_management: "Medication Management",
  palliative_care: "Palliative Care",
};

export const ALL_QUALIFICATION_TYPES = Object.keys(QUALIFICATION_LABELS) as QualificationType[];

export function useEmployeeQualifications(employeeId?: string) {
  return useQuery({
    queryKey: ["employee_qualifications", employeeId],
    queryFn: async () => {
      const { data, error } = await dbRpc("list_employee_qualifications", {
        _employee_id: employeeId,
      });
      if (error) throw error;
      return (data ?? []) as unknown as EmployeeQualification[];
    },
    enabled: !!employeeId,
    staleTime: 30_000,
  });
}

export function useQualificationTypeSegments() {
  return useQuery({
    queryKey: ["qualification_type_segments"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("qualification_type_segments")
        .select("qualification_type, segment");
      if (error) throw error;
      return (data ?? []) as unknown as { qualification_type: QualificationType; segment: string }[];
    },
    staleTime: 5 * 60_000,
  });
}

export function useAddEmployeeQualification(employeeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      qualification_type: QualificationType;
      qualification_number?: string | null;
      issuing_state?: string | null;
      issue_date?: string | null;
      expiry_date: string;
      notes?: string | null;
    }) => {
      const { data, error } = await dbRpc("add_employee_qualification", {
        _employee_id: employeeId,
        _qualification_type: input.qualification_type,
        _qualification_number: input.qualification_number ?? null,
        _issuing_state: input.issuing_state ?? null,
        _issue_date: input.issue_date ?? null,
        _expiry_date: input.expiry_date,
        _notes: input.notes ?? null,
      });
      if (error) throw error;
      return data as unknown as string;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["employee_qualifications", employeeId] });
      // a saved qualification is a new, unchecked row: refresh its check control too (C19)
      qc.invalidateQueries({ queryKey: ["qualification_checks", employeeId] });
      toast.success("Qualification saved");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save qualification"),
  });
}

export function useDeleteEmployeeQualification(employeeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (qualificationId: string) => {
      const { error } = await dbRpc("delete_employee_qualification", {
        _qualification_id: qualificationId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["employee_qualifications", employeeId] });
      qc.invalidateQueries({ queryKey: ["qualification_checks", employeeId] });
      toast.success("Qualification removed");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not remove qualification"),
  });
}
