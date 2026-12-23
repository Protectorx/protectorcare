// The phone's Profile → Qualifications showed "Verified" / "Awaiting manager check" only under an AI-read row. A new
// certificate clears the manager's check and this stack writes no AI read, so a worker never saw that a replaced
// certificate's check was cleared. The status now shows for every qualification that has a file.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/contexts/WorkerSessionContext", () => ({
  useWorkerSession: () => ({ session: { token: "tok-1", employee_id: "e1" }, signOut: vi.fn() }),
}));

const qual = (over: Record<string, unknown>) => ({
  id: "q", type: "first_aid", number: null, issue_date: null, expiry_date: "2028-02-03", has_file: true, days: 400, verified: false, ai_read: null, ...over,
});
const PROFILE = {
  full_name: "WUP Alice", job_position: null, address: null, date_of_birth: null, phone: null, email: null,
  employment_type: null, schads: null, programs: [], bank_bsb: null, bank_mask: null, bank_name: null,
  super_fund: null, super_usi_mask: null, super_member_mask: null, employer_super: 0.12, voluntary_super_pct: 0,
  emergency: {}, documents: [], today: "2026-12-17",
  qualifications: [
    qual({ id: "q1", type: "first_aid", verified: false }), // replaced from the phone: its check was cleared
    qual({ id: "q2", type: "police_check", verified: true }),
    qual({ id: "q3", type: "cpr", has_file: false, verified: false }),
    qual({ id: "q4", type: "ndis_worker_screening", verified: false, ai_read: { expiry_date: "2029-05-06" } }),
  ],
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string) => ({ data: fn === "worker_mobile_get_profile" ? PROFILE : null, error: null }),
  },
}));

import Profile from "@/pages/mobile/Profile";

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/m/profile?sec=quals"]}>
        <Profile />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A qualification's row, and the line shown under it (the next row). */
const rowOf = (label: string) => screen.getByText(label, { selector: "span" }).parentElement as HTMLElement;
const under = (label: string) => rowOf(label).nextElementSibling?.textContent ?? "";

describe("the phone's Qualifications show the manager's check for every certificate on file", () => {
  it("awaiting or verified under each qualification with a file, AI read or not; nothing under one without", async () => {
    show();
    await screen.findByText("First Aid", { selector: "span" });
    expect(under("First Aid")).toBe("↳ Certificate on fileAwaiting manager check");
    expect(within(rowOf("First Aid").nextElementSibling as HTMLElement).getByText("Awaiting manager check").className).toBe("tag tag-outline");
    expect(under("Police Check")).toBe("↳ Certificate on fileVerified");
    expect(under("NDIS Worker Screening")).toBe("↳ AI read from uploadexpires 6 May 2029Awaiting manager check");
    // no file: the row says so, and nothing awaits a check
    expect(rowOf("CPR").textContent).toContain("Upload needed");
    expect(under("CPR")).not.toMatch(/^↳/);
  });
});
