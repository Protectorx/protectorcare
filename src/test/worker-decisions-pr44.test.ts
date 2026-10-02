// PR #44 owner decisions: the named colleague accepts a swap before the manager sees it; worker uploads
// get their own bucket; swap outcomes go by app notice and SMS (there is no push channel).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { auditorDocumentState } from "@/lib/auditor-documents";
import { isOpenSwap, swapError, swapLine, swapNoticeText, type SwapRow } from "@/lib/shift-swap";
import {
  canOpenWorkerUpload, documentComplianceBucket, DOCUMENT_COMPLIANCE_BUCKETS, WORKER_DOCUMENT_BUCKET,
} from "../../supabase/functions/_shared/worker-document";
import { smsOutcome } from "../../supabase/functions/_shared/billing-grace-sms";

const base: SwapRow = { id: "r", status: "pending_colleague", mine: true, shift_id: "s", shift: "Tue 14 Oct, 9:00am–1:00pm", return_shift: null,
  other_name: "Ben Carter", note: null, decision_reason: null, created_at: "2026-10-02T00:00:00Z", decided_at: null };

describe("shift swap: colleague answers first", () => {
  it("tells the requester they're waiting on the colleague, and the colleague that it's their answer", () => {
    expect(swapLine(base).sub).toBe("Waiting for Ben Carter to accept");
    const theirs = swapLine({ ...base, mine: false, other_name: "Alice Johnson", can_answer: true });
    expect(theirs.title).toBe("Alice Johnson asked you to take Tue 14 Oct, 9:00am–1:00pm");
    expect(theirs.tag).toBe("Your answer");
    expect(theirs.sub).toMatch(/manager decides after you accept/);
  });
  it("after acceptance it is with the manager; a colleague's decline ends it with their reason", () => {
    expect(swapLine({ ...base, status: "pending_manager" }).sub).toBe("Ben Carter accepted — waiting for your manager");
    expect(swapLine({ ...base, status: "pending_manager", mine: false }).sub).toBe("You accepted — waiting for your manager");
    expect(swapLine({ ...base, status: "colleague_declined", colleague_reason: "Away that weekend" }).sub).toBe("Ben Carter declined — Away that weekend. Roster unchanged.");
    expect(swapLine({ ...base, status: "declined", decision_reason: "No cover" }).sub).toMatch(/^Manager declined — No cover/);
  });
  it("open means either pending stage; the phone line never carries a client name", () => {
    expect(isOpenSwap("pending_colleague")).toBe(true);
    expect(isOpenSwap("pending_manager")).toBe(true);
    for (const s of ["approved", "declined", "colleague_declined", "cancelled", "pending"]) expect(isOpenSwap(s)).toBe(false);
    for (const st of ["pending_colleague", "pending_manager", "approved", "declined", "colleague_declined", "cancelled"] as const) {
      const l = swapLine({ ...base, status: st, mine: false });
      expect(`${l.title} ${l.sub}`).not.toMatch(/client/i);
    }
  });
  it("maps the new refusals to plain words", () => {
    expect(swapError("swap_not_pending")).toMatch(/already been answered or decided/);
    expect(swapError("swap_not_found")).toMatch(/isn't there/);
    expect(swapError("reason_too_long")).toMatch(/300/);
    expect(swapError("swap_blocked: Alice can no longer take your shift in return")).toBe("Alice can no longer take your shift in return");
  });
});

describe("shift swap outcome notices", () => {
  it("says what really happened to each text", () => {
    expect(swapNoticeText({ event: "approved", worker: "Ben", channel: "sms", status: "sent", detail: "twilio queued SM1" })).toBe("Text to Ben: sent");
    expect(swapNoticeText({ event: "approved", worker: "Ben", channel: "sms", status: "pending", detail: "not_configured" })).toBe("Text to Ben: not sent yet (not_configured)");
    expect(swapNoticeText({ event: "approved", worker: "Ben", channel: "sms", status: "failed", detail: "invalid_to" })).toBe("Text to Ben: failed (invalid_to)");
    expect(swapNoticeText({ event: "approved", worker: "Ben", channel: "sms", status: "no_contact", detail: "no mobile number on the worker's file" })).toMatch(/not sent — no mobile/);
    expect(swapNoticeText({ event: "approved", worker: "Ben", channel: "sms", status: "suppressed", detail: null })).toBe("Text to Ben: not sent — opted out");
    expect(swapNoticeText({ event: "approved", worker: "Ben", channel: "in_app", status: "sent", detail: null })).toBe("App notice to Ben: sent");
  });
  it("Twilio missing or a STOP never reads as sent", () => {
    expect(smsOutcome({ ok: false, status: 500, data: { error: "not_configured" }, error: null }).status).toBe("pending");
    expect(smsOutcome({ ok: true, status: 200, data: { success: false, skipped: true, reason: "suppressed" }, error: null }).status).toBe("suppressed");
    expect(smsOutcome({ ok: false, status: 409, data: { error: "recipient_opted_out_at_twilio" }, error: null }).status).toBe("failed");
    expect(smsOutcome({ ok: true, status: 200, data: { success: true, status: "queued", sid: "SM1" }, error: null }).status).toBe("sent");
  });
});

describe("worker uploads have their own bucket", () => {
  it("document_compliance files sign from compliance-docs or worker-documents only", () => {
    expect(WORKER_DOCUMENT_BUCKET).toBe("worker-documents");
    expect([...DOCUMENT_COMPLIANCE_BUCKETS]).toEqual(["compliance-docs", "worker-documents"]);
    expect(documentComplianceBucket(null)).toBe("compliance-docs");
    expect(documentComplianceBucket("worker-documents")).toBe("worker-documents");
    expect(documentComplianceBucket("files")).toBeNull();
  });
  it("a worker upload opens for staff or the worker it belongs to", () => {
    expect(canOpenWorkerUpload({ isStaff: true, callerEmployeeIds: [], rowEmployeeId: "e1" })).toBe(true);
    expect(canOpenWorkerUpload({ isStaff: false, callerEmployeeIds: ["e1"], rowEmployeeId: "e1" })).toBe(true);
    expect(canOpenWorkerUpload({ isStaff: false, callerEmployeeIds: ["e2"], rowEmployeeId: "e1" })).toBe(false);
    expect(canOpenWorkerUpload({ isStaff: false, callerEmployeeIds: [], rowEmployeeId: null })).toBe(false);
  });
});

// Round 3 owner decisions ("3 yes 4 auditor read everything").
describe("the colleague is texted when asked (decision 3)", () => {
  const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20261002040500_swap_ask_sms_auditor_worker_documents.sql"), "utf8");
  const request = sql.slice(sql.indexOf("create or replace function public.worker_mobile_request_swap"), sql.indexOf("revoke all on function public.worker_mobile_request_swap"));
  it("goes through the shift_swap_notices + shift-swap-sms path as an 'asked' event", () => {
    expect(sql).toMatch(/check \(event in \('asked', 'colleague_accepted', 'colleague_declined', 'approved', 'declined'\)\)/);
    expect(request).toMatch(/_swap_notify\(v_id, 'asked', _target_employee_id/);
    expect(request).toMatch(/_kick_shift_swap_sms\(\)/);
  });
  it("carries the requester's first name and the day/time only — no client, no note", () => {
    expect(request).toMatch(/split_part\(btrim\(full_name\), ' ', 1\)/);
    const notify = request.slice(request.indexOf("perform public._swap_notify"), request.indexOf("perform public._kick_shift_swap_sms"));
    expect(notify).not.toMatch(/client|_note|full_name/);
    expect(notify).toMatch(/_swap_shift_label\(_shift_id\)/);
  });
});

describe("auditors read worker uploads, read-only (decision 4)", () => {
  it("a worker upload opens for a live-assignment auditor, never for an unconfirmed one", () => {
    expect(canOpenWorkerUpload({ isStaff: false, isLiveAuditor: true, callerEmployeeIds: [], rowEmployeeId: "e1" })).toBe(true);
    expect(canOpenWorkerUpload({ isStaff: false, isLiveAuditor: false, callerEmployeeIds: [], rowEmployeeId: "e1" })).toBe(false);
  });
  it("the auditor view never offers tick-off, and never opens a file that failed its scan", () => {
    const base = { expiry_date: null, verified: false, status: "pending_review", has_file: true, scan_status: "clean" };
    expect(auditorDocumentState(base, "2026-10-02")).toEqual({ badge: { label: "Awaiting check", variant: "outline" }, canView: true, canTickOff: false });
    expect(auditorDocumentState({ ...base, scan_status: "infected" }, "2026-10-02").canView).toBe(false);
    expect(auditorDocumentState({ ...base, expiry_date: "2026-01-01" }, "2026-10-02").badge?.label).toBe("Expired");
    expect(auditorDocumentState({ ...base, verified: true }, "2026-10-02").badge?.label).toBe("Checked");
    expect(auditorDocumentState({ ...base, has_file: false }, "2026-10-02").canView).toBe(false);
  });
  it("print-document gates auditor opens through the database helper with the auditor's own JWT", () => {
    const src = readFileSync(resolve(__dirname, "../../supabase/functions/print-document/index.ts"), "utf8");
    expect(src).toMatch(/userClient\.rpc\("auditor_open_worker_document"/);
    expect(src).toMatch(/isAuditor: await callerIsAuditor\(db, user\.id\), userClient: anon/);
  });
});
