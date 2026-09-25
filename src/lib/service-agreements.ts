// Service-agreement register helpers (pure; used by the register and its tests).

export type AgreementLine = {
  item_code?: string | null;
  description: string;
  category?: string | null;
  hours?: number | null;
  unit_price?: number | null;
  amount?: number | null;
};

export type AgreementStatus = "draft" | "sent" | "signed" | "superseded" | "ended" | "cancelled";
export type Threshold = "ok" | "ending" | "over_80" | "exhausted" | null;

export type RegisterRow = {
  id: string; client_id: string; client_name: string; care_plan_id: string | null; parent_id: string | null;
  version: number; status: AgreementStatus; start_date: string | null; end_date: string | null;
  total_value: number; spent: number | null; pct_used: number | null; threshold: Threshold;
  lines: AgreementLine[]; notes: string | null; sent_at: string | null; signed_at: string | null;
  signed_document_id: string | null; open_variation_id: string | null; created_at: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Amount for a line: the given amount, else hours × unit price (mirrors _agreement_lines). */
export function lineAmount(l: AgreementLine): number {
  if (l.amount != null && !Number.isNaN(Number(l.amount))) return round2(Number(l.amount));
  return round2((Number(l.hours) || 0) * (Number(l.unit_price) || 0));
}

export function linesTotal(lines: AgreementLine[]): number {
  return round2(lines.reduce((s, l) => s + lineAmount(l), 0));
}

export const THRESHOLD_LABEL: Record<Exclude<Threshold, null>, string> = {
  ok: "On track",
  ending: "Ends within 30 days",
  over_80: "Over 80% used — vary",
  exhausted: "Fully used — vary now",
};

export const STATUS_LABEL: Record<AgreementStatus, string> = {
  draft: "Draft", sent: "Sent for signing", signed: "Signed", superseded: "Superseded", ended: "Ended", cancelled: "Cancelled",
};

const ERRORS: Record<string, string> = {
  not_draft: "Only a draft can be edited or sent.",
  not_signable: "This agreement can’t be signed in its current state.",
  only_signed_can_be_varied: "Only a signed agreement can be varied.",
  variation_already_open: "A variation is already in progress for this agreement.",
  reason_required: "Say why the agreement is being varied.",
  end_before_start: "The end date is before the start date.",
  negative_amount: "Line amounts can’t be negative.",
  invalid_file_path: "The signed copy didn’t upload to the right place — try again.",
  not_cancellable: "Only a draft or sent agreement can be cancelled.",
  read_only: "Your access is read-only.",
};

export function agreementError(msg: string | undefined): string {
  const m = (msg ?? "").trim();
  return ERRORS[m] ?? (m || "Something went wrong.");
}

/** Which actions a staff member can take on a row. */
export function agreementActions(r: Pick<RegisterRow, "status" | "open_variation_id">) {
  return {
    edit: r.status === "draft",
    send: r.status === "draft",
    sign: r.status === "draft" || r.status === "sent",
    vary: r.status === "signed" && !r.open_variation_id,
    cancel: r.status === "draft" || r.status === "sent",
  };
}
