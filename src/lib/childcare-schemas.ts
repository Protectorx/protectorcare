import { z } from "zod";

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const qipActionSchema = z.object({
  centre_id: z.string().uuid(),
  area_number: z.number().int().min(1).max(7),
  title: z.string().min(3).max(200),
  description: z.string().max(2000).optional(),
  owner_employee_id: z.string().uuid().optional(),
  due_date: dateOnly.optional(),
  priority: z.enum(["low", "medium", "high", "critical"]),
});
export type QipActionInput = z.infer<typeof qipActionSchema>;

export const educatorQualificationSchema = z
  .object({
    employee_id: z.string().uuid(),
    qualification_type: z.enum([
      "wwcc", "first_aid", "cpr", "anaphylaxis", "asthma", "cert_iii", "diploma", "ect",
    ]),
    qualification_number: z.string().max(80).optional(),
    state: z.enum(["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"]).optional(),
    issued_date: dateOnly.optional(),
    expiry_date: dateOnly,
    evidence_attachment_id: z.string().uuid().optional(),
  })
  .refine((d) => d.qualification_type !== "wwcc" || !!d.state, {
    message: "WWCC requires a state.",
    path: ["state"],
  })
  .refine((d) => d.qualification_type !== "wwcc" || !!d.qualification_number, {
    message: "WWCC requires a qualification number.",
    path: ["qualification_number"],
  });
export type EducatorQualificationInput = z.infer<typeof educatorQualificationSchema>;

export const allergyEntrySchema = z
  .object({
    allergen: z.string().min(1).max(100),
    severity: z.enum(["mild", "moderate", "severe", "anaphylaxis"]),
    reaction: z.string().max(500).optional(),
    action_plan_attachment_id: z.string().uuid().optional(),
  })
  .refine((a) => a.severity !== "anaphylaxis" || !!a.action_plan_attachment_id, {
    message: "Anaphylaxis severity requires an action plan upload.",
    path: ["action_plan_attachment_id"],
  });
export type AllergyEntry = z.infer<typeof allergyEntrySchema>;

export const medicalConditionSchema = z.object({
  condition: z.string().min(1).max(200),
  notes: z.string().max(1000).optional(),
  diagnosed_date: dateOnly.optional(),
});

export const childHealthRecordSchema = z
  .object({
    enrolment_id: z.string().uuid(),
    allergies: z.array(allergyEntrySchema),
    medical_conditions: z.array(medicalConditionSchema),
    immunisation_status: z.enum([
      "up_to_date", "catching_up", "medical_exemption", "overdue", "unknown",
    ]),
    immunisation_last_verified: dateOnly.optional(),
    immunisation_next_due: dateOnly.optional(),
    asthma_action_plan_expiry: dateOnly.optional(),
    anaphylaxis_action_plan_expiry: dateOnly.optional(),
    gp_name: z.string().max(100).optional(),
    gp_phone: z.string().max(20).optional(),
    medicare_number: z.string().regex(/^\d{10,11}$/, "Medicare numbers are 10–11 digits").optional(),
    emergency_contact_name: z.string().max(100).optional(),
    emergency_contact_phone: z.string().max(20).optional(),
    emergency_contact_relationship: z.string().max(50).optional(),
    notes: z.string().max(2000).optional(),
  })
  .refine(
    (d) =>
      !d.immunisation_last_verified ||
      !d.immunisation_next_due ||
      d.immunisation_next_due >= d.immunisation_last_verified,
    {
      message: "immunisation_next_due cannot be before immunisation_last_verified.",
      path: ["immunisation_next_due"],
    },
  );
export type ChildHealthRecordInput = z.infer<typeof childHealthRecordSchema>;

export const acecqaAssessmentSchema = z.object({
  centre_id: z.string().uuid(),
  assessed_at: dateOnly,
  overall_rating: z.enum([
    "excellent", "exceeding", "meeting", "working_towards", "significant_improvement_required",
  ]),
  area_ratings: z
    .record(
      z.string().regex(/^[1-7]$/),
      z.enum([
        "excellent", "exceeding", "meeting", "working_towards", "significant_improvement_required",
      ]),
    )
    .refine((r) => Object.keys(r).length === 7, { message: "All 7 areas must be rated." }),
  notes: z.string().max(5000).optional(),
});
export type AcecqaAssessmentInput = z.infer<typeof acecqaAssessmentSchema>;

export const rosteringOverrideSchema = z.object({
  employee_id: z.string().uuid(),
  shift_start: z.string().datetime(),
  shift_end: z.string().datetime(),
  blocked_reasons: z
    .array(
      z.object({
        qualification_type: z.string(),
        reason: z.string(),
        expiry_date: z.string().optional(),
      }),
    )
    .min(1),
  override_justification: z
    .string()
    .min(20, "Provide a meaningful justification (min 20 chars).")
    .max(2000),
});
export type RosteringOverrideInput = z.infer<typeof rosteringOverrideSchema>;

// ── Pure helpers (used by tests + UI) ──────────────────────────

export function isQipActionOverdue(action: {
  due_date?: string | null;
  status: string;
}, today: Date = new Date()): boolean {
  if (!action.due_date) return false;
  if (action.status === "complete" || action.status === "cancelled") return false;
  const todayStr = today.toISOString().slice(0, 10);
  return action.due_date < todayStr;
}

export type RosterReason = {
  qualification_type: string;
  reason: "missing" | "expired";
  expiry_date?: string;
};
export type RosterCheckResult = { ok: boolean; reasons: RosterReason[] };

/** Pure JS mirror of can_roster_educator() — used for unit tests + UI hint. */
export function evaluateCanRoster(
  qualifications: Array<{
    qualification_type: string;
    state?: string | null;
    deleted_at?: string | null;
    status: string;
    expiry_date: string;
  }>,
  shiftStart: Date,
): RosterCheckResult {
  const required = ["wwcc", "first_aid", "cpr"] as const;
  const reasons: RosterReason[] = [];
  const shiftDate = shiftStart.toISOString().slice(0, 10);

  for (const t of required) {
    const candidates = qualifications
      .filter((q) => q.qualification_type === t && !q.deleted_at && q.status === "active")
      .sort((a, b) => (a.expiry_date < b.expiry_date ? 1 : -1));
    if (candidates.length === 0) {
      reasons.push({ qualification_type: t, reason: "missing" });
      continue;
    }
    const latest = candidates[0];
    if (latest.expiry_date < shiftDate) {
      reasons.push({
        qualification_type: t,
        reason: "expired",
        expiry_date: latest.expiry_date,
      });
    }
  }
  return { ok: reasons.length === 0, reasons };
}
