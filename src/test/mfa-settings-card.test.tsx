// Settings → Security → Two-factor authentication: turning MFA off needs a CURRENT authenticator
// code (re-authentication), not just a click on a signed-in session.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const listFactors = vi.fn();
const challengeAndVerify = vi.fn();
const unenroll = vi.fn();
const refreshMfa = vi.fn();
let roles: string[] = ["manager"];

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, roles, tenant: { id: "t1", mfa_policy: "off" }, refreshMfa, aal: { current: "aal2", next: "aal2" } }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { mfa: {
    listFactors: (...a: unknown[]) => listFactors(...a),
    challengeAndVerify: (...a: unknown[]) => challengeAndVerify(...a),
    unenroll: (...a: unknown[]) => unenroll(...a),
    enroll: vi.fn(),
  } } },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: vi.fn() }));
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

  it("platform admins get no Turn off button", async () => {
    roles = ["platform_admin"];
    renderCard();
    await screen.findByText("Phone");
    expect(screen.queryByRole("button", { name: /^Turn off$/ })).toBeNull();
  });
});
