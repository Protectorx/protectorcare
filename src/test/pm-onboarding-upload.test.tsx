// E2E #16: Plan manager → Onboard client → attach the NDIS plan → "Send to provider" showed the raw
// "new row violates row-level security policy" and nothing was sent. The storage policy is fixed in
// 20261019110000_pm_onboarding_upload_policy.sql (supabase/tests/pm_onboarding_upload_regression.sql);
// this covers what the screen says when an upload is still refused, and that no request is created.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const upload = vi.fn();
const dbRpc = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { storage: { from: () => ({ upload: (...a: unknown[]) => upload(...a) }) } },
}));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (...a: unknown[]) => dbRpc(...a),
  dbUntyped: {},
}));
vi.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) } }));

import { planUploadError, pmWorkspaceError, PmUserFacingError, type OnboardingDraft } from "@/lib/pm-workspace";
import { useSubmitPmOnboarding } from "@/hooks/use-pm-workspace";

const RLS = { name: "StorageApiError", message: "new row violates row-level security policy", statusCode: "403" };
const DRAFT: OnboardingDraft = { name: "Erin Extracted", email: "", phone: "", dob: "", planStart: "", planEnd: "", notes: "", budgets: [] };

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("planUploadError", () => {
  it("never shows the raw RLS text, and says nothing was sent", () => {
    const m = planUploadError(RLS);
    expect(m).not.toMatch(/row-level security|violates/i);
    expect(m).toMatch(/couldn’t be attached/);
    expect(m).toMatch(/owners and admins/);
    expect(m).toMatch(/Nothing was sent to the provider\.$/);
    // a plain 403 without the message is the same refusal
    expect(planUploadError({ message: "Forbidden", statusCode: 403 })).toMatch(/owners and admins/);
  });

  it("phrases other storage failures and still says nothing was sent", () => {
    expect(planUploadError({ message: "The object exceeded the maximum allowed size", statusCode: "413" }))
      .toBe("That file is too large to upload. Nothing was sent to the provider.");
    expect(planUploadError({ message: "Failed to fetch" })).toMatch(/couldn't reach the server.*Nothing was sent/);
    expect(planUploadError(null)).toBe("The NDIS plan couldn’t be uploaded. Please try again. Nothing was sent to the provider.");
  });
});

describe("pmWorkspaceError", () => {
  it("maps codes, passes sentences, and never shows raw database text", () => {
    expect(pmWorkspaceError(new Error("not_authorised"))).toMatch(/owners and admins/);
    expect(pmWorkspaceError(new Error("new row violates row-level security policy for table \"pm_onboarding_requests\"")))
      .not.toMatch(/row-level|violates/);
    expect(pmWorkspaceError(new Error("duplicate key value violates unique constraint \"pm_onboarding_requests_pkey\"")))
      .not.toMatch(/duplicate key|constraint/);
    expect(pmWorkspaceError(new PmUserFacingError("That file is too large to upload. Nothing was sent to the provider.")))
      .toBe("That file is too large to upload. Nothing was sent to the provider.");
  });
});

describe("useSubmitPmOnboarding", () => {
  beforeEach(() => { upload.mockReset(); dbRpc.mockReset(); toastError.mockReset(); toastSuccess.mockReset(); });

  it("a refused plan upload creates no request and tells the user plainly", async () => {
    upload.mockResolvedValue({ data: null, error: RLS });
    const { result } = renderHook(() => useSubmitPmOnboarding("ent-1"), { wrapper });
    result.current.mutate({ draft: DRAFT, file: new File(["%PDF"], "Erin plan.pdf", { type: "application/pdf" }) });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(dbRpc).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    const shown = String(toastError.mock.calls[0][0]);
    expect(shown).not.toMatch(/row-level security|violates/i);
    expect(shown).toMatch(/Nothing was sent to the provider/);
  });

  it("uploads under {entity}/{request}/{file} and sends that request", async () => {
    upload.mockResolvedValue({ data: { path: "x" }, error: null });
    dbRpc.mockResolvedValue({ data: "req", error: null });
    const { result } = renderHook(() => useSubmitPmOnboarding("ent-1"), { wrapper });
    result.current.mutate({ draft: DRAFT, file: new File(["%PDF"], "Erin plan.pdf", { type: "application/pdf" }) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const path = String(upload.mock.calls[0][0]);
    expect(path).toMatch(/^ent-1\/[0-9a-f-]{36}\/Erin_plan\.pdf$/);
    const [name, args] = dbRpc.mock.calls[0] as [string, Record<string, unknown>];
    expect(name).toBe("submit_pm_onboarding");
    expect(args._plan_file_path).toBe(path);
    expect(path.split("/")[1]).toBe(args._request_id);
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });
});
