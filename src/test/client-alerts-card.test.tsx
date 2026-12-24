// P04: staff add and end client alerts through client_alert_add / client_alert_end (the table is read-only to the
// API), with the form's fields.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: "new-id", error: null }));
const writes: string[] = [];
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (fn: string, args: Record<string, unknown>) => rpc(fn, args),
  dbUntyped: {
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain, eq: chain, is: chain, order: async () => ({ data: [
          { id: "a1", category: "home", level: "warning", title: "Dog on property", detail: null, show_to_workers: true, starts_on: null, ends_on: null },
        ], error: null }),
        insert: () => { writes.push(`insert ${t}`); return q; }, update: () => { writes.push(`update ${t}`); return q; },
      });
      return q;
    },
  },
}));

import { ClientAlertsCard } from "@/components/client-management/ClientAlertsCard";

beforeEach(() => { rpc.mockClear(); writes.length = 0; });

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ClientAlertsCard clientId="c1" tenantId="t1" canEdit /></QueryClientProvider>);
}

describe("ClientAlertsCard", () => {
  it("adds an alert through client_alert_add", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /Add/ }));
    fireEvent.change(screen.getByLabelText("What the worker needs to know"), { target: { value: "  Falls risk " } });
    fireEvent.click(screen.getByRole("button", { name: "Add alert" }));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(rpc).toHaveBeenCalledWith("client_alert_add", expect.objectContaining({ _client_id: "c1", _title: "Falls risk", _level: "warning", _show_to_workers: true }));
    expect(writes).toEqual([]);
  });

  it("ends an alert through client_alert_end", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "End" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("client_alert_end", { _alert_id: "a1" }));
    expect(writes).toEqual([]);
  });
});
