// Board task Q04: a spent or expired reset link (the auth server sends #error=access_denied&error_code=otp_expired)
// showed the form and accepted a new password whenever the browser was signed in, because any session counted as a
// recovery. Now the form opens only for a reset link that really worked:
//   - an error in the link always shows "Invalid or expired link";
//   - a page load with ?code= counts only if the auth client exchanged the code (it removes the code from the address
//     only then), and it counts once: Back to the page later does not reopen the form;
//   - otherwise only the reset link's own session opens it, by its "recovery" mark or because this tab remembered
//     that session (by its session id) for a reload; an ordinary signed-in session does not;
//   - a successful reset ends the recovery session, so "Sign in with new password" is true.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Session = { access_token: string; user?: { id: string } };
const auth = vi.hoisted(() => ({
  session: null as null | Session,
  // what the client's start-up did with a ?code= in the address: exchanged it (and removed it), failed, or never tried
  exchange: "none" as "ok" | "fail" | "none",
  sessionFails: false,
  updateUser: vi.fn(), signOut: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      initialize: () => {
        if (auth.exchange === "ok") window.history.replaceState(null, "", window.location.pathname + window.location.hash);
        return Promise.resolve({ error: auth.exchange === "fail" ? { message: "invalid flow state" } : null });
      },
      getSession: () => (auth.sessionFails ? Promise.reject(new Error("lock timeout")) : Promise.resolve({ data: { session: auth.session } })),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      updateUser: (...a: unknown[]) => auth.updateUser(...a),
      signOut: (...a: unknown[]) => auth.signOut(...a),
    },
  },
}));

import ResetPassword from "@/pages/ResetPassword";
import { captureResetLinkAtBoot, isRecoverySession, resetLinkError, resetSessionRemembered, sessionIdOf } from "@/lib/reset-link";

const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")}.s`;
const token = (method: string, sid: string) => jwt({ sub: "u1", session_id: sid, amr: [{ method, timestamp: 1 }] });
const signedIn: Session = { access_token: token("password", "s-ordinary"), user: { id: "u1" } };
const recovery: Session = { access_token: token("recovery", "s-link"), user: { id: "u1" } };
// the Rust auth server's refresh marks every session "password": a reset link's session after the start-up refresh
const linkRefreshed: Session = { access_token: token("password", "s-link"), user: { id: "u1" } };
/** The page is loaded at this address (boot capture, then the address the page sees). */
const loadAt = (url: string) => {
  window.history.replaceState(null, "", url);
  captureResetLinkAtBoot({ pathname: window.location.pathname, search: window.location.search });
};
const show = () => render(<MemoryRouter><ResetPassword /></MemoryRouter>);
const resetTo = async (pw: string) => {
  fireEvent.change(await screen.findByLabelText("New password"), { target: { value: pw } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: pw } });
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));
  expect(await screen.findByText("Password updated")).toBeTruthy();
};

beforeEach(() => {
  auth.session = null; auth.exchange = "none"; auth.sessionFails = false;
  auth.updateUser.mockReset(); auth.signOut.mockReset();
  auth.updateUser.mockResolvedValue({ error: null }); auth.signOut.mockResolvedValue({ error: null });
  sessionStorage.clear(); loadAt("/reset-password");
});

describe("reset link helpers", () => {
  it("read the auth server's error from the address", () => {
    expect(resetLinkError("#error=access_denied&error_code=otp_expired&error_description=x", "")).toBe("otp_expired");
    expect(resetLinkError("", "?error=access_denied")).toBe("access_denied");
    expect(resetLinkError("#access_token=a&type=recovery", "")).toBeNull();
  });
  it("tell a recovery session from a sign-in, and read its session id", () => {
    expect(isRecoverySession(recovery.access_token)).toBe(true);
    expect(isRecoverySession(signedIn.access_token)).toBe(false);
    expect(isRecoverySession("not-a-jwt")).toBe(false);
    expect(isRecoverySession(undefined)).toBe(false);
    expect(sessionIdOf(recovery.access_token)).toBe("s-link");
    expect(sessionIdOf("not-a-jwt")).toBeNull();
  });
});

