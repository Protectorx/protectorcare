// Onboarding with an ABN (20261029100000): the ABN is optional and checked against the ATO checksum; it is
// sent to atomic-onboard, which joins PRTCAS's support login to the existing PRTCAS organisation (a public
// ABN alone never does — svc_platform_claim checks the confirmed email). Joining PRTCAS must not write
// this wizard's answers (registration) onto PRTCAS, and a refusal is shown in words.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { invoke, rpc, toastFns } = vi.hoisted(() => ({
  invoke: vi.fn(), rpc: vi.fn(), toastFns: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", user_metadata: { company_name: "Protector & Care Advocacy Services", full_name: "PRTCAS Support" } }, tenant: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) }, rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/components/onboarding/GuidedOnboardingWizard", () => ({ GuidedOnboardingWizard: () => null }));

import { OnboardingWizard } from "@/components/OnboardingWizard";

const abnField = () => screen.getByLabelText("ABN (optional)");
const continueBtn = () => screen.getByRole("button", { name: /Continue/ });
/** Through to the last step (NDIS → registration) with this ABN, then press Create Workspace. */
const finishWith = (abn: string) => {
  fireEvent.click(screen.getByRole("button", { name: /Get Started/ }));
  fireEvent.change(abnField(), { target: { value: abn } });
  fireEvent.click(continueBtn());
  fireEvent.click(continueBtn());
  fireEvent.click(continueBtn());
  fireEvent.click(screen.getByRole("button", { name: /not registered/ }));
  fireEvent.click(screen.getByRole("button", { name: /Create Workspace/ }));
};

beforeEach(() => {
  invoke.mockReset(); rpc.mockReset();
  Object.values(toastFns).forEach((f) => f.mockReset());
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("Onboarding — ABN and the PRTCAS claim", () => {
  it("checks the ABN before letting you continue, and leaving it blank is fine", () => {
    render(<OnboardingWizard onComplete={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Get Started/ }));
    expect(continueBtn().hasAttribute("disabled")).toBe(false); // optional
    fireEvent.change(abnField(), { target: { value: "12 345 678 901" } });
    expect(screen.getByText(/fails the ATO checksum/)).toBeTruthy();
    expect(continueBtn().hasAttribute("disabled")).toBe(true);
    fireEvent.change(abnField(), { target: { value: "67 679 017 488" } });
    expect(continueBtn().hasAttribute("disabled")).toBe(false);
  });

  it("sends the ABN; joining PRTCAS says so and writes no registration onto PRTCAS", async () => {
    invoke.mockResolvedValue({ data: { success: true, joined_platform: true, tenant_name: "Protector & Care Advocacy Services", role: "company_admin" }, error: null });
    render(<OnboardingWizard onComplete={() => {}} />);
    finishWith("67 679 017 488");
    await waitFor(() => expect(toastFns.success).toHaveBeenCalled());
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: Record<string, unknown> }];
    expect(fn).toBe("atomic-onboard");
    expect(opts.body.abn).toBe("67679017488");
    expect(String(toastFns.success.mock.calls[0][0])).toMatch(/joined Protector & Care Advocacy Services as its support operator/);
    expect(rpc).not.toHaveBeenCalledWith("set_tenant_registration", expect.anything());
  });

  it("shows a refused claim in words", async () => {
    const detail = "That ABN belongs to Protector & Care Advocacy Services. Only its support login can join it this way.";
    invoke.mockResolvedValue({
      data: null,
      error: { message: "Edge Function returned a non-2xx status code", context: { json: async () => ({ error: "platform_claim_not_prtcas_email", detail }) } },
    });
    render(<OnboardingWizard onComplete={() => {}} />);
    finishWith("67679017488");
    await waitFor(() => expect(toastFns.error).toHaveBeenCalledWith(detail));
    expect(toastFns.info).not.toHaveBeenCalled(); // not mistaken for "workspace is set up"
  });

  it("sends no ABN when it's left blank", async () => {
    invoke.mockResolvedValue({ data: { success: true, tenant_id: "t1" }, error: null });
    render(<OnboardingWizard onComplete={() => {}} />);
    finishWith("");
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect((invoke.mock.calls[0][1] as { body: Record<string, unknown> }).body).not.toHaveProperty("abn");
  });
});
