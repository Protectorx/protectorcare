import { describe, it, expect, beforeEach } from "vitest";
import { fundingShort, money, offerRange, offerWhen, payRows, statusTag, weekLabel } from "@/lib/worker-work";
import { dequeue, enqueue, flushQueue, queued } from "@/lib/worker-queue";

describe("work hub wording", () => {
  it("labels weeks and offer times like the design", () => {
    expect(weekLabel("2026-08-10")).toBe("Mon 10 – Sun 16 Aug 2026");
    expect(weekLabel("2026-09-28")).toBe("Mon 28 Sep – Sun 4 Oct 2026");
    expect(offerRange("09:00:00", "11:30:00")).toBe("9:00 – 11:30 AM");
    expect(offerRange("10:00", "12:00")).toBe("10:00 AM – 12:00 PM");
    expect(offerWhen("2026-08-14", "09:00", "11:30")).toBe("Fri 14 Aug · 9:00 – 11:30 AM");
    expect(fundingShort("Aged Care · HCP L4")).toBe("HCP L4");
    expect(fundingShort("NDIS · Core")).toBe("NDIS");
    expect(money(1853.012)).toBe("$1,853.01");
    expect(statusTag("queued")).toEqual(["Waiting to sync", "tag-outline"]);
  });

  it("builds pay slip lines from the pay run breakdown", () => {
    const rows = payRows({
      gross: 2216.4, tax: 402, super: 265.97, net: 1853.01, hours: 50,
      breakdown: { schadsLevel: 3, payPoint: 2, superRate: 0.12, shifts: [
        { dayType: "weekday", hours: 40, total: 1800 }, { dayType: "saturday", hours: 6, total: 377.79 },
      ], reimbursements: { km_travel: 38.61 } },
    }, "HESTA");
    expect(rows.map((r) => r.k)).toEqual([
      "Gross earnings", "Ordinary hours (40 h) · SCHADS L3.2", "Saturday (6 h)", "Travel allowance (km)", "Tax withheld", "Super (12% to HESTA)",
    ]);
    expect(rows.find((r) => r.k === "Tax withheld")!.v).toBe("−$402.00");
  });
});

describe("offline queue", () => {
  beforeEach(() => { queued().forEach((q) => dequeue(q.id)); });
  it("sends in order, stops on a network failure and reports refusals", async () => {
    enqueue({ kind: "leave", fn: "a", args: {}, display: { title: "A", sub: "" } });
    enqueue({ kind: "expense", fn: "b", args: {}, display: { title: "B", sub: "" } });
    enqueue({ kind: "unav", fn: "c", args: {}, display: { title: "C", sub: "" } });
    const calls: string[] = [];
    const r = await flushQueue("tok", async (fn) => {
      calls.push(fn);
      if (fn === "b") return { error: { message: "invalid_amount" } };
      if (fn === "c") return { error: { message: "TypeError: Failed to fetch" } };
      return { error: null };
    });
    expect(calls).toEqual(["a", "b", "c"]);
    expect(r.sent.map((i) => i.fn)).toEqual(["a"]);
    expect(r.refused.map((i) => i.item.fn)).toEqual(["b"]);
    expect(queued().map((i) => i.fn)).toEqual(["c"]); // still waiting for signal
  });
});