describe("the reset page", () => {
  it("shows the expired-link page for a spent link while signed in, and changes nothing", async () => {
    auth.session = recovery; // even a recovery session left from the first use
    loadAt("/reset-password#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("does not treat an ordinary signed-in session as a reset link", async () => {
    auth.session = signedIn;
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
  });

  it("ignores a hand-made #type=recovery with an ordinary session", async () => {
    auth.session = signedIn;
    loadAt("/reset-password#type=recovery");
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
  });

  it("opens the form for the reset link's own session, and ends it after the reset", async () => {
    auth.session = recovery;
    show();
    await resetTo("Longpassw1");
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "Longpassw1" });
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" }));
  });

  it("opens the form for a link whose code was exchanged, though a refresh dropped the recovery mark, and on reload", async () => {
    auth.exchange = "ok"; auth.session = linkRefreshed;
    loadAt("/reset-password?code=abc");
    const first = show();
    expect(await screen.findByLabelText("New password")).toBeTruthy();
    expect(resetSessionRemembered(linkRefreshed.access_token)).toBe(true);
    first.unmount();
    loadAt("/reset-password"); // a reload: the code is gone from the address
    show();
    expect(await screen.findByLabelText("New password")).toBeTruthy();
  });

  it("refuses a code that failed to exchange, a hand-made code, and a reload after a failed exchange", async () => {
    for (const [exchange, what] of [["fail", "spent code"], ["none", "no exchange tried (hand-made, or reload after failure)"]] as const) {
      auth.exchange = exchange; auth.session = signedIn; // some other live session never opens it
      loadAt("/reset-password?code=xyz");
      const v = show();
      expect(await screen.findByText("Invalid or expired link"), what).toBeTruthy();
      expect(resetSessionRemembered(signedIn.access_token), what).toBe(false);
      v.unmount();
    }
  });

  it("counts the link once: Back to the page after the reset does not reopen the form", async () => {
    auth.exchange = "ok"; auth.session = linkRefreshed;
    loadAt("/reset-password?code=abc");
    const v = show();
    await resetTo("Longpassw1");
    v.unmount();
    // signed in again (a new session), then Back to /reset-password without a page load
    auth.exchange = "none"; auth.session = signedIn;
    window.history.replaceState(null, "", "/reset-password");
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
    expect(resetSessionRemembered(linkRefreshed.access_token)).toBe(false);
  });

  it("counts the link once even without a reset: leaving, signing in again and pressing Back shows the expired page", async () => {
    auth.exchange = "ok"; auth.session = linkRefreshed;
    loadAt("/reset-password?code=abc");
    const v = show();
    expect(await screen.findByLabelText("New password")).toBeTruthy();
    v.unmount();
    // no reset; the person signs in afresh, then Back to /reset-password without a page load
    auth.exchange = "none"; auth.session = { access_token: token("password", "s-later"), user: { id: "u1" } };
    window.history.replaceState(null, "", "/reset-password");
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
  });

  it("does not let a later sign-in in the same tab inherit the remembered link", async () => {
    auth.exchange = "ok"; auth.session = linkRefreshed;
    loadAt("/reset-password?code=abc");
    const v = show();
    expect(await screen.findByLabelText("New password")).toBeTruthy();
    v.unmount();
    // no reset; the same person signs out and in again in this tab (a new session id), then reloads the page
    auth.exchange = "none"; auth.session = { access_token: token("password", "s-later"), user: { id: "u1" } };
    loadAt("/reset-password");
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
  });

  it("does not hang when the session cannot be read", async () => {
    auth.sessionFails = true;
    show();
    expect(await screen.findByText("Invalid or expired link")).toBeTruthy();
  });
});

describe("the link is read before the auth client removes it", () => {
  it("the Supabase client module loads reset-link.ts before it creates the client", () => {
    const s = readFileSync(join(process.cwd(), "src/integrations/supabase/client.ts"), "utf8");
    expect(s.indexOf("import '@/lib/reset-link';")).toBeGreaterThan(-1);
    expect(s.indexOf("import '@/lib/reset-link';")).toBeLessThan(s.indexOf("createClient<Database>("));
  });
});
