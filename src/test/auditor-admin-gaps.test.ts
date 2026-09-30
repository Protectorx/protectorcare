import { describe, expect, it } from "vitest";
import { chainText, incidentRows, lastQuarter, notificationStanding, packRows, sampleRows, screeningRows, type EvidencePack } from "@/lib/audit-evidence";
import { mapStripeInvoice } from "../../supabase/functions/_shared/billing-invoices";
import { monitoringIssues, type PlatformMonitoring } from "@/lib/platform-monitoring";
import { lifecycle, lifecycleDetail, type TrialStatus } from "@/lib/tenant-billing";
import { postureItems, type Posture } from "@/lib/security-posture";
import { matchingExportRequest, type AuditExportRequest } from "@/lib/admin-design";

const pack: EvidencePack = {
  shifts: 8, shifts_with_notes: 6, open_incidents: 1, active_workers: 3, workers_current: 2, qualifications_expiring_60d: 4,
  chain: { verified_ok: true, anchored_at: "2026-09-01T00:00:00Z", hashed_entries: 10 }, from: "2026-07-01", to: "2026-09-30",
};

describe("evidence pack", () => {
  it("picks the last complete quarter", () => {
    expect(lastQuarter(new Date("2026-09-30T10:00:00Z"))).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(lastQuarter(new Date("2026-02-10T10:00:00Z"))).toEqual({ from: "2025-10-01", to: "2025-12-31" });
  });
  it("states the notes percentage and chain truthfully", () => {
    const rows = Object.fromEntries(packRows(pack, "Harbour Care"));
    expect(rows["Notes filed (%)"]).toBe(75);
    expect(rows["Audit chain"]).toBe("intact");
    expect(Object.fromEntries(packRows({ ...pack, shifts: 0, shifts_with_notes: 0 }, "X"))["Notes filed (%)"]).toBe("no completed shifts");
    expect(chainText(null)).toBe("not yet anchored");
    expect(chainText({ verified_ok: false, anchored_at: "", hashed_entries: 1 })).toBe("BREAK detected");
  });
  it("maps sample and screening rows", () => {
    expect(sampleRows([{ shift_id: "s", shift_date: "2026-09-01", client_name: null, worker_name: "W", has_note: true, checked_in: false, in_geofence: false, billed: true }])[0])
      .toEqual(["s", "2026-09-01", "", "W", "yes", "no", "no", "yes"]);
    expect(screeningRows([{ worker_name: "W", qualification_type: null, qualification_number: null, expiry_date: null, verified: false, standing: "no qualifications recorded" }])[0][5])
      .toBe("no qualifications recorded");
  });
  it("classifies the notification window", () => {
    const now = new Date("2026-09-30T00:00:00Z");
    expect(notificationStanding({ notification_due_at: null, notified_at: null }, now)).toBe("n/a");
    expect(notificationStanding({ notification_due_at: "2026-09-29T00:00:00Z", notified_at: null }, now)).toBe("overdue");
    expect(notificationStanding({ notification_due_at: "2026-10-01T00:00:00Z", notified_at: null }, now)).toBe("due");
    expect(notificationStanding({ notification_due_at: "2026-09-29T00:00:00Z", notified_at: "2026-09-28T00:00:00Z" }, now)).toBe("notified");
    const row = incidentRows([{ incident_id: "i", occurred_at: "2026-09-01", reported_at: null, client_name: "C", incident_type: "injury", severity: "high", status: "open",
      reportable_category: "serious_injury", notification_due_at: "2026-09-02T00:00:00Z", notified_at: null, commission_reference: null, description: "d", resolution_date: null }], now)[0];
    expect(row[9]).toBe("overdue");
  });
});

