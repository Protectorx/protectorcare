// SEC9: a shift is completed only through complete_shift. The server decides (shift_completion_rpc_regression.sql pins
// it); these tests pin the browser's side: the wizard calls the server and never writes a shift as completed, an
// offline completion is queued as that server call behind the completion form it rests on, and the server's refusals
// are shown in plain words.
//
// The real offline queue runs against the in-memory Dexie and the session-aware supabase stand-in the other offline
// tests use (helpers/fake-dexie.ts, helpers/fake-supabase-session.ts).
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));

import type FakeDexie from "./helpers/fake-dexie";
import { refuseTable, resetFakeSupabase, sent, serveRpc, signInAs } from "./helpers/fake-supabase-session";
import { offlineDb } from "@/lib/offline/db";
import { startOwnerTracking } from "@/lib/offline/owner";
import { enqueueWrite, hasShiftPendingCompletion, queuedWriteSynced } from "@/lib/offline/sync-queue";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { completeShiftOnServer, completionError, queueShiftCompletion } from "@/lib/shift-completion";

const fake = offlineDb as unknown as FakeDexie;
const A = "user-a-0000";
const T = "tenant-1";

beforeAll(() => startOwnerTracking());
beforeEach(async () => {
  signInAs(null);
  resetFakeSupabase();
  await fake.resetAll();
});

describe("an offline completion", () => {
  it("is queued as the complete_shift call and sent after the form it rests on, naming that form", async () => {
    signInAs(A);
    await enqueueWrite({
      table: "shift_compliance_records", action: "insert", tempId: "rec-temp", tenantId: T, shiftId: "shift-1", userId: A,
      payload: { id: "rec-temp", tenant_id: T, shift_id: "shift-1", status: "completed" },
    });
    await queueShiftCompletion({ shiftId: "shift-1", recordTempId: "rec-temp", userId: A, tenantId: T });
    expect(await hasShiftPendingCompletion("shift-1")).toBe(true);
    expect(await hasShiftPendingCompletion("shift-2")).toBe(false);

    await processSyncQueue();
    const writes = sent().filter((r) => r.kind !== "select" && r.table !== "audit_logs");
    expect(writes.map((r) => `${r.kind}:${r.table}`)).toEqual(["insert:shift_compliance_records", "rpc:complete_shift"]);
    const record = writes[0];
    const call = writes[1];
    expect(call.as).toBe(A);
    expect(call.pinned).toBe(true);
    // the call names the form as the server has it (the wizard gives the form its id, so that is the same id)
    expect(record.rows[0].id).toBe("rec-temp");
    expect(call.rows[0]).toEqual({ p_shift_id: "shift-1", p_compliance_record_id: "rec-temp" });
    expect(await hasShiftPendingCompletion("shift-1")).toBe(false);
    expect(await queuedWriteSynced("rec-temp")).toBe(true);
    // and the browser never wrote the shift itself
    expect(sent().some((r) => r.table === "client_shifts")).toBe(false);
  });

  it("stays queued when the server refuses it, and is not marked done", async () => {
    signInAs(A);
    refuseTable("complete_shift", { code: "22023", message: "completion_needs_evidence: clock in and out" });
    await enqueueWrite({
      table: "complete_shift", action: "rpc", tempId: "c1", tenantId: T, userId: A,
      payload: { p_shift_id: "shift-1", p_compliance_record_id: null },
    });
    await processSyncQueue();
    const item = (await offlineDb.syncQueue.toArray()).find((i) => i.temp_id === "c1");
    expect(item?.status).not.toBe("synced");
    expect(await hasShiftPendingCompletion("shift-1")).toBe(true);
  });

  it("once the server has refused it past its retries, it no longer blocks completing the shift again", async () => {
    signInAs(A);
    await enqueueWrite({
      table: "complete_shift", action: "rpc", tempId: "c2", tenantId: T, userId: A,
      payload: { p_shift_id: "shift-3", p_compliance_record_id: null },
    });
    expect(await hasShiftPendingCompletion("shift-3")).toBe(true);
    const item = (await offlineDb.syncQueue.toArray()).find((i) => i.temp_id === "c2")!;
    await offlineDb.syncQueue.update(item.id!, { status: "failed", retries: item.max_retries });
    expect(await hasShiftPendingCompletion("shift-3")).toBe(false);
    await offlineDb.syncQueue.update(item.id!, { status: "failed", retries: 1 });
    expect(await hasShiftPendingCompletion("shift-3")).toBe(true);
  });

  it("waiting on a form that will never be sent, it no longer blocks completing the shift again", async () => {
    signInAs(A);
    await enqueueWrite({
      table: "shift_compliance_records", action: "insert", tempId: "rec-x", tenantId: T, shiftId: "shift-4", userId: A,
      payload: { id: "rec-x", tenant_id: T, shift_id: "shift-4", status: "completed" },
    });
    await queueShiftCompletion({ shiftId: "shift-4", recordTempId: "rec-x", userId: A, tenantId: T });
    expect(await hasShiftPendingCompletion("shift-4")).toBe(true);
    const form = (await offlineDb.syncQueue.toArray()).find((i) => i.temp_id === "rec-x")!;
    await offlineDb.syncQueue.update(form.id!, { status: "conflict" });
    expect(await hasShiftPendingCompletion("shift-4")).toBe(false);
    await offlineDb.syncQueue.update(form.id!, { status: "failed", retries: 2 });
    expect(await hasShiftPendingCompletion("shift-4")).toBe(true);
  });

  it("never runs a queued call to a server function that is not on the list", async () => {
    signInAs(A);
    await enqueueWrite({
      table: "approve_shift", action: "rpc", tempId: "x1", tenantId: T, userId: A,
      payload: { p_shift_id: "shift-1" },
    });
    await processSyncQueue();
    expect(sent().some((r) => r.kind === "rpc")).toBe(false);
    const item = (await offlineDb.syncQueue.toArray()).find((i) => i.temp_id === "x1");
    expect(item?.status).not.toBe("synced");
  });
});

