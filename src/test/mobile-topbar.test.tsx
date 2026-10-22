// Back-office top bar on a phone (E2E #20): at 412px the fixed 288px search input pushed the bell and
// the account menu off-screen and made every AppLayout page scroll sideways. Below `sm` the search is
// now an icon that opens a full-width search bar over the header; at `sm` and up it is the inline
// input again, narrower until `lg`. jsdom has no layout, so the widths are pinned as class contracts
// and the phone flow (open, search, choose, close) is exercised for real.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t1", is_platform: false }, tenantId: "t1", roles: ["company_admin"], isReadOnly: false }),
}));
vi.mock("@/hooks/use-tenant-modules", () => ({ useTenantModules: () => ({ isModuleEnabled: () => true }) }));
vi.mock("@/hooks/useComplianceDocsAccess", () => ({ useComplianceDocsAccess: () => ({ eligible: false }) }));
const searchRecords = vi.fn();
vi.mock("@/lib/search/record-search", async (orig) => ({
  ...(await orig<typeof import("@/lib/search/record-search")>()),
  searchRecords: (...a: unknown[]) => searchRecords(...a),
}));

import { GlobalSearch } from "@/components/GlobalSearch";

function Where() {
  const { pathname } = useLocation();
  return <p data-testid="where">{pathname}</p>;
}

function mount() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <GlobalSearch />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>,
  );
}

describe("GlobalSearch on a phone", () => {
  beforeEach(() => { searchRecords.mockReset(); searchRecords.mockResolvedValue([]); });

  it("shows an icon on phones and the inline input only from sm up — never a fixed 288px input", () => {
    mount();
    const open = screen.getByRole("button", { name: "Search modules and records" });
    expect(open.className).toMatch(/\bsm:hidden\b/);
    const box = screen.getByTestId("global-search");
    expect(box.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(box.className).toMatch(/\bsm:block\b/);
    const input = screen.getByRole("combobox");
    expect(input.className).toMatch(/\bw-full\b/);
    expect(input.className).toMatch(/\bsm:w-56\b/);
    expect(input.className).toMatch(/\blg:w-72\b/);
    expect(input.className.split(/\s+/)).not.toContain("w-72");
  });

  it("the icon opens a full-width bar over the header, focused, that searches and closes on Escape", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Search modules and records" }));
    const box = screen.getByTestId("global-search");
    expect(box).toHaveAttribute("data-mobile-open", "true");
    expect(box.className).toMatch(/\bfixed\b/);
    expect(box.className).toMatch(/\binset-x-0\b/);
    const input = screen.getByRole("combobox");
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "payroll" } });
    const list = await screen.findByRole("listbox", { name: "Search results" });
    // Full width under the bar on a phone, the old 320px dropdown from sm up.
    expect(list.className).toMatch(/\bw-full\b/);
    expect(list.className).toMatch(/\bsm:w-80\b/);
    expect(screen.getByRole("option", { name: /Payroll/ })).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByTestId("global-search")).not.toHaveAttribute("data-mobile-open");
  });

  it("choosing a result navigates and closes the phone bar", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Search modules and records" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "payroll" } });
    fireEvent.click(await screen.findByRole("option", { name: /Payroll/ }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/payroll"));
    expect(screen.getByTestId("global-search")).not.toHaveAttribute("data-mobile-open");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Close and a tap outside both dismiss the phone bar", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Search modules and records" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("global-search")).not.toHaveAttribute("data-mobile-open");

    fireEvent.click(screen.getByRole("button", { name: "Search modules and records" }));
    fireEvent.mouseDown(document.body);
    expect(screen.getByTestId("global-search")).not.toHaveAttribute("data-mobile-open");
  });
});

describe("AppLayout header fits a 360px phone", () => {
  const src = (f: string) => readFileSync(resolve(__dirname, "..", f), "utf8");

  it("the menu button and search never shrink (or get covered); only the sync chip on the right may shorten", () => {
    // Reviewer follow-up: with a left side that could shrink, a long sync-status chip ("12 need attention
    // Retry") slid over the menu button and search icon at 390–412px and pushed the page to 380px at 360px.
    const layout = src("components/AppLayout.tsx");
    expect(layout).toMatch(/<div className="flex shrink-0 items-center gap-2">\s*\{\/\*[\s\S]*?\*\/\}\s*<SidebarTrigger/);
    expect(layout).toContain('<div className="flex min-w-0 items-center justify-end gap-1 sm:gap-3">');
    // Everything else on the right keeps its size.
    expect(src("components/admin/GlobalControlWizard.tsx")).toMatch(/className="h-8 w-8 shrink-0" title="Control Wizard"/);
    expect(src("components/NotificationCenter.tsx")).toMatch(/size="icon" className="relative shrink-0"/);
    expect(src("components/AccountMenu.tsx")).toMatch(/relative flex h-8 w-8 shrink-0/);
    // The chip is the one that may shorten.
    expect(src("components/OfflineIndicator.tsx")).toMatch(/className=\{`flex min-w-0 max-w-full items-center[^`]*overflow-hidden/);
  });

  it("header popovers and sheets are capped at the screen width", () => {
    expect(src("components/NotificationCenter.tsx")).toContain("max-w-[calc(100vw-1rem)]");
    expect(src("components/admin/GlobalControlWizard.tsx")).toContain('w-[400px] max-w-full');
  });
});