describe("billing invoices", () => {
  it("maps a Stripe invoice and hides links on drafts", () => {
    const paid = mapStripeInvoice({ id: "in_1", number: "PC-0001", status: "paid", created: 1767225600, total: 12000, amount_paid: 12000, amount_remaining: 0, currency: "aud",
      hosted_invoice_url: "https://h", invoice_pdf: "https://p", billing_reason: "subscription_cycle" });
    expect(paid).toMatchObject({ status: "paid", total_cents: 12000, remaining_cents: 0, currency: "AUD", reason: "Renewal", hosted_url: "https://h", pdf_url: "https://p" });
    const draft = mapStripeInvoice({ id: "in_2", status: "draft", created: 1767225600, total: 500, hosted_invoice_url: "https://h", invoice_pdf: "https://p" });
    expect(draft.hosted_url).toBeNull();
    expect(draft.pdf_url).toBeNull();
    expect(mapStripeInvoice({ id: "in_3", status: "weird", created: 0 }).status).toBe("unknown");
  });
});

const baseMon: PlatformMonitoring = {
  jobs: [{ name: "drain_email_queue", schedule: "*/2 * * * *", active: true, last_run_at: null, last_status: "succeeded", last_message: null, runs_24h: 720, failures_24h: 0 }],
  queues: { email_queued: 0, email_dlq: 0, email_failed_24h: 0, email_sent_24h: 3, webhooks_pending: 0, webhooks_dead_24h: 0, webhooks_delivered_24h: 0,
    workflow_pending_stale: 0, workflow_failed_24h: 0, workflow_done_24h: 0, stripe_events_failed_7d: 0, stripe_events_stuck: 0, dead_letters_unresolved: 0,
    system_events_failed_24h: 0, client_errors_24h: 5, proda_failed: 0 },
  audit_chain: { tenants_checked: 2, broken: 0, broken_tenants: [], last_anchor_at: null },
  checked_at: "2026-09-30T00:00:00Z",
};

describe("monitoring", () => {
  it("reports no issues only when nothing measured is wrong", () => {
    expect(monitoringIssues(baseMon)).toEqual([]);
  });
  it("names failing jobs, an unmeasurable email queue and broken chains", () => {
    const m: PlatformMonitoring = {
      ...baseMon,
      jobs: [{ ...baseMon.jobs[0], failures_24h: 2 }],
      queues: { ...baseMon.queues, email_queued: null },
      audit_chain: { tenants_checked: 2, broken: 1, broken_tenants: [{ tenant: "T", first_break_seq: 4, anchored_at: "" }], last_anchor_at: null },
    };
    const issues = monitoringIssues(m);
    expect(issues.some((i) => i.includes("drain_email_queue"))).toBe(true);
    expect(issues).toContain("Email queue depth could not be measured");
    expect(issues.some((i) => i.startsWith("Audit chain broken"))).toBe(true);
  });
});

const trial = (o: Partial<TrialStatus>): TrialStatus => ({
  state: "trial", lock_reason: null, payment_locked: false, in_grace: false, trial_ends_at: "2026-10-20T00:00:00Z", days_left: 20,
  grace_ends_at: null, grace_days_left: null, stripe_status: null, stripe_trialing: false, first_paid_at: null, ...o,
});

describe("tenant billing lifecycle", () => {
  it("classifies each state", () => {
    expect(lifecycle(trial({}))).toBe("trial");
    expect(lifecycle(trial({ days_left: 3 }))).toBe("trial_ending");
    expect(lifecycle(trial({ state: "paid", in_grace: true, grace_days_left: 4 }))).toBe("grace");
    expect(lifecycle(trial({ state: "paid" }))).toBe("paid");
    expect(lifecycle(trial({ state: "expired", lock_reason: "payment_failed", payment_locked: true }))).toBe("locked");
    expect(lifecycle(trial({ state: "expired", lock_reason: "trial_ended" }))).toBe("trial_ended");
    expect(lifecycle(trial({ state: "exempt" }))).toBe("exempt");
    expect(lifecycleDetail(trial({ state: "paid", in_grace: true, grace_days_left: 1 }))).toMatch(/^1 day of grace left/);
  });
});

describe("security posture", () => {
  const p: Posture = { rls_tables: 10, total_tables: 10, admins: 2, admins_with_mfa: 1, managers: 0, managers_with_mfa: 0, audit_chain: null,
    audit_entries_30d: 0, webhooks_active: 0, webhooks_unsigned: 0, sso_enabled: false, sso_enforced: false, checked_at: "" };
  it("never reports a check as fine that is not", () => {
    const items = Object.fromEntries(postureItems(p).map((i) => [i.label, i]));
    expect(items["Row-Level Security"].ok).toBe(true);
    expect(items["MFA — company admins (enforced at sign-in)"]).toMatchObject({ ok: false, status: "1 of 2 enrolled" });
    expect(items["Audit log hash chain"]).toMatchObject({ ok: false, status: "not yet anchored" });
    expect(items["Single sign-on"].status).toBe("not configured");
  });
});

