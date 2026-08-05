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
 * Mirrors how a participant's budget balance is actually derived.
 *
 * `budget_ledger` is the single source of truth, and `recompute_funding_bucket_balance` rebuilds
 * both bucket columns from it ABSOLUTELY on every ledger write:
 *
 *     spent     = SUM(amount) WHERE entry_type = 'debit'
 *     committed = GREATEST(0, SUM(commits) - SUM(debits))
 *
 * The first cut of the payment run updated `funding_buckets.spent_amount` directly instead. That
 * looked right in isolation and was verified as right in isolation — but the columns are derived,
 * so the next ledger entry for that bucket (the next shift rostered through commitFunding, say)
 * recomputed them from the ledger and erased the PM spend. The participant's plan silently gained
 * back money that had already left the bank, with no error anywhere.
 *
 * These tests model the recompute, so the invariant under test is the one the database enforces
 * rather than the one the RPC happens to write.
 */
type Entry = { type: "commit" | "debit"; amount: number };

const ALLOCATED = 10000;
const sum = (es: Entry[], t: Entry["type"]) =>
  es.filter((e) => e.type === t).reduce((s, e) => s + e.amount, 0);

/** The recompute trigger, in TypeScript. */
function recompute(entries: Entry[]) {
  const spent = sum(entries, "debit");
  const committed = Math.max(0, sum(entries, "commit") - spent);
  return { spent, committed, remaining: ALLOCATED - spent - committed };
}

// What each RPC appends to the ledger.
const batched = (amount: number): Entry => ({ type: "commit", amount });
const paid = (amount: number): Entry => ({ type: "debit", amount });
/** Cancelling offsets with a negative commit; it never deletes, so the ledger stays append-only. */
const cancelled = (amount: number): Entry => ({ type: "commit", amount: -amount });

describe("funding bucket balance, derived from budget_ledger", () => {
  it("ring-fences the money at batch time so remaining drops immediately", () => {
    expect(recompute([batched(500)])).toEqual({ spent: 0, committed: 500, remaining: 9500 });
  });

  it("turns the commitment into spend on payment, without double-counting it", () => {
    // Only a debit is written. The trigger nets it against the commit, so writing a release too
    // would subtract the amount twice.
    expect(recompute([batched(500), paid(500)])).toEqual({ spent: 500, committed: 0, remaining: 9500 });
  });

  it("keeps the spend when a later, unrelated entry recomputes the bucket", () => {
    // This is the regression. A roster commit for the same participant recomputes both columns
    // from the whole ledger; the PM payment must still be there afterwards.
    const after = recompute([batched(500), paid(500), batched(120)]);
    expect(after.spent).toBe(500);
    expect(after.committed).toBe(120);
    expect(after.remaining).toBe(9380);
  });

  it("returns a cancelled run's money, leaving the budget exactly as it was", () => {
    expect(recompute([batched(800), cancelled(800)])).toEqual({ spent: 0, committed: 0, remaining: 10000 });
  });

  it("tracks several invoices in one run independently", () => {
    const amounts = [100, 250.5, 49.5];
    const entries = [...amounts.map(batched), ...amounts.map(paid)];
    expect(recompute(entries)).toEqual({ spent: 400, committed: 0, remaining: 9600 });
  });

  it("never reports a negative commitment, which would inflate remaining above allocated", () => {
    // GREATEST(0, ...) in SQL. Without the floor, a debit arriving before its commit — or a
    // double release — would make the participant look better funded than they are.
    const after = recompute([paid(300)]);
    expect(after.committed).toBe(0);
    expect(after.remaining).toBe(9700);
  });

  it("leaves the budget untouched for a line with no category, since nothing is written", () => {
    // Such a line is still paid. It is simply not charged to the plan, and the UI says so rather
    // than implying the numbers balance.
    expect(recompute([])).toEqual({ spent: 0, committed: 0, remaining: 10000 });
  });
});
