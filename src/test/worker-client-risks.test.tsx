// Q15: the phone shows the client's current risk assessments at check-in and on shift (worker_mobile_get_client_risks).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClientRiskAssessment } from "@/hooks/use-worker-mobile";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));

const server = { risks: [] as ClientRiskAssessment[], fail: false, calls: [] as { fn: string; args: Record<string, unknown> }[] };
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      server.calls.push({ fn, args });
      if (fn === "worker_mobile_get_client_risks") {
        return server.fail ? { data: null, error: { message: "network down" } } : { data: server.risks, error: null };
      }
      return { data: null, error: null };
    },
  },
}));

import { ClientRisksCard } from "@/components/mobile/ClientRisksCard";

const HOME: ClientRiskAssessment = {
  id: "a1", title: "Personal care and home", assessment_type: "general", summary: "Showering and home routines",
  overall_rating: "high", assessed_on: "2026-12-01", next_review_due: "2000-01-01",
  hazards: [
    { hazard: "Aggression when routines change", category: "behaviour", at_risk: ["worker", "client"], residual_rating: "high",
      controls: "Follow the behaviour support plan", responsible: null },
    { hazard: "Falls getting out of the shower", category: "falls", at_risk: ["client"], residual_rating: "medium",
      controls: "Shower chair, rail, non-slip mat", responsible: "Support worker" },
  ],
};

function renderCard(stage: "before" | "during" = "before") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ClientRisksCard shiftId="s1" first="Casey" stage={stage} /></QueryClientProvider>);
}

describe("ClientRisksCard", () => {
  beforeEach(() => { server.risks = []; server.fail = false; server.calls = []; });

  it("asks for the shift's risks with the session token", async () => {
    server.risks = [HOME];
    renderCard();
    await screen.findByText("Risks and controls for Casey");
    expect(server.calls[0]).toEqual({ fn: "worker_mobile_get_client_risks", args: { _session_token: "tok-1", _shift_id: "s1" } });
  });

  it("shows each hazard in order, with the rating after controls, the controls and who is responsible", async () => {
    server.risks = [HOME];
    renderCard();
    await screen.findByText("Personal care and home");
    expect(screen.getByText("High risk")).toBeTruthy();
    const hazards = screen.getAllByText(/after controls/).map((n) => n.textContent);
    expect(hazards).toEqual(["High after controls · at risk: worker, client", "Medium after controls · at risk: client"]);
    expect(screen.getByText("Follow the behaviour support plan")).toBeTruthy();
    expect(screen.getByText("Responsible: Support worker")).toBeTruthy();
    expect(screen.getByText(/This review is overdue/)).toBeTruthy();
  });

  it("shows nothing when the client has no current assessment", async () => {
    renderCard();
    await waitFor(() => expect(server.calls.length).toBe(1));
    await waitFor(() => expect(screen.queryByText(/Loading/)).toBeNull());
    expect(screen.queryByTestId("client-risks")).toBeNull();
  });

  it("says so when loading fails, and tries again", async () => {
    server.fail = true;
    renderCard("before");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ask your coordinator about known risks before you start.");
    server.fail = false; server.risks = [HOME];
    fireEvent.click(screen.getByText("Try again"));
    await screen.findByText("Personal care and home");
  });

  it("a failed refresh keeps the risks already shown", async () => {
    server.risks = [HOME];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ClientRisksCard shiftId="s1" first="Casey" stage="during" /></QueryClientProvider>);
    await screen.findByText("Personal care and home");
    server.fail = true;
    await qc.refetchQueries();
    expect(await screen.findByText(/may be out of date/)).toBeTruthy();
    expect(screen.getByText("Personal care and home")).toBeTruthy();
  });

  it("on shift, the failure copy does not say 'before you start'", async () => {
    server.fail = true;
    renderCard("during");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("before you start");
  });
});
