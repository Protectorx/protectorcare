// Fixed audit sections the external auditor works through, leaving one note + finding per section.
// Ad-hoc notes on individual records use section_key = "record" (with target_type/target_id) instead.
export const AUDIT_SECTIONS: { key: string; label: string; hint: string }[] = [
  { key: "worker_compliance", label: "Worker compliance", hint: "Screening, qualifications, first-aid, mandatory training currency" },
  { key: "shifts_service", label: "Shift & service delivery", hint: "Rostering, attendance, progress notes, service agreements honoured" },
  { key: "incidents_safeguarding", label: "Incidents & safeguarding", hint: "Incident reporting, SIRS timeliness, safeguarding response" },
  { key: "restrictive_practices", label: "Restrictive practices", hint: "Authorisation, behaviour support plans, reporting" },
  { key: "medication", label: "Medication management", hint: "Charts, administration records, errors and follow-up" },
  { key: "complaints_feedback", label: "Complaints & feedback", hint: "Complaints handling, resolution timeliness, participant feedback" },
  { key: "finance_claims", label: "Financial & claims integrity", hint: "Claim accuracy, price-guide alignment, remittances, conflicts" },
  { key: "documentation", label: "Documentation & records", hint: "Records completeness, retention, privacy and consent" },
];

export const SECTION_LABEL: Record<string, string> = Object.fromEntries(
  AUDIT_SECTIONS.map((s) => [s.key, s.label]),
);
SECTION_LABEL["record"] = "Record-level note";

export const FINDING_META: Record<string, { label: string; tone: "good" | "bad" | "warn" }> = {
  compliant: { label: "Compliant", tone: "good" },
  issue: { label: "Issue found", tone: "bad" },
  observation: { label: "Observation", tone: "warn" },
};

export const RESPONSE_META: Record<string, { label: string; tone: "good" | "bad" | "warn" }> = {
  actioned: { label: "Actioned", tone: "good" },
  reflected: { label: "Reflected", tone: "warn" },
  disputed: { label: "Disputed", tone: "bad" },
};
