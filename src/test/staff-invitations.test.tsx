// Q05: staff invitations through the UI. Settings → Team makes an invitation on the server and shows its link
// (no email is sent); the invitee's /join-team/:token page explains how to sign up or in when signed out
// (remembering the link), and accepts when signed in; a remembered link brings a new, tenant-less login back to it
// instead of the new-workspace wizard. The server rules are pinned in supabase/tests/staff_invitations_regression.sql.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";

const TOKEN = "a".repeat(48);
// The test environment's localStorage has no working methods (it fails the same way on main), so the remembered
// link is kept in an in-memory Storage here.
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => { mem.clear(); },
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
});
let rpcCalls: Array<{ fn: string; args: Record<string, unknown> | undefined }>;
let rpcAnswers: Record<string, { data: unknown; error: unknown }>;
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: {},
  dbRpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    return rpcAnswers[fn] ?? { data: null, error: null };
  }),
}));
let auth: Record<string, unknown>;
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/use-tenant-modules", () => ({ useTenantModules: () => ({ isModuleEnabled: () => true, isLoading: false, error: null, refetch: vi.fn() }) }));
vi.mock("@/components/OnboardingWizard", () => ({ OnboardingWizard: () => <div>ONBOARDING WIZARD</div> }));

import {
  acceptStaffInvitation, createStaffInvitation, forgetInvitation, invitationErrorMessage, invitationLink,
  invitationStateMessage, isInvitationToken, pendingInvitation, rememberInvitation,
} from "@/lib/staff-invitations";
import JoinTeam from "@/pages/JoinTeam";
import { StaffInviteCard } from "@/components/settings/StaffInviteCard";
import { ProtectedRoute } from "@/components/ProtectedRoute";

function Where() { return <div data-testid="where">{useLocation().pathname}</div>; }
function wrap(ui: React.ReactNode, path = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider><QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/join-team/:token" element={<JoinTeam />} />
        <Route path="/dashboard" element={<ProtectedRoute><div>DASHBOARD</div></ProtectedRoute>} />
        <Route path="/entity" element={<div>ENTITY PORTAL</div>} />
        <Route path="*" element={ui} />
      </Routes>
      <Where />
    </MemoryRouter></QueryClientProvider></HelmetProvider>,
  );
}

beforeEach(() => {
  rpcCalls = [];
  rpcAnswers = {};
  mem.clear();
  auth = { user: null, isLoading: false, roles: [], tenant: null, hasRole: () => false, signOut: vi.fn(),
           isReadOnly: false, mfaRequired: false, loadError: null, retryUserData: vi.fn() };
});

describe("staff invitation helpers", () => {
  it("shows the server's own sentence for a refusal", () => {
    expect(invitationErrorMessage({ message: "already_member", details: "Someone with that email is already in your organisation." }))
      .toBe("Someone with that email is already in your organisation.");
    expect(invitationErrorMessage({ message: "x", code: "PGRST202" })).toMatch(/latest server update/);
    expect(invitationErrorMessage({ message: "plain" })).toBe("plain");
  });

  it("builds the link and recognises a token", () => {
    expect(invitationLink(TOKEN, "https://app.example")).toBe(`https://app.example/join-team/${TOKEN}`);
    expect(isInvitationToken(TOKEN)).toBe(true);
    expect(isInvitationToken("abc")).toBe(false);
    expect(isInvitationToken(`${TOKEN}../x`)).toBe(false);
  });

  it("remembers only a real token, and forgets it", () => {
    rememberInvitation("not-a-token");
    expect(pendingInvitation()).toBeNull();
    rememberInvitation(TOKEN);
    expect(pendingInvitation()).toBe(TOKEN);
    forgetInvitation();
    expect(pendingInvitation()).toBeNull();
  });

  it("refuses an answer with no link, and an expired acceptance", async () => {
    rpcAnswers.create_staff_invitation = { data: { id: "i1" }, error: null };
    await expect(createStaffInvitation("a@b.co", "manager")).rejects.toThrow(/did not return its link/);
    rpcAnswers.accept_staff_invitation = { data: { accepted: false, reason: "expired" }, error: null };
    await expect(acceptStaffInvitation(TOKEN)).rejects.toThrow(/expired/);
    rpcAnswers.accept_staff_invitation = { data: null, error: null };
    await expect(acceptStaffInvitation(TOKEN)).rejects.toThrow(/did not confirm/);
  });

  it("explains each state that stops the invitee", () => {
    expect(invitationStateMessage({ state: "wrong_email" }, "c@d.co")).toBe(
      "This invitation is for a different email address than the one you are signed in with (c@d.co). Sign out, then sign up or sign in with the address it was sent to.");
    for (const s of ["accepted", "revoked", "expired", "email_not_confirmed", "already_member", "not_found"] as const) {
      expect(invitationStateMessage({ state: s })).not.toBe("");
    }
  });
});

