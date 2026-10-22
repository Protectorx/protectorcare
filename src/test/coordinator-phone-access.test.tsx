// E2E #18: the designated (employee) coordinator on the coordinator phone portal (/m/c).
//  * The "+" menu offers onboarding / importing participants only to staff (manager, company admin,
//    platform admin) — those create participants AND assign them to the caller, which is a manager's
//    decision; a designated coordinator still exports their caseload.
//  * The server's refusal reads as a plain sentence, not a code.
//  * A deliberate sign-out on the phone sign-in page no longer bounces to /login?reason=session_expired
//    (that redirect hid the real "this login isn't linked…" message behind a false "session expired").
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { portalError } from "@/lib/mobile-portal";
import { redirectsOnSessionLoss } from "@/lib/auth-bootstrap";

let roles: string[] = [];
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ hasRole: (r: string) => roles.includes(r) }) }));
vi.mock("@/hooks/use-mobile-portal", () => ({
  usePortalAction: () => ({ mutate: vi.fn(), isPending: false }),
  mcall: vi.fn(),
}));

import { CoordPlus } from "@/pages/mobile/portal/CoordPlus";

const openMenu = () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><CoordPlus /></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /onboard or import|caseload options/i }));
};

beforeEach(() => { roles = []; });

describe("coordinator '+' menu", () => {
  it("a manager coordinator can onboard, import and export", () => {
    roles = ["manager"];
    openMenu();
    expect(screen.getByRole("button", { name: "Onboard a new participant" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import from another system" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export caseload data" })).toBeTruthy();
  });

  it("a designated (employee) coordinator only exports, and is told who adds participants", () => {
    roles = ["employee"];
    openMenu();
    expect(screen.queryByRole("button", { name: "Onboard a new participant" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import from another system" })).toBeNull();
    expect(screen.getByRole("button", { name: "Export caseload data" })).toBeTruthy();
    expect(screen.getByText("New participants are added to your caseload by a manager.")).toBeTruthy();
  });
});

describe("portal errors", () => {
  it("the staff-only onboarding refusal reads as a sentence", () => {
    expect(portalError(new Error("onboarding_staff_only"))).toBe("New participants are added to your caseload by a manager.");
  });
});

describe("session-loss redirect", () => {
  it("does not redirect from the phone sign-in page (it signs out on purpose and says why)", () => {
    expect(redirectsOnSessionLoss("/m/login")).toBe(false);
  });
  it("still redirects from a signed-in screen, and never from the public auth pages", () => {
    expect(redirectsOnSessionLoss("/m/c")).toBe(true);
    expect(redirectsOnSessionLoss("/dashboard")).toBe(true);
    expect(redirectsOnSessionLoss("/login")).toBe(false);
    expect(redirectsOnSessionLoss("/family/portal")).toBe(false);
    expect(redirectsOnSessionLoss("/auditor")).toBe(false);
  });
});
