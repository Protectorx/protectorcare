// Board task Q16: on a phone (375 px) Client Management's header actions ran past the right edge: the actions box
// kept the width of all its controls on one line (shrink-0), so its own wrapping never happened. The box is now no
// wider than the header row (max-w-full), so the controls wrap inside it, on every page that uses ModuleHeader.
// jsdom does no layout, so this pins the classes that make the wrap possible.
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ModuleHeader } from "@/components/ModuleHeader";

describe("module header actions", () => {
  it("wrap inside a box no wider than the header row", () => {
    render(<ModuleHeader title="Client Management" actions={<><button type="button">New NDIS Plan</button><button type="button">Programme</button></>} />);
    const box = screen.getByTestId("module-header-actions");
    for (const c of ["flex", "flex-wrap", "max-w-full"]) expect(box.className.split(/\s+/)).toContain(c);
    expect(box.parentElement?.className).toMatch(/\bflex-wrap\b/);
  });

  it("Client Management's programme select never outgrows the row and has a name", () => {
    const s = readFileSync(join(process.cwd(), "src/pages/ClientManagement.tsx"), "utf8");
    expect(s).toContain('<SelectTrigger className="w-[220px] max-w-full" aria-label="Care programme">');
  });
});