describe("Settings → Team: inviting", () => {
  beforeEach(() => {
    auth = { ...auth, user: { id: "admin" }, tenant: { id: "t1", name: "QA Care Co" }, hasRole: (r: string) => r === "company_admin" };
  });

  it("makes the invitation on the server and shows its link, saying no email is sent", async () => {
    rpcAnswers.create_staff_invitation = { data: { id: "i1", token: TOKEN, email: "pat@example.com", role: "employee", expires_at: "2027-01-08T00:00:00Z" }, error: null };
    wrap(<StaffInviteCard />);
    expect(screen.getByText(/No email is sent for you\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email to invite"), { target: { value: " pat@example.com " } });
    fireEvent.click(screen.getByRole("button", { name: /Invite/ }));
    const box = await screen.findByTestId("invite-link");
    expect(box.textContent).toContain("pat@example.com");
    expect((screen.getByLabelText("Invitation link") as HTMLInputElement).value).toBe(`${window.location.origin}/join-team/${TOKEN}`);
    expect(rpcCalls.find((c) => c.fn === "create_staff_invitation")?.args).toEqual({ _email: "pat@example.com", _role: "employee" });
  });

  it("shows the server's refusal and no link", async () => {
    rpcAnswers.create_staff_invitation = { data: null, error: { message: "already_member", details: "Someone with that email is already in your organisation: give them a role under Admin, Users & Roles." } };
    const { toast } = await import("sonner");
    wrap(<StaffInviteCard />);
    fireEvent.change(screen.getByLabelText("Email to invite"), { target: { value: "pat@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: /Invite/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Someone with that email is already in your organisation: give them a role under Admin, Users & Roles."));
    expect(screen.queryByTestId("invite-link")).toBeNull();
  });

  it("lists invitations and withdraws a pending one", async () => {
    rpcAnswers.list_staff_invitations = { data: [
      { id: "i1", email: "pat@example.com", role: "manager", employee_name: null, status: "pending", created_at: "2026-12-24T00:00:00Z", expires_at: "2027-01-07T00:00:00Z", invited_by_name: "Admin" },
      { id: "i2", email: "lee@example.com", role: "viewer", employee_name: null, status: "accepted", created_at: "2026-12-20T00:00:00Z", expires_at: "2027-01-03T00:00:00Z", invited_by_name: "Admin" },
    ], error: null };
    wrap(<StaffInviteCard />);
    const list = await screen.findByTestId("invitations");
    expect(list.textContent).toContain("Manager · waiting");
    expect(list.textContent).toContain("Office viewer · accepted");
    expect(screen.getAllByRole("button", { name: "Withdraw" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(rpcCalls.find((c) => c.fn === "revoke_staff_invitation")?.args).toEqual({ _id: "i1" }));
  });

  it("does not ask the server for invitations unless the user is a company admin", async () => {
    auth = { ...auth, hasRole: (r: string) => r === "manager" };
    wrap(<StaffInviteCard />);
    await screen.findByText("Invite Team Member");
    expect(rpcCalls.some((c) => c.fn === "list_staff_invitations")).toBe(false);
  });
});

describe("the invitee's page", () => {
  it("signed out: says how to sign up or in, and remembers the link only when they choose one", async () => {
    wrap(<div />, `/join-team/${TOKEN}`);
    expect(await screen.findByTestId("join-signed-out")).toBeTruthy();
    expect(pendingInvitation()).toBeNull();   // opening the link alone remembers nothing
    expect(screen.getByRole("link", { name: "Sign up" }).getAttribute("href")).toBe("/signup?invited=1");
    const signIn = screen.getByRole("link", { name: "Sign in" });
    expect(signIn.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/join-team/${TOKEN}`)}`);
    fireEvent.click(signIn);
    expect(pendingInvitation()).toBe(TOKEN);
    expect(rpcCalls).toHaveLength(0);
  });

  it("signed out: choosing Sign up remembers the link too", async () => {
    wrap(<div />, `/join-team/${TOKEN}`);
    fireEvent.click(await screen.findByRole("link", { name: "Sign up" }));
    expect(pendingInvitation()).toBe(TOKEN);
  });

  it("a refused acceptance shows the server's reason", async () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" } };
    rpcAnswers.get_staff_invitation = { data: { state: "ready", organisation: "QA Care Co", role: "manager", email: "pat@example.com" }, error: null };
    rpcAnswers.accept_staff_invitation = { data: { accepted: false, reason: "inviter_no_longer_admin" }, error: null };
    const { toast } = await import("sonner");
    wrap(<div />, `/join-team/${TOKEN}`);
    fireEvent.click(await screen.findByRole("button", { name: /Accept and join/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
      "This invitation was withdrawn: the person who sent it is no longer an admin of that organisation. Ask for a new one."));
  });

  it("signed in: shows the organisation and role, and accepts", async () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" } };
    rpcAnswers.get_staff_invitation = { data: { state: "ready", organisation: "QA Care Co", role: "manager", email: "pat@example.com" }, error: null };
    rpcAnswers.accept_staff_invitation = { data: { accepted: true, organisation: "QA Care Co", role: "manager" }, error: null };
    const original = window.location;
    const assign = vi.fn();
    Object.defineProperty(window, "location", { value: { ...original, assign }, writable: true, configurable: true });
    try {
      wrap(<div />, `/join-team/${TOKEN}`);
      const ready = await screen.findByTestId("join-ready");
      expect(ready.textContent).toContain("QA Care Co has invited you to join as Manager");
      expect(ready.textContent).toContain("Accept only if you know this organisation");
      fireEvent.click(screen.getByRole("button", { name: /Accept and join/ }));
      await waitFor(() => expect(rpcCalls.find((c) => c.fn === "accept_staff_invitation")?.args).toEqual({ _token: TOKEN }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith("/login"), { timeout: 3000 });
    } finally {
      Object.defineProperty(window, "location", { value: original, writable: true, configurable: true });
    }
  });

  it("signed in: forgets the remembered copy at once, and can set up their own workspace instead", async () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" } };
    rpcAnswers.get_staff_invitation = { data: { state: "ready", organisation: "QA Care Co", role: "company_admin", email: "pat@example.com" }, error: null };
    rememberInvitation(TOKEN);
    wrap(<div />, `/join-team/${TOKEN}`);
    await screen.findByTestId("join-ready");
    expect(pendingInvitation()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /set up my own workspace instead/ }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/dashboard"));
    expect(rpcCalls.some((c) => c.fn === "accept_staff_invitation")).toBe(false);
  });

  it("signed in with another address: says so and offers to sign out, without accepting", async () => {
    auth = { ...auth, user: { id: "u1", email: "other@example.com" } };
    // (were the server to send the organisation, the page would still not show it)
    rpcAnswers.get_staff_invitation = { data: { state: "wrong_email", organisation: "QA Care Co" }, error: null };
    wrap(<div />, `/join-team/${TOKEN}`);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("a different email address than the one you are signed in with (other@example.com)");
    expect(alert.textContent).not.toContain("QA Care Co");
    expect(document.body.textContent).not.toContain("QA Care Co");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Accept and join/ })).toBeNull();
  });

  it("a link that can never be accepted says why, and offers the way out", async () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" } };
    rpcAnswers.get_staff_invitation = { data: { state: "revoked" }, error: null };
    rememberInvitation(TOKEN);
    wrap(<div />, `/join-team/${TOKEN}`);
    expect((await screen.findByRole("alert")).textContent).toContain("withdrawn");
    expect(pendingInvitation()).toBeNull();
    expect(screen.getByRole("button", { name: "Go to my workspace" })).toBeTruthy();
  });

  it("a malformed link asks the server nothing", async () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" } };
    wrap(<div />, "/join-team/not-a-token");
    expect((await screen.findByRole("alert")).textContent).toContain("not valid");
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("a new login with a remembered invitation", () => {
  it("goes back to the invitation instead of the new-workspace wizard", async () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" }, tenant: null };
    rememberInvitation(TOKEN);
    wrap(<div />, "/dashboard");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe(`/join-team/${TOKEN}`));
    expect(screen.queryByText("ONBOARDING WIZARD")).toBeNull();
  });

  it("without one, still gets the wizard", () => {
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" }, tenant: null };
    wrap(<div />, "/dashboard");
    expect(screen.getByText("ONBOARDING WIZARD")).toBeTruthy();
  });

  it("a login in an organisation, or with a portal role, is never sent to it", async () => {
    rememberInvitation(TOKEN);
    auth = { ...auth, user: { id: "u1", email: "pat@example.com" }, tenant: { id: "t1", name: "QA Care Co" }, roles: ["manager"], hasRole: (r: string) => r === "manager" };
    const { unmount } = wrap(<div />, "/dashboard");
    expect(screen.getByText("DASHBOARD")).toBeTruthy();
    unmount();
    auth = { ...auth, user: { id: "u2", email: "lee@example.com" }, tenant: null, roles: ["partner"], hasRole: (r: string) => r === "partner" };
    wrap(<div />, "/dashboard");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/entity"));
  });
});