describe("audit export request matching", () => {
  const r = (o: Partial<AuditExportRequest>): AuditExportRequest => ({
    id: "r", tenant_id: "t", tenant_name: "T", kind: "evidence_pack", period_from: "2026-07-01", period_to: "2026-09-30", reason: "x",
    requested_by: "u", requested_by_name: "U", requested_at: "", status: "approved", decided_by_name: "V", decided_at: "", decision_note: null,
    auto_approved: false, expires_at: "", export_count: 0, last_export_at: null, mine: true, can_decide: false, usable: true, ...o,
  });
  it("matches only my request for the same tenant, kind and period", () => {
    expect(matchingExportRequest([r({})], "t", "evidence_pack", "2026-07-01", "2026-09-30")?.id).toBe("r");
    expect(matchingExportRequest([r({})], "t", "evidence_pack", "2026-07-01", "2026-09-29")).toBeUndefined();
    expect(matchingExportRequest([r({ mine: false })], "t", "evidence_pack", "2026-07-01", "2026-09-30")).toBeUndefined();
    expect(matchingExportRequest([r({ usable: false })], "t", "evidence_pack", "2026-07-01", "2026-09-30")).toBeUndefined();
    expect(matchingExportRequest([r({ kind: "screening_audit", period_from: null, period_to: null })], "t", "screening_audit", null, null)?.id).toBe("r");
  });
});

describe("adversarial review fixes", () => {
  it("scores compliance over completed shifts only (future / cancelled shifts are not counted against the tenant)", async () => {
    const { auditorComplianceScore } = await import("@/lib/audit-evidence");
    expect(auditorComplianceScore({ completed_shifts: 10, non_compliant_completed: 1 })).toBe(90);
    expect(auditorComplianceScore({ completed_shifts: 0, non_compliant_completed: 0 })).toBeNull();
    expect(auditorComplianceScore({ completed_shifts: 4, non_compliant_completed: 4 })).toBe(0);
  });
  it("stamps PRTCAS exports with the exporter, approval reference and approver", async () => {
    const { prtcasExportStamp } = await import("@/lib/audit-evidence");
    const rows = prtcasExportStamp({ id: "req-1", tenant_name: "Harbour Care", reason: "Commission audit", auto_approved: false, decided_by_name: "Sam Riley" },
      "Priya Nair", new Date("2026-09-30T00:00:00Z"));
    const m = Object.fromEntries(rows.filter((r) => r.length === 2) as [string, string][]);
    expect(rows[0][0]).toMatch(/PRTCAS AUDIT EXPORT/);
    expect(m["Exported by"]).toBe("Priya Nair");
    expect(m["Approval reference"]).toBe("req-1");
    expect(m["Approved by"]).toBe("Sam Riley");
    expect(m["Exported at"]).toBe("2026-09-30T00:00:00.000Z");
    const auto = Object.fromEntries(prtcasExportStamp({ id: "r", tenant_name: "T", reason: "x", auto_approved: true, decided_by_name: null }, "P")
      .filter((r) => r.length === 2) as [string, string][]);
    expect(auto["Approved by"]).toMatch(/dual-factor off/);
  });
  it("offers a billing cycle only when Stripe has a price for it", async () => {
    const { cycleAvailable } = await import("@/lib/plan-schemas");
    const p = { monthly_price_cents: 700, annual_price_cents: 7000, stripe_price_monthly_id: "price_m", stripe_price_annual_id: null };
    expect(cycleAvailable(p, "monthly")).toBe(true);
    expect(cycleAvailable(p, "annual")).toBe(false);
    expect(cycleAvailable({ ...p, stripe_price_annual_id: "price_a" }, "annual")).toBe(true);
    expect(cycleAvailable({ ...p, annual_price_cents: null, stripe_price_annual_id: "price_a" }, "annual")).toBe(false);
  });
});
