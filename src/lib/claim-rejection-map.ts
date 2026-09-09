// Rejection → cause mapping (phase E, feeding the phase-F ops inbox).
//
// The NDIA outcome file gives a per-line reject code/reason. Admins don't fix
// lines, they fix CAUSES ("12 lines rejected because the price file is stale"
// is ONE problem). This module classifies each rejection into a cause with a
// group key, so the inbox can render one card per cause and the fix resolves
// the group. Classification is PATTERN-based on the NDIA reason text — codes
// vary by channel and change without notice, so patterns are the honest
// primary key and the raw code/reason are always preserved on the claim.
//
// GST derivation lives here too: gst_treatment from the price guide, when
// present, decides the BPR P-code; P2 (GST-free) stays the default because
// NDIS plan-funded supports are GST-free under s38-38 GST Act. Never invent a
// treatment — no data means the default, loudly commented.

export type RejectionCauseKey =
  | "price_mismatch"
  | "no_funds"
  | "participant_not_found"
  | "plan_region_mismatch"
  | "duplicate_claim"
  | "invalid_item"
  | "service_booking_missing"
  | "outside_plan_dates"
  | "cancellation_invalid"
  | "unclassified";

export interface RejectionCause {
  key: RejectionCauseKey;
  label: string;
  suggestedAction: string;
  /** Same groupKey ⇒ same ops-inbox card: cause + the discriminator that makes
   *  one fix apply to the whole group. */
  groupKey: string;
}

interface Rule {
  key: RejectionCauseKey;
  label: string;
  suggestedAction: string;
  patterns: RegExp[];
  /** Extra discriminator appended to the group key (e.g. the item number for
   *  price mismatches — repricing item A doesn't fix item B). */
  groupBy?: (ctx: RejectionContext) => string;
}

export interface RejectionContext {
  rejectCode?: string | null;
  rejectReason?: string | null;
  supportItemNumber?: string | null;
  clientId?: string | null;
}

const RULES: Rule[] = [
  {
    key: "price_mismatch",
    label: "Priced above the payable limit",
    suggestedAction: "Reprice against the current schedule and resubmit the group.",
    patterns: [/price/i, /unit\s*price/i, /exceeds?\s+(the\s+)?(cap|maximum|limit)/i, /reprice/i],
    groupBy: (c) => c.supportItemNumber ?? "unknown-item",
  },
  {
    key: "no_funds",
    label: "Insufficient funds in the plan or period",
    suggestedAction: "Check the funding period balance; discuss a plan review or reduce the claim.",
    patterns: [/insufficient\s+funds?/i, /budget\s+exceeded/i, /no\s+remaining\s+funds?/i, /funds?\s+(not\s+)?available/i],
    groupBy: (c) => c.clientId ?? "unknown-client",
  },
  {
    key: "participant_not_found",
    label: "Participant not recognised",
    suggestedAction: "Verify the NDIS number against the plan paperwork; correct and resubmit.",
    patterns: [/participant\s+not\s+found/i, /ndis\s+number/i, /participant\s+(is\s+)?invalid/i, /unknown\s+participant/i],
    groupBy: (c) => c.clientId ?? "unknown-client",
  },
  {
    key: "plan_region_mismatch",
    label: "Plan or registration mismatch",
    suggestedAction: "Confirm the registration group covers this support and the plan is current.",
    patterns: [/registration/i, /not\s+registered/i, /provider\s+not\s+(authorised|authorized)/i],
  },
  {
    key: "duplicate_claim",
    label: "Duplicate of an already-paid claim",
    suggestedAction: "Match against the paid line; withdraw the duplicate — do not resubmit.",
    patterns: [/duplicate/i, /already\s+(paid|claimed|processed)/i],
  },
  {
    key: "invalid_item",
    label: "Support item not valid",
    suggestedAction: "Check the item against the current catalogue (it may be retired or renamed).",
    patterns: [/invalid\s+(support\s+)?item/i, /item\s+(number\s+)?not\s+(found|valid)/i, /support\s+number/i],
    groupBy: (c) => c.supportItemNumber ?? "unknown-item",
  },
  {
    key: "service_booking_missing",
    label: "No service booking in place",
    suggestedAction: "Create or extend the service booking, then resubmit.",
    patterns: [/service\s+booking/i, /no\s+booking/i],
    groupBy: (c) => c.clientId ?? "unknown-client",
  },
  {
    key: "outside_plan_dates",
    label: "Delivery outside the plan dates",
    suggestedAction: "Check the plan window; if the plan was extended, resubmit once NDIA records it.",
    patterns: [/outside\s+(the\s+)?plan/i, /plan\s+(has\s+)?(ended|expired|lapsed)/i, /before\s+plan\s+start/i],
    groupBy: (c) => c.clientId ?? "unknown-client",
  },
  {
    key: "cancellation_invalid",
    label: "Cancellation claim refused",
    suggestedAction: "Verify the cancellation reason code and that the no-show conditions were met.",
    patterns: [/cancellation/i, /\bCANC\b/, /no[\s-]?show/i],
  },
];

export function mapRejection(ctx: RejectionContext): RejectionCause {
  const haystack = `${ctx.rejectCode ?? ""} ${ctx.rejectReason ?? ""}`.trim();
  for (const rule of RULES) {
    if (rule.patterns.some((p) => p.test(haystack))) {
      const disc = rule.groupBy?.(ctx);
      return {
        key: rule.key,
        label: rule.label,
        suggestedAction: rule.suggestedAction,
        groupKey: disc ? `${rule.key}:${disc}` : rule.key,
      };
    }
  }
  return {
    key: "unclassified",
    label: haystack ? `Rejected: ${haystack.slice(0, 80)}` : "Rejected without a stated reason",
    suggestedAction: "Read the NDIA reason and classify manually; consider adding a mapping rule.",
    // Unclassified rejections group by their raw text so identical unknown
    // reasons still collapse into one card.
    groupKey: `unclassified:${(ctx.rejectReason ?? ctx.rejectCode ?? "none").toLowerCase().slice(0, 60)}`,
  };
}

/** Group mapped rejections for a cause-level summary ("3 causes, 14 lines"). */
export function groupRejections<T extends { cause: RejectionCause }>(
  items: T[],
): Map<string, { cause: RejectionCause; items: T[] }> {
  const groups = new Map<string, { cause: RejectionCause; items: T[] }>();
  for (const item of items) {
    const g = groups.get(item.cause.groupKey);
    if (g) g.items.push(item);
    else groups.set(item.cause.groupKey, { cause: item.cause, items: [item] });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// GST derivation (BPR P-codes)
// ---------------------------------------------------------------------------
// P1 = GST payable, P2 = GST-free, P5 = out of scope. NDIS plan-funded
// supports are GST-free (s38-38), so P2 is the default and gst_treatment only
// overrides when the price guide actually carries a value.
export function deriveGstCode(gstTreatment: string | null | undefined): "P1" | "P2" | "P5" {
  const t = (gstTreatment ?? "").toLowerCase().trim();
  if (!t) return "P2";
  // Negated forms ("non-taxable", "not taxable") are GST-FREE, and must never
  // fall through to the taxable branch via the hyphen/space before "taxable".
  if (/(non[\s-]?|not\s+)taxable/.test(t)) return "P2";
  if (/(^|[^a-z])taxable|gst\s*payable|(^|[^a-z])p1($|[^0-9])/.test(t)) return "P1";
  if (/out\s*of\s*scope|no\s*gst|(^|[^a-z])p5($|[^0-9])/.test(t)) return "P5";
  return "P2";
}
