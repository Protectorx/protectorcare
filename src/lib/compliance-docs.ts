// Canonical compliance documents tracked for care workers (esp. subcontractor/umbrella
// workers). Recorded in public.document_compliance; when a doc is marked blocks_shifts and is
// expired/missing, the allocation engine hard-blocks rostering (see worker-allocation-engine)
// and the contractor oversight dashboard flags it. `universal` = required for every worker;
// otherwise conditional on participant needs / duties.
export interface ComplianceDocType {
  code: string;
  label: string;
  universal: boolean;
}

export const REQUIRED_COMPLIANCE_DOCS: ComplianceDocType[] = [
  { code: "worker_screening", label: "NDIS Worker Screening Check", universal: true },
  { code: "police_check", label: "National Police Check", universal: true },
  { code: "public_liability", label: "Public Liability insurance", universal: true },
  { code: "professional_indemnity", label: "Professional Indemnity insurance", universal: true },
  { code: "workcover", label: "WorkCover insurance", universal: true },
  { code: "cert_iii", label: "Certificate III (per participant needs)", universal: false },
  { code: "cert_iv", label: "Certificate IV (per participant needs)", universal: false },
  { code: "car_insurance", label: "Comprehensive car insurance (if transporting participants)", universal: false },
];

/** Human-readable checklist for onboarding prompts / disclosures. */
export function complianceChecklist(): string {
  return REQUIRED_COMPLIANCE_DOCS
    .map((d) => `- ${d.label}${d.universal ? "" : " — if applicable"}`)
    .join("\n");
}
