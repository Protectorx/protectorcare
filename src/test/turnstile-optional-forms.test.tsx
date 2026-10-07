import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn(async () => ({ data: null, error: null })) } },
}));

import { captchaSatisfied, turnstileRequired, turnstileSiteKey } from "@/lib/turnstile";
import { TurnstileWidget } from "@/components/security/TurnstileWidget";
import { DemoRequestModal } from "@/components/landing/DemoRequestModal";
import Signup from "@/pages/Signup";

// A stand-in for Cloudflare's script. `autoSolve` makes render() hand back a token straight away.
function stubTurnstile(autoSolve: boolean) {
  const render = vi.fn((_el: HTMLElement, opts: Record<string, unknown>) => {
    if (autoSolve) setTimeout(() => (opts.callback as (t: string) => void)("tok-123"), 0);
    return "widget-1";
  });
  window.turnstile = { render, reset: vi.fn(), remove: vi.fn() };
  return render;
}

// Radix Checkbox measures itself; jsdom has no ResizeObserver.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}

const submitButton = (name: RegExp) => screen.getByRole("button", { name });

afterEach(() => {
  vi.unstubAllEnvs();
  delete window.turnstile;
});

describe("Turnstile while unconfigured (VITE_TURNSTILE_SITE_KEY unset)", () => {
  beforeEach(() => vi.stubEnv("VITE_TURNSTILE_SITE_KEY", ""));

  it("helpers: not required, satisfied without a token", () => {
    expect(turnstileSiteKey()).toBeNull();
    expect(turnstileRequired()).toBe(false);
    expect(captchaSatisfied(null)).toBe(true);
  });

  it("the widget renders nothing (no 'form closed' notice)", () => {
    const { container } = render(<TurnstileWidget action="signup" onToken={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("turnstile-unconfigured")).toBeNull();
  });

  it("demo request form: no widget, submit enabled", () => {
    render(<DemoRequestModal open onOpenChange={() => {}} />);
    expect(screen.queryByTestId("turnstile-widget")).toBeNull();
    expect(submitButton(/book demo/i)).toBeEnabled();
  });

  it("signup form: no widget, submit enabled once terms are accepted", () => {
    render(<MemoryRouter><Signup /></MemoryRouter>);
    expect(screen.queryByTestId("turnstile-widget")).toBeNull();
    expect(submitButton(/create account/i)).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(submitButton(/create account/i)).toBeEnabled();
  });
});

describe("Turnstile once configured (VITE_TURNSTILE_SITE_KEY set)", () => {
  beforeEach(() => vi.stubEnv("VITE_TURNSTILE_SITE_KEY", "0x4AAAA-site-key"));

  it("helpers: required, satisfied only with a token", () => {
    expect(turnstileRequired()).toBe(true);
    expect(captchaSatisfied(null)).toBe(false);
    expect(captchaSatisfied("")).toBe(false);
    expect(captchaSatisfied("tok")).toBe(true);
  });

  it("demo request form: widget rendered, submit disabled until a token arrives", async () => {
    const renderSpy = stubTurnstile(false);
    render(<DemoRequestModal open onOpenChange={() => {}} />);
    expect(screen.getByTestId("turnstile-widget")).toBeInTheDocument();
    await waitFor(() => expect(renderSpy).toHaveBeenCalled());
    expect(renderSpy.mock.calls[0][1]).toMatchObject({ sitekey: "0x4AAAA-site-key", action: "demo_request" });
    expect(submitButton(/book demo/i)).toBeDisabled();
  });

  it("demo request form: submit enabled after the check is solved", async () => {
    stubTurnstile(true);
    render(<DemoRequestModal open onOpenChange={() => {}} />);
    await waitFor(() => expect(submitButton(/book demo/i)).toBeEnabled());
  });

  it("signup form: terms accepted but no token → still disabled; token → enabled", async () => {
    stubTurnstile(false);
    const first = render(<MemoryRouter><Signup /></MemoryRouter>);
    expect(screen.getByTestId("turnstile-widget")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(submitButton(/create account/i)).toBeDisabled();
    first.unmount();

    stubTurnstile(true);
    render(<MemoryRouter><Signup /></MemoryRouter>);
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => expect(submitButton(/create account/i)).toBeEnabled());
  });
});
