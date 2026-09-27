import { describe, it, expect } from "vitest";
import { describeEmailDelivery, describeSendOutcome, type EmailDeliveryRow } from "@/lib/email-delivery";

const NOW = Date.parse("2026-09-29T00:01:00Z");
const row = (status: string, extra: Partial<EmailDeliveryRow> = {}): EmailDeliveryRow => ({
  ref_id: "r1", message_id: "m1", status, error_message: null, resend: false,
  recipient_email: "worker@example.com", requested_at: "2026-09-29T00:00:00Z", status_at: "2026-09-29T00:00:00Z", ...extra,
});

describe("email delivery status — never claims more than happened", () => {
  it("no request → Not sent", () => {
    expect(describeEmailDelivery(null).label).toBe("Not sent");
    expect(describeEmailDelivery(undefined).tone).toBe("neutral");
  });

  it("pending is Queued, and says so when email is not configured", () => {
    expect(describeEmailDelivery(row("pending"), undefined, NOW).label).toBe("Queued");
    const v = describeEmailDelivery(row("pending"), false);
    expect(v.label).toMatch(/not configured/i);
    expect(v.tone).toBe("danger");
  });

  it("a failed attempt is Retrying (the queue retries), a dead letter is Failed", () => {
    expect(describeEmailDelivery(row("failed", { error_message: "SES 500" }), undefined, NOW).label).toBe("Retrying");
    const dlq = describeEmailDelivery(row("dlq", { error_message: "Max retries" }));
    expect(dlq.label).toBe("Failed");
    expect(dlq.detail).toMatch(/Max retries/);
  });

  it("sent is Sent (handed to the provider, not 'delivered')", () => {
    const v = describeEmailDelivery(row("sent", { resend: true }));
    expect(v.label).toBe("Sent");
    expect(v.detail).toMatch(/re-send/);
    expect(v.detail).not.toMatch(/delivered/i);
  });

  it("an email still queued long after its last update is reported as stuck, not 'about a minute'", () => {
    const t0 = Date.parse("2026-09-29T00:00:00Z");
    expect(describeEmailDelivery(row("pending"), undefined, t0 + 5 * 60_000).label).toBe("Queued");
    const v = describeEmailDelivery(row("pending"), undefined, t0 + 45 * 60_000);
    expect(v.label).toBe("Not sent yet");
    expect(v.tone).toBe("danger");
    expect(describeEmailDelivery(row("failed"), undefined, t0 + 45 * 60_000).tone).toBe("danger");
    expect(describeEmailDelivery(row("sent"), undefined, t0 + 45 * 60_000).label).toBe("Sent");
  });

  it("suppressed / bounced / complained are errors", () => {
    for (const s of ["suppressed", "bounced", "complained"]) expect(describeEmailDelivery(row(s)).tone).toBe("danger");
  });
});

describe("send outcome toasts", () => {
  it("single sends", () => {
    expect(describeSendOutcome({ status: "queued" }).message).toBe("Email queued.");
    expect(describeSendOutcome({ status: "queued", delivery_configured: false }).message).toMatch(/not configured/);
    expect(describeSendOutcome({ status: "already_sent" }).message).toMatch(/Resend/);
  });

  it("batch counts, and any failure is not ok", () => {
    const ok = describeSendOutcome({ enqueued: 3, skipped_no_email: 1 });
    expect(ok.ok).toBe(true);
    expect(ok.message).toBe("3 queued, 1 with no email address.");
    expect(describeSendOutcome({ enqueued: 2, failed: 1 }).ok).toBe(false);
    expect(describeSendOutcome(null).ok).toBe(false);
  });
});
