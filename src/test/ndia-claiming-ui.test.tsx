// PRODA1: the "Send claims to NDIA from the app" switch (Settings, Company) and the claims screen's note.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const auth = vi.hoisted(() => ({
  tenant: { id: "t1", name: "Harbour Care", ndia_claiming_enabled: false } as Record<string, unknown> | null,
  roles: ["company_admin"] as string[],
  retryUserData: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ ...auth, hasRole: (r: string) => auth.roles.includes(r) }),
}));

const rpc = vi.hoisted(() => ({ calls: [] as { name: string; args: unknown }[], error: null as { message: string } | null }));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: vi.fn(async (name: string, args: unknown) => {
    rpc.calls.push({ name, args });
    return { data: rpc.error ? null : { changed: true }, error: rpc.error };
  }),
}));

const registration = vi.hoisted(() => ({ canClaim: true, isLoading: false, ctx: { can_claim_directly: true } as Record<string, unknown> | null }));
vi.mock("@/components/registration/ClaimingGate", () => ({ useCanClaimDirectly: () => ({ ...registration }) }));

import { NdiaClaimingCard } from "@/components/settings/NdiaClaimingCard";
import { NdiaSendingNote } from "@/components/client-management/NdiaSendingNote";
import { ndiaClaimingOn, ndiaClaimingSaveError } from "@/lib/ndia-claiming";

beforeEach(() => {
  auth.tenant = { id: "t1", name: "Harbour Care", ndia_claiming_enabled: false };
  auth.roles = ["company_admin"];
  auth.retryUserData.mockReset();
  rpc.calls = [];
  rpc.error = null;
  registration.canClaim = true;
  registration.isLoading = false;
  registration.ctx = { can_claim_directly: true };
  toast.success.mockReset();
});

const theSwitch = () => screen.getByRole("switch", { name: "Send claims to NDIA from the app" });

