// @vitest-environment node
/**
 * FIXES5 D15, then SEC9: the completion wizard completes and bills through the server (complete_shift, which bills
 * with bill_completed_shift) and shows a visit that wasn't billed in the same words as From Shifts
 * (completionBillingToast -> refusalText; its behaviour is tested on the real bodies in billing-week.test.ts). The wizard
 * itself is too large to render here, so this pins that it hands the server's bill to that helper and no longer prints
 * the raw reason code.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(path.resolve(__dirname, "../components/compliance/ShiftCompletionWizard.tsx"), "utf8");

describe("ShiftCompletionWizard billing toast", () => {
  it("passes complete_shift's bill to completionBillingToast and shows exactly what it returns", () => {
    expect(src).toMatch(/import \{ completionBillingToast \} from "@\/lib\/billing-week";/);
    expect(src).toContain("const bill = completion.bill ?? null;");
    expect(src).toContain("const billToast = completionBillingToast(bill, shift.clients?.name);");
    expect(src).toContain('if (billToast?.tone === "warning") toast.warning(billToast.message, { description: billToast.description });');
    expect(src).toContain("else if (billToast) toast.success(billToast.message);");
  });
  it("no longer builds its own billing message from the reason code, nor bills on its own", () => {
    expect(src).not.toMatch(/Reason: \$\{/);
    expect(src).not.toMatch(/\bbill\??\.(reason|billed|existing|week_start)\b/);
    expect(src).not.toContain("wasn't billed automatically");
    expect(src).not.toMatch(/dbRpc<CompletionBill>\("bill_my_completed_shift"/);
  });
});
