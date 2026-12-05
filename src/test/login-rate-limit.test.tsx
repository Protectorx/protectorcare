// The login form with the rate limiter's answer (gap NEW-shared-23): a 429 from the rate-limit function must
// stop the sign-in and show the existing message; an outage of the limiter must not stop it. Drives the real
// checkRateLimit and supabase client, with fetch stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: null, isLoading: false, roles: [], isReadOnly: false, loadError: null }),
}));
vi.mock("@/hooks/use-coordination", () => ({ useCoordinationAccess: () => ({ data: null, isLoading: false }) }));
vi.mock("@/components/auth/SsoSignIn", () => ({ SsoSignIn: () => null }));

import Login from "@/pages/Login";

const BLOCKED = "Too many login attempts. Please wait a minute and try again.";
const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function submit() {
  render(<MemoryRouter><Login /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "someone@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Login and the rate limiter", () => {
  it("a 429 from rate-limit shows the message and never tries the password", async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { allowed: false, remaining: 0 }));
    const signIn = vi.spyOn(supabase.auth, "signInWithPassword");
    await submit();
    expect(await screen.findByText(BLOCKED)).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("a rate-limit outage (500) still lets the sign-in through", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "Internal server error" }));
    const signIn = vi.spyOn(supabase.auth, "signInWithPassword")
      .mockResolvedValue({ data: { user: null, session: null }, error: { message: "Invalid login credentials" } } as never);
    await submit();
    await waitFor(() => expect(signIn).toHaveBeenCalledWith({ email: "someone@example.com", password: "a-password" }));
    expect(await screen.findByText("Invalid login credentials")).toBeInTheDocument();
    expect(screen.queryByText(BLOCKED)).toBeNull();
  });
});
