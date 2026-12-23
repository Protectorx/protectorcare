// R07: the Market data panel reads NDIA files the user chooses (SYNTHETIC fixtures here), defaults to the provider's
// own state and support class, sorts, refuses a file it cannot read, and keeps the summary in this browser.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PARTICIPANTS, PROVIDERS } from "./fixtures/ndia-synthetic";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t-1" } }) }));
// the provider's own work: clients mostly in NSW, shifts on a Core support item
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: {
    from: (table: string) => {
      const data = table === "clients"
        ? [{ state: "NSW" }, { state: "nsw" }, { state: "VIC" }]
        : [{ ndis_support_item_number: "01_011_0107_1_1" }, { ndis_support_item_number: null }];
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, { select: chain, eq: chain, is: chain, gte: chain, limit: async () => ({ data, error: null }) });
      return q;
    },
  },
}));

import { NdiaMarketPanel, storeKey } from "@/components/NdiaMarketPanel";

const file = (name: string, text: string) => new File([text], name, { type: "text/csv" });

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><NdiaMarketPanel /></QueryClientProvider>);
}

async function upload(files: File[]) {
  fireEvent.change(screen.getByLabelText("Choose NDIA data files"), { target: { files } });
}

const bodyRows = () => within(screen.getByTestId("ndia-market-table")).getAllByRole("row").slice(1)
  .map((r) => within(r).getAllByRole("cell").map((c) => c.textContent));

beforeEach(() => { localStorage.clear(); });

describe("Market data panel", () => {
  it("starts empty and says what to download", () => {
    renderPanel();
    expect(screen.getByText("No NDIA data loaded yet.")).toBeInTheDocument();
    expect(screen.getByText(/Participant numbers and plan budgets, Active providers, Market Concentration and Utilisation/)).toBeInTheDocument();
  });

  it("reads the chosen files, refuses one it cannot read, and opens on the provider's state and support class", async () => {
    renderPanel();
    await upload([file("participants.csv", PARTICIPANTS), file("providers.csv", PROVIDERS), file("invoices.csv", "Invoice,Total\nINV-1,100\n")]);
    await waitFor(() => expect(screen.getByTestId("ndia-market-table")).toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(/invoices\.csv.*Columns found: Invoice, Total/);
    expect(within(screen.getByTestId("ndia-files")).getAllByRole("listitem").map((l) => l.textContent))
      .toEqual(["Participant numbers and plan budgets · 30SEP2026", "Active providers · 30SEP2026"]);
    // NSW (most of the provider's clients), Core (its shifts' support items)
    expect((screen.getByLabelText("State") as HTMLSelectElement).value).toBe("NSW");
    expect((screen.getByLabelText("Support class") as HTMLSelectElement).value).toBe("Core");
    expect(screen.getByRole("option", { name: "NSW (your clients)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Core (you deliver)" })).toBeInTheDocument();
    expect(bodyRows()).toEqual([["Alpha Valley", "1,200", "300", "4.0", "—", "—", "$52,000"]]);
  });

  it("marks figures combined from a breakdown, and filters by state", async () => {
    renderPanel();
    await upload([file("participants.csv", PARTICIPANTS), file("providers.csv", PROVIDERS)]);
    await waitFor(() => expect(screen.getByTestId("ndia-market-table")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("State"), { target: { value: "VIC" } });
    expect(bodyRows()).toEqual([["Beta Plains", "~150", "~35", "~4.3", "—", "—", "~$30,000"]]);
    expect(screen.getByText(/"~" is combined from the file's breakdown/)).toBeInTheDocument();
  });

  it("shows a count the NDIA gives only as an upper bound as \"<N\"", async () => {
    renderPanel();
    await upload([file("participants.csv", PARTICIPANTS), file("providers.csv", PROVIDERS)]);
    await waitFor(() => expect(screen.getByTestId("ndia-market-table")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("State"), { target: { value: "ACT" } });
    fireEvent.change(screen.getByLabelText("Support class"), { target: { value: "All support classes" } });
    expect(bodyRows()).toEqual([["Gamma Territory", "<4,321", "120", "—", "—", "—", "$78,000"]]);
  });

  it("sorts by a column, most first, and back", async () => {
    renderPanel();
    await upload([file("participants.csv", PARTICIPANTS), file("providers.csv", PROVIDERS)]);
    await waitFor(() => expect(screen.getByTestId("ndia-market-table")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("State"), { target: { value: "" } });
    // default: participants per provider, most first (Beta Plains 4.3 over Alpha Valley 4.0)
    expect(bodyRows().map((r) => r[0])).toEqual(["Beta Plains · VIC", "Alpha Valley · NSW"]);
    fireEvent.click(screen.getByRole("button", { name: "Participants" }));
    expect(bodyRows().map((r) => r[0])).toEqual(["Alpha Valley · NSW", "Beta Plains · VIC"]);
    fireEvent.click(screen.getByRole("button", { name: /Participants$/ }));
    expect(bodyRows().map((r) => r[0])).toEqual(["Beta Plains · VIC", "Alpha Valley · NSW"]);
  });

  it("keeps what was read for the organisation in this browser, until cleared", async () => {
    const { unmount } = renderPanel();
    await upload([file("participants.csv", PARTICIPANTS)]);
    await waitFor(() => expect(screen.getByTestId("ndia-market-table")).toBeInTheDocument());
    expect(localStorage.getItem(storeKey("t-1"))).toContain("Alpha Valley");
    unmount();
    renderPanel();
    expect(screen.getByTestId("ndia-market-table")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Clear/ }));
    expect(screen.getByText("No NDIA data loaded yet.")).toBeInTheDocument();
    expect(localStorage.getItem(storeKey("t-1"))).toBeNull();
  });
});
