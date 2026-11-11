// FIXES7 D23 (verifier F1): one whitespace rule for support item codes, on both sides. The server reads every code
// through public._support_item_code; the Shift authorisations card and the claims list read it through
// supportItemCode. Both are checked against one list of cases: src/test/fixtures/support-item-codes.json here, and the
// same JSON inlined in supabase/tests/subcontractor_claim_two_legs_regression.sql (pin R7K), so a visit whose item is
// padded with a tab or a no-break space is shown, sent, compared and billed as the item it names.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  authorizeShiftArgs, authShiftItem, claimItem, itemChangeNotice, reviewArgs, reviewToast, seenItem, seenShiftItem,
  supportItemCode, type AuthShift, type ReviewClaim, type ReviewResult,
} from "@/lib/subcontractor-claims";

type Case = { name: string; input: string | null; normalised: string | null };
type CodeList = { _about: string; cases: Case[] };

const FIXTURE = join(process.cwd(), "src", "test", "fixtures", "support-item-codes.json");
const SUITE = join(process.cwd(), "supabase", "tests", "subcontractor_claim_two_legs_regression.sql");
const LIST: CodeList = JSON.parse(readFileSync(FIXTURE, "utf8"));

/** The list the SQL suite checks _support_item_code against: the dollar-quoted text assigned to v_codes. (The suite's
 *  header comment also names the tag, so the block is found by its assignment, not by the first pair of tags.) */
function suiteBlocks(): string[] {
  const sql = readFileSync(SUITE, "utf8");
  return [...sql.matchAll(/:=\s*\$support_item_codes\$([\s\S]*?)\$support_item_codes\$::jsonb/g)].map((m) => m[1]);
}

/** The characters the rule strips, as the DB contract lists them (U+0009–U+000D, U+0020, U+00A0, U+1680,
 *  U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF): 25 in all. */
const STRIPPED = new Set<number>([
  ...[0x09, 0x0a, 0x0b, 0x0c, 0x0d], 0x20, 0xa0, 0x1680,
  ...Array.from({ length: 11 }, (_, i) => 0x2000 + i), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
]);

describe("support item codes: the shared list (D23)", () => {
  it("the SQL suite inlines exactly one list, and it is the same JSON as the fixture file", () => {
    const blocks = suiteBlocks();
    expect(blocks).toHaveLength(1);
    expect(JSON.parse(blocks[0])).toEqual(LIST);
  });

  it("the list has the 27 cases the SQL suite counts, each named once", () => {
    expect(LIST.cases).toHaveLength(27);
    expect(new Set(LIST.cases.map((c) => c.name)).size).toBe(27);
  });

  it("the card's rule gives every case's normalised code", () => {
    for (const c of LIST.cases) expect([c.name, supportItemCode(c.input)]).toEqual([c.name, c.normalised]);
  });

  it("strips exactly the 25 listed characters from either end, and no other character (every UTF-16 code unit)", () => {
    expect(STRIPPED.size).toBe(25);
    for (let u = 0; u <= 0xffff; u++) {
      const ch = String.fromCharCode(u);
      const padded = `${ch}X_1${ch}`;
      expect([u, supportItemCode(padded)]).toEqual([u, STRIPPED.has(u) ? "X_1" : padded]);
    }
  });

  it("keeps inner whitespace and letter case; nothing left, or no text at all, is no item", () => {
    expect(supportItemCode("\u00a0a\tb C\u3000")).toBe("a\tb C");
    expect(supportItemCode("\t\u00a0\ufeff")).toBeNull();
    expect(supportItemCode(undefined)).toBeNull();
    expect(supportItemCode(7 as unknown as string)).toBeNull();
  });
});

