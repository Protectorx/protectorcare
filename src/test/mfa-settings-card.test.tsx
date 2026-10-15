// Settings → Security → Two-factor authentication: turning MFA on (with an existing authenticator) or
// off needs a CURRENT authenticator code, and the choice is recorded server-side (set_my_mfa_enabled).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const listFactors = vi.fn();
const challengeAndVerify = vi.fn();
const unenroll = vi.fn();
const refreshMfa = vi.fn();
const dbRpc = vi.fn();
let roles: string[] = ["manager"];
let mfaOptIn: { enabled: boolean; orgRequires: boolean } | null = { enabled: true, orgRequires: false };

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, roles, tenant: { id: "t1", mfa_policy: "off" }, refreshMfa, mfaOptIn, aal: { current: "aal2", next: "aal2" } }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { mfa: {
    listFactors: (...a: unknown[]) => listFactors(...a),
    challengeAndVerify: (...a: unknown[]) => challengeAndVerify(...a),
    unenroll: (...a: unknown[]) => unenroll(...a),
    enroll: vi.fn(),
  } } },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => dbRpc(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { MfaSettingsCard } from "@/components/security/MfaSettingsCard";

const FACTORS = [
  { id: "f-phone", friendly_name: "Phone", status: "verified", created_at: "2026-09-01T00:00:00Z" },
  { id: "f-backup", friendly_name: "Backup", status: "verified", created_at: "2026-09-02T00:00:00Z" },
];

const renderCard = () =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MfaSettingsCard /></QueryClientProvider>);

beforeEach(() => {
  roles = ["manager"];
  mfaOptIn = { enabled: true, orgRequires: false };
  dbRpc.mockReset().mockResolvedValue({ data: { enabled: false, changed: true }, error: null });
  listFactors.mockReset().mockResolvedValue({ data: { totp: FACTORS }, error: null });
  challengeAndVerify.mockReset();
  unenroll.mockReset().mockResolvedValue({ error: null });
  refreshMfa.mockReset().mockResolvedValue(undefined);
});

describe("MfaSettingsCard — turning MFA off", () => {
  it("needs a current code: nothing is removed by the click alone", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /^Turn off$/ }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: /Turn off MFA/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(submit);
    expect(unenroll).not.toHaveBeenCalled();
    expect(challengeAndVerify).not.toHaveBeenCalled();
  });

  it("a wrong code removes nothing and says so", async () => {
    challengeAndVerify.mockResolvedValue({ error: { message: "Invalid TOTP code entered" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /^Turn off$/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "000000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Turn off MFA/ }));
    await within(dialog).findByText(/didn't match any of your authenticators/);
    expect(challengeAndVerify).toHaveBeenCalledTimes(2); // tried both devices
    expect(unenroll).not.toHaveBeenCalled();
  });

  it("a code from the backup device is accepted; other factors are removed first, the proving one last", async () => {
    challengeAndVerify.mockImplementation(async ({ factorId }: { factorId: string }) =>
      factorId === "f-backup" ? { error: null } : { error: { message: "Invalid TOTP code entered" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /^Turn off$/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Turn off MFA/ }));
    await waitFor(() => expect(unenroll).toHaveBeenCalledTimes(2));
    expect(unenroll.mock.calls.map((c) => (c[0] as { factorId: string }).factorId)).toEqual(["f-phone", "f-backup"]);
    // The opt-in is cleared (on the AAL2 session) before anything is removed.
    expect(dbRpc).toHaveBeenCalledWith("set_my_mfa_enabled", { _enabled: false });
    expect(dbRpc.mock.invocationCallOrder[0]).toBeLessThan(unenroll.mock.invocationCallOrder[0]);
  });

  it("a server refusal to clear the opt-in removes nothing", async () => {
    challengeAndVerify.mockResolvedValue({ error: null });
    dbRpc.mockResolvedValue({ data: null, error: { message: "mfa_required_by_organisation" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /^Turn off$/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Turn off MFA/ }));
    expect(await screen.findByText(/organisation requires two-factor authentication for your account, so it can't be turned off/)).toBeTruthy();
    expect(unenroll).not.toHaveBeenCalled();
  });

  it("a failed removal is reported, not shown as success", async () => {
    challengeAndVerify.mockResolvedValue({ error: null });
    unenroll.mockResolvedValue({ error: { message: "network down" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /^Turn off$/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Turn off MFA/ }));
    expect(await screen.findByText(/Couldn't turn two-factor authentication off: network down/)).toBeTruthy();
  });

  it("platform admins are not forced: they can turn MFA off too", async () => {
    roles = ["platform_admin"];
    renderCard();
    await screen.findByText("Phone");
    expect(screen.getByRole("button", { name: /^Turn off$/ })).toBeTruthy();
  });

  it("no Turn off button when the organisation requires MFA (server answer)", async () => {
    mfaOptIn = { enabled: false, orgRequires: true };
    renderCard();
    await screen.findByText("Phone");
    expect(screen.queryByRole("button", { name: /^Turn off$/ })).toBeNull();
    expect(screen.getByText("Required by your organisation")).toBeTruthy();
  });
});

describe("MfaSettingsCard — authenticator from earlier forced enrolment (not opted in)", () => {
  beforeEach(() => { mfaOptIn = { enabled: false, orgRequires: false }; });

  it("shows MFA as Off with the authenticator listed, and says no code is asked at sign-in", async () => {
    renderCard();
    await screen.findByText("Phone");
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByText(/An authenticator is set up on your account, but MFA is off/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Remove authenticator/ })).toBeTruthy();
  });

  it("turning on needs a current code, then records the opt-in", async () => {
    challengeAndVerify.mockImplementation(async ({ factorId }: { factorId: string }) =>
      factorId === "f-phone" ? { error: null } : { error: { message: "Invalid TOTP code entered" } });
    dbRpc.mockResolvedValue({ data: { enabled: true, changed: true }, error: null });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Turn on two-factor authentication/ }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: /Turn on MFA/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "123456" } });
    fireEvent.click(submit);
    await waitFor(() => expect(dbRpc).toHaveBeenCalledWith("set_my_mfa_enabled", { _enabled: true }));
    expect(unenroll).not.toHaveBeenCalled();
    expect(refreshMfa).toHaveBeenCalled();
  });

  it("a wrong code does not turn it on", async () => {
    challengeAndVerify.mockResolvedValue({ error: { message: "Invalid TOTP code entered" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Turn on two-factor authentication/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "000000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Turn on MFA/ }));
    await within(dialog).findByText(/didn't match any of your authenticators/);
    expect(dbRpc).not.toHaveBeenCalled();
  });

  it("removing the dormant authenticator does not call the opt-in RPC", async () => {
    challengeAndVerify.mockResolvedValue({ error: null });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Remove authenticator/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Current authenticator code"), { target: { value: "123456" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Remove authenticator/ }));
    await waitFor(() => expect(unenroll).toHaveBeenCalledTimes(2));
    expect(dbRpc).not.toHaveBeenCalled();
  });
});
