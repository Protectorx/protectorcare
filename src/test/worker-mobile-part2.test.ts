import { beforeEach, describe, expect, it } from "vitest";
import { applySalarySacrifice } from "@/lib/payroll-engine";
import { scheduleOneWithholding } from "@/lib/payg-tax";
import { LOCK_AFTER_MS, disableBiometric, markActive, shouldLock } from "@/lib/biometric-unlock";
import { bankProblems, isoDay, leaveProblems, superProblems } from "@/lib/worker-mobile";

describe("salary-sacrifice super", () => {
  it("moves the chosen share of gross into super before tax, keeping SG on full gross", () => {
    const r = applySalarySacrifice(2000, 10, 0.12, 26);
    expect(r.sacrifice).toBe(200);
    expect(r.taxable).toBe(1800);
    expect(r.tax).toBe(scheduleOneWithholding(1800, "fortnightly", 2)); // ATO Schedule 1 from 1 July 2026
    expect(r.sg).toBe(240);
    expect(r.superTotal).toBe(440);
    expect(r.net).toBe(Math.round((1800 - r.tax) * 100) / 100);
  });

  it("is a no-op at 0% and ignores values that aren't offered", () => {
    const none = applySalarySacrifice(2000, 0, 0.12, 26);
    expect(none).toMatchObject({ sacrifice: 0, taxable: 2000, superTotal: 240 });
    expect(applySalarySacrifice(2000, 7, 0.12, 26).sacrificePct).toBe(0);
  });
});

describe("biometric app lock", () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined' && localStorage.clear) {
      localStorage.clear();
    } else if (typeof localStorage !== 'undefined') {
      Object.keys(localStorage).forEach(key => localStorage.removeItem(key));
    }
  });
  it("never locks when biometric isn't set up", () => {
    expect(shouldLock("e1", Date.now() + 10 * LOCK_AFTER_MS)).toBe(false);
  });
  it("locks after the idle window only for the enrolled worker", () => {
    if (typeof localStorage !== 'undefined' && localStorage.setItem) {
      localStorage.setItem("pc_worker_biometric", JSON.stringify({ credentialId: "AA==", employeeId: "e1" }));
    }
    const t0 = 1_000_000;
    markActive(t0);
    expect(shouldLock("e1", t0 + LOCK_AFTER_MS - 1)).toBe(false);
    expect(shouldLock("e1", t0 + LOCK_AFTER_MS + 1)).toBe(true);
    expect(shouldLock("e2", t0 + LOCK_AFTER_MS + 1)).toBe(false);
    disableBiometric();
    expect(shouldLock("e1", t0 + LOCK_AFTER_MS + 1)).toBe(false);
  });
});

describe("worker forms", () => {
  it("validates bank details", () => {
    expect(bankProblems({ bsb: "062-000", account: "12345678", name: "A Worker" })).toEqual([]);
    expect(bankProblems({ bsb: "0620", account: "12", name: "" })).toHaveLength(3);
  });
  it("validates super details, USI optional", () => {
    expect(superProblems({ fund: "Hostplus", member: "123456", usi: "" })).toEqual([]);
    expect(superProblems({ fund: "Hostplus", member: "123456", usi: "bad usi!" })).toHaveLength(1);
  });
  it("lets sick/FDV leave be backdated but not planned leave", () => {
    const today = new Date(2026, 8, 25);
    const past = new Date(2026, 8, 20);
    expect(leaveProblems({ type: "annual", from: past }, today)[0]).toMatch(/past/);
    expect(leaveProblems({ type: "sick", from: past }, today)).toEqual([]);
    expect(leaveProblems({ type: "fdv", from: past }, today)).toEqual([]);
    expect(leaveProblems({ type: "annual" }, today)[0]).toMatch(/dates/);
    expect(isoDay(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});