// Every place the screen reads an item code uses that rule: what a row shows, what it sends back (_seen_item), and the
// claims list's item words. A case's input stands for a code as an older server, or a paste from the price guide,
// could deliver it.
const row = (support_item_number: string | null, support_item_name: string | null = "Item name"): AuthShift => ({
  shift_id: "s1", shift_date: "2026-10-20", start_time: "09:00:00", end_time: "11:00:00", status: "completed",
  client_name: "Dee", employee_name: "Worker", provider_name: null, authorization_status: "pending",
  subcontractor_liability: false, coordinator_done: false, provider_done: false, unit_price: 100, hours: 2, unit: "H", total: 200,
  support_item_number, support_item_name,
});
const mirror = (approved_item: string | null, o: Partial<ReviewClaim> = {}): ReviewClaim => ({
  id: "c1", participant_id: "p1", entity_id: "e1", shift_date: "2026-10-20", hours: 2, service_type: null,
  status: "pending_review", created_at: "2026-10-20T10:00:00Z", participant_name: "Sam", is_complex: false,
  entity_legal_name: "Acme Care Pty Ltd", entity_trading_name: null, delivery_model: "mirror", est_amount: 200,
  shift_amount: null, approved_gross: null, coordinator_done: false, prtcas_done: false, signed_by_me: null,
  next_leg_for_me: "coordinator", approved_item, blocked_reason: null, ...o,
});

describe("support item codes: every reader on the screen uses the rule (D23)", () => {
  it("the Shift authorisations card shows and sends each case as the server reads it", () => {
    for (const c of LIST.cases) {
      const r = row(c.input);
      const shown = authShiftItem(r);
      if (c.normalised === null) {
        expect([c.name, shown]).toEqual([c.name, { kind: "none", number: "", text: "No NDIS support item" }]);
      } else {
        expect([c.name, shown.kind, shown.kind === "item" && shown.number]).toEqual([c.name, "item", c.normalised]);
        expect([c.name, shown.text]).toEqual([c.name, `Support item ${c.normalised} · Item name`]);
      }
      expect([c.name, seenShiftItem(r)]).toEqual([c.name, c.normalised ?? ""]);
      expect([c.name, authorizeShiftArgs(r, "coordinator", true)._seen_item]).toEqual([c.name, c.normalised ?? ""]);
    }
  });

  it("an item's name is tidied by the same rule (B03): padded names trimmed, blank names are no name", () => {
    for (const c of LIST.cases) {
      const shown = authShiftItem(row("01_011_0107_1_1", c.input));
      expect([c.name, shown.kind === "item" && shown.name]).toEqual([c.name, c.normalised]);
    }
  });

  it("the claims list: the item a mirror row shows and sends, its item words, and the dialog's notice", () => {
    for (const c of LIST.cases) {
      const cl = mirror(c.input);
      expect([c.name, seenItem(cl)]).toEqual([c.name, c.normalised ?? ""]);
      expect([c.name, reviewArgs(cl, "reject", { gross: null, feePct: null, feeTier: null, note: "" })._seen_item]).toEqual([c.name, c.normalised ?? ""]);
      expect([c.name, claimItem(cl)]).toEqual([c.name, c.normalised === null ? "No NDIS support item" : `Item ${c.normalised}`]);
      const changed = mirror(c.input, { coordinator_done: true, item_changed: true, approved_gross: 200 });
      expect([c.name, claimItem(changed)]).toEqual([c.name, `Item changed — now ${c.normalised ?? "no NDIS support item"}`]);
      expect([c.name, itemChangeNotice(changed, false)]).toEqual([c.name,
        `The visit's support item changed after the earlier sign-off (${c.normalised === null ? "it now has no NDIS support item" : `it is now ${c.normalised}`}), so that sign-off no longer counts.`]);
    }
  });

  it("the review toasts name the item by the rule (item_changed, and a sign-off recorded on the new item)", () => {
    const res = (status: string, approved_item: string | null, o: Partial<ReviewResult> = {}): ReviewResult => ({
      status, model: "mirror", leg: "coordinator", coordinator_done: true, prtcas_done: false, approved_gross: 200, approved_item,
      amount_reset: false, item_reset: false, remittance_id: null, invoice_id: null, invoice_number: null, billing: null, billing_reason: null, ...o,
    });
    for (const c of LIST.cases) {
      expect([c.name, reviewToast(res("item_changed", c.input)).message]).toEqual([c.name,
        `The visit's support item changed after the earlier sign-off (${c.normalised === null ? "it now has no NDIS support item" : `it is now ${c.normalised}`}), so the earlier sign-off was cleared. Your sign-off was not recorded.`]);
      expect([c.name, reviewToast(res("leg_recorded", c.input, { item_reset: true })).message]).toEqual([c.name,
        `Coordinator sign-off recorded ${c.normalised === null ? "with no NDIS support item" : `for item ${c.normalised}`} at $200.00 — PRTCAS must sign next.`]);
    }
  });
});
