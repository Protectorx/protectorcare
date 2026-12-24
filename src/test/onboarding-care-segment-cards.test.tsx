// Board task Q02: the onboarding wizard's "Which service do you provide?" cards were a button holding a checkbox
// button (invalid HTML, a validateDOMNesting warning) and had no accessible name. They are now a radio group: each
// card one radio named by its title, the mark drawn inside it.
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1", user_metadata: { company_name: "Harbour Care", full_name: "Sam Owner" } }, tenant: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn() }, rpc: vi.fn().mockResolvedValue({ data: null, error: null }) },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/components/onboarding/GuidedOnboardingWizard", () => ({ GuidedOnboardingWizard: () => null }));

import { OnboardingWizard } from "@/components/OnboardingWizard";

const toSegmentStep = () => {
  fireEvent.click(screen.getByRole("button", { name: /Get Started/ }));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
};

describe("onboarding care segment cards", () => {
  it("are one radio each, named by the segment, with no control inside another", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<OnboardingWizard onComplete={() => {}} />);
    toSegmentStep();
    const group = screen.getByRole("radiogroup", { name: "Care segment" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.length).toBeGreaterThanOrEqual(2);
    expect(within(group).getByRole("radio", { name: "NDIS" })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: "Aged Care" })).toBeTruthy();
    for (const r of radios) {
      expect(r.querySelector("button, [role=checkbox], input")).toBeNull();
    }
    expect(errors.mock.calls.map((c) => String(c[0])).filter((m) => /validateDOMNesting|cannot appear as a descendant/.test(m))).toEqual([]);
    errors.mockRestore();
  });

  it("pick one segment at a time", () => {
    render(<OnboardingWizard onComplete={() => {}} />);
    toSegmentStep();
    const ndis = screen.getByRole("radio", { name: "NDIS" });
    const aged = screen.getByRole("radio", { name: "Aged Care" });
    fireEvent.click(aged);
    expect(aged.getAttribute("aria-checked")).toBe("true");
    expect(ndis.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(ndis);
    expect(ndis.getAttribute("aria-checked")).toBe("true");
    expect(aged.getAttribute("aria-checked")).toBe("false");
  });

  it("are one Tab stop, and the arrow keys move the choice", () => {
    render(<OnboardingWizard onComplete={() => {}} />);
    toSegmentStep();
    const radios = within(screen.getByRole("radiogroup", { name: "Care segment" })).getAllByRole("radio");
    expect(radios.filter((r) => r.getAttribute("tabindex") === "0")).toHaveLength(1);
    const chosen = radios.findIndex((r) => r.getAttribute("aria-checked") === "true");
    fireEvent.keyDown(radios[chosen], { key: "ArrowDown" });
    const next = (chosen + 1) % radios.length;
    expect(radios[next].getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(radios[next]);
    expect(radios[next].getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(radios[next], { key: "ArrowUp" });
    expect(radios[chosen].getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(radios[chosen], { key: "End" });
    expect(radios[radios.length - 1].getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(radios[radios.length - 1], { key: "Home" });
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
  });
});
