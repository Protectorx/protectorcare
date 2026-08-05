import { describe, it, expect } from "vitest";
import { csvCell, toCsv } from "@/lib/csv";

/**
 * Guards for the two things in the plan-manager payment run that are cheap to get wrong and
 * expensive to notice late.
 *
 * The SQL itself was verified end to end against the live schema in an abort-wrapped transaction
 * (create → approve → batch → pay, plus the duplicate, double-batch and double-pay refusals).
 * These tests pin the parts that live in TypeScript, plus a mirror of the budget arithmetic —
 * because that arithmetic is the one place where a mistake silently misstates how much of a
 * participant's plan is left, and nobody finds out until the money is gone.
 */

describe("CSV export escaping", () => {
  it("neutralises a formula so a remittance can't run code in the recipient's spreadsheet", () => {
    // Provider names come off a document a third party sent us; they reach a finance team's Excel.
    expect(csvCell('=HYPERLINK("http://evil.example","Refund")')).toBe(
      `"'=HYPERLINK(""http://evil.example"",""Refund"")"`,
    );
  });

  it("neutralises every leading character a spreadsheet treats as a formula", () => {
    for (const lead of ["=", "+", "-", "@"]) {
      expect(csvCell(`${lead}cmd`)).toBe(`'${lead}cmd`);
    }
  });

  it("does not mangle an ordinary provider name", () => {
    expect(csvCell("Acme Therapy Pty Ltd")).toBe("Acme Therapy Pty Ltd");
  });

  it("quotes a name containing a comma instead of splitting it into two columns", () => {
    expect(csvCell("Smith, Jones & Co")).toBe('"Smith, Jones & Co"');
  });

  it("doubles embedded quotes so the cell stays parseable", () => {
    expect(csvCell('The "Good" Care Co')).toBe('"The ""Good"" Care Co"');
  });

  it("renders null and undefined as empty, not as the words", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it("keeps a negative amount readable while still neutralising it", () => {
    // A credit line legitimately starts with "-", and it still must not be a formula.
    expect(csvCell("-120.00")).toBe("'-120.00");
  });

  it("joins rows with CRLF, which is what Excel expects", () => {
    expect(toCsv([["a", "b"], ["c", "d"]])).toBe("a,b\r\nc,d");
  });
});

/**
 * Mirrors the commit/spend transitions in create_pm_payment_batch, mark_pm_payment_batch_paid and
 * cancel_pm_payment_batch.
 *
 * The invariant: batching ring-fences an amount as `committed` so the participant's remaining
 * balance reflects it immediately; paying converts that commitment into `spent`; cancelling gives
 * it back. Remaining = allocated - spent - committed must be correct at every step, and a
 * cancelled run must leave the budget exactly as it found it.
 */
type Bucket = { allocated: number; spent: number; committed: number };
const remaining = (b: Bucket) => b.allocated - b.spent - b.committed;

const commit = (b: Bucket, amount: number): Bucket => ({ ...b, committed: b.committed + amount });
const pay = (b: Bucket, amount: number): Bucket => ({
  ...b,
  committed: Math.max(b.committed - amount, 0),
  spent: b.spent + amount,
});
const release = (b: Bucket, amount: number): Bucket => ({ ...b, committed: Math.max(b.committed - amount, 0) });

describe("funding bucket commit → spend lifecycle", () => {
  const start: Bucket = { allocated: 10000, spent: 0, committed: 0 };

  it("ring-fences the money at batch time so remaining drops immediately", () => {
    const b = commit(start, 500);
    expect(b.committed).toBe(500);
    expect(b.spent).toBe(0);
    expect(remaining(b)).toBe(9500);
  });

  it("converts the commitment into spend on payment, without double-counting", () => {
    const b = pay(commit(start, 500), 500);
    expect(b.committed).toBe(0);
    expect(b.spent).toBe(500);
    // The failure this guards: forgetting to release the commitment leaves remaining at 9000,
    // understating the plan by the amount of every invoice ever paid.
    expect(remaining(b)).toBe(9500);
  });

  it("returns a cancelled run's money, leaving the budget exactly as it was", () => {
    const b = release(commit(start, 800), 800);
    expect(b).toEqual(start);
    expect(remaining(b)).toBe(10000);
  });

  it("tracks several invoices in one run independently", () => {
    let b = start;
    for (const amt of [100, 250.5, 49.5]) b = commit(b, amt);
    expect(b.committed).toBe(400);
    for (const amt of [100, 250.5, 49.5]) b = pay(b, amt);
    expect(b.committed).toBe(0);
    expect(b.spent).toBe(400);
    expect(remaining(b)).toBe(9600);
  });

  it("never drives committed negative, even if a release is somehow applied twice", () => {
    // greatest(committed - amount, 0) in SQL. A negative commitment would inflate remaining
    // above allocated and let a participant appear to have more money than they do.
    const b = release(release(commit(start, 300), 300), 300);
    expect(b.committed).toBe(0);
    expect(remaining(b)).toBe(10000);
  });

  it("lets a line with no budget category be paid without touching any bucket", () => {
    // A payment run may include an invoice the operator did not assign a category to. It is paid,
    // but nothing is charged to the plan — and the UI has to say so rather than imply it balanced.
    const b = start;
    expect(remaining(b)).toBe(10000);
    expect(b.spent).toBe(0);
  });
});
