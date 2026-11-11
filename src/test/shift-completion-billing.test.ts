// @vitest-environment node
/**
 * FIXES5 D15: the completion wizard bills through bill_my_completed_shift and shows a visit that wasn't billed in the
 * same words as From Shifts (completionBillingToast -> refusalText; its behaviour is tested on the real bodies in
 * billing-week.test.ts). The wizard itself is too large to render here, so this pins that it hands the server's result to
 * that helper and no longer prints the raw reason code.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(path.resolve(__dirname, "../components/compliance/ShiftCompletionWizard.tsx"), "utf8");

describe("ShiftCompletionWizard billing toast", () => {
  it("passes bill_my_completed_shift's result to completionBillingToast and shows exactly what it returns", () => {
    expect(src).toMatch(/import \{ completionBillingToast, type CompletionBill \} from "@\/lib\/billing-week";/);
    expect(src).toMatch(/const \{ data: bill, error: billErr \} = await dbRpc<CompletionBill>\("bill_my_completed_shift", \{ _shift_id: shiftId \}\);/);
    expect(src).toContain("const billToast = completionBillingToast(bill, shift.clients?.name);");
    expect(src).toContain('if (billToast?.tone === "warning") toast.warning(billToast.message, { description: billToast.description });');
    expect(src).toContain("else if (billToast) toast.success(billToast.message);");
  });
  it("no longer builds its own billing message from the reason code", () => {
    expect(src).not.toMatch(/Reason: \$\{/);
    expect(src).not.toMatch(/\bbill\??\.(reason|billed|existing|week_start)\b/);
    expect(src).not.toContain("wasn't billed automatically");
    expect(src.match(/bill_my_completed_shift/g)?.length).toBe(2); // the comment and the one call
  });
});