describe("completing online", () => {
  it("calls complete_shift with the shift and the form, and returns the server's answer", async () => {
    signInAs(A);
    serveRpc("complete_shift", { completed: true, already: false, evidence: "attendance", bill: { billed: true } });
    const res = await completeShiftOnServer("shift-1", "rec-1");
    expect(res.evidence).toBe("attendance");
    expect(sent().filter((r) => r.kind === "rpc").map((r) => [r.table, r.rows[0]])).toEqual([
      ["complete_shift", { p_shift_id: "shift-1", p_compliance_record_id: "rec-1" }],
    ]);
  });

  it("throws the refusal in plain words", async () => {
    signInAs(A);
    refuseTable("complete_shift", { code: "22023", message: "attendance_open: clock out before completing the shift" });
    await expect(completeShiftOnServer("shift-1", null)).rejects.toThrow(/still clocked in/);
  });

  it("names each refusal", () => {
    expect(completionError("completion_needs_evidence: x")).toMatch(/no clock-in and clock-out and no completion form/);
    expect(completionError("shift_not_yours: x")).toMatch(/your own shift/);
    expect(completionError("shift_not_open: this shift is cancelled")).toMatch(/cancelled/);
    expect(completionError("Cannot mark a future-dated shift as completed (shift on 2026-12-25)")).toMatch(/not started yet/);
    expect(completionError("shift_completion_rpc_only: x")).toMatch(/completed from the shift itself/);
    expect(completionError("something else")).toBe("something else");
  });
});

describe("the completion wizard", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../components/compliance/ShiftCompletionWizard.tsx"), "utf8");

  it("completes through the server and never writes the shift as completed", () => {
    // online: only once the form has reached the server; otherwise queued behind it
    expect(src).toMatch(/if \(await queuedWriteSynced\(recordTempId\)\) \{\s*completion = await completeShiftOnServer\(shiftId, \(await resolveServerId\(recordTempId\)\) \?\? null\);/);
    expect(src).toContain("await queueShiftCompletion({ shiftId, recordTempId, userId: user?.id, tenantId: tenantId! });");
    // no direct write of the completed status or the compliance status, online or queued
    expect(src).not.toMatch(/status:\s*"completed",\s*\n\s*compliance_status:\s*"completed"/);
    expect(src).not.toMatch(/compliance_status:\s*"completed"/);
    expect(src).not.toContain("bill_my_completed_shift\"");
    // the shift row is written only for its sync stamp and lock, never queued, never with a status
    expect(src).not.toMatch(/table:\s*"client_shifts"/);
    const shiftWrites = src.match(/updateMutation\("client_shifts",[^)]*\)/g) ?? [];
    expect(shiftWrites.length).toBeGreaterThan(0);
    for (const w of shiftWrites) expect(w).not.toMatch(/\bstatus\s*:/);
    // and it says so before sending when the worker is still clocked in
    expect(src).toContain("const clockedOut = !attendance || !!attendance.check_out;");
  });
});
