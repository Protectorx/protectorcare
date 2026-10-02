// BR-1 (docs/business-rules.md) — care-provider subcontractors only. Plan-management and
// support-coordination firms have their own portal and registration and are not covered.
//
// A care-provider subcontractor is a business that is NOT registered with the NDIS Quality and Safeguards
// Commission and is NOT an approved aged-care provider, and it operates under PRTCAS. A registration number
// is not asked for. If an applicant gives one, or the NDIS / aged-care provider register lists them, they
// are not a subcontractor: they continue (prefilled) to choose a plan and sign up for their own tenancy.
//
// Browser copy of the rule text. supabase/functions/register-business-entity/index.ts carries the same field
// list and routing (Deno edge functions cannot import from src/), and the database enforces it regardless
// (20261002020600_subcontractor_unregistered_prtcas_only.sql).

/** Fields an applicant might send that carry a registration. Any non-blank value routes them away. */
export const REGISTRATION_FIELDS = [
  "ndis_registration_id",
  "ndis_registration_number",
  "aged_care_registration_id",
  "aged_care_provider_number",
  "registration_number",
] as const;

export const SUBCONTRACTOR_RULE_TITLE = "PRTCAS subcontractors are non-registered providers";

export const SUBCONTRACTOR_RULE_TEXT =
  "Join as a PRTCAS subcontractor if your business is not registered with the NDIS Quality and Safeguards " +
  "Commission and is not an approved aged care provider. PRTCAS onboards you and holds the registration, and " +
  "you can provide care once onboarding is complete and PRTCAS has approved you. We check the NDIS and aged " +
  "care provider registers: a registered business can't be a subcontractor and chooses a plan for its own " +
  "tenancy instead. If you become registered later, you choose a plan and move to your own tenancy after 30 days' notice.";

export const REGISTERED_ROUTE_DECLARED =
  "You told us your business is registered, so you don't join as a PRTCAS subcontractor. " +
  "Choose a plan to set up your own tenancy — we've kept your details.";

export const REGISTERED_ROUTE_REGISTER =
  "The NDIS or aged care provider register lists your business as registered, so you can't join as a PRTCAS " +
  "subcontractor. Choose a plan to set up your own tenancy — we've kept your details.";

/** The registration number an applicant gave, or null when they gave none (the normal subcontractor case). */
export function declaredRegistration(body: Record<string, unknown> | null | undefined): string | null {
  const b = body ?? {};
  for (const k of REGISTRATION_FIELDS) {
    const v = b[k];
    if (v !== null && v !== undefined && String(v).trim() !== "") return String(v).trim();
  }
  return String(b.registration_status ?? "").trim().toLowerCase() === "registered" ? "" : null;
}

// ── handing a registered applicant's details on to plan choice and sign-up ────────────────────────
export type SignupPrefill = { legal_name: string; trading_name?: string; abn?: string; contact_email: string; registration_number?: string };
export const SIGNUP_PREFILL_KEY = "protectorcare:signup_prefill";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const store = (): KV | null => {
  try { return typeof window !== "undefined" ? window.sessionStorage : null; } catch { return null; }
};

export function saveSignupPrefill(p: SignupPrefill, kv: KV | null = store()): void {
  try { kv?.setItem(SIGNUP_PREFILL_KEY, JSON.stringify(p)); } catch { /* storage blocked: the form just starts empty */ }
}

export function readSignupPrefill(kv: KV | null = store()): SignupPrefill | null {
  try {
    const raw = kv?.getItem(SIGNUP_PREFILL_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SignupPrefill>;
    if (typeof v?.legal_name !== "string" || typeof v?.contact_email !== "string") return null;
    return v as SignupPrefill;
  } catch { return null; }
}

// ── in-house coordination for a subcontractor's clients (unlocks at 5 onboarded clients) ──────────
export const COORDINATION_UNLOCK_AT = 5;

export function coordinationProgress(onboarded: number, required = COORDINATION_UNLOCK_AT): { label: string; unlocked: boolean; remaining: number } {
  const n = Math.max(0, Math.floor(onboarded || 0));
  const unlocked = n >= required;
  return {
    unlocked,
    remaining: unlocked ? 0 : required - n,
    label: unlocked
      ? `In-house coordination unlocked — ${n} clients onboarded`
      : `${n} of ${required} clients onboarded — in-house coordination unlocks at ${required}`,
  };
}

// ── leaving PRTCAS (a subcontractor that became registered) ───────────────────────────────────────
export type TransitionStatus = "declared" | "verified" | "notice" | "completed" | "cancelled";

export function transitionStep(status: TransitionStatus | null | undefined, noticeEndsAt?: string | null): string {
  switch (status) {
    case "declared": return "Registration declared — waiting for PRTCAS to verify it.";
    case "verified": return "Registration verified — choose a plan to start your 30-day notice.";
    case "notice": return `30-day notice running${noticeEndsAt ? ` — you move to your own tenancy on ${new Date(noticeEndsAt).toLocaleDateString("en-AU")}` : ""}. Until then you keep operating under PRTCAS and can't claim on your own.`;
    case "completed": return "You've left PRTCAS and operate on your own tenancy and registration.";
    case "cancelled": return "Your last request to leave PRTCAS was cancelled.";
    default: return "You operate under PRTCAS as a non-registered provider.";
  }
}
