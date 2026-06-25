import { describe, it, expect } from "vitest";
import { isQipActionOverdue } from "@/lib/childcare-schemas";

describe("isQipActionOverdue", () => {
  const today = new Date("2026-04-27T00:00:00Z");

  it("flags past-due open actions", () => {
    expect(isQipActionOverdue({ due_date: "2026-04-20", status: "open" }, today)).toBe(true);
  });
  it("ignores actions due today", () => {
    expect(isQipActionOverdue({ due_date: "2026-04-27", status: "open" }, today)).toBe(false);
  });
  it("never flags complete actions", () => {
    expect(isQipActionOverdue({ due_date: "2020-01-01", status: "complete" }, today)).toBe(false);
  });
  it("never flags cancelled actions", () => {
    expect(isQipActionOverdue({ due_date: "2020-01-01", status: "cancelled" }, today)).toBe(false);
  });
  it("ignores actions without due_date", () => {
    expect(isQipActionOverdue({ status: "open" }, today)).toBe(false);
  });
});