describe("the setting in Settings, Company", () => {
  it("is off by default, and a company admin turns it on", async () => {
    render(<NdiaClaimingCard />);
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Off: no claim is sent to the NDIA from the app.")).toBeTruthy();
    fireEvent.click(theSwitch());
    await waitFor(() => expect(auth.retryUserData).toHaveBeenCalledTimes(1));
    expect(rpc.calls).toEqual([{ name: "set_tenant_ndia_claiming", args: { _enabled: true } }]);
    expect(toast.success).toHaveBeenCalledWith("Sending claims to the NDIA from the app is on. Direct lodgement isn't available yet.");
  });

  it("is turned off the same way", async () => {
    auth.tenant = { id: "t1", ndia_claiming_enabled: true };
    render(<NdiaClaimingCard />);
    expect(theSwitch().getAttribute("aria-checked")).toBe("true");
    // it never says claims can be sent now
    expect(screen.getByText("On: the app may send your claims to the NDIA once direct lodgement is available.")).toBeTruthy();
    expect(screen.queryByText(/can now be sent|claims can be sent from the app/i)).toBeNull();
    fireEvent.click(theSwitch());
    await waitFor(() => expect(auth.retryUserData).toHaveBeenCalledTimes(1));
    expect(rpc.calls).toEqual([{ name: "set_tenant_ndia_claiming", args: { _enabled: false } }]);
    expect(toast.success).toHaveBeenCalledWith("Sending claims to the NDIA from the app is off.");
  });

  it("cannot be changed by anyone but a company admin", () => {
    for (const roles of [["manager"], ["platform_admin"], ["viewer"], []]) {
      auth.roles = roles;
      const { unmount } = render(<NdiaClaimingCard />);
      expect((theSwitch() as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText("Only a company admin can change this.")).toBeTruthy();
      fireEvent.click(theSwitch());
      unmount();
    }
    expect(rpc.calls).toEqual([]);
  });

  it("says why when the server refuses, and keeps the old value", async () => {
    rpc.error = { message: "forbidden: only a company admin of the organisation can change this" };
    render(<NdiaClaimingCard />);
    fireEvent.click(theSwitch());
    expect((await screen.findByRole("alert")).textContent).toBe("Only a company admin of your organisation can change this.");
    expect(auth.retryUserData).not.toHaveBeenCalled();
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it("says when the organisation is not verified as NDIS-registered, and that direct lodgement is not available yet", () => {
    registration.canClaim = false;
    registration.ctx = { declared: true, can_claim_directly: false };
    render(<NdiaClaimingCard />);
    expect(screen.getByText(/isn't verified as registered for the NDIS/)).toBeTruthy();
    expect(screen.getByText(/Direct PRODA lodgement isn't available yet/)).toBeTruthy();
  });

  it("does not call the organisation unverified when its registration could not be read", () => {
    registration.canClaim = false;
    registration.ctx = null;
    render(<NdiaClaimingCard />);
    expect(screen.queryByText(/isn't verified as registered for the NDIS/)).toBeNull();
  });

  it("reads an organisation with no value, or none loaded, as off", () => {
    expect(ndiaClaimingOn(null)).toBe(false);
    expect(ndiaClaimingOn(undefined)).toBe(false);
    expect(ndiaClaimingOn({})).toBe(false);
    expect(ndiaClaimingOn({ ndia_claiming_enabled: null })).toBe(false);
    expect(ndiaClaimingOn({ ndia_claiming_enabled: true })).toBe(true);
  });

  it("turns the server's refusals into plain words", () => {
    expect(ndiaClaimingSaveError("auditor_read_only")).toBe("Auditor access is read-only, so this can't be changed.");
    expect(ndiaClaimingSaveError("not_authenticated")).toBe("Sign in again to change this.");
    expect(ndiaClaimingSaveError("forbidden: only a company admin of the organisation can change this")).toBe("Only a company admin of your organisation can change this.");
    expect(ndiaClaimingSaveError("network down")).toBe("Couldn't save: network down");
  });
});

describe("the NDIS claims screen's note", () => {
  const show = () => render(<MemoryRouter><NdiaSendingNote /></MemoryRouter>);

  it("tells a manager it is off and who can turn it on", () => {
    auth.roles = ["manager"];
    show();
    const note = screen.getByTestId("ndia-sending-note");
    expect(note.textContent).toBe(
      "Sending claims to the NDIA from the app is off for your organisation; a company admin can turn it on in Settings. Lodge claims with the Bulk Claim CSV in myplace.",
    );
    expect(note.querySelector("a")).toBeNull();
  });

  it("links a company admin to the setting", () => {
    show();
    const link = screen.getByRole("link", { name: "Settings, Company" });
    expect(link.getAttribute("href")).toBe("/settings?tab=company");
  });

  it("is off while the organisation is not loaded", () => {
    auth.tenant = null;
    show();
    expect(screen.getByTestId("ndia-sending-note").textContent).toMatch(/^Sending claims to the NDIA from the app is off/);
  });

  it("says when it is on that direct lodgement still needs vendor registration", () => {
    auth.tenant = { id: "t1", ndia_claiming_enabled: true };
    show();
    expect(screen.getByTestId("ndia-sending-note").textContent).toBe(
      "Sending claims to the NDIA from the app is on. Direct PRODA lodgement isn't available yet: it needs Services Australia software-vendor registration. Until then, lodge claims with the Bulk Claim CSV in myplace.",
    );
  });

  it("is on the claims screen, which offers no direct submission", () => {
    const src = readFileSync("src/components/client-management/NDISClaimsManager.tsx", "utf8");
    expect(src).toMatch(/<NdiaSendingNote \/>/);
    expect(src).not.toMatch(/functions\.invoke\(\s*["']submit-proda-claims/);
  });

  it("is on the Company tab of Settings", () => {
    const src = readFileSync("src/pages/Settings.tsx", "utf8");
    const company = src.slice(src.indexOf('<TabsContent value="company"'), src.indexOf('<TabsContent value="customize"'));
    expect(company).toMatch(/<NdiaClaimingCard \/>/);
  });
});
