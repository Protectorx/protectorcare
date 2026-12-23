// The final-report view of the NDIA reports tab (R02): the report reads back as written, and the
// writing time becomes one draft claim only through bill_provider_report, with the inputs it needs.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProviderReportRow } from "@/lib/provider-report-data";

const bill = vi.fn();
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1" }) }));
vi.mock("@/lib/provider-report-data", async (orig) => ({
  ...(await orig<typeof import("@/lib/provider-report-data")>()),
  billProviderReport: (...a: unknown[]) => bill(...a),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { FinalReport } from "@/components/client-management/ProviderReportsTab";

const row = (over: Partial<ProviderReportRow> = {}): ProviderReportRow => ({
  id: "r1-abcdef", client_id: "c1", care_plan_id: "p1", report_type: "progress", title: "Progress report: Pat",
  period_from: "2026-10-01", period_to: "2026-11-25",
  sections: { supports_delivered: "3 supports delivered", goals: "Bus alone: in progress", functional_capacity: "" },
  recommendations: [{ recommendation: "Keep 6 h a week", justification: "Goal 1 progressing", expected_outcome: "Independent travel" }],
  ndia_requested: false, ndia_request_ref: null, status: "final", finalised_at: "2026-11-26T01:00:00Z",
  writing_minutes: null, claim_id: null, billed_at: null, created_at: "2026-11-26", updated_at: "2026-11-26", ...over,
});

const show = (r: ProviderReportRow) => render(
  <QueryClientProvider client={new QueryClient()}><FinalReport report={r} clientName="Pat" onClose={() => {}} onBilled={() => {}} /></QueryClientProvider>,
);

beforeEach(() => bill.mockReset());

describe("FinalReport", () => {
  it("prints the sections that have text and every recommendation with its justification", () => {
    show(row());
    expect(screen.getByText("Supports delivered")).toBeTruthy();
    expect(screen.queryByText("Functional capacity and change")).toBeNull();
    expect(screen.getByText("Justification: Goal 1 progressing")).toBeTruthy();
    expect(screen.getByText("Expected outcome: Independent travel")).toBeTruthy();
  });

  it("holds the claim until minutes and a support item are entered, then calls bill_provider_report once", async () => {
    bill.mockResolvedValue("claim-1234567");
    show(row());
    const create = screen.getByRole("button", { name: /create draft claim/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Minutes"), { target: { value: "90" } });
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Support item number"), { target: { value: " 01_011_0107_1_1 " } });
    fireEvent.change(screen.getByLabelText("Unit price (blank = price limit)"), { target: { value: "73.58" } });
    expect(screen.getByText("Claims 1.5 h, $110.37.")).toBeTruthy();
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    await waitFor(() => expect(bill).toHaveBeenCalledTimes(1));
    expect(bill.mock.calls[0][0]).toMatchObject({ id: "r1-abcdef", supportItem: " 01_011_0107_1_1 ", minutes: 90, kind: "non_face_to_face", unitPrice: 73.58 });
    await screen.findByText(/has been claimed \(draft claim claim-12\)/);
    expect(screen.queryByRole("button", { name: /create draft claim/i })).toBeNull();
  });

  it("refuses minutes outside 1 to 1,440 before asking the server", () => {
    show(row());
    fireEvent.change(screen.getByLabelText("Support item number"), { target: { value: "01_011_0107_1_1" } });
    fireEvent.change(screen.getByLabelText("Minutes"), { target: { value: "1441" } });
    expect((screen.getByRole("button", { name: /create draft claim/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a report that has been claimed as claimed, with no second claim offered", () => {
    show(row({ claim_id: "c-9999-xyz", billed_at: "2026-11-27T00:00:00Z", writing_minutes: 60 }));
    expect(screen.getByText(/has been claimed \(draft claim c-9999-x\)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /create draft claim/i })).toBeNull();
  });

  it("shows the NDIA request reference on an NDIA-requested report", () => {
    show(row({ ndia_requested: true, ndia_request_ref: "NDIA-REQ-42" }));
    expect(screen.getByText(/NDIA request NDIA-REQ-42/)).toBeTruthy();
  });
});
