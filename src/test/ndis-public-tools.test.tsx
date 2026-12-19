// The public NDIS price search and plan budget calculator pages, driven through their screens with the price list
// served by a stand-in for `GET /functions/v1/ndis-price-catalogue`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";
import NdisBudgetCalculator from "@/pages/public/NdisBudgetCalculator";
import NdisPriceSearch from "@/pages/public/NdisPriceSearch";
import { DOC } from "./ndis-price-catalogue.fixture";

let fetchMock: ReturnType<typeof vi.fn>;

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/ndis/plan-budget-calculator" element={<NdisBudgetCalculator />} />
            <Route path="/ndis/price-search" element={<NdisPriceSearch />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  fetchMock = vi.fn(async () => new Response(JSON.stringify(DOC), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
// The calculator also renders a print-only copy of its figures (hidden by CSS, which jsdom does not apply), so the
// price list notice can appear twice.
const loaded = async () => expect((await screen.findAllByText("NDIS Support Catalogue 2026-27")).length).toBeGreaterThan(0);

describe("NDIS price search page", () => {
  it("names the price list it shows, and reads only the public endpoint", async () => {
    renderAt("/ndis/price-search");
    await loaded();
    expect(screen.getAllByText(/1 July 2026/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/NDIS support catalogue 2026-27 \(media\/8038\)/).length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/functions\/v1\/ndis-price-catalogue$/);
    expect(fetchMock.mock.calls[0][1]).toEqual({ credentials: "omit" });
  });

  it("searches by words and shows the three regional prices side by side", async () => {
    renderAt("/ndis/price-search");
    await loaded();
    type(screen.getByLabelText("Search support items"), "self-care saturday");
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("Assistance With Self-Care Activities - Standard - Saturday")).toBeInTheDocument();
    expect(within(rows[0]).getByText("$103.54")).toBeInTheDocument();
    expect(within(rows[0]).getByText("$144.96")).toBeInTheDocument();
    expect(within(rows[0]).getByText("$155.31")).toBeInTheDocument();
    expect(within(rows[0]).getByText("01_013_0107_1_1")).toBeInTheDocument();
  });

  it("narrows with a quick category, and marks quotable items", async () => {
    renderAt("/ndis/price-search");
    await loaded();
    const nursing = screen.getAllByRole("button", { name: "Nursing" })[0];
    fireEvent.click(nursing);
    expect(nursing).toHaveAttribute("aria-pressed", "true");
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText("$128.05")).toBeInTheDocument();
    fireEvent.click(nursing);
    type(screen.getByLabelText("Search support items"), "live-in carer");
    const quote = within(screen.getByRole("table")).getAllByRole("row")[1];
    expect(within(quote).getAllByText("Quote")).toHaveLength(3);
  });

  it("says so when the price list cannot be loaded", async () => {
    fetchMock.mockImplementation(async () => new Response("{}", { status: 503 }));
    renderAt("/ndis/price-search");
    // the page asks once more before giving up
    expect(await screen.findByText(/couldn't load the NDIS price list/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // and still offers a person to talk to, as the page it replaced did
    expect(screen.getByRole("link", { name: "talk to us" })).toHaveAttribute("href", "/contact");
  });
});

describe("NDIS plan budget calculator page", () => {
  async function addSelfCare() {
    await loaded();
    type(screen.getByLabelText("Find a support"), "01_011");
    fireEvent.click(screen.getByRole("button", { name: /Add Assistance With Self-Care Activities - Standard - Weekday Daytime/ }));
  }

  it("costs a support against its budget and flags going over", async () => {
    renderAt("/ndis/plan-budget-calculator");
    await addSelfCare();
    type(screen.getByLabelText("Amount"), "5000");
    // 1 hour weekly for 12 months at the national limit: 52 x $73.58
    expect(screen.getAllByText("$3,826.16").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Within budget").length).toBeGreaterThan(0);
    expect(screen.getByText("Price list 2026-27 · National · Weekday Daytime")).toBeInTheDocument();

    type(screen.getByLabelText("Hours each time"), "2");
    expect(screen.getAllByText("$7,652.32").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Over budget").length).toBeGreaterThan(0);
    expect(screen.getByText("Over by")).toBeInTheDocument();
    expect(screen.getByText("$2,652.32")).toBeInTheDocument();

    // nothing typed leaves the tab: the price list was the only request, and nothing is kept beyond the tab
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.length).toBe(0);
  });

  it("follows the region and the day type, and says which it used", async () => {
    renderAt("/ndis/plan-budget-calculator");
    await addSelfCare();
    fireEvent.click(screen.getByLabelText("Very remote"));
    // 52 x $110.37
    expect(screen.getAllByText("$5,739.24").length).toBeGreaterThan(0);
    expect(screen.getByText("Price list 2026-27 · Very remote · Weekday Daytime")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Day type or time"), { target: { value: "01_013_0107_1_1" } });
    // 52 x $155.31 (Saturday, very remote)
    expect(screen.getAllByText("$8,076.12").length).toBeGreaterThan(0);
    expect(screen.getByText("Price list 2026-27 · Very remote · Saturday")).toBeInTheDocument();
  });

  it("uses the provider's own rate when given, and warns above the limit", async () => {
    renderAt("/ndis/plan-budget-calculator");
    await addSelfCare();
    type(screen.getByLabelText("Rate per hour"), "70");
    expect(screen.getAllByText("$3,640.00").length).toBeGreaterThan(0);
    expect(screen.getByText(/\(your rate\)/)).toBeInTheDocument();
    type(screen.getByLabelText("Rate per hour"), "80");
    expect(screen.getByRole("alert")).toHaveTextContent(/above the price limit of \$73\.58/);
  });

  it("adds the support a price search links to", async () => {
    renderAt("/ndis/plan-budget-calculator?item=15_617_0128_1_3");
    expect(await screen.findByText("Therapy - Occupational Therapist")).toBeInTheDocument();
    // a therapy item is paid from the first budget when no budget for its category exists
    expect(screen.getByLabelText("How it is delivered")).toHaveValue("15_617_0128_1_3");
  });

  it("works out what a budget buys in reverse mode", async () => {
    renderAt("/ndis/plan-budget-calculator");
    await loaded();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "What will a budget buy?" }));
    type(await screen.findByLabelText("Budget to spend"), "10000");
    type(screen.getByLabelText("Find a support (optional)"), "01_011");
    fireEvent.click(screen.getByRole("button", { name: /Use Assistance With Self-Care Activities - Standard - Weekday Daytime/ }));
    expect(screen.getByText("135.9 hours")).toBeInTheDocument();
    expect(screen.getByText("135 h 54 min")).toBeInTheDocument();
    type(screen.getByLabelText("Hours per session (optional)"), "3");
    expect(screen.getByText(/45/, { selector: "strong" })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Remote"));
    // $10,000 / $103.01
    expect(screen.getByText("97.07 hours")).toBeInTheDocument();
  });

  it("keeps a note and prints", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    renderAt("/ndis/plan-budget-calculator");
    await loaded();
    type(screen.getByLabelText(/Anything to remember/), "Ask about Saturday rates");
    fireEvent.click(screen.getByRole("button", { name: /Print or save as PDF/ }));
    expect(print).toHaveBeenCalled();
    await waitFor(() => expect(window.sessionStorage.getItem("pc.ndis-budget-calculator.v1")).toContain("Ask about Saturday rates"));
  });
});
