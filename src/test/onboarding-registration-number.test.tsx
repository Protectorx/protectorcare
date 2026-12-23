// M04: onboarding refuses an NDIS registration number the NDIA bulk claim file would refuse, and stores a valid
// one as digits only (the same rule as Admin, Registration and the bulk claim file).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { invoke, rpc, toastFns } = vi.hoisted(() => ({
  invoke: vi.fn(), rpc: vi.fn(), toastFns: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", user_metadata: { company_name: "Harbour Care", full_name: "Hana" } }, tenant: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) }, rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/components/onboarding/GuidedOnboardingWizard", () => ({ GuidedOnboardingWizard: () => null }));

import { OnboardingWizard } from "@/components/OnboardingWizard";

const continueBtn = () => screen.getByRole("button", { name: /Continue/ });
const createBtn = () => screen.getByRole("button", { name: /Create Workspace/ });

/** Through to the registration step (NDIS), as a registered provider, with this number. */
function registeredWith(number: string) {
  render(<OnboardingWizard onComplete={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Get Started/ }));
  fireEvent.click(continueBtn());
  fireEvent.click(continueBtn());
  fireEvent.click(continueBtn());
  fireEvent.click(screen.getByRole("button", { name: /we're a registered/ }));
  fireEvent.change(screen.getByPlaceholderText("e.g. 4050012345"), { target: { value: number } });
}

beforeEach(() => {
  invoke.mockReset(); rpc.mockReset();
  Object.values(toastFns).forEach((f) => f.mockReset());
  rpc.mockResolvedValue({ data: null, error: null });
  invoke.mockResolvedValue({ data: { success: true, tenant_id: "t1" }, error: null });
});

describe("Onboarding: the NDIS registration number", () => {
  it("refuses a number the bulk claim file would refuse", () => {
    registeredWith("4-123");
    expect(screen.getByText(/9 or 10 digits starting 405/)).toBeTruthy();
    expect(createBtn().hasAttribute("disabled")).toBe(true);
  });

  it("stores a valid number as digits only", async () => {
    registeredWith("4050 012-345");
    expect(screen.queryByText(/9 or 10 digits starting 405/)).toBeNull();
    expect(createBtn().hasAttribute("disabled")).toBe(false);
    fireEvent.click(createBtn());
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("set_tenant_registration", {
      _program: "ndis", _status: "registered", _registration_number: "4050012345",
    }));
  });
});
